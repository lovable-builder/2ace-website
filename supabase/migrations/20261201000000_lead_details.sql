-- The pricing request form asks about the company, the goods and the volume. Keep those answers with the lead as structured data.
alter table public.leads
  add column details jsonb not null default '{}'::jsonb;
