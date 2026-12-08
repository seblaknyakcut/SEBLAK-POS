begin;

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
  addon_qty integer;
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

  for line in select * from jsonb_to_recordset(p_items) as x(product_id uuid, variant_key text, qty integer, addons uuid[], addon_quantities jsonb, note text)
  loop
    if line.qty is null or line.qty not between 1 and 20 or coalesce(cardinality(line.addons), 0) > 12 or length(coalesce(line.note, '')) > 300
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
    insert into public.order_items (order_id, product_id, product_name, sku, qty, price, cost, variant_label, variant_data, note)
    values (p_request_id, product.id, product.name, coalesce(product.sku, ''), line.qty, unit_price, unit_cost, variant_label,
      jsonb_build_object('clientProductId', product_identifier, 'merchantStockCode', p_merchant_code,
        'stockVariantKey', line.variant_key, 'clientOrderIndex', item_index, 'category', category_name), coalesce(line.note, ''))
    returning id into order_item_id;
    item_index := item_index + 1;
    stock_sale := stock_sale || jsonb_build_array(jsonb_build_object(
      'kind', 'product', 'item_id', product_identifier, 'variant_key', line.variant_key, 'qty', line.qty));
    order_subtotal := order_subtotal + unit_price * line.qty;
    addon_profit := 0;
    foreach addon_id in array coalesce(line.addons, array[]::uuid[])
    loop
      addon_qty := coalesce((line.addon_quantities->>addon_id::text)::integer, line.qty);
      if addon_qty not between 1 and 20 then raise exception 'Jumlah add-on tidak valid.'; end if;
      select * into addon from public.addons a where a.id = addon_id and a.active
        and product.allowed_addon_ids ? coalesce(a.local_id, a.id::text);
      if not found then raise exception 'Add-on tidak tersedia untuk %.', product.name; end if;
      insert into public.order_item_addons (order_item_id, addon_id, addon_name, qty, price, cost)
      values (order_item_id, addon.id, addon.name, addon_qty, addon.price, addon.cost);
      stock_sale := stock_sale || jsonb_build_array(jsonb_build_object(
        'kind', 'addon', 'item_id', coalesce(addon.local_id, addon.id::text), 'variant_key', '', 'qty', addon_qty));
      order_subtotal := order_subtotal + addon.price * addon_qty;
      addon_profit := addon_profit + greatest(0, addon.price - addon.cost) * addon_qty;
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


create table if not exists public.merchant_customer_checkouts (
  merchant_id uuid not null references public.merchants(id),
  request_id uuid not null,
  receipt jsonb not null,
  primary key (merchant_id, request_id)
);
alter table public.merchant_customer_checkouts enable row level security;
revoke all on public.merchant_customer_checkouts from public, anon, authenticated;

create or replace function public.merchant_customer_checkout(
  p_merchant_code text, p_request_id uuid, p_customer text, p_table text, p_note text,
  p_items jsonb, p_expected_total numeric, p_pickup_time text default null, p_open_order uuid default null
) returns jsonb language plpgsql security definer set search_path = public
as $$
declare
  merchant uuid;
  receipt jsonb;
  prior public.orders%rowtype;
  submitted public.orders%rowtype;
  item_offset integer;
  next_batch integer;
