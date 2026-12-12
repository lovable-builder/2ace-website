-- A shop order is never refused for its delivery details. It arrives exactly as the buyer typed it, stock is reserved as
-- usual, and what would stop a shipping label is written on the order (address_issue) so staff see it, fix it with
-- "Edit details", or ask the customer. Only things that cannot become an order (no lines, an unknown SKU) are still refused.

alter table public.orders add column if not exists address_issue text;
comment on column public.orders.address_issue is 'Why the delivery details will not pass a shipping label, as they arrived. Cleared when staff save corrected details.';

-- Real countries only, here as well as in wms_check_ship.
create or replace function public.wms_ship_problems(p_ship jsonb) returns text[]
language plpgsql immutable set search_path = '' as $$
declare out text[] := '{}'; nm text := regexp_replace(btrim(coalesce(p_ship->>'name', '')), '\s+', ' ', 'g'); cc text := upper(btrim(coalesce(p_ship->>'country', '')));
  d text := regexp_replace(coalesce(p_ship->>'phone', ''), '[^0-9]', '', 'g'); pc text := regexp_replace(btrim(coalesce(p_ship->>'postal', '')), '\s+', '', 'g');
  st text := btrim(coalesce(p_ship->>'line1', '')) || ' ' || btrim(coalesce(p_ship->>'line2', ''));
begin
  if nm = '' then out := array_append(out, 'The recipient name is missing.');
  elsif nm !~ '^[A-Za-zÀ-ɏ''.-]+( [A-Za-zÀ-ɏ''.-]+)+$' then out := array_append(out, ('The recipient name "' || nm || '" must be a first name and a surname, letters only.')); end if;
  if btrim(coalesce(p_ship->>'line1', '')) = '' then out := array_append(out, 'The street address is missing.');
  elsif cc = 'PL' and st !~ '[0-9]' then out := array_append(out, 'The street address needs the house number.'); end if;
  if btrim(coalesce(p_ship->>'city', '')) = '' then out := array_append(out, 'The city is missing.'); end if;
  if cc !~ '^[A-Z]{2}$' or not public.is_country(cc) then out := array_append(out, ('The country "' || btrim(coalesce(p_ship->>'country', '')) || '" is not a country code. Poland is PL.')); end if;
  if left(d, 2) = '00' then d := substr(d, 3); end if;
  if d = '' then out := array_append(out, 'The recipient phone number is missing.');
  elsif cc = 'PL' then
    if length(d) = 11 and left(d, 2) = '48' then d := substr(d, 3); elsif length(d) = 10 and left(d, 1) = '0' then d := substr(d, 2); end if;
    if length(d) <> 9 then out := array_append(out, ('The recipient phone "' || btrim(coalesce(p_ship->>'phone', '')) || '" must be a Polish number with 9 digits.')); end if;
  elsif length(d) < 7 or length(d) > 15 then out := array_append(out, 'The recipient phone number must have 7 to 15 digits.'); end if;
  if cc = 'PL' then
    if pc ~ '^[0-9]{5}$' then pc := left(pc, 2) || '-' || right(pc, 3); end if;
    if pc !~ '^[0-9]{2}-[0-9]{3}$' then out := array_append(out, ('The postal code "' || btrim(coalesce(p_ship->>'postal', '')) || '" must look like 00-001.')); end if;
  elsif pc = '' then out := array_append(out, 'The postal code is missing.'); end if;
  if nullif(btrim(coalesce(p_ship->>'email', '')), '') is not null and btrim(p_ship->>'email') !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then out := array_append(out, 'The recipient email looks wrong.'); end if;
  return out;
end $$;

