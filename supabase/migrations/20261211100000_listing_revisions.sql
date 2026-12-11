-- Editing a live listing (a "revision" that needs approval, while the live one stays untouched) and the shop telling 2ACE it removed a product.

alter table public.product_listings drop constraint product_listings_status_check;
alter table public.product_listings add constraint product_listings_status_check
  check (status in ('draft','submitted','approved','rejected','published','withdrawn','superseded','removed'));
alter table public.product_listings add column revision_of uuid references public.product_listings(id) on delete set null, add column removed_reason text, add column removed_at timestamptz;

-- one open listing per product; a removed listing is still "open" until the seller edits and resubmits it
drop index public.product_listings_one_open;
create unique index product_listings_one_open on public.product_listings (product_id) where status in ('draft','submitted','approved','rejected','removed');

-- Seller: save the listing. If the product is live and nothing else is open, this starts a revision (a copy to edit); the live version stays.
create or replace function public.save_listing(p_org uuid, p_product uuid, p_title text, p_bullets text[], p_intro text, p_features text[], p_spec jsonb, p_tags text[], p_category text[], p_brand text, p_price numeric, p_photos text[])
returns uuid language plpgsql security definer set search_path = '' as $$
declare r text := public.wms_org_access(p_org); l public.product_listings; pr public.products; lid uuid; live uuid;
begin
  if r = 'customer' and not exists (select 1 from public.organizations where id = p_org and status = 'active') then raise exception 'Your plan is not active yet'; end if;
  select * into pr from public.products where id = p_product and org_id = p_org and active;
  if not found then raise exception 'The product was not found or is switched off'; end if;
  if coalesce(array_length(p_photos, 1), 0) > 5 then raise exception 'A listing can have 5 photos at most'; end if;
  select id into live from public.product_listings where product_id = p_product and status = 'published';
  select * into l from public.product_listings where product_id = p_product and status in ('draft','submitted','approved','rejected','removed') for update;
  if found then
    update public.product_listings set title = coalesce(btrim(p_title), ''), bullets = coalesce(p_bullets, '{}'), intro = coalesce(btrim(p_intro), ''), features = coalesce(p_features, '{}'),
      spec_rows = coalesce(p_spec, '[]'), tags = coalesce(p_tags, '{}'), category = coalesce(p_category, '{}'), brand = nullif(btrim(coalesce(p_brand, '')), ''), price_pln = p_price,
      photo_paths = coalesce(p_photos, '{}'), status = 'draft', review_note = null, removed_reason = null, updated_at = now() where id = l.id returning id into lid;
  else
    insert into public.product_listings (org_id, product_id, title, bullets, intro, features, spec_rows, tags, category, brand, price_pln, photo_paths, created_by, revision_of)
    values (p_org, p_product, coalesce(btrim(p_title), ''), coalesce(p_bullets, '{}'), coalesce(btrim(p_intro), ''), coalesce(p_features, '{}'), coalesce(p_spec, '[]'), coalesce(p_tags, '{}'),
      coalesce(p_category, '{}'), nullif(btrim(coalesce(p_brand, '')), ''), p_price, coalesce(p_photos, '{}'), auth.uid(), live) returning id into lid;
  end if;
  return lid;
end $$;

-- When the shop confirms a listing is live, an older live version of the same product is replaced.
create or replace function public.bridge_listing_published(p_conn uuid, p_listing uuid, p_external text) returns void
language plpgsql security definer set search_path = '' as $$
declare o uuid := public.bridge_org(p_conn, 'products:read'); l public.product_listings;
begin
  if nullif(btrim(coalesce(p_external, '')), '') is null or length(p_external) > 60 then raise exception 'external_id is required' using hint = 'validation_failed'; end if;
  select * into l from public.product_listings where id = p_listing and org_id = o for update;
  if not found then raise exception 'Listing not found' using hint = 'not_found'; end if;
  if l.status = 'published' then return; end if;                           -- confirming twice is fine
  if l.status <> 'approved' then raise exception 'The listing is not approved' using hint = 'validation_failed'; end if;
  update public.product_listings set status = 'superseded', updated_at = now() where product_id = l.product_id and status = 'published' and id <> p_listing;
  update public.product_listings set status = 'published', published_at = now(), external_product_id = btrim(p_external), updated_at = now() where id = p_listing;
  perform public.audit_write(null, 'bridge', 'listing.published', 'product_listings', p_listing::text, o, null, jsonb_build_object('external', btrim(p_external)), null, null);
end $$;

-- The shop reports what happened to a product in WordPress. A deleted, trashed or unpublished live listing becomes "removed" (the seller is told);
-- a product that comes back becomes live again. Anything else is ignored.
create or replace function public.bridge_listing_shop_event(p_conn uuid, p_listing uuid, p_event text, p_note text default null) returns text
language plpgsql security definer set search_path = '' as $$
declare o uuid := public.bridge_org(p_conn, 'products:read'); l public.product_listings; note text := nullif(left(btrim(coalesce(p_note, '')), 300), '');
begin
  if p_event not in ('deleted','trashed','unpublished','republished') then raise exception 'Unknown event' using hint = 'validation_failed'; end if;
  select * into l from public.product_listings where id = p_listing and org_id = o for update;
  if not found then raise exception 'Listing not found' using hint = 'not_found'; end if;
  if p_event in ('deleted','trashed','unpublished') then
    if l.status <> 'published' then return l.status; end if;
    update public.product_listings set status = 'removed', removed_at = now(), removed_reason = p_event, updated_at = now() where id = p_listing;
    perform public.audit_write(null, 'bridge', 'listing.removed_in_shop', 'product_listings', p_listing::text, o, null, jsonb_build_object('event', p_event, 'note', note), null, null);
    return 'removed';
  end if;
  if l.status = 'removed' and not exists (select 1 from public.product_listings where product_id = l.product_id and id <> l.id and status in ('draft','submitted','approved','rejected','published')) then
    update public.product_listings set status = 'published', removed_at = null, removed_reason = null, updated_at = now() where id = p_listing;
    perform public.audit_write(null, 'bridge', 'listing.back_in_shop', 'product_listings', p_listing::text, o, null, '{}'::jsonb, null, null);
    return 'published';
  end if;
  return l.status;
end $$;
revoke all on function public.bridge_listing_shop_event(uuid, uuid, text, text) from public, anon, authenticated;
grant execute on function public.bridge_listing_shop_event(uuid, uuid, text, text) to service_role;

-- The screens read this view; it must be rebuilt to include the new columns.
drop view public.v_listings;
create view public.v_listings with (security_invoker = true) as
  select l.*, p.sku, p.name as product_name, p.internal_code, p.gtin, public.listing_inventory_ok(l.product_id) as inventory_ok
  from public.product_listings l join public.products p on p.id = l.product_id;
grant select on public.v_listings to authenticated;
