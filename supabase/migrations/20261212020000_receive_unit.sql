-- Warehouse rebuild, step 3: a returned or damaged item is booked in by scanning its 2ACE unit label (the product's internal code).
-- One scan = one unit counted into the Returns area (or Quarantine when damaged), on the right customer's account. Nothing to type.
create or replace function public.receive_unit(p_code text, p_area text default 'returns', p_qty integer default 1, p_note text default null, p_key text default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare r text := public.wms_staff('admin','warehouse'); pr record; loc uuid; lc text; mid bigint; here integer;
begin
  if p_area not in ('returns','damaged') then raise exception 'Choose returned or damaged'; end if;
  if p_qty is null or p_qty < 1 or p_qty > 1000 then raise exception 'Enter a quantity between 1 and 1000'; end if;
  select p.id, p.org_id, p.sku, p.name into pr from public.products p where p.internal_code = upper(btrim(coalesce(p_code, '')));
  if not found then raise exception 'Unknown 2ACE code. Scan the 2ACE label stuck on the item'; end if;
  loc := case when p_area = 'returns' then public.wms_ensure_location('returns', 'RETURNS') else public.wms_ensure_location('quarantine', 'QUARANTINE') end;
  select code into lc from public.locations where id = loc;
  mid := public.wms_post(pr.org_id, pr.id, loc, p_qty, 'receive', 'return_unit', pr.id::text, '', null, p_key, nullif(left(btrim(coalesce(p_note, '')), 300), ''));
  perform public.wms_audit(r, 'return.unit', 'products', pr.id::text, pr.org_id, jsonb_build_object('qty', p_qty, 'area', p_area, 'location', lc));
  select coalesce(sum(on_hand), 0)::int into here from public.stock_levels where org_id = pr.org_id and product_id = pr.id and location_id = loc;
  return jsonb_build_object('product_id', pr.id, 'org_id', pr.org_id, 'sku', pr.sku, 'name', pr.name, 'location', lc, 'area', p_area, 'qty', p_qty, 'here', here);
end $$;
revoke all on function public.receive_unit(text, text, integer, text, text) from public, anon;
grant execute on function public.receive_unit(text, text, integer, text, text) to authenticated;
