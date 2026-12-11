-- Every AI drafting request of a customer is counted, so a daily limit keeps the Google bill under control. Service role only.
create table public.listing_ai_usage (
  id bigint generated always as identity primary key,
  org_id uuid not null references public.organizations(id) on delete cascade,
  product_id uuid references public.products(id) on delete set null,
  created_at timestamptz not null default now()
);
create index listing_ai_usage_org_day on public.listing_ai_usage (org_id, created_at desc);
alter table public.listing_ai_usage enable row level security;
revoke all on public.listing_ai_usage from anon, authenticated;
