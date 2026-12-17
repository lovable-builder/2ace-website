-- Fix: "violates check constraint service_sale_below_regular" when saving a sale. The triggers that copied the handling
-- tariff into the price list also fired while a price-list save was itself updating the tariff, halfway through, and put an
-- old price back over the new sale price. Now the copy runs only when an admin saves the handling tariff, at the end of that
-- save. A tariff price for an add-on on sale becomes its sale price while it stays below the normal price; at or above the
-- normal price it ends that sale.
drop trigger if exists handling_tiers_to_price_list on public.handling_tiers;
drop trigger if exists billing_rates_to_price_list on public.billing_rates;
drop function if exists public.wms_after_tariff_save();

create or replace function public.wms_tariff_to_price_list() returns void
language sql security definer set search_path = '' as $$
  with src as (
    select 'pick_' || lower(size_class) as key, handling_net as v from public.handling_tiers
    union all select 'pick_extra_item', value from public.billing_rates where key = 'handling_extra_parcel')
  update public.service_prices sp set
      net = src.v,
      regular_net = case when sp.regular_net is not null and src.v < sp.regular_net then sp.regular_net end,
      sale_until = case when sp.regular_net is not null and src.v < sp.regular_net then sp.sale_until end,
      updated_at = now()
    from src where sp.key = src.key and sp.net is distinct from src.v;
$$;
revoke all on function public.wms_tariff_to_price_list() from public, anon, authenticated;

create or replace function public.set_handling_tiers(p_tiers jsonb, p_rates jsonb default null) returns void
language plpgsql security definer set search_path = '' as $$
declare r text := public.wms_staff('admin'); t jsonb; i integer := 0; pw integer := 0; ps numeric := 0; w integer; sd numeric; k text;
begin
  if jsonb_typeof(p_tiers) is distinct from 'array' or jsonb_array_length(p_tiers) not between 1 and 12 then raise exception 'Enter 1 to 12 size classes'; end if;
  for t in select * from jsonb_array_elements(p_tiers) loop
    i := i + 1; w := (t->>'max_weight_g')::integer; sd := (t->>'max_side_cm')::numeric;
    if coalesce(btrim(t->>'size_class'), '') = '' or length(t->>'size_class') > 12 then raise exception 'Class %: give it a short name', i; end if;
    if w is null or sd is null or w <= pw or sd < ps then raise exception 'Class %: each class must allow more weight than the one before, and not a shorter side', i; end if;
    if (t->>'handling_net')::numeric is null or (t->>'handling_net')::numeric < 0 or (t->>'return_net')::numeric is null or (t->>'return_net')::numeric < 0 then raise exception 'Class %: enter the two prices', i; end if;
    pw := w; ps := sd;
  end loop;
  if p_rates is not null then
    for k in select jsonb_object_keys(p_rates) loop if k not in ('handling_extra_parcel', 'return_extra_parcel') then raise exception 'Unknown rate %', k; end if; end loop;
  end if;
  delete from public.handling_tiers where true;
  i := 0;
  for t in select * from jsonb_array_elements(p_tiers) loop
    i := i + 1;
    insert into public.handling_tiers (size_class, sort, max_weight_g, max_side_cm, handling_net, return_net) values (btrim(t->>'size_class'), i, (t->>'max_weight_g')::integer, (t->>'max_side_cm')::numeric, round((t->>'handling_net')::numeric, 2), round((t->>'return_net')::numeric, 2));
  end loop;
  if p_rates is not null then
    for k in select jsonb_object_keys(p_rates) loop update public.billing_rates set value = round((p_rates->>k)::numeric, 2) where key = k; end loop;
  end if;
  perform public.wms_tariff_to_price_list();
  perform public.wms_audit(r, 'billing.tariff', 'handling_tiers', null, null, jsonb_build_object('tiers', p_tiers, 'rates', p_rates));
end $$;
revoke all on function public.set_handling_tiers(jsonb, jsonb) from public, anon; grant execute on function public.set_handling_tiers(jsonb, jsonb) to authenticated;
