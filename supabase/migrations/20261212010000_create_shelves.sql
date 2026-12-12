-- Warehouse rebuild, step 2: add many shelves in one go. "A-01-" from 1 to 20 gives A-01-01 ... A-01-20.
-- All or nothing: if one code already exists, nothing is created and the message names it.
create or replace function public.create_shelves(p_prefix text, p_from integer, p_to integer, p_kind text default 'bin') returns text[]
language plpgsql security definer set search_path = '' as $$
declare r text := public.wms_staff('admin','warehouse'); pre text := upper(btrim(coalesce(p_prefix, ''))); codes text[] := '{}'; c text; i integer;
begin
  if p_kind not in ('bin','pallet') then raise exception 'Choose shelf or pallet place'; end if;
  if p_from is null or p_to is null or p_from < 0 or p_to < p_from then raise exception 'Choose a range, for example from 1 to 20'; end if;
  if p_to - p_from > 199 then raise exception 'Create at most 200 shelves at a time'; end if;
  for i in p_from..p_to loop
    c := pre || lpad(i::text, 2, '0');
    if c !~ '^[A-Z0-9][A-Z0-9._-]{0,29}$' then raise exception 'Use letters, numbers, dot, dash or underscore (up to 30 characters). % is not valid', c; end if;
    if exists (select 1 from public.locations where locations.code = c) then raise exception 'A location with code % already exists', c; end if;
    codes := codes || c;
  end loop;
  insert into public.locations (code, kind) select x, p_kind from unnest(codes) x;
  perform public.wms_audit(r, 'location.create_many', 'locations', null, null, jsonb_build_object('first', codes[1], 'last', codes[array_length(codes, 1)], 'count', array_length(codes, 1), 'kind', p_kind));
  return codes;
end $$;
revoke all on function public.create_shelves(text, integer, integer, text) from public, anon;
grant execute on function public.create_shelves(text, integer, integer, text) to authenticated;
