-- L1: listings. A seller writes the shop listing of a product, 2ACE approves it, and only then can 2acetech.pl publish it.
-- Rules follow the shop's own listing standard (docs/bridge/listings-design.md). Customers change listings only through these functions.

create table public.product_listings (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  product_id uuid not null references public.products(id) on delete cascade,
  status text not null default 'draft' check (status in ('draft','submitted','approved','rejected','published','withdrawn')),
  title text not null default '',
  bullets text[] not null default '{}',
  intro text not null default '',
  features text[] not null default '{}',
  spec_rows jsonb not null default '[]',            -- [["Parametr","Wartość"], ...]
  tags text[] not null default '{}',
  category text[] not null default '{}',            -- up to 3 levels
  brand text,
  price_pln numeric(10,2) check (price_pln > 0),
  photo_paths text[] not null default '{}' check (coalesce(array_length(photo_paths, 1), 0) <= 5),
  review_note text,
  submitted_at timestamptz, decided_at timestamptz, decided_by uuid references auth.users(id), published_at timestamptz,
  created_by uuid references auth.users(id), created_at timestamptz not null default now(), updated_at timestamptz not null default now()
);
create unique index product_listings_one_open on public.product_listings (product_id) where status in ('draft','submitted','approved','rejected');
create unique index product_listings_one_live on public.product_listings (product_id) where status = 'published';
create index product_listings_org_status on public.product_listings (org_id, status);
alter table public.product_listings enable row level security;
create policy listings_read on public.product_listings for select using (public.is_staff() or exists (select 1 from public.members m where m.org_id = product_listings.org_id and m.user_id = auth.uid()));
revoke all on public.product_listings from anon, authenticated;
grant select on public.product_listings to authenticated;

