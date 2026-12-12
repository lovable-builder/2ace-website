-- Billing rebuilt to match the storage calculator one to one.
--  * ONE price list: public.service_prices is what the calculator shows and what staff choose from. The old class prices follow it.
--  * Storage is a reservation of cartons agreed from the start (priced by the calculator model on the server, set by an admin after a written quote)
--    and becomes one monthly charge per customer.
--  * Staff pick services from the price list while they work: pick and pack by parcel class, ship in the original box, returns, relabelling or kitting,
--    pallet dispatch, packaging materials, consultation. Each pick is a line on the customer's monthly invoice.
-- Pick and pack follows the calculator: the first item by parcel class plus a small fee for every EXTRA ITEM in the order (not per parcel). Parcels above L are
-- quoted, so the XL class is gone. A return costs the flat basic price, or the inspection price when it was graded. Receiving is part of storage: no charge.

-- ---------- 1. the price list ----------
alter table public.service_prices add column if not exists label text, add column if not exists unit text,
  add column if not exists sort integer not null default 100, add column if not exists pickable boolean not null default false;
update public.service_prices s set label = v.label, unit = v.unit, sort = v.sort, pickable = true
from (values
  ('pick_xs',  'Pick and pack, parcel XS',                   'per order',  10),
  ('pick_s',   'Pick and pack, parcel S',                    'per order',  11),
  ('pick_m',   'Pick and pack, parcel M',                    'per order',  12),
  ('pick_l',   'Pick and pack, parcel L',                    'per order',  13),
  ('pick_extra_item', 'Each extra item (in an order or a return)', 'per item', 14),
  ('pick_asis', 'Ship in original box (no repacking)',       'per unit',   20),
  ('asis_heavy_surcharge', 'Ship in original box, heavy item surcharge', 'per unit', 21),
  ('return_basic',   'Return: check and restock',            'per return', 30),
  ('return_inspect', 'Return with inspection (grading and photo record)', 'per return', 31),
  ('relabel_unit', 'Relabelling or kitting',                 'per unit',   40),
  ('pallet_dispatch', 'Pallet dispatch',                     'per pallet', 50),
  ('packaging_materials', 'Extra packaging materials',       'per order',  51),
  ('consultation_hour', 'Consultation',                      'per hour',   60)
) as v(key, label, unit, sort) where s.key = v.key;
update public.service_prices set label = 'Receiving a pallet (included in storage)', unit = 'per pallet' where key = 'receiving_pallet';
update public.service_prices set label = 'Receiving a carton (included in storage)', unit = 'per carton' where key = 'receiving_carton';

-- Parcels above L are quoted (as on the calculator): no XL class. A bigger parcel gets a 0 charge, "oversize", for staff to set by hand.
delete from public.handling_tiers where size_class = 'XL';

-- The class prices and the extra fee are copies of the price list, kept in step here and whenever an admin saves the list.
create or replace function public.wms_sync_class_prices() returns void
language sql security definer set search_path = '' as $$
  update public.handling_tiers t set handling_net = sp.net from public.service_prices sp where sp.key = 'pick_' || lower(t.size_class);
  update public.handling_tiers set return_net = coalesce((select net from public.service_prices where key = 'return_basic'), return_net);
  update public.billing_rates set value = coalesce((select net from public.service_prices where key = 'pick_extra_item'), value) where key = 'handling_extra_parcel';
$$;
revoke all on function public.wms_sync_class_prices() from public, anon, authenticated;
select public.wms_sync_class_prices();

-- Admin: change prices. {"pick_xs": 4.20, ...}. Applies to work done after saving.
create or replace function public.set_service_prices(p_patch jsonb) returns void
language plpgsql security definer set search_path = '' as $$
declare r text := public.wms_staff('admin'); k text; v numeric;
begin
  if jsonb_typeof(p_patch) is distinct from 'object' or p_patch = '{}'::jsonb then raise exception 'Nothing to change'; end if;
  for k in select jsonb_object_keys(p_patch) loop
    if not exists (select 1 from public.service_prices where key = k) then raise exception 'Unknown price %', k; end if;
    v := (p_patch->>k)::numeric;
    if v is null or v < 0 or v > 100000 then raise exception 'Price % must be between 0 and 100000', k; end if;
    update public.service_prices set net = round(v, 2), updated_at = now() where key = k;
  end loop;
  perform public.wms_sync_class_prices();
  perform public.wms_audit(r, 'service.prices', 'service_prices', null, null, p_patch);
