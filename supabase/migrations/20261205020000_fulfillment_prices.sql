-- Fulfillment add-on prices, rebuilt from a market comparison (Polish and international 3PL rate cards).
-- First item by parcel size + a small fee per extra item; big boxed goods can ship as-is without packing; returns have a
-- basic and an inspection rate. Parcels above L are quoted. The public tariff no longer carries labour minutes, and the
-- retired size-based rows stay in the table but are hidden from it.
update public.service_prices set net = v.net, updated_at = now() from (values
  ('pick_xs',4.20),('pick_s',5.50),('pick_m',7.50),('pick_l',10.50)) as v(key, net) where public.service_prices.key = v.key;
insert into public.service_prices (key, net) values
  ('pick_extra_item',0.60),('pick_asis',2.60),('asis_heavy_surcharge',2.00),('pallet_dispatch',25.00),
  ('packaging_materials',0.60),('return_basic',4.50),('return_inspect',8.00)
on conflict (key) do update set net = excluded.net, updated_at = now();

create or replace function public.storage_tariff() returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'minimumMonthly', s.minimum_monthly,
    'minimumVolume', s.minimum_volume,
    'rangePercent', 8,
    'tiers', jsonb_build_array(
      jsonb_build_object('from',1,'to',10,'discount',0),
      jsonb_build_object('from',10,'to',30,'discount',0.08),
      jsonb_build_object('from',30,'to',null,'discount',0.15)),
    'services', coalesce((select jsonb_object_agg(key, jsonb_build_object('net',net)) from public.service_prices
      where key not in ('pick_xl','return_xs','return_s','return_m','return_l','return_xl')), '{}'::jsonb)
  ) from public.storage_settings s where s.id;
$$;
revoke all on function public.storage_tariff() from public; grant execute on function public.storage_tariff() to anon, authenticated;
