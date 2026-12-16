-- Promotions, set by an admin (Admin → Shipping):
--  1. Storage: the first 1, 2 or 3 months free for NEW customers whose storage starts while the offer runs, optionally only up
--     to a volume (above it they pay for the extra). The free months are written on the customer's reservation and the monthly
--     storage charge really bills nothing for them. Customers who already had storage are not eligible.
--  2. Add-ons: a sale price next to the normal price. While a sale runs, the sale price is what is charged everywhere (it is
--     the price list's "net"); the normal price is kept to show crossed out and comes back by itself when the sale ends.

-- ---------- 1. storage promotion ----------
alter table public.storage_settings
  add column promo_free_months smallint not null default 1 check (promo_free_months between 1 and 3),
  add column promo_max_m3 numeric(8,2) check (promo_max_m3 is null or promo_max_m3 > 0);

drop function if exists public.set_storage_promo(boolean, timestamptz);
create or replace function public.set_storage_promo(p_on boolean, p_until timestamptz default null, p_months integer default 1, p_max_m3 numeric default null)
returns void language plpgsql security definer set search_path = '' as $$
declare r text := public.wms_staff('admin');
begin
  if p_on is null then raise exception 'Choose on or off'; end if;
  if p_on and p_until is not null and p_until <= now() then raise exception 'The end of the offer must be in the future'; end if;
  if p_on and (p_months is null or p_months not between 1 and 3) then raise exception 'Choose 1, 2 or 3 free months'; end if;
  if p_on and p_max_m3 is not null and (p_max_m3 <= 0 or p_max_m3 > 10000) then raise exception 'The free volume must be more than 0 m³'; end if;
  update public.storage_settings set promo_free = p_on,
    promo_until = case when p_on then p_until end,
    promo_free_months = case when p_on then p_months else promo_free_months end,
    promo_max_m3 = case when p_on then round(p_max_m3, 2) end,
    updated_at = now() where id;
  perform public.wms_audit(r, 'storage.promo', 'storage_settings', null, null,
    jsonb_build_object('on', p_on, 'until', p_until, 'months', p_months, 'max_m3', p_max_m3));
end $$;
revoke all on function public.set_storage_promo(boolean, timestamptz, integer, numeric) from public, anon;
grant execute on function public.set_storage_promo(boolean, timestamptz, integer, numeric) to authenticated;

-- The reservation remembers its free period: until which day storage is free, and up to how many m³.
alter table public.storage_reservations
  add column free_until date,
  add column free_max_m3 numeric(8,2) check (free_max_m3 is null or free_max_m3 > 0);

-- Same signature as before (admin-api calls it). A replacement keeps the free period of the reservation before it; a
-- customer's very first reservation gets the offer if it is running now.
create or replace function public.admin_set_storage_reservation(p_org uuid, p_lines jsonb, p_cartons integer, p_bays integer, p_m3 numeric, p_list numeric, p_monthly numeric,
  p_starts date, p_note text, p_by uuid) returns uuid
language plpgsql security definer set search_path = '' as $$
declare new_id uuid; prev public.storage_reservations; s public.storage_settings; f_until date; f_max numeric;
begin
  if not exists (select 1 from public.organizations where id = p_org) then raise exception 'Customer not found'; end if;
  if p_starts is null then raise exception 'Choose the day storage starts'; end if;
  select * into prev from public.storage_reservations where org_id = p_org order by created_at desc limit 1;
  if found then f_until := prev.free_until; f_max := prev.free_max_m3;
  else
    select * into s from public.storage_settings where id;
    if s.promo_free and (s.promo_until is null or s.promo_until > now()) then
      f_until := (p_starts + make_interval(months => s.promo_free_months))::date; f_max := s.promo_max_m3;
    end if;
  end if;
  update public.storage_reservations set status = 'ended', ends_on = greatest(starts_on, p_starts - 1) where org_id = p_org and status = 'active';
  insert into public.storage_reservations (org_id, lines, cartons, shelf_bays, chargeable_m3, list_monthly_net, monthly_net, starts_on, note, created_by, free_until, free_max_m3)
  values (p_org, p_lines, p_cartons, p_bays, p_m3, p_list, round(p_monthly, 2), p_starts, nullif(left(btrim(coalesce(p_note, '')), 500), ''), p_by, f_until, f_max)
  returning storage_reservations.id into new_id;
  return new_id;
end $$;

-- An admin can also give or take back the free period on one customer's current reservation.
create or replace function public.set_reservation_free(p_org uuid, p_until date, p_max_m3 numeric default null) returns void
language plpgsql security definer set search_path = '' as $$
declare r text := public.wms_staff('admin');
begin
  if p_max_m3 is not null and p_max_m3 <= 0 then raise exception 'The free volume must be more than 0 m³'; end if;
  update public.storage_reservations set free_until = p_until, free_max_m3 = case when p_until is null then null else round(p_max_m3, 2) end
    where org_id = p_org and status = 'active';
  if not found then raise exception 'This customer has no active storage reservation'; end if;
  perform public.wms_audit(r, 'storage.free', 'storage_reservations', null, p_org, jsonb_build_object('free_until', p_until, 'max_m3', p_max_m3));
end $$;
revoke all on function public.set_reservation_free(uuid, date, numeric) from public, anon;
grant execute on function public.set_reservation_free(uuid, date, numeric) to authenticated;

-- The monthly storage charge, now with free days. On a free day the customer pays nothing, or, above the free volume, only
-- for the part above it. A month that comes to 0 still writes a 0 charge, so the bill shows the free month.
create or replace function public.wms_write_storage_charge(p_org uuid, p_period text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare r public.storage_reservations; st public.org_shipping_settings; live boolean := false; first_day date; last_day date; dim integer; seg_from date; seg_to date; days integer;
  free_days integer; pay_share numeric; total numeric := 0; parts text := ''; amt numeric(10,2); label text; n integer := 0;
begin
  if p_period !~ '^\d{4}-(0[1-9]|1[0-2])$' then raise exception 'Period must look like 2026-12'; end if;
  first_day := (p_period || '-01')::date; last_day := (first_day + interval '1 month' - interval '1 day')::date; dim := extract(day from last_day)::integer;
  if exists (select 1 from public.shipping_charges where org_id = p_org and period = p_period and kind = 'storage') then return jsonb_build_object('created', false, 'reason', 'exists'); end if;
  for r in select * from public.storage_reservations where org_id = p_org and starts_on <= last_day and coalesce(ends_on, last_day) >= first_day order by starts_on loop
    seg_from := greatest(first_day, r.starts_on); seg_to := least(last_day, coalesce(r.ends_on, last_day)); days := (seg_to - seg_from) + 1;
    free_days := case when r.free_until is null then 0 else greatest(0, least(seg_to + 1, r.free_until) - seg_from) end;
    pay_share := case when r.free_max_m3 is null or r.chargeable_m3 <= r.free_max_m3 then 0 else (r.chargeable_m3 - r.free_max_m3) / r.chargeable_m3 end;
    total := total + r.monthly_net * ((days - free_days) + free_days * pay_share) / dim; n := n + 1;
    parts := parts || case when parts = '' then '' else '; ' end || format('%s shelf bays, %s m³, %s of %s days', r.shelf_bays, r.chargeable_m3, days, dim)
      || case when free_days = 0 then ''
              when pay_share = 0 then format(', %s free (promotion)', free_days)
              else format(', %s free up to %s m³ (promotion)', free_days, r.free_max_m3) end;
  end loop;
  if n = 0 then return jsonb_build_object('created', false, 'reason', 'no reservation'); end if;
  amt := round(total, 2);
  select * into st from public.org_shipping_settings where org_id = p_org;
  if found then live := st.usage_billing_live; end if;
  label := format('Storage, %s (%s)', to_char(first_day, 'FMMonth YYYY'), parts);
  insert into public.shipping_charges (org_id, kind, seq, net, tax_percent, status, env, service_key, qty, unit_net, period, note)
  values (p_org, 'storage', 1, amt, 23, case when live then 'pending' else 'waived' end, case when live then 'production' else 'sandbox' end, null, 1, amt, p_period, label)
  on conflict do nothing;
  return jsonb_build_object('created', true, 'net', amt, 'status', case when live then 'pending' else 'waived' end, 'note', label);
end $$;
revoke all on function public.wms_write_storage_charge(uuid, text) from public, anon, authenticated;

-- ---------- 2. add-on sale prices ----------
alter table public.service_prices
  add column regular_net numeric(10,2),
  add column sale_until timestamptz,
  add constraint service_sale_below_regular check (regular_net is null or net < regular_net);

-- Ends sales whose time is up: the normal price comes back. Runs every 5 minutes, and before any add-on is charged.
create or replace function public.wms_end_expired_sales() returns integer
language plpgsql security definer set search_path = '' as $$
declare n integer;
begin
  update public.service_prices set net = regular_net, regular_net = null, sale_until = null, updated_at = now()
    where regular_net is not null and sale_until is not null and sale_until <= now();
  get diagnostics n = row_count;
  if n > 0 then perform public.wms_sync_class_prices(); end if;
  return n;
end $$;
revoke all on function public.wms_end_expired_sales() from public, anon, authenticated;

-- The whole price list in one save: [{key, price, sale, sale_until}]. price = the normal price; sale = empty for no sale.
create or replace function public.set_price_list(p_rows jsonb) returns void
language plpgsql security definer set search_path = '' as $$
declare r text := public.wms_staff('admin'); x jsonb; k text; p numeric; s numeric; u timestamptz;
begin
  if jsonb_typeof(p_rows) is distinct from 'array' or jsonb_array_length(p_rows) = 0 then raise exception 'Nothing to change'; end if;
  for x in select * from jsonb_array_elements(p_rows) loop
    k := x->>'key';
    if not exists (select 1 from public.service_prices where key = k) then raise exception 'Unknown price %', k; end if;
    p := (x->>'price')::numeric; s := nullif(x->>'sale', '')::numeric; u := nullif(x->>'sale_until', '')::timestamptz;
    if p is null or p < 0 or p > 100000 then raise exception 'Price % must be between 0 and 100000', k; end if;
    if s is not null and (s < 0 or round(s, 2) >= round(p, 2)) then raise exception 'The sale price of % must be lower than its normal price', k; end if;
    if s is not null and u is not null and u <= now() then raise exception 'The sale of % must end in the future', k; end if;
    if s is null then
      update public.service_prices set net = round(p, 2), regular_net = null, sale_until = null, updated_at = now() where key = k;
    else
      update public.service_prices set net = round(s, 2), regular_net = round(p, 2), sale_until = u, updated_at = now() where key = k;
    end if;
  end loop;
  perform public.wms_sync_class_prices();
  perform public.wms_audit(r, 'service.prices', 'service_prices', null, null, p_rows);
end $$;
revoke all on function public.set_price_list(jsonb) from public, anon; grant execute on function public.set_price_list(jsonb) to authenticated;

-- The older single-price save changes the normal price; during a sale that is the crossed-out price, not the sale price.
create or replace function public.set_service_prices(p_patch jsonb) returns void
language plpgsql security definer set search_path = '' as $$
declare r text := public.wms_staff('admin'); k text; v numeric;
begin
  if jsonb_typeof(p_patch) is distinct from 'object' or p_patch = '{}'::jsonb then raise exception 'Nothing to change'; end if;
  for k in select jsonb_object_keys(p_patch) loop
    if not exists (select 1 from public.service_prices where key = k) then raise exception 'Unknown price %', k; end if;
    v := (p_patch->>k)::numeric;
    if v is null or v < 0 or v > 100000 then raise exception 'Price % must be between 0 and 100000', k; end if;
    update public.service_prices set net = case when regular_net is null then round(v, 2) else net end,
      regular_net = case when regular_net is null then null else round(v, 2) end, updated_at = now() where key = k;
    if exists (select 1 from public.service_prices where key = k and regular_net is not null and net >= regular_net) then
      raise exception 'The normal price of % must stay above its sale price', k; end if;
  end loop;
  perform public.wms_sync_class_prices();
  perform public.wms_audit(r, 'service.prices', 'service_prices', null, null, p_patch);
end $$;

-- Staff list: now with the normal price and the end of a sale.
create or replace function public.service_catalogue() returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  perform public.wms_staff('admin', 'warehouse', 'support');
  perform public.wms_end_expired_sales();
  return coalesce((select jsonb_agg(jsonb_build_object('key', key, 'label', label, 'unit', unit, 'net', net, 'regular_net', regular_net, 'sale_until', sale_until) order by sort, key)
    from public.service_prices where pickable), '[]'::jsonb);
end $$;

-- Charging an add-on first ends any sale whose time is up, so an expired sale price is never charged.
do $$ declare src text; begin
  select pg_get_functiondef('public.wms_service_charge(uuid, text, numeric, uuid, uuid, text)'::regprocedure) into src;
  src := replace(src, 'begin
  select * into sp from public.service_prices where key = p_key and pickable;', 'begin
  perform public.wms_end_expired_sales();
  select * into sp from public.service_prices where key = p_key and pickable;');
  if position('wms_end_expired_sales' in src) = 0 then raise exception 'wms_service_charge did not take the sale check'; end if;
  execute src;
end $$;

-- The public calculator: the offer details, and each add-on's normal price while it is on sale.
create or replace function public.storage_tariff() returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'minimumMonthly', s.minimum_monthly,
    'minimumVolume', s.minimum_volume,
    'rangePercent', round(s.range_percent * 100, 2),
    'tiers', jsonb_build_array(
      jsonb_build_object('from',1,'to',s.tier1_from_m3,'discount',0),
      jsonb_build_object('from',s.tier1_from_m3,'to',s.tier2_from_m3,'discount',s.tier1_discount),
      jsonb_build_object('from',s.tier2_from_m3,'to',null,'discount',s.tier2_discount)),
    'promo', case when s.promo_free and (s.promo_until is null or s.promo_until > now())
                  then jsonb_build_object('free', true, 'until', s.promo_until, 'months', s.promo_free_months, 'maxM3', s.promo_max_m3) else null end,
    'services', coalesce((select jsonb_object_agg(key,
        case when regular_net is not null and (sale_until is null or sale_until > now())
             then jsonb_build_object('net', net, 'regular', regular_net, 'saleUntil', sale_until)
             else jsonb_build_object('net', coalesce(regular_net, net)) end)
      from public.service_prices where key not in ('pick_xl','return_xs','return_s','return_m','return_l','return_xl')), '{}'::jsonb)
  ) from public.storage_settings s where s.id;
$$;
revoke all on function public.storage_tariff() from public; grant execute on function public.storage_tariff() to anon, authenticated;

-- End expired sales every 5 minutes (pg_cron on Supabase; skipped in a test database).
do $$ begin
  if exists (select 1 from pg_available_extensions where name = 'pg_cron') then
    create extension if not exists pg_cron with schema pg_catalog;
    perform cron.schedule('service-sale-end', '*/5 * * * *', $job$ select public.wms_end_expired_sales() $job$);
  end if;
exception when others then
  raise notice 'Could not schedule the end of sales automatically: %', sqlerrm;
end $$;
