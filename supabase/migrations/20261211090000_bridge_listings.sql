-- L5: the shop asks which listings it may publish (approved by 2ACE and the product's inventory is approved) and confirms when one is live.
alter table public.product_listings add column external_product_id text;

create or replace function public.bridge_listings(p_conn uuid, p_limit integer default 20) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare o uuid := public.bridge_org(p_conn, 'products:read'); lim integer := least(greatest(coalesce(p_limit, 20), 1), 50);
begin
  return jsonb_build_object('items', coalesce((select jsonb_agg(x order by x ->> 'decided_at') from (
    select jsonb_build_object('id', l.id, 'sku', p.sku, 'gtin', p.gtin, 'internal_code', p.internal_code, 'title', l.title, 'bullets', to_jsonb(l.bullets), 'intro', l.intro, 'features', to_jsonb(l.features),
      'spec_rows', l.spec_rows, 'tags', to_jsonb(l.tags), 'category', to_jsonb(l.category), 'brand', l.brand, 'price_pln', l.price_pln, 'photo_paths', to_jsonb(l.photo_paths),
      'weight_g', p.weight_g, 'length_cm', p.length_cm, 'width_cm', p.width_cm, 'height_cm', p.height_cm, 'decided_at', l.decided_at) as x
    from public.product_listings l join public.products p on p.id = l.product_id
    where l.org_id = o and l.status = 'approved' and p.active and public.listing_inventory_ok(l.product_id) order by l.decided_at limit lim) q), '[]'::jsonb));
end $$;

create or replace function public.bridge_listing_published(p_conn uuid, p_listing uuid, p_external text) returns void
language plpgsql security definer set search_path = '' as $$
declare o uuid := public.bridge_org(p_conn, 'products:read'); l public.product_listings;
begin
  if nullif(btrim(coalesce(p_external, '')), '') is null or length(p_external) > 60 then raise exception 'external_id is required' using hint = 'validation_failed'; end if;
  select * into l from public.product_listings where id = p_listing and org_id = o for update;
  if not found then raise exception 'Listing not found' using hint = 'not_found'; end if;
  if l.status = 'published' then return; end if;                           -- confirming twice is fine
  if l.status <> 'approved' then raise exception 'The listing is not approved' using hint = 'validation_failed'; end if;
  update public.product_listings set status = 'published', published_at = now(), external_product_id = btrim(p_external), updated_at = now() where id = p_listing;
  perform public.audit_write(null, 'bridge', 'listing.published', 'product_listings', p_listing::text, o, null, jsonb_build_object('external', btrim(p_external)), null, null);
end $$;

revoke all on function public.bridge_listings(uuid, integer), public.bridge_listing_published(uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.bridge_listings(uuid, integer), public.bridge_listing_published(uuid, uuid, text) to service_role;
