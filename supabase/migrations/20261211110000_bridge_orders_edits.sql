-- B3: shop orders go to 2ACE and status/tracking comes back. Also: the shop reports when someone edits a published product in WordPress.

alter table public.orders drop constraint orders_channel_check;
alter table public.orders add constraint orders_channel_check check (channel in ('manual','csv','marketplace'));
-- create_order (staff / customer screens) keeps refusing 'marketplace': only the bridge below creates those.

-- ---------- Orders ----------
create or replace function public.bridge_create_order(p_conn uuid, p_external_ref text, p_ship jsonb, p_notes text, p_lines jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare o uuid := public.bridge_org(p_conn, 'orders:write'); ext text := nullif(btrim(coalesce(p_external_ref, '')), ''); chk jsonb; oid uuid; oref text; st text; ln jsonb; q integer; pid uuid; seen uuid[] := '{}';
  nm text; l1 text := btrim(coalesce(p_ship->>'line1', '')); pc text; ct text := btrim(coalesce(p_ship->>'city', '')); cc text; em text := nullif(btrim(coalesce(p_ship->>'email', '')), '');
begin
  if ext is null or length(ext) > 64 then raise exception 'external_ref is required (64 characters at most)' using hint = 'validation_failed'; end if;
  select id, ref, status into oid, oref, st from public.orders where org_id = o and external_ref = ext;
  if found then return jsonb_build_object('ref', oref, 'status', st, 'duplicate', true); end if;
  begin
    chk := public.wms_check_ship(p_ship);
  exception when others then raise exception '%', sqlerrm using hint = 'ship_invalid';
  end;
  nm := chk->>'name'; pc := chk->>'postal'; cc := chk->>'country';
  if length(nm) > 120 or l1 = '' or length(l1) > 160 or pc = '' or length(pc) > 20 or ct = '' or length(ct) > 100 then raise exception 'The delivery address is incomplete' using hint = 'ship_invalid'; end if;
  if em is not null and em !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then raise exception 'The email looks wrong' using hint = 'ship_invalid'; end if;
  if jsonb_typeof(p_lines) is distinct from 'array' or jsonb_array_length(p_lines) = 0 or jsonb_array_length(p_lines) > 100 then raise exception 'The order needs 1 to 100 lines' using hint = 'validation_failed'; end if;
  insert into public.orders (org_id, external_ref, channel, ship_name, ship_company, ship_email, ship_phone, ship_line1, ship_line2, ship_postal, ship_city, ship_country, notes)
  values (o, ext, 'marketplace', left(nm, 120), nullif(left(btrim(coalesce(p_ship->>'company', '')), 120), ''), em, chk->>'phone', left(l1, 160), nullif(left(btrim(coalesce(p_ship->>'line2', '')), 160), ''),
          left(pc, 20), left(ct, 100), cc, nullif(left(btrim(coalesce(p_notes, '')), 500), '')) returning id, ref into oid, oref;
  for ln in select * from jsonb_array_elements(p_lines) loop
    begin q := (ln->>'qty')::integer; exception when others then q := null; end;
    if q is null or q < 1 or q > 100000 then raise exception 'Quantities must be between 1 and 100000' using hint = 'validation_failed'; end if;
    select id into pid from public.products where org_id = o and sku = btrim(coalesce(ln->>'sku', ''));
    if pid is null then raise exception 'Unknown SKU %', coalesce(ln->>'sku', '') using hint = 'sku_unknown'; end if;
    if not exists (select 1 from public.products where id = pid and active) then raise exception 'The product % is switched off', ln->>'sku' using hint = 'product_inactive'; end if;
    if pid = any(seen) then raise exception 'Each SKU can appear once per order' using hint = 'validation_failed'; end if;
    seen := seen || pid;
    insert into public.order_lines (order_id, org_id, product_id, qty) values (oid, o, pid, q);
  end loop;
  st := public.wms_allocate(oid);
  perform public.audit_write(null, 'bridge', 'order.create', 'orders', oid::text, o, null, jsonb_build_object('ref', oref, 'status', st, 'lines', jsonb_array_length(p_lines), 'channel', 'marketplace'), null, null);
  return jsonb_build_object('ref', oref, 'status', st, 'duplicate', false);
end $$;

-- Cancel while nothing has been picked: same rule as cancel_order, but for the shop's key.
create or replace function public.bridge_cancel_order(p_conn uuid, p_external_ref text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare o uuid := public.bridge_org(p_conn, 'orders:write'); x public.orders; a record;
begin
  select * into x from public.orders where org_id = o and external_ref = btrim(coalesce(p_external_ref, '')) and channel = 'marketplace' for update;
  if not found then raise exception 'Order not found' using hint = 'not_found'; end if;
  if x.status = 'cancelled' then return jsonb_build_object('ref', x.ref, 'status', 'cancelled'); end if;
  if x.status not in ('new','held','allocated') then raise exception 'The order is already being prepared or has shipped' using hint = 'order_not_cancellable'; end if;
  for a in select * from public.allocations where order_id = x.id and status = 'reserved' loop
    update public.stock_levels set reserved = reserved - a.qty, updated_at = now() where org_id = a.org_id and product_id = a.product_id and location_id = a.location_id and lot = a.lot;
  end loop;
  update public.allocations set status = 'released' where order_id = x.id and status = 'reserved';
  update public.orders set status = 'cancelled', cancelled_at = now(), hold_reason = null where id = x.id;
  perform public.audit_write(null, 'bridge', 'order.cancel', 'orders', x.id::text, o, null, jsonb_build_object('ref', x.ref), null, null);
  perform public.wms_allocate_held(o);
  return jsonb_build_object('ref', x.ref, 'status', 'cancelled');
end $$;

-- Status and tracking for the shop's own open orders (the shop sends its order numbers; up to 100).
create or replace function public.bridge_orders(p_conn uuid, p_external_refs text[]) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare o uuid := public.bridge_org(p_conn, 'orders:read');
begin
  if p_external_refs is null or coalesce(array_length(p_external_refs, 1), 0) > 100 then raise exception 'Send 1 to 100 order numbers' using hint = 'validation_failed'; end if;
  return jsonb_build_object('items', coalesce((select jsonb_agg(jsonb_build_object('external_ref', x.external_ref, 'ref', x.ref, 'status', x.status, 'hold_reason', x.hold_reason,
      'shipment', (select jsonb_build_object('carrier', s.carrier, 'service', s.service_name, 'tracking_numbers', to_jsonb(s.tracking_numbers), 'shipped_at', coalesce(x.shipped_at, s.created_at))
                   from public.shipments s where s.order_id = x.id and s.status = 'purchased' order by s.created_at desc limit 1)))
    from public.orders x where x.org_id = o and x.channel = 'marketplace' and x.external_ref = any (p_external_refs)), '[]'::jsonb));
end $$;

-- ---------- Edits made in the shop ----------
alter table public.product_listings add column shop_edit_note text, add column shop_edited_at timestamptz;

create or replace function public.bridge_listing_shop_event(p_conn uuid, p_listing uuid, p_event text, p_note text default null) returns text
language plpgsql security definer set search_path = '' as $$
declare o uuid := public.bridge_org(p_conn, 'products:read'); l public.product_listings; note text := nullif(left(btrim(coalesce(p_note, '')), 300), '');
begin
  if p_event not in ('deleted','trashed','unpublished','republished','edited') then raise exception 'Unknown event' using hint = 'validation_failed'; end if;
  select * into l from public.product_listings where id = p_listing and org_id = o for update;
  if not found then raise exception 'Listing not found' using hint = 'not_found'; end if;
  if p_event = 'edited' then
    if l.status <> 'published' then return l.status; end if;
    update public.product_listings set shop_edit_note = coalesce(note, 'zmieniono w sklepie'), shop_edited_at = now(), updated_at = now() where id = p_listing;
    perform public.audit_write(null, 'bridge', 'listing.edited_in_shop', 'product_listings', p_listing::text, o, null, jsonb_build_object('note', note), null, null);
    return 'published';
  end if;
  if p_event in ('deleted','trashed','unpublished') then
    if l.status <> 'published' then return l.status; end if;
    update public.product_listings set status = 'removed', removed_at = now(), removed_reason = p_event, updated_at = now() where id = p_listing;
    perform public.audit_write(null, 'bridge', 'listing.removed_in_shop', 'product_listings', p_listing::text, o, null, jsonb_build_object('event', p_event, 'note', note), null, null);
    return 'removed';
  end if;
  if l.status = 'removed' and not exists (select 1 from public.product_listings where product_id = l.product_id and id <> l.id and status in ('draft','submitted','approved','rejected','published')) then
    update public.product_listings set status = 'published', removed_at = null, removed_reason = null, updated_at = now() where id = p_listing;
    perform public.audit_write(null, 'bridge', 'listing.back_in_shop', 'product_listings', p_listing::text, o, null, '{}'::jsonb, null, null);
    return 'published';
  end if;
  return l.status;
end $$;

-- Publishing a new version clears the "edited in the shop" mark (the shop now matches 2ACE again).
create or replace function public.bridge_listing_published(p_conn uuid, p_listing uuid, p_external text) returns void
language plpgsql security definer set search_path = '' as $$
declare o uuid := public.bridge_org(p_conn, 'products:read'); l public.product_listings;
begin
  if nullif(btrim(coalesce(p_external, '')), '') is null or length(p_external) > 60 then raise exception 'external_id is required' using hint = 'validation_failed'; end if;
  select * into l from public.product_listings where id = p_listing and org_id = o for update;
  if not found then raise exception 'Listing not found' using hint = 'not_found'; end if;
  if l.status = 'published' then return; end if;
  if l.status <> 'approved' then raise exception 'The listing is not approved' using hint = 'validation_failed'; end if;
  update public.product_listings set status = 'superseded', updated_at = now() where product_id = l.product_id and status = 'published' and id <> p_listing;
  update public.product_listings set status = 'published', published_at = now(), external_product_id = btrim(p_external), shop_edit_note = null, shop_edited_at = null, updated_at = now() where id = p_listing;
  perform public.audit_write(null, 'bridge', 'listing.published', 'product_listings', p_listing::text, o, null, jsonb_build_object('external', btrim(p_external)), null, null);
end $$;

-- Seller or 2ACE staff: "I have seen it" (keeps the shop version; the mark goes away).
create or replace function public.ack_shop_edit(p_listing uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare l public.product_listings; r text;
begin
  select * into l from public.product_listings where id = p_listing for update;
  if not found then raise exception 'Listing not found'; end if;
  r := public.wms_org_access(l.org_id);
  update public.product_listings set shop_edit_note = null, shop_edited_at = null where id = p_listing;
  perform public.wms_audit(r, 'listing.shop_edit_seen', 'product_listings', p_listing::text, l.org_id, '{}'::jsonb);
end $$;
revoke all on function public.ack_shop_edit(uuid) from public, anon;
grant execute on function public.ack_shop_edit(uuid) to authenticated;

drop view public.v_listings;
create view public.v_listings with (security_invoker = true) as
  select l.*, p.sku, p.name as product_name, p.internal_code, p.gtin, public.listing_inventory_ok(l.product_id) as inventory_ok
  from public.product_listings l join public.products p on p.id = l.product_id;
grant select on public.v_listings to authenticated;

revoke all on function public.bridge_create_order(uuid, text, jsonb, text, jsonb), public.bridge_cancel_order(uuid, text), public.bridge_orders(uuid, text[]) from public, anon, authenticated;
grant execute on function public.bridge_create_order(uuid, text, jsonb, text, jsonb), public.bridge_cancel_order(uuid, text), public.bridge_orders(uuid, text[]) to service_role;