begin
  select id into merchant from public.merchants where code = p_merchant_code and is_active;
  if merchant is null or p_request_id is null then raise exception 'Tautan toko tidak valid.'; end if;
  perform pg_advisory_xact_lock(hashtextextended(merchant::text, 0));
  select c.receipt into receipt from public.merchant_customer_checkouts c
    where c.merchant_id = merchant and c.request_id = p_request_id;
  if found then return receipt; end if;
  if exists (select 1 from public.orders where id = p_request_id) then raise exception 'Nomor permintaan sudah digunakan.'; end if;

  if p_pickup_time is not null then
    if p_open_order is not null or (p_pickup_time <> 'Segera' and p_pickup_time !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$') then
      raise exception 'Waktu pengambilan tidak valid.';
    end if;
    p_table := 'Ambil di Outlet';
  end if;
  if p_open_order is not null then
    select * into prior from public.orders
      where id = p_open_order and merchant_id = merchant and source = 'Self Order' and type = 'Dine In'
        and service_info = p_table and payment_status <> 'Lunas'
        and status not in ('Batal', 'Dibatalkan', 'Selesai') and cancelled_at is null and completed_at is null
      for update;
    if not found then raise exception 'Pesanan meja sudah ditutup. Mulai pesanan baru.'; end if;
    p_customer := prior.customer_name;
  end if;

  perform public.self_order_submit(p_merchant_code, p_request_id, p_customer, p_table, p_note, p_items, p_expected_total);
  if p_pickup_time is not null then
    update public.orders
      set type = 'Take Away', service_info = 'Ambil di Outlet • ' || p_pickup_time ||
        case when p_pickup_time = 'Segera' then '' else ' WIB' end, payment_method = 'Bayar di Outlet'
      where id = p_request_id;
  end if;
  select * into submitted from public.orders where id = p_request_id;
  if p_open_order is not null then
    select coalesce(max((variant_data->>'clientOrderIndex')::integer) + 1, count(*)::integer),
      coalesce(max((variant_data->>'orderBatch')::integer), 1) + 1
      into item_offset, next_batch from public.order_items where order_id = prior.id;
    update public.order_items
      set order_id = prior.id, variant_data = variant_data || jsonb_build_object(
        'clientOrderIndex', item_offset + (variant_data->>'clientOrderIndex')::integer,
        'orderBatch', next_batch, 'orderBatchCreatedAt', submitted.created_at, 'orderBatchNote', coalesce(p_note, ''))
      where order_id = submitted.id;
    update public.merchant_stock_operations set order_number = prior.order_number
      where merchant_id = merchant and order_number = submitted.order_number and operation_id = 'so-' || p_request_id::text;
    update public.orders as target
      set subtotal = target.subtotal + submitted.subtotal, grand_total = target.grand_total + submitted.grand_total,
        profit_total = target.profit_total + submitted.profit_total, updated_at = now(), status = 'Pesanan Baru',
        notification_categories = coalesce((select jsonb_agg(distinct category)
          from jsonb_array_elements(target.notification_categories || submitted.notification_categories) as x(category)), '[]')
      where target.id = prior.id returning * into prior;
    delete from public.orders where id = submitted.id;
    submitted := prior;
  end if;
  receipt := jsonb_build_object('id', submitted.id, 'number', submitted.order_number, 'table', submitted.service_info,
    'total', submitted.grand_total, 'createdAt', submitted.created_at, 'batch', coalesce(next_batch, 1));
  insert into public.merchant_customer_checkouts values (merchant, p_request_id, receipt);
  return receipt;
end;
$$;

create or replace function public.merchant_customer_order_status(p_merchant_code text, p_order_id uuid)
returns jsonb language sql stable security definer set search_path = public
as $$
  select jsonb_build_object('status', o.status, 'paymentStatus', o.payment_status, 'total', o.grand_total,
    'serviceInfo', o.service_info, 'confirmedAt', o.confirmed_at, 'preparedAt', o.prepared_at,
    'readyAt', o.ready_at, 'completedAt', o.completed_at, 'cancelledAt', o.cancelled_at)
  from public.orders o join public.merchants m on m.id = o.merchant_id
  where o.id = p_order_id and m.code = p_merchant_code and m.is_active and o.source = 'Self Order';
$$;

revoke all on function public.merchant_customer_checkout(text,uuid,text,text,text,jsonb,numeric,text,uuid),
  public.merchant_customer_order_status(text,uuid) from public;
grant execute on function public.merchant_customer_checkout(text,uuid,text,text,text,jsonb,numeric,text,uuid),
  public.merchant_customer_order_status(text,uuid) to anon, authenticated;

create or replace function public.merchant_customer_move_table(p_merchant_code text, p_order_id uuid, p_table text)
returns text language plpgsql security definer set search_path = public
as $$
declare
  merchant uuid;
  destination text := upper(btrim(p_table));
begin
  select id into merchant from public.merchants where code = p_merchant_code and is_active;
  if merchant is null or destination is null or destination !~ '^[A-Z]{1,3}-[1-9][0-9]{0,2}$' then
    raise exception 'Kode meja tidak valid.';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(merchant::text, 0));
  if exists (select 1 from public.orders where merchant_id = merchant and id <> p_order_id and type = 'Dine In'
    and upper(btrim(service_info)) = destination and payment_status <> 'Lunas' and completed_at is null
    and cancelled_at is null and status not in ('Batal', 'Dibatalkan', 'Selesai')) then
    raise exception 'Meja % masih punya pesanan aktif.', destination;
  end if;
  update public.orders set service_info = destination, updated_at = now()
    where id = p_order_id and merchant_id = merchant and source = 'Self Order' and type = 'Dine In'
      and payment_status <> 'Lunas' and cancelled_at is null and completed_at is null
      and status not in ('Batal', 'Dibatalkan', 'Selesai');
  if not found then raise exception 'Pesanan ini tidak bisa dipindahkan meja.'; end if;
  return destination;
end;
$$;

revoke all on function public.merchant_customer_move_table(text,uuid,text) from public;
grant execute on function public.merchant_customer_move_table(text,uuid,text) to anon, authenticated;

commit;
