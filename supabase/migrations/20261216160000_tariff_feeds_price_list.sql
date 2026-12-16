-- The handling fee tariff (Admin → Shipping) and the service price list held the same pick-and-pack prices twice. A change
-- in the tariff never reached the price list, so the storage calculator kept the old price, and the next price-list save
-- overwrote the tariff again. Now a tariff save writes its prices into the price list too: one price, wherever it is edited.
create or replace function public.wms_tariff_to_price_list() returns void
language sql security definer set search_path = '' as $$
  update public.service_prices sp set net = t.handling_net, updated_at = now()
    from public.handling_tiers t where sp.key = 'pick_' || lower(t.size_class) and sp.net is distinct from t.handling_net;
  update public.service_prices sp set net = b.value, updated_at = now()
    from public.billing_rates b where b.key = 'handling_extra_parcel' and sp.key = 'pick_extra_item' and sp.net is distinct from b.value;
$$;
revoke all on function public.wms_tariff_to_price_list() from public, anon, authenticated;

create or replace function public.wms_after_tariff_save() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  perform public.wms_tariff_to_price_list();
  return null;
end $$;
revoke all on function public.wms_after_tariff_save() from public, anon, authenticated;

-- Statement-level: runs once after set_handling_tiers rewrites the classes or the extra-parcel rate. The price-list sync
-- (wms_sync_class_prices) writes the same values back, so the two never fight.
create trigger handling_tiers_to_price_list after insert or update on public.handling_tiers
  for each statement execute function public.wms_after_tariff_save();
create trigger billing_rates_to_price_list after update on public.billing_rates
  for each statement execute function public.wms_after_tariff_save();