end $$;
revoke all on function public.set_service_prices(jsonb) from public, anon; grant execute on function public.set_service_prices(jsonb) to authenticated;

-- Staff read the list with its labels (the table is staff-readable already); the picker uses this.
create or replace function public.service_catalogue() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform public.wms_staff('admin', 'warehouse', 'support');
  return coalesce((select jsonb_agg(jsonb_build_object('key', key, 'label', label, 'unit', unit, 'net', net) order by sort, key) from public.service_prices where pickable), '[]'::jsonb);
end $$;
revoke all on function public.service_catalogue() from public, anon; grant execute on function public.service_catalogue() to authenticated;

-- ---------- 2. the ledger learns about services and storage ----------
alter table public.shipping_charges drop constraint shipping_charges_kind_check;
alter table public.shipping_charges add constraint shipping_charges_kind_check
  check (kind in ('label', 'adjustment', 'credit', 'handling', 'return_handling', 'return_label', 'service', 'storage'));
alter table public.shipping_charges add column service_key text, add column unit_net numeric(10,2), add column period text, add column created_by uuid,
  add column qty numeric(10,2) not null default 1 check (qty > 0);
create unique index shipping_charges_one_storage on public.shipping_charges (org_id, period) where kind = 'storage';

-- ---------- 3. storage reservations ----------
create table public.storage_reservations (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  lines jsonb not null,                                          -- the cartons agreed: [{length, width, height, quantity}] in cm
  cartons integer not null check (cartons > 0),
  shelf_bays integer not null check (shelf_bays > 0),
  chargeable_m3 numeric(8,2) not null check (chargeable_m3 > 0),
  list_monthly_net numeric(10,2) not null check (list_monthly_net >= 0),   -- what the calculator says
  monthly_net numeric(10,2) not null check (monthly_net >= 0),             -- what was agreed (the list price unless an admin agreed another)
  starts_on date not null,
  ends_on date,
  status text not null default 'active' check (status in ('active', 'ended')),
  note text,
  created_by uuid,
  created_at timestamptz not null default now(),
  check (ends_on is null or ends_on >= starts_on)
);
create unique index storage_reservations_one_active on public.storage_reservations (org_id) where status = 'active';
create index storage_reservations_org on public.storage_reservations (org_id, starts_on);
alter table public.storage_reservations enable row level security;
create policy "staff read reservations" on public.storage_reservations for select using (public.has_staff_role('admin', 'support', 'warehouse'));
create policy "members read their reservation" on public.storage_reservations for select using (public.is_member(org_id));
revoke insert, update, delete, truncate on public.storage_reservations from anon, authenticated;

-- Server only (admin-api prices the cartons with the calculator model, then calls this). A new reservation ends the one before it the day before it starts.
create or replace function public.admin_set_storage_reservation(p_org uuid, p_lines jsonb, p_cartons integer, p_bays integer, p_m3 numeric, p_list numeric, p_monthly numeric,
  p_starts date, p_note text, p_by uuid) returns uuid
language plpgsql security definer set search_path = '' as $$
declare new_id uuid;
begin
  if not exists (select 1 from public.organizations where id = p_org) then raise exception 'Customer not found'; end if;
  if p_starts is null then raise exception 'Choose the day storage starts'; end if;
  update public.storage_reservations set status = 'ended', ends_on = greatest(starts_on, p_starts - 1) where org_id = p_org and status = 'active';
  insert into public.storage_reservations (org_id, lines, cartons, shelf_bays, chargeable_m3, list_monthly_net, monthly_net, starts_on, note, created_by)
  values (p_org, p_lines, p_cartons, p_bays, p_m3, p_list, round(p_monthly, 2), p_starts, nullif(left(btrim(coalesce(p_note, '')), 500), ''), p_by) returning storage_reservations.id into new_id;
  return new_id;
