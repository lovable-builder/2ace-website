-- Bridge contract v1.5: the AIN (2ACE Item Number, products.internal_code) travels on the bridge.
-- Out: products, stock and listings carry `ain`. A product or stock lookup accepts an AIN where it accepts a SKU.
-- In: order, return, refund and price lines may carry `ain`. bridge_resolve_lines finds the product by its AIN (never by GTIN),
-- refuses an AIN of another customer or one that disagrees with the SKU sent, and fills in the SKU, so the existing functions
-- (which match by SKU, unique per customer) get exactly the product the AIN names. Lines without an AIN still work (older plugins).

create or replace function public.bridge_product_json(p public.products) returns jsonb
language sql stable set search_path = '' as $$
  select jsonb_build_object(
    'sku', p.sku, 'ain', p.internal_code, 'name', p.name, 'internal_code', p.internal_code, 'gtin', p.gtin,
    'length_cm', p.length_cm, 'width_cm', p.width_cm, 'height_cm', p.height_cm, 'weight_g', p.weight_g,
    'hs_code', p.hs_code, 'origin_country', p.origin_country, 'active', p.active,
    'ready', (p.weight_g is not null and p.length_cm is not null and p.width_cm is not null and p.height_cm is not null),
    'missing', to_jsonb(array_remove(array[case when p.weight_g is null then 'weight_g' end, case when p.length_cm is null then 'length_cm' end,
      case when p.width_cm is null then 'width_cm' end, case when p.height_cm is null then 'height_cm' end], null)))
$$;

