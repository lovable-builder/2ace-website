-- A2: every product has an internal 2ACE code (for the warehouse, shows which customer it belongs to) and a GTIN supplied by the seller.
-- A product can only go on a delivery notice once it has a valid GTIN and at least one reference photo.

create sequence if not exists public.product_code_seq;
alter table public.products add column if not exists internal_code text not null default ('2A-' || lpad(nextval('public.product_code_seq')::text, 6, '0'));
alter table public.products add column if not exists gtin text;
create unique index if not exists products_internal_code_key on public.products (internal_code);

-- GS1 check: 8, 12, 13 or 14 digits and a correct check digit.
create or replace function public.is_valid_gtin(g text) returns boolean language plpgsql immutable set search_path = '' as $$
declare n int; s int := 0; i int;
begin
  if g is null or g !~ '^[0-9]+$' or length(g) not in (8, 12, 13, 14) then return false; end if;
  n := length(g);
  for i in 1..n - 1 loop s := s + substr(g, n - i, 1)::int * case when i % 2 = 1 then 3 else 1 end; end loop;
  return (10 - s % 10) % 10 = substr(g, n, 1)::int;
end $$;

-- Existing products: take the GTIN from a barcode that already is one.
update public.products p set gtin = b.barcode from public.product_barcodes b
 where b.product_id = p.id and p.gtin is null and public.is_valid_gtin(b.barcode);

drop function if exists public.create_product(uuid, text, text, text, numeric, numeric, numeric, integer, text, text, boolean, boolean);
create or replace function public.create_product(
  p_org uuid, p_sku text, p_name text, p_ean text default null,
  p_length_cm numeric default null, p_width_cm numeric default null, p_height_cm numeric default null, p_weight_g integer default null,
  p_hs_code text default null, p_origin_country text default null, p_tracks_lot boolean default false, p_tracks_expiry boolean default false,
  p_gtin text default null
) returns uuid language plpgsql security definer set search_path = '' as $$
declare r text := public.wms_org_access(p_org); v_id uuid; v_code text := '2A-' || lpad(nextval('public.product_code_seq')::text, 6, '0');
  v_sku text := btrim(coalesce(p_sku, '')); v_nm text := btrim(coalesce(p_name, '')); v_ean text := nullif(btrim(coalesce(p_ean, '')), '');
  v_gtin text := nullif(btrim(coalesce(p_gtin, '')), '');
begin
  if v_sku = '' then v_sku := v_code; end if;                      -- no SKU given: 2ACE generates one
  if length(v_sku) > 60 then raise exception 'SKU is required (up to 60 characters)'; end if;
  if v_nm = '' then raise exception 'Product name is required'; end if;
  if v_ean is not null and v_ean !~ '^[0-9A-Za-z._-]{4,40}$' then raise exception 'Barcode looks wrong. Use 4 to 40 letters or digits.'; end if;
  if v_gtin is null and public.is_valid_gtin(v_ean) then v_gtin := v_ean; end if;
  if v_gtin is not null and not public.is_valid_gtin(v_gtin) then raise exception 'The GTIN is not valid. Check the digits on the product barcode (8, 12, 13 or 14 digits).'; end if;
  if v_gtin is not null and v_ean is null then v_ean := v_gtin; end if;
  if exists (select 1 from public.products where org_id = p_org and products.sku = v_sku) then raise exception 'You already have a product with SKU %', v_sku; end if;
  if v_ean is not null and exists (select 1 from public.product_barcodes where org_id = p_org and barcode = v_ean) then raise exception 'That barcode is already used by another product'; end if;
  insert into public.products (org_id, sku, name, length_cm, width_cm, height_cm, weight_g, hs_code, origin_country, tracks_lot, tracks_expiry, internal_code, gtin)
  values (p_org, v_sku, left(v_nm, 200), p_length_cm, p_width_cm, p_height_cm, p_weight_g,
          nullif(left(btrim(coalesce(p_hs_code, '')), 20), ''), nullif(left(upper(btrim(coalesce(p_origin_country, ''))), 2), ''), coalesce(p_tracks_lot, false), coalesce(p_tracks_expiry, false), v_code, v_gtin)
  returning products.id into v_id;
  if v_ean is not null then insert into public.product_barcodes (org_id, barcode, product_id) values (p_org, v_ean, v_id); end if;
  perform public.wms_audit(r, 'product.create', 'products', v_id::text, p_org, jsonb_build_object('sku', v_sku, 'name', v_nm, 'code', v_code));
  return v_id;
end $$;
revoke all on function public.create_product(uuid, text, text, text, numeric, numeric, numeric, integer, text, text, boolean, boolean, text) from public, anon;
grant execute on function public.create_product(uuid, text, text, text, numeric, numeric, numeric, integer, text, text, boolean, boolean, text) to authenticated;