end $$;
create or replace function public.admin_end_storage_reservation(p_org uuid, p_on date) returns void
language plpgsql security definer set search_path = '' as $$
begin
  update public.storage_reservations set status = 'ended', ends_on = greatest(starts_on, coalesce(p_on, current_date)) where org_id = p_org and status = 'active';
  if not found then raise exception 'This customer has no active storage reservation'; end if;
end $$;

-- ---------- 4. the monthly storage charge ----------
-- One charge per customer and month, written by the monthly billing run (server only). It follows the reservations that overlapped the month, by day, so a change
-- in the middle of a month, or a start in the middle of one, is billed fairly. Written once: running it again changes nothing.
create or replace function public.wms_write_storage_charge(p_org uuid, p_period text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare r public.storage_reservations; st public.org_shipping_settings; live boolean := false; first_day date; last_day date; dim integer; seg_from date; seg_to date; days integer;
  total numeric := 0; parts text := ''; bays integer := 0; m3 numeric := 0; amt numeric(10,2); label text; n integer := 0;
begin
  if p_period !~ '^\d{4}-(0[1-9]|1[0-2])$' then raise exception 'Period must look like 2026-12'; end if;
  first_day := (p_period || '-01')::date; last_day := (first_day + interval '1 month' - interval '1 day')::date; dim := extract(day from last_day)::integer;
  if exists (select 1 from public.shipping_charges where org_id = p_org and period = p_period and kind = 'storage') then return jsonb_build_object('created', false, 'reason', 'exists'); end if;
  for r in select * from public.storage_reservations where org_id = p_org and starts_on <= last_day and coalesce(ends_on, last_day) >= first_day order by starts_on loop
    seg_from := greatest(first_day, r.starts_on); seg_to := least(last_day, coalesce(r.ends_on, last_day)); days := (seg_to - seg_from) + 1;
    total := total + r.monthly_net * days / dim; n := n + 1; bays := r.shelf_bays; m3 := r.chargeable_m3;
    parts := parts || case when parts = '' then '' else '; ' end || format('%s shelf bays, %s m³, %s of %s days', r.shelf_bays, r.chargeable_m3, days, dim);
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

-- ---------- 5. services chosen by staff ----------
-- The one place a priced service becomes a charge. The price is copied from the list at this moment, so a later price change never rewrites old work.
create or replace function public.wms_service_charge(p_org uuid, p_key text, p_qty numeric, p_order uuid, p_return uuid, p_note text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare sp public.service_prices; st public.org_shipping_settings; adj numeric := 0; live boolean := false; amt numeric(10,2); cid uuid; txt text := nullif(left(btrim(coalesce(p_note, '')), 200), '');
begin
  select * into sp from public.service_prices where key = p_key and pickable;
  if not found then raise exception 'Choose a service from the price list'; end if;
  if p_qty is null or p_qty <= 0 or p_qty > 100000 then raise exception 'Enter how many'; end if;
  if p_key <> 'consultation_hour' and p_qty <> trunc(p_qty) then raise exception 'Enter a whole number'; end if;
  if not exists (select 1 from public.organizations where id = p_org) then raise exception 'Customer not found'; end if;
  if p_order is not null and not exists (select 1 from public.orders where id = p_order and org_id = p_org) then raise exception 'That order belongs to another customer'; end if;
  select * into st from public.org_shipping_settings where org_id = p_org;
  if found then adj := st.handling_adjust_percent; live := st.usage_billing_live; end if;
  amt := round(sp.net * p_qty * (1 + adj / 100), 2);
  insert into public.shipping_charges (org_id, order_id, return_id, kind, seq, net, tax_percent, status, env, service_key, qty, unit_net, note, created_by)
  values (p_org, p_order, p_return, 'service', 1, amt, 23, case when live then 'pending' else 'waived' end, case when live then 'production' else 'sandbox' end, p_key, p_qty, sp.net, txt, auth.uid())
  returning id into cid;
  return jsonb_build_object('id', cid, 'key', p_key, 'label', sp.label, 'qty', p_qty, 'net', amt, 'status', case when live then 'pending' else 'waived' end);
end $$;
revoke all on function public.wms_service_charge(uuid, text, numeric, uuid, uuid, text) from public, anon, authenticated;

create or replace function public.add_service_charge(p_org uuid, p_key text, p_qty numeric default 1, p_order uuid default null, p_note text default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare r text := public.wms_staff('admin', 'warehouse'); out jsonb;
begin
  out := public.wms_service_charge(p_org, p_key, p_qty, p_order, null, p_note);
  perform public.wms_audit(r, 'service.charge', 'shipping_charges', out->>'id', p_org, out);
  return out;
end $$;
revoke all on function public.add_service_charge(uuid, text, numeric, uuid, text) from public, anon; grant execute on function public.add_service_charge(uuid, text, numeric, uuid, text) to authenticated;

-- Take back a service charge added by mistake, while it is not on an invoice yet.
create or replace function public.void_service_charge(p_charge uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare r text := public.wms_staff('admin', 'warehouse'); c public.shipping_charges;
begin
  select * into c from public.shipping_charges where id = p_charge for update;
  if not found or c.kind <> 'service' then raise exception 'Charge not found'; end if;
  if c.status not in ('pending', 'waived') then raise exception 'This charge is already on an invoice'; end if;
  update public.shipping_charges set status = 'void' where id = p_charge;
  perform public.wms_audit(r, 'service.void', 'shipping_charges', p_charge::text, c.org_id, jsonb_build_object('key', c.service_key, 'net', c.net));
end $$;
revoke all on function public.void_service_charge(uuid) from public, anon; grant execute on function public.void_service_charge(uuid) to authenticated;

-- ---------- 6. packing: staff choose the price ----------
-- Pick and pack by the calculator rule: the parcel class price for the first item + the extra-item fee for each further item; or ship in the original box:
-- price per unit (+ heavy surcharge per unit). Replaces the suggested fee until it is on an invoice.
create or replace function public.set_pack_service(p_order uuid, p_choice text, p_heavy boolean default false) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare r text := public.wms_staff('admin', 'warehouse'); o public.orders; st public.org_shipping_settings; adj numeric := 0; live boolean := false; units integer; base numeric; extra numeric;
  amt numeric(10,2); cls text; txt text; ex public.shipping_charges;
begin
  select * into o from public.orders where id = p_order for update;
  if not found then raise exception 'Order not found'; end if;
  if o.status not in ('picking', 'packed') then raise exception 'The packing price can only be set before the order ships'; end if;
  if o.fulfil_mode <> 'payg' then raise exception 'This customer has no active plan, so packing is not charged'; end if;
  select * into ex from public.shipping_charges where order_id = p_order and kind = 'handling';
  if found and ex.status not in ('pending', 'waived') then raise exception 'The packing fee is already on an invoice'; end if;
  select coalesce(sum(qty), 1)::integer into units from public.order_lines where order_id = p_order;
  select * into st from public.org_shipping_settings where org_id = o.org_id;
  if found then adj := st.handling_adjust_percent; live := st.usage_billing_live; end if;
  if lower(coalesce(p_choice, '')) = 'asis' then
    select sp.net into base from public.service_prices sp where sp.key = 'pick_asis';
    select coalesce(sp.net, 0) into extra from public.service_prices sp where sp.key = 'asis_heavy_surcharge';
    amt := round(((base + case when p_heavy then extra else 0 end) * units) * (1 + adj / 100), 2); cls := 'ASIS';
    txt := format('Ship in original box, %s unit(s)%s', units, case when p_heavy then ', heavy' else '' end);
  elsif lower(coalesce(p_choice, '')) in ('xs', 's', 'm', 'l') then
    select sp.net into base from public.service_prices sp where sp.key = 'pick_' || lower(p_choice);
    select coalesce(sp.net, 0) into extra from public.service_prices sp where sp.key = 'pick_extra_item';
    amt := round((base + extra * greatest(units - 1, 0)) * (1 + adj / 100), 2); cls := upper(p_choice);
    txt := format('%s item(s), class %s', units, cls);
  else raise exception 'Choose XS, S, M, L or ship in the original box'; end if;
  if base is null then raise exception 'That price is not in the list'; end if;
  delete from public.shipping_charges where order_id = p_order and kind = 'handling' and status in ('pending', 'waived');
  insert into public.shipping_charges (org_id, order_id, kind, seq, net, tax_percent, status, env, size_class, qty, note, created_by)
  values (o.org_id, p_order, 'handling', 1, amt, 23, case when live then 'pending' else 'waived' end, case when live then 'production' else 'sandbox' end, cls, units, txt || ' (chosen by staff)', auth.uid());
  perform public.wms_audit(r, 'pack.service', 'orders', p_order::text, o.org_id, jsonb_build_object('choice', cls, 'units', units, 'net', amt));
  return jsonb_build_object('class', cls, 'units', units, 'net', amt, 'status', case when live then 'pending' else 'waived' end);
end $$;
revoke all on function public.set_pack_service(uuid, text, boolean) from public, anon; grant execute on function public.set_pack_service(uuid, text, boolean) to authenticated;

-- The suggested fee when an order ships and nobody chose: class by the dearest parcel (weight, longest side), price from the list, extra items by units.
create or replace function public.wms_write_handling(p_order uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare o public.orders; st public.org_shipping_settings; adj numeric := 0; live boolean := false; n integer; p record; tier public.handling_tiers; best numeric := -1; base numeric; cls text;
  oversize boolean := false; extra numeric; units integer; amt numeric(10,2);
begin
  select * into o from public.orders where id = p_order;
  if not found or o.fulfil_mode <> 'payg' then return; end if;
  if exists (select 1 from public.shipping_charges where order_id = p_order and kind = 'handling') then return; end if;
  select count(*) into n from public.parcels where order_id = p_order;
  if n = 0 then return; end if;
  select * into st from public.org_shipping_settings where org_id = o.org_id;
  if found then adj := st.handling_adjust_percent; live := st.usage_billing_live; end if;
  for p in select weight_g, greatest(length_cm, width_cm, height_cm) side from public.parcels where order_id = p_order loop
    select * into tier from public.handling_tiers where p.weight_g <= max_weight_g and p.side <= max_side_cm order by sort limit 1;
    if not found then oversize := true;
    else
      select sp.net into base from public.service_prices sp where sp.key = 'pick_' || lower(tier.size_class);
      if not found then oversize := true; elsif base > best then best := base; cls := tier.size_class; end if;
    end if;
  end loop;
  select coalesce(sp.net, 0) into extra from public.service_prices sp where sp.key = 'pick_extra_item';
  select coalesce(sum(qty), 1)::integer into units from public.order_lines where order_id = p_order;
  amt := case when oversize then 0 else round((best + coalesce(extra, 0) * greatest(units - 1, 0)) * (1 + adj / 100), 2) end;
  insert into public.shipping_charges (org_id, order_id, kind, seq, net, tax_percent, status, env, size_class, qty, note)
  values (o.org_id, p_order, 'handling', 1, amt, 23, case when oversize or not live then 'waived' else 'pending' end, case when live then 'production' else 'sandbox' end,
          case when oversize then 'oversize' else cls end, units,
          case when oversize then 'A parcel is larger than the biggest class: no tariff, set the charge by hand' else format('%s item(s), class %s', units, cls) end)
  on conflict do nothing;
end $$;
revoke all on function public.wms_write_handling(uuid) from public, anon, authenticated;

-- A graded return is a return with inspection: the flat price from the list (not by parcel size). Written once.
create or replace function public.wms_write_return_handling(p_return uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare ret public.returns; st public.org_shipping_settings; adj numeric := 0; live boolean := false; base numeric; amt numeric(10,2);
begin
  select * into ret from public.returns where id = p_return;
  if not found or ret.fee_mode <> 'payg' then return; end if;
  if exists (select 1 from public.shipping_charges where return_id = p_return and kind = 'return_handling') then return; end if;
  select sp.net into base from public.service_prices sp where sp.key = 'return_inspect';
  select * into st from public.org_shipping_settings where org_id = ret.org_id;
  if found then adj := st.handling_adjust_percent; live := st.usage_billing_live; end if;
  amt := round(coalesce(base, 0) * (1 + adj / 100), 2);
  insert into public.shipping_charges (org_id, return_id, kind, seq, net, tax_percent, status, env, size_class, note)
  values (ret.org_id, p_return, 'return_handling', 1, amt, 23, case when base is null or not live then 'waived' else 'pending' end, case when live then 'production' else 'sandbox' end,
          null, format('Return %s, with inspection', ret.ref))
  on conflict do nothing;
end $$;
revoke all on function public.wms_write_return_handling(uuid) from public, anon, authenticated;

-- ---------- 7. returns booked by unit label can carry the return price ----------
drop function if exists public.receive_unit(text, text, integer, text, text);
drop function if exists public.receive_unit(text, text, integer, text, text, text);
create or replace function public.receive_unit(p_code text, p_area text default 'returns', p_qty integer default 1, p_note text default null, p_key text default null, p_fee text default null, p_return text default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare r text := public.wms_staff('admin','warehouse'); pr record; loc uuid; lc text; mid bigint; here integer; fee jsonb; rkey text; extra numeric; first_in boolean; extra_ch jsonb;
begin
  if p_area not in ('returns','damaged') then raise exception 'Choose returned or damaged'; end if;
  if p_qty is null or p_qty < 1 or p_qty > 1000 then raise exception 'Enter a quantity between 1 and 1000'; end if;
  if p_fee is not null and p_fee not in ('return_basic', 'return_inspect') then raise exception 'Choose a return price from the list'; end if;
  select p.id, p.org_id, p.sku, p.name into pr from public.products p where p.internal_code = upper(btrim(coalesce(p_code, '')));
  if not found then raise exception 'Unknown 2ACE code. Scan the 2ACE label stuck on the item'; end if;
  loc := case when p_area = 'returns' then public.wms_ensure_location('returns', 'RETURNS') else public.wms_ensure_location('quarantine', 'QUARANTINE') end;
  select code into lc from public.locations where id = loc;
  -- A repeated key (the same scan sent twice) books nothing new, so it must not charge twice either: the charge is only written when the booking is new.
  select count(*) into mid from public.stock_movements where idempotency_key = p_key and p_key is not null;
  -- One return = one price for the return (basic or with inspection) + the extra-item price for every further item in it, exactly like packing an order.
  -- Items scanned under the same return reference (p_return) belong to one return; without a reference every scan is its own return.
  if mid = 0 and p_fee is not null and p_area = 'returns' then
    rkey := nullif(left(btrim(coalesce(p_return, '')), 60), '');
    if rkey is null then
      fee := public.wms_service_charge(pr.org_id, p_fee, 1, null, null, 'Return: ' || pr.sku);
      if p_qty > 1 then extra_ch := public.wms_service_charge(pr.org_id, 'pick_extra_item', p_qty - 1, null, null, 'Return: ' || pr.sku || ', extra items'); end if;
    else
      perform pg_advisory_xact_lock(hashtext('return:' || pr.org_id::text || rkey));
      select not exists (select 1 from public.shipping_charges c where c.org_id = pr.org_id and c.service_key in ('return_basic', 'return_inspect') and left(c.note, length('Return ' || rkey)) = 'Return ' || rkey and c.status <> 'void') into first_in;
      if first_in then
        fee := public.wms_service_charge(pr.org_id, p_fee, 1, null, null, 'Return ' || rkey);
        if p_qty > 1 then extra_ch := public.wms_service_charge(pr.org_id, 'pick_extra_item', p_qty - 1, null, null, 'Return ' || rkey || ', extra items'); end if;
      else
        fee := public.wms_service_charge(pr.org_id, 'pick_extra_item', p_qty, null, null, 'Return ' || rkey || ', extra item');
      end if;
    end if;
  end if;
  mid := public.wms_post(pr.org_id, pr.id, loc, p_qty, 'receive', 'return_unit', pr.id::text, '', null, p_key, nullif(left(btrim(coalesce(p_note, '')), 300), ''));
  perform public.wms_audit(r, 'return.unit', 'products', pr.id::text, pr.org_id, jsonb_build_object('qty', p_qty, 'area', p_area, 'location', lc, 'fee', p_fee));
  select coalesce(sum(on_hand), 0)::int into here from public.stock_levels where org_id = pr.org_id and product_id = pr.id and location_id = loc;
  return jsonb_build_object('product_id', pr.id, 'org_id', pr.org_id, 'sku', pr.sku, 'name', pr.name, 'location', lc, 'area', p_area, 'qty', p_qty, 'here', here, 'fee', fee);
end $$;
revoke all on function public.receive_unit(text, text, integer, text, text, text, text) from public, anon;
grant execute on function public.receive_unit(text, text, integer, text, text, text, text) to authenticated;

-- ---------- 8. how much of the reservation is used ----------
-- An estimate from the product sizes and stock on hand (+15% handling gap, like the calculator). Products without sizes are counted, not guessed.
create or replace function public.storage_usage(p_org uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare used numeric; unknown integer; res record;
begin
  if not (public.has_staff_role('admin', 'support', 'warehouse') or public.is_member(p_org)) then raise exception 'Not allowed'; end if;
  select coalesce(sum(s.on_hand * p.length_cm * p.width_cm * p.height_cm / 1000000.0 * 1.15) filter (where p.length_cm is not null and p.width_cm is not null and p.height_cm is not null), 0),
         count(distinct p.id) filter (where p.length_cm is null or p.width_cm is null or p.height_cm is null)
    into used, unknown
  from public.stock_levels s join public.products p on p.id = s.product_id where s.org_id = p_org and s.on_hand > 0;
  select cartons, shelf_bays, chargeable_m3, monthly_net into res from public.storage_reservations where org_id = p_org and status = 'active';
  return jsonb_build_object('used_m3', round(used, 2), 'unknown_products', unknown, 'has_reservation', found,
    'reserved_m3', res.chargeable_m3, 'cartons', res.cartons, 'shelf_bays', res.shelf_bays, 'monthly_net', res.monthly_net,
    'over', found and used > res.chargeable_m3);
end $$;
revoke all on function public.storage_usage(uuid) from public, anon; grant execute on function public.storage_usage(uuid) to authenticated;

-- ---------- 9. the invoice lines ----------
-- Same as before, plus: service lines group by service and add up their quantity, and the storage line keeps its own text.
create or replace function public.usage_prepare_invoice(p_org uuid, p_invoice text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare lines jsonb; total numeric;
begin
  if coalesce(btrim(p_invoice), '') = '' then raise exception 'The invoice id is missing'; end if;
  perform pg_advisory_xact_lock(hashtext('usage:' || p_org::text));
  update public.shipping_charges set status = 'queued', stripe_invoice_id = p_invoice
  where org_id = p_org and status = 'pending' and env = 'production' and not exists (select 1 from public.shipping_charges x where x.org_id = p_org and x.stripe_invoice_id = p_invoice and x.status in ('queued', 'invoiced', 'paid'));
  select coalesce(jsonb_agg(jsonb_build_object('kind', k, 'note', n, 'count', c, 'net_cents', round(s * 100)::integer) order by k, n), '[]'::jsonb), coalesce(sum(s), 0) into lines, total
  from (select ch.kind k, case when ch.kind in ('credit', 'storage') then ch.note when ch.kind = 'service' then coalesce(sp.label, ch.service_key) else null end n,
               sum(case when ch.kind = 'service' then ch.qty else 1 end) c, sum(ch.net) s
        from public.shipping_charges ch left join public.service_prices sp on sp.key = ch.service_key
        where ch.org_id = p_org and ch.stripe_invoice_id = p_invoice and ch.status in ('queued', 'invoiced', 'paid')
        group by ch.kind, case when ch.kind in ('credit', 'storage') then ch.note when ch.kind = 'service' then coalesce(sp.label, ch.service_key) else null end) g;
  return jsonb_build_object('lines', lines, 'total_cents', round(total * 100)::integer);
end $$;
revoke all on function public.usage_prepare_invoice(uuid, text) from public, anon, authenticated; grant execute on function public.usage_prepare_invoice(uuid, text) to service_role;

-- ---------- 10. who may call what ----------
do $$ declare f text; begin
  foreach f in array array['admin_set_storage_reservation(uuid,jsonb,integer,integer,numeric,numeric,numeric,date,text,uuid)', 'admin_end_storage_reservation(uuid,date)', 'wms_write_storage_charge(uuid,text)'] loop
    execute format('revoke all on function public.%s from public, anon, authenticated', f);
    execute format('grant execute on function public.%s to service_role', f);
  end loop;
end $$;
