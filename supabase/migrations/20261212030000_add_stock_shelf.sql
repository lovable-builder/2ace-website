-- Warehouse rebuild, step 3b: "Add stock" says which shelf the units go on (any customer's goods may be on any shelf).
-- Without a shelf the first shelf is used (SHELF-1 is created if there is none yet).
drop function if exists public.add_stock(uuid, uuid, integer, text, text);
create or replace function public.add_stock(p_org uuid, p_product uuid, p_qty integer, p_note text default null, p_key text default null, p_shelf text default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare r text := public.wms_staff('admin','warehouse'); v_loc uuid; v_code text; v_note text := nullif(left(btrim(coalesce(p_note, '')), 300), ''); sc text := nullif(upper(btrim(coalesce(p_shelf, ''))), ''); sh public.locations;
begin
  if not exists (select 1 from public.organizations where id = p_org) then raise exception 'Customer not found'; end if;
  if not exists (select 1 from public.products where id = p_product and org_id = p_org and active) then raise exception 'That product was not found for this customer, or it is switched off'; end if;
  if p_qty is null or p_qty < 1 or p_qty > 1000000 then raise exception 'Enter a quantity between 1 and 1,000,000'; end if;
  if sc is not null then
    select * into sh from public.locations where code = sc;
    if not found or not sh.active then raise exception 'No shelf has the code %', sc; end if;
    if sh.kind not in ('bin','pallet') then raise exception '% is not a shelf', sh.code; end if;
    v_loc := sh.id;
  else
    v_loc := public.wms_default_bin(p_org);
  end if;
  select code into v_code from public.locations where id = v_loc;
  perform public.wms_post(p_org, p_product, v_loc, p_qty, 'adjust', 'add_stock', p_org::text, '', null, p_key, coalesce(v_note, 'Stock added by hand'));
  perform public.wms_allocate_held(p_org);
  perform public.wms_audit(r, 'stock.add', 'products', p_product::text, p_org, jsonb_build_object('qty', p_qty, 'location', v_code), v_note);
  return jsonb_build_object('location', v_code, 'qty', p_qty);
end $$;
revoke all on function public.add_stock(uuid, uuid, integer, text, text, text) from public, anon;
grant execute on function public.add_stock(uuid, uuid, integer, text, text, text) to authenticated;
