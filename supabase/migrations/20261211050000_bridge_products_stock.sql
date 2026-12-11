-- B2: what the shop may read. Products and stock of the connected customer only, read-only.
-- The organization is always derived from the connection (never passed in); every function is service-role only.

create or replace function public.bridge_org(p_conn uuid, p_scope text) returns uuid
language plpgsql stable security definer set search_path = '' as $$
declare c public.bridge_connections;
begin
  select * into c from public.bridge_connections where id = p_conn and status = 'active';
  if not found then raise exception 'Unknown connection' using hint = 'unauthorized'; end if;
  if not (p_scope = any (c.scopes)) then raise exception 'This key may not do that' using hint = 'scope_denied'; end if;
  if not exists (select 1 from public.organizations where id = c.org_id and status = 'active') then raise exception 'The customer account is not active' using hint = 'org_not_active'; end if;
  return c.org_id;
end $$;

create or replace function public.bridge_product_json(p public.products) returns jsonb
language sql stable set search_path = '' as $$
  select jsonb_build_object(
    'sku', p.sku, 'name', p.name, 'internal_code', p.internal_code, 'gtin', p.gtin,
    'length_cm', p.length_cm, 'width_cm', p.width_cm, 'height_cm', p.height_cm, 'weight_g', p.weight_g,
    'hs_code', p.hs_code, 'origin_country', p.origin_country, 'active', p.active,
    'ready', (p.weight_g is not null and p.length_cm is not null and p.width_cm is not null and p.height_cm is not null),
    'missing', to_jsonb(array_remove(array[case when p.weight_g is null then 'weight_g' end, case when p.length_cm is null then 'length_cm' end,
      case when p.width_cm is null then 'width_cm' end, case when p.height_cm is null then 'height_cm' end], null)))
$$;

-- Products, 200 at most per page; the cursor is the last sku of the previous page.
create or replace function public.bridge_products(p_conn uuid, p_after text default null, p_limit integer default 100, p_sku text default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare o uuid := public.bridge_org(p_conn, 'products:read'); lim integer := least(greatest(coalesce(p_limit, 100), 1), 200); rows jsonb; n integer;
begin
  select coalesce(jsonb_agg(public.bridge_product_json(p) order by p.sku), '[]'::jsonb), count(*) into rows, n from (
    select * from public.products where org_id = o and (p_sku is null or sku = p_sku) and (p_after is null or sku > p_after) order by sku limit lim + 1) p;
  if n > lim then return jsonb_build_object('items', rows - lim, 'next_cursor', rows -> (lim - 1) ->> 'sku'); end if;
  return jsonb_build_object('items', rows, 'next_cursor', null);
end $$;

-- Stock per product. sellable follows the allocator: only active bins and pallets, on_hand minus reserved.
-- seq grows with time (milliseconds); the shop ignores any value older than one it already applied.
create or replace function public.bridge_stock(p_conn uuid, p_after text default null, p_limit integer default 100, p_skus text[] default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare o uuid := public.bridge_org(p_conn, 'stock:read'); lim integer := least(greatest(coalesce(p_limit, 100), 1), 200); rows jsonb; n integer; sq bigint := (extract(epoch from clock_timestamp()) * 1000)::bigint;
begin
  select coalesce(jsonb_agg(jsonb_build_object('sku', s.sku, 'on_hand', s.on_hand, 'reserved', s.reserved, 'sellable', s.sellable, 'incoming', s.incoming,
      'unplaced', s.unplaced, 'quarantined', s.quarantined, 'seq', sq) order by s.sku), '[]'::jsonb), count(*) into rows, n from (
    select p.sku,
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
    from public.products p where p.org_id = o and (p_skus is null or p.sku = any (p_skus)) and (p_after is null or p.sku > p_after) order by p.sku limit lim + 1) s;
  if n > lim then return jsonb_build_object('items', rows - lim, 'next_cursor', rows -> (lim - 1) ->> 'sku'); end if;
  return jsonb_build_object('items', rows, 'next_cursor', null);
end $$;

revoke all on function public.bridge_org(uuid, text), public.bridge_product_json(public.products), public.bridge_products(uuid, text, integer, text), public.bridge_stock(uuid, text, integer, text[]) from public, anon, authenticated;
grant execute on function public.bridge_products(uuid, text, integer, text), public.bridge_stock(uuid, text, integer, text[]) to service_role;
