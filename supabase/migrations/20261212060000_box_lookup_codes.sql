-- Receiving piece by piece: scanning a box label also returns the product's 2ACE code (on every piece) and its GTIN and
-- other barcodes, so the scan app can check one piece's GTIN and then count the pieces by their 2ACE labels.
create or replace function public.wms_lookup(p_code text, p_org uuid default null) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare c text := btrim(coalesce(p_code, '')); l public.locations; bx public.inbound_boxes; pr record; asg uuid;
begin
  perform public.wms_staff('admin','warehouse','support');
  select * into l from public.locations where code = upper(c);
  if found then
    select org_id into asg from public.location_assignments where location_id = l.id and released_at is null;
    return jsonb_build_object('type', 'location', 'id', l.id, 'code', l.code, 'kind', l.kind, 'org_id', asg);
  end if;
  select * into bx from public.inbound_boxes where code = upper(c);
  if found then
    select p.sku, p.name, p.internal_code, p.gtin into pr from public.products p where p.id = bx.product_id;
    return jsonb_build_object('type', 'box', 'id', bx.id, 'code', bx.code, 'org_id', bx.org_id, 'product_id', bx.product_id, 'booking_id', bx.booking_id,
      'sku', pr.sku, 'name', pr.name, 'units', bx.units, 'received', bx.received_at is not null, 'received_units', bx.received_units,
      'internal_code', pr.internal_code, 'gtin', pr.gtin,
      'barcodes', coalesce((select jsonb_agg(b.barcode) from public.product_barcodes b where b.product_id = bx.product_id), '[]'::jsonb));
  end if;
  select p.id, p.org_id, p.sku, p.name into pr from public.products p where p.internal_code = upper(c);   -- the 2ACE unit code is unique across all customers
  if found then
    return jsonb_build_object('type', 'product', 'via', 'unit', 'id', pr.id, 'org_id', pr.org_id, 'sku', pr.sku, 'name', pr.name, 'ambiguous', false);
  end if;
  for pr in
    select p.id, p.org_id, p.sku, p.name from public.products p
    where (p_org is null or p.org_id = p_org) and (p.sku = c or exists (select 1 from public.product_barcodes b where b.product_id = p.id and b.barcode = c))
    limit 5
  loop
    return jsonb_build_object('type', 'product', 'id', pr.id, 'org_id', pr.org_id, 'sku', pr.sku, 'name', pr.name,
      'ambiguous', (select count(*) > 1 from public.products p2 where (p_org is null or p2.org_id = p_org) and (p2.sku = c or exists (select 1 from public.product_barcodes b2 where b2.product_id = p2.id and b2.barcode = c))));
  end loop;
  return jsonb_build_object('type', 'none');
end $$;
