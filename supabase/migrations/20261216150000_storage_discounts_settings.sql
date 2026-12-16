-- The storage calculator's volume discounts and estimate range become admin settings (they were fixed in code: 8% from 10 m³,
-- 15% from 30 m³, range ±8%). The defaults keep today's prices exactly.
alter table public.storage_settings
  add column tier1_from_m3 numeric(8,2) not null default 10 check (tier1_from_m3 > 0),
  add column tier1_discount numeric(5,4) not null default 0.08 check (tier1_discount between 0 and 0.5),
  add column tier2_from_m3 numeric(8,2) not null default 30 check (tier2_from_m3 > 0),
  add column tier2_discount numeric(5,4) not null default 0.15 check (tier2_discount between 0 and 0.5),
  add column range_percent numeric(5,4) not null default 0.08 check (range_percent between 0 and 0.3),
  add constraint storage_tiers_grow check (tier2_from_m3 > tier1_from_m3 and tier2_discount >= tier1_discount);

create or replace function public.set_storage_settings(p_patch jsonb) returns void
language plpgsql security definer set search_path = '' as $$
declare r text := public.wms_staff('admin'); k text;
  num text[] := array['rent','other_fixed','sellable_share','target_occupancy','margin','floor_multiplier','minimum_monthly','minimum_volume','occupied_m3',
                      'tier1_from_m3','tier1_discount','tier2_from_m3','tier2_discount','range_percent'];
begin
  if jsonb_typeof(p_patch) is distinct from 'object' then raise exception 'Nothing to change'; end if;
  for k in select jsonb_object_keys(p_patch) loop
    if not (k = any (num)) then raise exception 'Unknown setting %', k; end if;
    if jsonb_typeof(p_patch->k) <> 'number' then raise exception 'Setting % must be a number', k; end if;
  end loop;
  update public.storage_settings set
    rent=coalesce((p_patch->>'rent')::numeric, rent),
    other_fixed=coalesce((p_patch->>'other_fixed')::numeric, other_fixed),
    sellable_share=coalesce((p_patch->>'sellable_share')::numeric, sellable_share),
    target_occupancy=coalesce((p_patch->>'target_occupancy')::numeric, target_occupancy),
    margin=coalesce((p_patch->>'margin')::numeric, margin),
    floor_multiplier=coalesce((p_patch->>'floor_multiplier')::numeric, floor_multiplier),
    minimum_monthly=coalesce((p_patch->>'minimum_monthly')::numeric, minimum_monthly),
    minimum_volume=coalesce((p_patch->>'minimum_volume')::numeric, minimum_volume),
    occupied_m3=coalesce((p_patch->>'occupied_m3')::numeric, occupied_m3),
    tier1_from_m3=coalesce((p_patch->>'tier1_from_m3')::numeric, tier1_from_m3),
    tier1_discount=coalesce((p_patch->>'tier1_discount')::numeric, tier1_discount),
    tier2_from_m3=coalesce((p_patch->>'tier2_from_m3')::numeric, tier2_from_m3),
    tier2_discount=coalesce((p_patch->>'tier2_discount')::numeric, tier2_discount),
    range_percent=coalesce((p_patch->>'range_percent')::numeric, range_percent),
    updated_at=now()
  where id;
  perform public.wms_audit(r, 'storage.settings', 'storage_settings', null, null, p_patch);
end $$;
revoke all on function public.set_storage_settings(jsonb) from public, anon; grant execute on function public.set_storage_settings(jsonb) to authenticated;

-- The public tariff (the calculator) shows the discounts and range from the settings.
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
    'services', coalesce((select jsonb_object_agg(key, jsonb_build_object('net',net)) from public.service_prices
      where key not in ('pick_xl','return_xs','return_s','return_m','return_l','return_xl')), '{}'::jsonb)
  ) from public.storage_settings s where s.id;
$$;
revoke all on function public.storage_tariff() from public; grant execute on function public.storage_tariff() to anon, authenticated;

-- A free-storage promotion the admin switches on and off. While it is on (and before its end, if one is set) the public
-- calculator shows a "free, limited time" sticker with a countdown. It changes what the calculator shows only; what a customer
-- pays is set on their storage reservation.
alter table public.storage_settings
  add column promo_free boolean not null default false,
  add column promo_until timestamptz;

create or replace function public.set_storage_promo(p_on boolean, p_until timestamptz default null) returns void
language plpgsql security definer set search_path = '' as $$
declare r text := public.wms_staff('admin');
begin
  if p_on is null then raise exception 'Choose on or off'; end if;
  if p_on and p_until is not null and p_until <= now() then raise exception 'The end of the promotion must be in the future'; end if;
  update public.storage_settings set promo_free = p_on, promo_until = case when p_on then p_until else null end, updated_at = now() where id;
  perform public.wms_audit(r, 'storage.promo', 'storage_settings', null, null, jsonb_build_object('on', p_on, 'until', p_until));
end $$;
revoke all on function public.set_storage_promo(boolean, timestamptz) from public, anon; grant execute on function public.set_storage_promo(boolean, timestamptz) to authenticated;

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
                  then jsonb_build_object('free', true, 'until', s.promo_until) else null end,
    'services', coalesce((select jsonb_object_agg(key, jsonb_build_object('net',net)) from public.service_prices
      where key not in ('pick_xl','return_xs','return_s','return_m','return_l','return_xl')), '{}'::jsonb)
  ) from public.storage_settings s where s.id;
$$;
revoke all on function public.storage_tariff() from public; grant execute on function public.storage_tariff() to anon, authenticated;