-- Inventory approved: stock is in the warehouse and nothing about the product is still in dispute.
create or replace function public.listing_inventory_ok(p_product uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce((select sum(on_hand) from public.stock_levels where product_id = p_product), 0) > 0
     and not exists (select 1 from public.discrepancies where product_id = p_product and status = 'open')
$$;
revoke all on function public.listing_inventory_ok(uuid) from public, anon, authenticated;
grant execute on function public.listing_inventory_ok(uuid) to authenticated, service_role;

-- What is wrong with this listing, in plain English. Empty = it meets the standard.
create or replace function public.listing_problems(l public.product_listings) returns text[]
language plpgsql immutable set search_path = '' as $$
declare e text[] := '{}'; n integer; w text; blob text; b text;
begin
  n := char_length(btrim(l.title));
  if n < 45 or n > 65 then e := e || format('The title has %s characters (it needs 45 to 65)', n); end if;
  foreach w in array regexp_split_to_array(btrim(l.title), '\s+') loop
    if regexp_replace(w, '[,.]', '', 'g') ~ '^[A-ZĄĆĘŁŃÓŚŹŻ]{5,}$' then e := e || 'The title has a word in capital letters'; exit; end if;
  end loop;
  n := coalesce(array_length(l.bullets, 1), 0);
  if n < 4 or n > 6 then e := e || format('You have %s short points (you need 4 to 6)', n); end if;
  foreach b in array l.bullets loop
    if coalesce(array_length(regexp_split_to_array(btrim(b), '\s+'), 1), 0) > 10 then e := e || ('A short point is over 10 words: ' || left(b, 40)); exit; end if;
  end loop;
  n := (select count(*) from regexp_matches(l.intro, '[.!?](\s|$)', 'g'));
  if n < 2 or n > 3 then e := e || format('The introduction has %s sentences (it needs 2 or 3)', n); end if;
  n := coalesce(array_length(l.features, 1), 0);
  if n < 3 or n > 8 then e := e || 'Features: you need 3 to 8'; end if;
  if jsonb_typeof(l.spec_rows) <> 'array' or jsonb_array_length(l.spec_rows) < 3 then e := e || 'The specification table needs at least 3 rows'; end if;
  n := coalesce(array_length(l.tags, 1), 0);
  if n < 3 or n > 5 or (select count(distinct lower(t)) from unnest(l.tags) t) <> n then e := e || 'Tags: 3 to 5, all different'; end if;
  n := coalesce(array_length(l.category, 1), 0);
  if n < 1 or n > 3 then e := e || 'Choose a category (1 to 3 levels)'; end if;
  if l.price_pln is null then e := e || 'Enter a price'; end if;
  if coalesce(array_length(l.photo_paths, 1), 0) < 1 then e := e || 'Add at least 1 photo (5 at most)'; end if;
  blob := l.title || ' ' || l.intro || ' ' || array_to_string(l.bullets, ' ') || ' ' || array_to_string(l.features, ' ') || ' ' || array_to_string(l.tags, ' ') || ' ' || l.spec_rows::text;
  if blob ~* 'aliexpress|alibaba|china|chin(y|ą|ach|om)\y|gwarancj|certyf|\yCE\y|FCC|RoHS|dostaw|wysył|wysyl|najlepsz|najtańsz|numer\s*1|bezkonkurenc' then
    e := e || ('The text has a word that is not allowed (guarantees, certificates, delivery promises, superlatives): ' || (regexp_match(blob, '(aliexpress|alibaba|china|chin(?:y|ą|ach|om)|gwarancj\w*|certyf\w*|CE|FCC|RoHS|dostaw\w*|wysył\w*|wysyl\w*|najlepsz\w*|najtańsz\w*|numer\s*1|bezkonkurenc\w*)', 'i'))[1]);
  end if;
  return e;
end $$;

-- Seller: save (create or update) the draft of a product's listing. Editing a submitted or approved listing sends it back to draft.
create or replace function public.save_listing(p_org uuid, p_product uuid, p_title text, p_bullets text[], p_intro text, p_features text[], p_spec jsonb, p_tags text[], p_category text[], p_brand text, p_price numeric, p_photos text[])
returns uuid language plpgsql security definer set search_path = '' as $$
declare r text := public.wms_org_access(p_org); l public.product_listings; pr public.products; lid uuid;
begin
  if r = 'customer' and not exists (select 1 from public.organizations where id = p_org and status = 'active') then raise exception 'Your plan is not active yet'; end if;
  select * into pr from public.products where id = p_product and org_id = p_org and active;
  if not found then raise exception 'The product was not found or is switched off'; end if;
  if coalesce(array_length(p_photos, 1), 0) > 5 then raise exception 'A listing can have 5 photos at most'; end if;
  if exists (select 1 from public.product_listings where product_id = p_product and status = 'published') and not exists (select 1 from public.product_listings where product_id = p_product and status in ('draft','submitted','approved','rejected'))
    then raise exception 'This product is already live in the shop. Ask 2ACE to change the live listing'; end if;
  select * into l from public.product_listings where product_id = p_product and status in ('draft','submitted','approved','rejected') for update;
  if found then
    update public.product_listings set title = coalesce(btrim(p_title), ''), bullets = coalesce(p_bullets, '{}'), intro = coalesce(btrim(p_intro), ''), features = coalesce(p_features, '{}'),
      spec_rows = coalesce(p_spec, '[]'), tags = coalesce(p_tags, '{}'), category = coalesce(p_category, '{}'), brand = nullif(btrim(coalesce(p_brand, '')), ''), price_pln = p_price,
      photo_paths = coalesce(p_photos, '{}'), status = 'draft', updated_at = now() where id = l.id returning id into lid;
  else
    insert into public.product_listings (org_id, product_id, title, bullets, intro, features, spec_rows, tags, category, brand, price_pln, photo_paths, created_by)
    values (p_org, p_product, coalesce(btrim(p_title), ''), coalesce(p_bullets, '{}'), coalesce(btrim(p_intro), ''), coalesce(p_features, '{}'), coalesce(p_spec, '[]'), coalesce(p_tags, '{}'),
      coalesce(p_category, '{}'), nullif(btrim(coalesce(p_brand, '')), ''), p_price, coalesce(p_photos, '{}'), auth.uid()) returning id into lid;
  end if;
  return lid;
end $$;

-- Seller: submit for approval. Needs a listing that meets the standard and a product whose inventory is approved.
create or replace function public.submit_listing(p_listing uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare l public.product_listings; r text; pr public.products; e text[];
begin
  select * into l from public.product_listings where id = p_listing for update;
  if not found then raise exception 'Listing not found'; end if;
  r := public.wms_org_access(l.org_id);
  if l.status not in ('draft','rejected') then raise exception 'This listing is already submitted'; end if;
  select * into pr from public.products where id = l.product_id;
  if pr.gtin is null then raise exception 'The product needs a GTIN first'; end if;
  e := public.listing_problems(l);
  if coalesce(array_length(e, 1), 0) > 0 then raise exception 'The listing is not ready: %', array_to_string(e, '; '); end if;
  update public.product_listings set status = 'submitted', submitted_at = now(), review_note = null, updated_at = now() where id = p_listing;
  perform public.wms_audit(r, 'listing.submit', 'product_listings', p_listing::text, l.org_id, jsonb_build_object('sku', pr.sku));
end $$;

create or replace function public.withdraw_listing(p_listing uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare l public.product_listings; r text;
begin
  select * into l from public.product_listings where id = p_listing for update;
  if not found then raise exception 'Listing not found'; end if;
  r := public.wms_org_access(l.org_id);
  if l.status not in ('submitted','approved') then raise exception 'Only a submitted or approved listing can be taken back'; end if;
  update public.product_listings set status = 'draft', updated_at = now() where id = p_listing;
end $$;

-- Staff (admin or support): approve (optionally with a corrected price) or reject with a reason the seller will read.
create or replace function public.review_listing(p_listing uuid, p_approve boolean, p_note text default null, p_price numeric default null) returns void
language plpgsql security definer set search_path = '' as $$
declare r text := public.wms_staff('admin', 'support'); l public.product_listings; note text := nullif(left(btrim(coalesce(p_note, '')), 500), '');
begin
  select * into l from public.product_listings where id = p_listing for update;
  if not found then raise exception 'Listing not found'; end if;
  if l.status <> 'submitted' then raise exception 'Only a submitted listing can be reviewed'; end if;
  if p_approve then
    if p_price is not null and p_price <= 0 then raise exception 'The price must be above zero'; end if;
    update public.product_listings set status = 'approved', price_pln = coalesce(p_price, price_pln), review_note = note, decided_at = now(), decided_by = auth.uid(), updated_at = now() where id = p_listing;
  else
    if note is null then raise exception 'Write the reason, the seller will read it'; end if;
    update public.product_listings set status = 'rejected', review_note = note, decided_at = now(), decided_by = auth.uid(), updated_at = now() where id = p_listing;
  end if;
  perform public.wms_audit(r, case when p_approve then 'listing.approve' else 'listing.reject' end, 'product_listings', p_listing::text, l.org_id, jsonb_build_object('note', note));
end $$;

-- Handy for screens: the listing together with whether it could go live right now.
create or replace view public.v_listings with (security_invoker = true) as
  select l.*, p.sku, p.name as product_name, p.internal_code, p.gtin, public.listing_inventory_ok(l.product_id) as inventory_ok
  from public.product_listings l join public.products p on p.id = l.product_id;
grant select on public.v_listings to authenticated;

revoke all on function public.save_listing(uuid, uuid, text, text[], text, text[], jsonb, text[], text[], text, numeric, text[]), public.submit_listing(uuid), public.withdraw_listing(uuid),
  public.review_listing(uuid, boolean, text, numeric), public.listing_problems(public.product_listings) from public, anon, authenticated;
grant execute on function public.save_listing(uuid, uuid, text, text[], text, text[], jsonb, text[], text[], text, numeric, text[]), public.submit_listing(uuid), public.withdraw_listing(uuid),
  public.review_listing(uuid, boolean, text, numeric) to authenticated;
grant execute on function public.listing_problems(public.product_listings) to service_role;
