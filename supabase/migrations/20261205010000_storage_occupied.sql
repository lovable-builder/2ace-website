-- Server-held billed volume of existing customers, used by the capacity guard (was client-supplied).
alter table public.storage_settings add column if not exists occupied_m3 numeric(8,2) not null default 0 check (occupied_m3 >= 0);

create or replace function public.set_storage_settings(p_patch jsonb) returns void
language plpgsql security definer set search_path = '' as $$
declare r text := public.wms_staff('admin'); k text;
begin
  if jsonb_typeof(p_patch) is distinct from 'object' then raise exception 'Nothing to change'; end if;
  for k in select jsonb_object_keys(p_patch) loop
    if k not in ('rent','other_fixed','sellable_share','target_occupancy','margin','floor_multiplier','minimum_monthly','minimum_volume','occupied_m3') then raise exception 'Unknown setting %', k; end if;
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
    occupied_m3=case when p_patch ? 'occupied_m3' then (p_patch->>'occupied_m3')::numeric else occupied_m3 end,
    updated_at=now()
  where id;
  perform public.wms_audit(r, 'storage.settings', 'storage_settings', null, null, p_patch);
end $$;
revoke all on function public.set_storage_settings(jsonb) from public, anon; grant execute on function public.set_storage_settings(jsonb) to authenticated;
