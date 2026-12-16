-- The live database refuses an UPDATE or DELETE that has no WHERE clause ("UPDATE requires a WHERE clause"). Two price
-- functions had one: saving the service price list (via wms_sync_class_prices) and saving the handling fee tariff both failed.
-- Same functions, each statement now says which rows it means.
create or replace function public.wms_sync_class_prices() returns void
language sql security definer set search_path = '' as $$
  update public.handling_tiers t set handling_net = sp.net from public.service_prices sp where sp.key = 'pick_' || lower(t.size_class);
  update public.handling_tiers set return_net = coalesce((select net from public.service_prices where key = 'return_basic'), return_net) where true;
  update public.billing_rates set value = coalesce((select net from public.service_prices where key = 'pick_extra_item'), value) where key = 'handling_extra_parcel';
$$;
revoke all on function public.wms_sync_class_prices() from public, anon, authenticated;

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
  perform public.wms_audit(r, 'billing.tariff', 'handling_tiers', null, null, jsonb_build_object('tiers', p_tiers, 'rates', p_rates));
end $$;
revoke all on function public.set_handling_tiers(jsonb, jsonb) from public, anon; grant execute on function public.set_handling_tiers(jsonb, jsonb) to authenticated;