-- Add or correct the GTIN of a product that has none yet (the seller owns the GTIN; once set it is changed through a request).
create or replace function public.set_product_gtin(p_product uuid, p_gtin text) returns void
language plpgsql security definer set search_path = '' as $$
declare pr public.products; r text; g text := nullif(btrim(coalesce(p_gtin, '')), '');
begin
  select * into pr from public.products where id = p_product;
  if not found then raise exception 'Product not found'; end if;
  r := public.wms_org_access(pr.org_id);
  if not public.is_valid_gtin(g) then raise exception 'The GTIN is not valid. Check the digits on the product barcode (8, 12, 13 or 14 digits).'; end if;
  if pr.gtin is not null and r = 'customer' then raise exception 'This product already has a GTIN. Ask us to change it.'; end if;
  if exists (select 1 from public.product_barcodes where org_id = pr.org_id and barcode = g and product_id <> p_product) then raise exception 'That barcode is already used by another product'; end if;
  update public.products set gtin = g where id = p_product;
  insert into public.product_barcodes (org_id, barcode, product_id) values (pr.org_id, g, p_product) on conflict do nothing;
  perform public.wms_audit(r, 'product.set_gtin', 'products', p_product::text, pr.org_id, jsonb_build_object('gtin', g));
end $$;
revoke all on function public.set_product_gtin(uuid, text) from public, anon;
grant execute on function public.set_product_gtin(uuid, text) to authenticated;

-- A delivery notice line needs a product that has a GTIN and a reference photo.
create or replace function public.book_inbound(
  p_org uuid, p_carrier text, p_tracking text, p_expected date, p_notes text, p_lines jsonb
) returns uuid language plpgsql security definer set search_path = '' as $$
declare r text := public.wms_org_access(p_org); bid uuid; ln jsonb; q integer; pid uuid; seen uuid[] := '{}'; pr public.products;
begin
  if r = 'customer' and not exists (select 1 from public.organizations where id = p_org and status = 'active') then raise exception 'Your plan is not active yet'; end if;
  if jsonb_typeof(p_lines) is distinct from 'array' or jsonb_array_length(p_lines) = 0 then raise exception 'Add at least one product'; end if;
  if jsonb_array_length(p_lines) > 200 then raise exception 'Too many lines in one delivery (200 maximum)'; end if;
  insert into public.inbound_bookings (org_id, carrier, tracking, expected_date, notes, created_by)
  values (p_org, nullif(left(btrim(coalesce(p_carrier, '')), 80), ''), nullif(left(btrim(coalesce(p_tracking, '')), 120), ''), p_expected, nullif(left(btrim(coalesce(p_notes, '')), 1000), ''), auth.uid())
  returning id into bid;
  for ln in select * from jsonb_array_elements(p_lines) loop
    pid := (ln->>'product_id')::uuid; q := (ln->>'qty')::integer;
    if q is null or q < 1 or q > 1000000 then raise exception 'Quantities must be between 1 and 1,000,000'; end if;
    if pid = any(seen) then raise exception 'Each product can appear once per delivery'; end if;
    select * into pr from public.products where id = pid and org_id = p_org and active;
    if not found then raise exception 'A product on this delivery was not found or is switched off'; end if;
    if pr.gtin is null then raise exception 'Product % needs a GTIN (barcode number) before it can go on a delivery', pr.sku; end if;
    if coalesce(array_length(pr.photo_paths, 1), 0) = 0 then raise exception 'Product % needs a photo of the real product before it can go on a delivery', pr.sku; end if;
    seen := seen || pid;
    insert into public.inbound_lines (booking_id, org_id, product_id, expected_qty) values (bid, p_org, pid, q);
  end loop;
  perform public.wms_audit(r, 'inbound.book', 'inbound_bookings', bid::text, p_org, jsonb_build_object('lines', jsonb_array_length(p_lines)));
  return bid;
end $$;

-- The inventory view also shows the internal code and the GTIN (new columns go at the end).
create or replace view public.v_inventory_by_product with (security_invoker = true) as
select p.id as product_id, p.org_id, p.sku, p.name, p.active,
  coalesce(sum(sl.on_hand), 0)::int as on_hand,
  coalesce(sum(sl.reserved), 0)::int as reserved,
  (coalesce(sum(sl.on_hand), 0) - coalesce(sum(sl.reserved), 0))::int as available,
  coalesce(sum(sl.on_hand) filter (where l.kind = 'receiving'), 0)::int as unplaced,
  coalesce(sum(sl.on_hand) filter (where l.kind = 'quarantine'), 0)::int as quarantined,
  (select coalesce(sum(il.expected_qty), 0) from public.inbound_lines il join public.inbound_bookings b on b.id = il.booking_id
     where il.product_id = p.id and b.status in ('booked','receiving'))::int as incoming,
  p.photo_paths, p.internal_code, p.gtin
from public.products p
left join public.stock_levels sl on sl.product_id = p.id
left join public.locations l on l.id = sl.location_id
group by p.id;
