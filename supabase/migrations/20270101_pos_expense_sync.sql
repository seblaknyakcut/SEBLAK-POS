begin;

-- Private storage. Only the RPC below is exposed to POS clients.
create table if not exists public.pos_expense_records (
  merchant_id uuid not null references public.merchants(id) on delete restrict,
  record_key text not null,
  payload jsonb,
  revision bigint not null default 1,
  updated_at timestamptz not null default now(),
  primary key (merchant_id, record_key)
);
alter table public.pos_expense_records enable row level security;
revoke all on public.pos_expense_records from public, anon, authenticated;

create or replace function public.sync_pos_expenses(
  p_code text, p_staff text, p_pin text, p_changes jsonb
) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  mid uuid;
  directory jsonb;
  actor jsonb;
  manager boolean;
  item jsonb;
  k text;
  v jsonb;
  oldrow public.pos_expense_records%rowtype;
  conflicts text[] := '{}';
  records jsonb;
begin
  select id into mid from public.merchants where code=p_code and is_active;
  select self_order_settings->'staff' into directory from public.store_settings order by id limit 1;
  select m into actor from jsonb_array_elements(directory->'members') m
    where m->>'id'=p_staff and m->>'pin'=p_pin and length(p_pin)>=4
      and coalesce(m->>'active','true')='true'
      and not coalesce((directory->'deletedStaffIds') ? p_staff,false) limit 1;
  manager := actor->>'role'='owner' or
    (actor->>'role'='admin' and (actor->'menuAccess') ? 'settings');
  if mid is null or actor is null or not coalesce(manager or
    (actor->>'role'='kasir' and actor->>'merchantCode'=p_code and (actor->'menuAccess') ?| array['expenses','expenseReports']) or
    (actor->>'role' in ('admin','manager') and (actor->'menuAccess') ?| array['expenses','expenseReports']),false)
  then raise exception 'expense_access_denied' using errcode='42501'; end if;

  perform pg_advisory_xact_lock(hashtextextended('seblak-expense:'||mid::text,0));
  for item in select value from jsonb_array_elements(p_changes) loop
    k := item->>'key';
    v := nullif(item->'value','null'::jsonb);
    if k is null or length(k)>160 or not (item ? 'value') then raise exception 'invalid_expense_key'; end if;
    if k='operators' then
      if manager is not true then raise exception 'operator_access_denied'; end if;
      if v is null or jsonb_typeof(v)<>'array' or jsonb_array_length(v)=0 or exists (
        select 1 from jsonb_array_elements(v) u where
          coalesce(length(trim(u->>'name')),0) not between 1 and 48
          or coalesce(u->>'hash','') !~ '^[a-zA-Z0-9+/]{43}=$'
          or coalesce(u->>'salt','') !~ '^[a-f0-9-]{36}$'
          or u - array['name','salt','hash'] <> '{}'::jsonb
      ) then raise exception 'invalid_operators'; end if;
    elsif k ~ '^expenses:exp-[a-zA-Z0-9-]+$' then
      if v is not null and not coalesce(
        'expenses:'||(v->>'id')=k and v->>'shift' in ('admin','shift1','shift2')
        and v->>'category' in ('Bahan Baku','Operasional','Staff','Dapur Enyak','Dapur Mamak','Donat')
        and jsonb_typeof(v->'amount')='number' and (v->>'amount')::numeric>0
        and length(v->>'expense_name')>0 and (v->>'created_at')::timestamptz is not null,false)
      then raise exception 'invalid_expense'; end if;
    elsif k ~ '^shifts:sess-[a-zA-Z0-9-]+$' then
      if not coalesce('shifts:'||(v->>'session_id')=k and v->>'shift' in ('shift1','shift2')
          and (v->>'opened_at')::timestamptz is not null and (v->>'cash_start')::numeric>=0
          and (v->>'status'='open' or (v->>'status'='closed' and (v->>'cash_end')::numeric>=0 and (v->>'closed_at')::timestamptz is not null)),false)
      then raise exception 'invalid_shift'; end if;
    else raise exception 'invalid_expense_key'; end if;

    select * into oldrow from public.pos_expense_records where merchant_id=mid and record_key=k;
    if k <> 'operators' and actor->>'role' <> 'owner' then
      if not coalesce((actor->'menuAccess') ? 'expenses',false)
        and coalesce(v->>'shift',oldrow.payload->>'shift','') <> 'admin' and v is not null
      then raise exception 'expense_write_denied'; end if;
      if not coalesce((actor->'menuAccess') ? 'expenseReports',false)
        and (not coalesce((actor->'menuAccess') ? 'expenses',false)
          or coalesce(oldrow.payload->>'shift',v->>'shift','')='admin')
      then raise exception 'report_write_denied'; end if;
    end if;
    if found then
      -- Deletions are permanent markers. Retrying the same write is safe.
      if oldrow.payload is null or oldrow.payload=v then continue; end if;
      if v is not null and (oldrow.revision<>coalesce((item->>'revision')::bigint,0)
        or k like 'expenses:%' or (k like 'shifts:%' and oldrow.payload->>'status'='closed')) then
        conflicts := array_append(conflicts,k);
        continue;
      end if;
      update public.pos_expense_records set payload=v,revision=revision+1,updated_at=now()
        where merchant_id=mid and record_key=k;
    else
      insert into public.pos_expense_records(merchant_id,record_key,payload) values(mid,k,v);
    end if;
  end loop;
  select coalesce(jsonb_object_agg(record_key,jsonb_build_object('value',payload,'revision',revision)),'{}')
    into records from public.pos_expense_records where merchant_id=mid;
  return jsonb_build_object('records',records,'conflicts',conflicts);
end;
$$;
revoke all on function public.sync_pos_expenses(text,text,text,jsonb) from public;
grant execute on function public.sync_pos_expenses(text,text,text,jsonb) to anon,authenticated;
notify pgrst,'reload schema';
commit;
