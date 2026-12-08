begin;

create or replace function public.self_order_variants(p_product public.products)
returns table (stock_key text, label text, price numeric, cost numeric)
language sql stable set search_path = public
as $$
  select
    case when p_product.variant_mode = '2' then (parent.opt->>'name') || '|||' || (child.opt->>'name')
         else child.opt->>'name' end,
    case when p_product.variant_mode = '2' then (parent.opt->>'name') || ' / ' || (child.opt->>'name')
         else child.opt->>'name' end,
    coalesce(nullif((child.opt->>'price')::numeric, 0), p_product.price),
    coalesce(nullif((child.opt->>'cost')::numeric, 0), p_product.cost)
  from jsonb_array_elements(p_product.variant_options) parent(opt)
  cross join lateral jsonb_array_elements(case when p_product.variant_mode = '2'
    then coalesce(parent.opt->'children', '[]') else jsonb_build_array(parent.opt) end) child(opt)
  where p_product.variant_mode in ('1', '2') and nullif(child.opt->>'name', '') is not null;
$$;

create or replace function public.self_order_stock_available(p_merchant uuid, p_kind text, p_item text, p_variant text)
returns boolean language sql stable set search_path = public
as $$
  select not exists (
    select 1 from public.merchant_stock s
    where s.merchant_id = p_merchant and s.item_kind = p_kind and s.item_id = p_item
      and ((s.variant_key in ('', p_variant) and s.availability = 'sold_out')
        or (s.variant_key = p_variant and s.availability = 'limited' and s.quantity = 0))
  );
$$;

create or replace function public.self_order_menu(p_merchant_code text)
returns jsonb language sql stable security definer set search_path = public
as $$
  select jsonb_build_object(
    'name', m.name,
    'accepting_orders', exists (select 1 from public.cash_sessions cs where cs.merchant_id = m.id and cs.closed_at is null),
    'products', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', p.id, 'name', p.name, 'description', p.description, 'price', p.price,
        'category', coalesce(c.name, 'Lainnya'), 'has_variants', p.variant_mode in ('1', '2'),
        'available', public.self_order_stock_available(m.id, 'product', coalesce(p.local_id, p.id::text), ''),
        'variants', coalesce((
          select jsonb_agg(jsonb_build_object('key', v.stock_key, 'label', v.label, 'price', v.price,
            'available', public.self_order_stock_available(m.id, 'product', coalesce(p.local_id, p.id::text), v.stock_key))
            order by v.label) from public.self_order_variants(p) v
        ), '[]'::jsonb),
        'addons', coalesce((
          select jsonb_agg(jsonb_build_object('id', a.id, 'name', a.name, 'price', a.price) order by a.name)
          from public.addons a where a.active and p.allowed_addon_ids ? coalesce(a.local_id, a.id::text)
            and public.self_order_stock_available(m.id, 'addon', coalesce(a.local_id, a.id::text), '')
        ), '[]'::jsonb)
      ) order by coalesce(c.name, 'Lainnya'), p.name)
      from public.products p left join public.categories c on c.id = p.category_id
      where p.active and p.channel_pos
    ), '[]'::jsonb)
  )
  from public.merchants m where m.code = p_merchant_code and m.is_active;
$$;

create or replace function public.self_order_submit(
  p_merchant_code text, p_request_id uuid, p_customer text, p_table text, p_note text,
  p_items jsonb, p_expected_total numeric
) returns jsonb language plpgsql security definer set search_path = public
as $$
declare
  merchant uuid;
  order_no text := 'SO-' || upper(left(replace(p_request_id::text, '-', ''), 16));
  order_item_id uuid;
  existing public.orders%rowtype;
  product public.products%rowtype;
  addon public.addons%rowtype;
  line record;
  variant record;
  addon_id uuid;
  item_index integer := 0;
  product_identifier text;
  unit_price numeric;
  unit_cost numeric;
  variant_label text;
  category_name text;
  categories jsonb := '[]';
  stock_sale jsonb := '[]';
  order_subtotal numeric := 0;
  profit numeric := 0;
  addon_profit numeric;
