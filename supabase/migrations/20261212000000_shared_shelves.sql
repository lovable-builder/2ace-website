-- Warehouse rebuild, step 1: shared shelves and receiving by the box label.
--  * A shelf (location kind 'bin' or 'pallet') is just a place. Any customer's goods may sit on it: the 2ACE code on the box and on every
--    unit says whose they are, and the stock ledger keeps one row per customer, product and shelf. Nothing is assigned to a customer any more.
--  * Receiving starts from the box label: scan the box, count, and optionally scan the shelf, all in one call.
--  * Goods are never put away automatically (no per-customer bins any more). Without a shelf, good goods wait in the receiving area.
--  * wms_lookup also recognises box labels and the 2ACE unit code (the product's internal code, printed on each unit).

-- 1. A shelf no longer has to be assigned to the customer whose stock goes on it.
create or replace function public.stock_movement_check() returns trigger
language plpgsql security definer set search_path = '' as $$
declare p_org uuid; l public.locations;
begin
  select org_id into p_org from public.products where id = new.product_id;
  if p_org is distinct from new.org_id then raise exception 'That product does not belong to this customer'; end if;
  select * into l from public.locations where id = new.location_id;
  if not l.active then raise exception 'Location % is switched off', l.code; end if;
  return new;
end $$;

-- 2. A customer sees the shared areas and the shelves their own goods are on, never another customer's.
drop policy if exists "members read shared and own locations" on public.locations;
create policy "members read shared and own locations" on public.locations for select using (
  kind in ('receiving','quarantine','returns')
  or exists (select 1 from public.stock_levels s where s.location_id = locations.id and public.is_member(s.org_id))
  or exists (select 1 from public.location_assignments a where a.location_id = locations.id and a.released_at is null and public.is_member(a.org_id)));

-- 3. No automatic per-customer bins and no automatic put-away: goods wait in receiving until a shelf is scanned.
update public.wms_settings set value = 'off' where key = 'auto_putaway';
create or replace function public.wms_default_bin(p_org uuid) returns uuid
language plpgsql security definer set search_path = '' as $$
begin return public.wms_ensure_location('bin', 'SHELF-1'); end $$;   -- "add stock by hand" uses the first shelf, shared by everyone
revoke all on function public.wms_default_bin(uuid) from public, anon, authenticated;

-- 4. Look up whatever was scanned: a shelf, a box label, a unit code, or a product barcode / SKU.
create or replace function public.wms_lookup(p_code text, p_org uuid default null) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare c text := btrim(coalesce(p_code, '')); l public.locations; bx public.inbound_boxes; pr record; asg uuid;
begin
  perform public.wms_staff('admin','warehouse','support');
  select * into l from public.locations where code = upper(c);
  if found then
    select org_id into asg from public.location_assignments where location_id = l.id and released_at is null;
    return jsonb_build_object('type', 'location', 'id', l.id, 'code', l.code, 'kind', l.kind, 'org_id', asg);
  end if;
  select * into bx from public.inbound_boxes where code = upper(c);
  if found then
    select p.sku, p.name into pr from public.products p where p.id = bx.product_id;
    return jsonb_build_object('type', 'box', 'id', bx.id, 'code', bx.code, 'org_id', bx.org_id, 'product_id', bx.product_id, 'booking_id', bx.booking_id,
      'sku', pr.sku, 'name', pr.name, 'units', bx.units, 'received', bx.received_at is not null, 'received_units', bx.received_units);
  end if;
  select p.id, p.org_id, p.sku, p.name into pr from public.products p where p.internal_code = upper(c);   -- the 2ACE unit code is unique across all customers
  if found then
    return jsonb_build_object('type', 'product', 'via', 'unit', 'id', pr.id, 'org_id', pr.org_id, 'sku', pr.sku, 'name', pr.name, 'ambiguous', false);
  end if;
  for pr in
    select p.id, p.org_id, p.sku, p.name from public.products p
    where (p_org is null or p.org_id = p_org) and (p.sku = c or exists (select 1 from public.product_barcodes b where b.product_id = p.id and b.barcode = c))
    limit 5
  loop
    return jsonb_build_object('type', 'product', 'id', pr.id, 'org_id', pr.org_id, 'sku', pr.sku, 'name', pr.name,
      'ambiguous', (select count(*) > 1 from public.products p2 where (p_org is null or p2.org_id = p_org) and (p2.sku = c or exists (select 1 from public.product_barcodes b2 where b2.product_id = p2.id and b2.barcode = c))));
  end loop;
  return jsonb_build_object('type', 'none');
end $$;

-- 5. Receive a box: scan the label, count what is inside, and (for good goods) scan the shelf in the same step.
drop function if exists public.receive_box(text, integer, text, text);
create or replace function public.receive_box(p_code text, p_units integer, p_condition text default 'good', p_note text default null, p_shelf text default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare r text := public.wms_staff('admin','warehouse'); bx public.inbound_boxes; res jsonb; sh public.locations; src uuid; sc text := nullif(upper(btrim(coalesce(p_shelf, ''))), '');
begin
  select * into bx from public.inbound_boxes where code = upper(btrim(coalesce(p_code, ''))) for update;
  if not found then raise exception 'No box has that code'; end if;
  if bx.received_at is not null then raise exception 'This box was already scanned'; end if;
  if p_units is null or p_units < 1 then raise exception 'Enter how many units were in the box'; end if;
  if sc is not null then
    select * into sh from public.locations where code = sc;
    if not found or not sh.active then raise exception 'No shelf has the code %', sc; end if;
    if sh.kind not in ('bin','pallet') then raise exception '% is not a shelf', sh.code; end if;
    if p_condition is distinct from 'good' then raise exception 'Only good goods go on a shelf. Damaged goods go to quarantine'; end if;
  end if;
  res := public.receive_line(bx.booking_id, bx.product_id, p_units, p_condition, '', null, p_note, 'box:' || bx.code);
  update public.inbound_boxes set received_units = p_units, received_at = now(), received_by = auth.uid() where id = bx.id;
  if sh.id is not null and res->>'condition' = 'good' then
    select id into src from public.locations where code = res->>'location';
    if src is distinct from sh.id then perform public.putaway(bx.org_id, bx.product_id, src, sh.id, p_units, '', 'box:' || bx.code || ':shelf'); end if;
    res := res || jsonb_build_object('location', sh.code, 'shelved', true);
  end if;
  return res || jsonb_build_object('box', bx.code, 'declared', bx.units, 'matches', p_units = bx.units,
    'boxes_left', (select count(*) from public.inbound_boxes where booking_id = bx.booking_id and received_at is null));
end $$;
revoke all on function public.receive_box(text, integer, text, text, text) from public, anon;
grant execute on function public.receive_box(text, integer, text, text, text) to authenticated;
