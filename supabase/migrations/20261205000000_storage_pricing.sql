create table public.storage_settings (
  id boolean primary key default true check (id),
  rent numeric(10,2) not null default 5000 check (rent >= 0),
  other_fixed numeric(10,2) not null default 1500 check (other_fixed >= 0),
  sellable_share numeric(5,4) not null default 0.45 check (sellable_share between 0.20 and 0.90),
  target_occupancy numeric(5,4) not null default 0.65 check (target_occupancy between 0.30 and 0.95),
  margin numeric(5,4) not null default 0.35 check (margin between 0.10 and 0.70),
  floor_multiplier numeric(5,3) not null default 1.15 check (floor_multiplier >= 1),
  minimum_monthly numeric(10,2) not null default 150 check (minimum_monthly >= 0),
  minimum_volume numeric(6,2) not null default 1 check (minimum_volume >= 0),
  updated_at timestamptz not null default now()
);
insert into public.storage_settings default values;
alter table public.storage_settings enable row level security;
create policy "staff read storage settings" on public.storage_settings for select using (public.has_staff_role('admin','support','warehouse'));

create table public.service_prices (
  key text primary key,
  net numeric(10,2) not null check (net >= 0),
  minutes numeric(6,2),
  updated_at timestamptz not null default now()
);
insert into public.service_prices (key, net) values
  ('pick_xs',4.60),('pick_s',6.30),('pick_m',9.50),('pick_l',14.50),('pick_xl',22.60),
  ('return_xs',7.80),('return_s',9.10),('return_m',11.90),('return_l',16.00),('return_xl',24.10),
  ('receiving_pallet',12.00),('receiving_carton',0.75),('consultation_hour',250.00);
alter table public.service_prices enable row level security;
create policy "staff read service prices" on public.service_prices for select using (public.has_staff_role('admin','support','warehouse'));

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
    'services', coalesce((select jsonb_object_agg(key, jsonb_build_object('net',net,'minutes',minutes)) from public.service_prices), '{}'::jsonb)
  ) from public.storage_settings s where s.id;
$$;
revoke all on function public.storage_tariff() from public; grant execute on function public.storage_tariff() to anon, authenticated;

create or replace function public.set_storage_settings(p_patch jsonb) returns void
language plpgsql security definer set search_path = '' as $$
declare r text := public.wms_staff('admin'); k text;
begin
  if jsonb_typeof(p_patch) is distinct from 'object' then raise exception 'Nothing to change'; end if;
  for k in select jsonb_object_keys(p_patch) loop
    if k not in ('rent','other_fixed','sellable_share','target_occupancy','margin','floor_multiplier','minimum_monthly','minimum_volume') then raise exception 'Unknown setting %', k; end if;
  end loop;
  update public.storage_settings set
    rent=case when p_patch ? 'rent' then (p_patch->>'rent')::numeric else rent end,
    other_fixed=case when p_patch ? 'other_fixed' then (p_patch->>'other_fixed')::numeric else other_fixed end,
    sellable_share=case when p_patch ? 'sellable_share' then (p_patch->>'sellable_share')::numeric else sellable_share end,
    target_occupancy=case when p_patch ? 'target_occupancy' then (p_patch->>'target_occupancy')::numeric else target_occupancy end,
    margin=case when p_patch ? 'margin' then (p_patch->>'margin')::numeric else margin end,
    floor_multiplier=case when p_patch ? 'floor_multiplier' then (p_patch->>'floor_multiplier')::numeric else floor_multiplier end,
    minimum_monthly=case when p_patch ? 'minimum_monthly' then (p_patch->>'minimum_monthly')::numeric else minimum_monthly end,
    minimum_volume=case when p_patch ? 'minimum_volume' then (p_patch->>'minimum_volume')::numeric else minimum_volume end,
    updated_at=now()
  where id;
  perform public.wms_audit(r, 'storage.settings', 'storage_settings', null, null, p_patch);
end $$;
revoke all on function public.set_storage_settings(jsonb) from public, anon; grant execute on function public.set_storage_settings(jsonb) to authenticated;