begin
  select id into merchant from public.merchants where code = p_merchant_code and is_active;
  if merchant is null or p_request_id is null then raise exception 'Tautan merchant tidak valid.'; end if;
  perform pg_advisory_xact_lock(hashtextextended(merchant::text, 0));

  select * into existing from public.orders where id = p_request_id;
  if found then
    if existing.merchant_id <> merchant or existing.source <> 'Self Order' then raise exception 'Nomor permintaan tidak valid.'; end if;
    return jsonb_build_object('number', existing.order_number, 'total', existing.grand_total, 'table', existing.service_info);
  end if;

  if not exists (select 1 from public.cash_sessions where merchant_id = merchant and closed_at is null) then
    raise exception 'Kasir belum membuka pesanan online.';
  end if;
  if coalesce(length(btrim(p_customer)), 0) not between 1 and 80
    or coalesce(length(btrim(p_table)), 0) not between 1 and 30
    or length(coalesce(p_note, '')) > 300 then raise exception 'Periksa nama, nomor meja, dan catatan.'; end if;
  if jsonb_typeof(p_items) is distinct from 'array' then raise exception 'Keranjang tidak valid.'; end if;
  if jsonb_array_length(p_items) not between 1 and 30 then raise exception 'Keranjang harus berisi 1–30 baris.'; end if;

  insert into public.orders (id, merchant_id, order_number, source, customer_name, service_info, note, payment_method)
  values (p_request_id, merchant, order_no, 'Self Order', btrim(p_customer), btrim(p_table), coalesce(p_note, ''), 'Bayar di Kasir');

  for line in select * from jsonb_to_recordset(p_items) as x(product_id uuid, variant_key text, qty integer, addons uuid[])
  loop
    if line.qty is null or line.qty not between 1 and 20 or coalesce(cardinality(line.addons), 0) > 12
      or cardinality(line.addons) <> (select count(distinct id) from unnest(line.addons) as x(id))
    then raise exception 'Jumlah item atau add-on tidak valid.'; end if;
    select * into product from public.products where id = line.product_id and active and channel_pos;
    if not found then raise exception 'Salah satu item sudah tidak tersedia.'; end if;
    product_identifier := coalesce(product.local_id, product.id::text);
    line.variant_key := coalesce(line.variant_key, '');
    unit_price := product.price;
    unit_cost := product.cost;
    variant_label := '';
    if product.variant_mode in ('1', '2') then
      select * into variant from public.self_order_variants(product) where stock_key = line.variant_key limit 1;
      if not found then raise exception 'Varian tidak tersedia untuk %.', product.name; end if;
      unit_price := variant.price;
      unit_cost := variant.cost;
      variant_label := variant.label;
    elsif line.variant_key <> '' then
      raise exception 'Varian tidak tersedia untuk %.', product.name;
    end if;

    if not public.self_order_stock_available(merchant, 'product', product_identifier, '')
      or not public.self_order_stock_available(merchant, 'product', product_identifier, line.variant_key) then
      raise exception '% sedang habis.', product.name;
    end if;
    select coalesce((select name from public.categories where id = product.category_id), '') into category_name;
    if category_name <> '' and not (categories ? category_name) then
      categories := categories || to_jsonb(category_name);
    end if;
    insert into public.order_items (order_id, product_id, product_name, sku, qty, price, cost, variant_label, variant_data)
    values (p_request_id, product.id, product.name, coalesce(product.sku, ''), line.qty, unit_price, unit_cost, variant_label,
      jsonb_build_object('clientProductId', product_identifier, 'merchantStockCode', p_merchant_code,
        'stockVariantKey', line.variant_key, 'clientOrderIndex', item_index, 'category', category_name))
    returning id into order_item_id;
    item_index := item_index + 1;
    stock_sale := stock_sale || jsonb_build_array(jsonb_build_object(
      'kind', 'product', 'item_id', product_identifier, 'variant_key', line.variant_key, 'qty', line.qty));
    order_subtotal := order_subtotal + unit_price * line.qty;
    addon_profit := 0;
    foreach addon_id in array coalesce(line.addons, array[]::uuid[])
    loop
      select * into addon from public.addons a where a.id = addon_id and a.active
        and product.allowed_addon_ids ? coalesce(a.local_id, a.id::text);
      if not found then raise exception 'Add-on tidak tersedia untuk %.', product.name; end if;
      insert into public.order_item_addons (order_item_id, addon_id, addon_name, qty, price, cost)
      values (order_item_id, addon.id, addon.name, line.qty, addon.price, addon.cost);
      stock_sale := stock_sale || jsonb_build_array(jsonb_build_object(
        'kind', 'addon', 'item_id', coalesce(addon.local_id, addon.id::text), 'variant_key', '', 'qty', line.qty));
      order_subtotal := order_subtotal + addon.price * line.qty;
      addon_profit := addon_profit + greatest(0, addon.price - addon.cost) * line.qty;
    end loop;
    profit := profit + greatest(0, (unit_price - unit_cost) * line.qty + addon_profit);
  end loop;
  if round(order_subtotal, 2) is distinct from p_expected_total then raise exception 'Harga berubah. Hapus item dari keranjang dan tambahkan lagi.'; end if;
  perform public.apply_merchant_stock(merchant, 'so-' || p_request_id::text, order_no, stock_sale, '[]', false);
  update public.orders set subtotal = order_subtotal, grand_total = order_subtotal,
    profit_total = profit, notification_categories = categories where id = p_request_id;
  return jsonb_build_object('number', order_no, 'total', order_subtotal, 'table', btrim(p_table));
end;
$$;

revoke all on function public.self_order_variants(public.products), public.self_order_stock_available(uuid,text,text,text) from public, anon, authenticated;
revoke all on function public.self_order_menu(text), public.self_order_submit(text,uuid,text,text,text,jsonb,numeric) from public;
grant execute on function public.self_order_menu(text), public.self_order_submit(text,uuid,text,text,text,jsonb,numeric) to anon, authenticated;

commit;
