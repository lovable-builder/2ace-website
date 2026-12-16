-- Test-only helpers: they stand in for the AIN labels a warehouse worker scans off the pieces.
-- Loaded by the SQL suites after the migrations; never part of the real database.
create or replace function public.t_ain(p uuid) returns text language sql stable security definer set search_path = '' as $$ select internal_code from public.products where id = p $$;
create or replace function public.t_ains(p uuid, n integer) returns text[] language sql stable security definer set search_path = '' as $$
  select coalesce(array_fill((select internal_code from public.products where id = p), array[greatest(coalesce(n, 0), 0)]), '{}') $$;
create or replace function public.t_box_ains(c text, n integer) returns text[] language sql stable security definer set search_path = '' as $$
  select public.t_ains((select product_id from public.inbound_boxes where code = upper(btrim(c))), n) $$;
create or replace function public.t_pick_bin(a uuid) returns text language sql stable security definer set search_path = '' as $$
  select l.code from public.allocations x join public.locations l on l.id = x.location_id where x.id = a $$;
create or replace function public.t_pick_ains(a uuid) returns text[] language sql stable security definer set search_path = '' as $$
  select public.t_ains(x.product_id, x.qty) from public.allocations x where x.id = a $$;
create or replace function public.t_pack_ains(o uuid) returns text[] language sql stable security definer set search_path = '' as $$
  select coalesce(array_agg(p.internal_code), '{}') from public.allocations x join public.products p on p.id = x.product_id cross join generate_series(1, x.qty)
  where x.order_id = o and x.status = 'picked' $$;
create or replace function public.t_line_ains(l uuid, n integer) returns text[] language sql stable security definer set search_path = '' as $$
  select public.t_ains((select product_id from public.return_lines where id = l), n) $$;