create or replace function public.bridge_create_order(p_conn uuid, p_external_ref text, p_ship jsonb, p_notes text, p_lines jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare o uuid := public.bridge_org(p_conn, 'orders:write'); ext text := nullif(btrim(coalesce(p_external_ref, '')), ''); oid uuid; oref text; st text; ln jsonb; q integer; pid uuid; seen uuid[] := '{}';
  sh jsonb := case when jsonb_typeof(p_ship) = 'object' then p_ship else '{}'::jsonb end;
  probs text[]; chk jsonb; cc text; em text; issue text;
begin
  if ext is null or length(ext) > 64 then raise exception 'external_ref is required (64 characters at most)' using hint = 'validation_failed'; end if;
  select id, ref, status into oid, oref, st from public.orders where org_id = o and external_ref = ext;
  if found then return jsonb_build_object('ref', oref, 'status', st, 'duplicate', true); end if;
  if jsonb_typeof(p_lines) is distinct from 'array' or jsonb_array_length(p_lines) = 0 or jsonb_array_length(p_lines) > 100 then raise exception 'The order needs 1 to 100 lines' using hint = 'validation_failed'; end if;

  -- The delivery details as they arrived. Clean ones are normalised the usual way; anything else is kept as typed and noted.
  probs := public.wms_ship_problems(sh);
  if cardinality(probs) = 0 then
    chk := public.wms_check_ship(sh);
  else
    issue := left(array_to_string(probs, ' '), 1000);
  end if;
  cc := upper(btrim(coalesce(sh->>'country', '')));
  if not (cc ~ '^[A-Z]{2}$') then cc := 'XX'; end if;                        -- the column only takes two letters; the problem above names what was sent
  em := nullif(btrim(coalesce(sh->>'email', '')), '');
  if em is not null and em !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then em := null; end if;   -- kept out of the address, named in address_issue
  insert into public.orders (org_id, external_ref, channel, ship_name, ship_company, ship_email, ship_phone, ship_line1, ship_line2, ship_postal, ship_city, ship_country, notes, address_issue)
  values (o, ext, 'marketplace',
    left(coalesce(chk->>'name', regexp_replace(btrim(coalesce(sh->>'name', '')), '\s+', ' ', 'g')), 120),
    nullif(left(btrim(coalesce(sh->>'company', '')), 120), ''), left(em, 200),
    nullif(left(coalesce(chk->>'phone', btrim(coalesce(sh->>'phone', ''))), 40), ''),
    left(btrim(coalesce(sh->>'line1', '')), 160), nullif(left(btrim(coalesce(sh->>'line2', '')), 160), ''),
    left(coalesce(chk->>'postal', btrim(coalesce(sh->>'postal', ''))), 20), left(btrim(coalesce(sh->>'city', '')), 100),
    coalesce(chk->>'country', cc), nullif(left(btrim(coalesce(p_notes, '')), 500), ''), issue)
  returning id, ref into oid, oref;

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
  perform public.audit_write(null, 'bridge', 'order.create', 'orders', oid::text, o, null,
    jsonb_build_object('ref', oref, 'status', st, 'lines', jsonb_array_length(p_lines), 'channel', 'marketplace') || case when issue is null then '{}'::jsonb else jsonb_build_object('address_issue', issue) end, null, null);
  return jsonb_build_object('ref', oref, 'status', st, 'duplicate', false) || case when issue is null then '{}'::jsonb else jsonb_build_object('address_issue', issue) end;
end $$;
revoke all on function public.bridge_create_order(uuid, text, jsonb, text, jsonb) from public, anon, authenticated;
grant execute on function public.bridge_create_order(uuid, text, jsonb, text, jsonb) to service_role;

-- Saving corrected details clears the note (the edit itself still has to pass every rule).
create or replace function public.update_order_ship(p_order uuid, p_ship jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare r text := public.wms_staff('admin','warehouse'); o public.orders; chk jsonb; em text := nullif(btrim(coalesce(p_ship->>'email', '')), ''); before jsonb;
begin
  select * into o from public.orders where id = p_order for update;
  if not found then raise exception 'Order not found'; end if;
  if o.status in ('shipped','cancelled') then raise exception 'This order is %, its details can no longer be changed', o.status; end if;
  if exists (select 1 from public.shipments where order_id = p_order and status in ('buying','purchased')) then raise exception 'A label has already been bought for these details. The label would no longer match.'; end if;
  chk := public.wms_check_ship(p_ship);
  if btrim(coalesce(p_ship->>'city', '')) = '' then raise exception 'The recipient city is required'; end if;
  if em is not null and em !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then raise exception 'The recipient email looks wrong'; end if;
  before := jsonb_build_object('name', o.ship_name, 'company', o.ship_company, 'email', o.ship_email, 'phone', o.ship_phone, 'line1', o.ship_line1, 'line2', o.ship_line2, 'postal', o.ship_postal, 'city', o.ship_city, 'country', o.ship_country);
  update public.orders set ship_name = left(chk->>'name', 120), ship_company = nullif(left(btrim(coalesce(p_ship->>'company', '')), 120), ''), ship_email = em, ship_phone = chk->>'phone',
    ship_line1 = left(btrim(p_ship->>'line1'), 160), ship_line2 = nullif(left(btrim(coalesce(p_ship->>'line2', '')), 160), ''), ship_postal = left(chk->>'postal', 20), ship_city = left(btrim(p_ship->>'city'), 100), ship_country = chk->>'country',
    details_requested_at = null, details_request_note = null, details_requested_by = null, address_issue = null
  where id = p_order;
  perform public.wms_audit(r, 'order.edit_ship', 'orders', p_order::text, o.org_id, jsonb_build_object('before', before, 'after', jsonb_build_object('name', chk->>'name', 'phone', chk->>'phone', 'postal', chk->>'postal', 'city', p_ship->>'city', 'country', chk->>'country')));
  return jsonb_build_object('id', p_order, 'ref', o.ref);
end $$;