create or replace function public.bridge_products(p_conn uuid, p_after text default null, p_limit integer default 100, p_sku text default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare o uuid := public.bridge_org(p_conn, 'products:read'); lim integer := least(greatest(coalesce(p_limit, 100), 1), 200); rows jsonb; n integer;
begin
  select coalesce(jsonb_agg(public.bridge_product_json(p) order by p.sku), '[]'::jsonb), count(*) into rows, n from (
    select * from public.products where org_id = o and (p_sku is null or sku = p_sku or internal_code = upper(p_sku)) and (p_after is null or sku > p_after) order by sku limit lim + 1) p;
  if n > lim then return jsonb_build_object('items', rows - lim, 'next_cursor', rows -> (lim - 1) ->> 'sku'); end if;
  return jsonb_build_object('items', rows, 'next_cursor', null);
end $$;

create or replace function public.bridge_stock(p_conn uuid, p_after text default null, p_limit integer default 100, p_skus text[] default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare o uuid := public.bridge_org(p_conn, 'stock:read'); lim integer := least(greatest(coalesce(p_limit, 100), 1), 200); rows jsonb; n integer; sq bigint := (extract(epoch from clock_timestamp()) * 1000)::bigint;
begin
  select coalesce(jsonb_agg(jsonb_build_object('sku', s.sku, 'ain', s.ain, 'on_hand', s.on_hand, 'reserved', s.reserved, 'sellable', s.sellable, 'incoming', s.incoming,
      'unplaced', s.unplaced, 'quarantined', s.quarantined, 'seq', sq) order by s.sku), '[]'::jsonb), count(*) into rows, n from (
    select p.sku, p.internal_code as ain,
      coalesce((select sum(sl.on_hand) from public.stock_levels sl where sl.org_id = o and sl.product_id = p.id), 0)::int as on_hand,
      coalesce((select sum(sl.reserved) from public.stock_levels sl where sl.org_id = o and sl.product_id = p.id), 0)::int as reserved,
      coalesce((select sum(sl.on_hand - sl.reserved) from public.stock_levels sl join public.locations l on l.id = sl.location_id
                 where sl.org_id = o and sl.product_id = p.id and l.kind in ('bin','pallet') and l.active), 0)::int as sellable,
      coalesce((select sum(sl.on_hand) from public.stock_levels sl join public.locations l on l.id = sl.location_id
                 where sl.org_id = o and sl.product_id = p.id and l.kind = 'receiving'), 0)::int as unplaced,
      coalesce((select sum(sl.on_hand) from public.stock_levels sl join public.locations l on l.id = sl.location_id
                 where sl.org_id = o and sl.product_id = p.id and l.kind = 'quarantine'), 0)::int as quarantined,
      greatest(coalesce((select sum(il.expected_qty) from public.inbound_lines il join public.inbound_bookings b on b.id = il.booking_id
                 where il.org_id = o and il.product_id = p.id and b.status in ('booked','receiving')), 0)
             - coalesce((select sum(rl.qty) from public.receipt_lines rl join public.inbound_bookings b on b.id = rl.booking_id
                 where rl.org_id = o and rl.product_id = p.id and b.status in ('booked','receiving')), 0), 0)::int as incoming
    from public.products p where p.org_id = o and (p_skus is null or p.sku = any (p_skus) or p.internal_code = any (p_skus)) and (p_after is null or p.sku > p_after) order by p.sku limit lim + 1) s;
  if n > lim then return jsonb_build_object('items', rows - lim, 'next_cursor', rows -> (lim - 1) ->> 'sku'); end if;
  return jsonb_build_object('items', rows, 'next_cursor', null);
end $$;

create or replace function public.bridge_listings(p_conn uuid, p_limit integer default 20) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare o uuid := public.bridge_org(p_conn, 'products:read'); lim integer := least(greatest(coalesce(p_limit, 20), 1), 50);
begin
  return jsonb_build_object('items', coalesce((select jsonb_agg(x order by x ->> 'decided_at') from (
    select jsonb_build_object('id', l.id, 'sku', p.sku, 'ain', p.internal_code, 'gtin', p.gtin, 'internal_code', p.internal_code, 'title', l.title, 'bullets', to_jsonb(l.bullets), 'intro', l.intro, 'features', to_jsonb(l.features),
      'spec_rows', l.spec_rows, 'tags', to_jsonb(l.tags), 'category', to_jsonb(l.category), 'brand', l.brand, 'price_pln', l.price_pln, 'photo_paths', to_jsonb(l.photo_paths),
      'weight_g', p.weight_g, 'length_cm', p.length_cm, 'width_cm', p.width_cm, 'height_cm', p.height_cm, 'decided_at', l.decided_at) as x
    from public.product_listings l join public.products p on p.id = l.product_id
    where l.org_id = o and l.status = 'approved' and p.active and public.listing_inventory_ok(l.product_id) order by l.decided_at limit lim) q), '[]'::jsonb));
end $$;

-- Lines from the shop: an `ain` names the product; the SKU is filled in from it. Errors carry the contract code in the hint.
create or replace function public.bridge_resolve_lines(p_conn uuid, p_scope text, p_lines jsonb) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare o uuid := public.bridge_org(p_conn, p_scope); ln jsonb; outl jsonb := '[]'::jsonb; a text; s text; p public.products;
begin
  if p_lines is null or jsonb_typeof(p_lines) <> 'array' then return p_lines; end if;
  for ln in select value from jsonb_array_elements(p_lines) loop
    if jsonb_typeof(ln) = 'object' and ln ? 'ain' and jsonb_typeof(ln->'ain') <> 'null' then
      if jsonb_typeof(ln->'ain') <> 'string' then raise exception 'ain must be text' using hint = 'validation_failed'; end if;
      a := upper(btrim(ln->>'ain'));
      if not public.is_ain(a) then raise exception 'Not an AIN: %', left(ln->>'ain', 40) using hint = 'validation_failed'; end if;
      select * into p from public.products where org_id = o and internal_code = a;
      if not found then raise exception 'Unknown AIN %', a using hint = 'ain_unknown'; end if;
      s := btrim(coalesce(ln->>'sku', ''));
      if s <> '' and s <> p.sku then raise exception 'AIN % belongs to SKU %, not %', a, p.sku, s using hint = 'ain_mismatch'; end if;
      ln := ln || jsonb_build_object('ain', a, 'sku', p.sku);
    end if;
    outl := outl || jsonb_build_array(ln);
  end loop;
  return outl;
end $$;

revoke all on function public.bridge_resolve_lines(uuid, text, jsonb) from public, anon, authenticated;
grant execute on function public.bridge_resolve_lines(uuid, text, jsonb) to service_role;
revoke all on function public.bridge_product_json(public.products), public.bridge_products(uuid, text, integer, text), public.bridge_stock(uuid, text, integer, text[]), public.bridge_listings(uuid, integer) from public, anon, authenticated;
grant execute on function public.bridge_products(uuid, text, integer, text), public.bridge_stock(uuid, text, integer, text[]), public.bridge_listings(uuid, integer) to service_role;
