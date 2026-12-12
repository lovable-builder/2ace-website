-- Remove the old self-service plan model. Customers are added by an admin and billed per use
-- (storage reservation + charges, see storage_billing). Kept: organizations, members, profiles, requests.
-- Gone: plans, subscriptions, agreements, domain_orders and the four empty stripe_* mirror tables.
-- A copy of the dropped rows was saved outside the database before this ran.

-- Every customer is pay as you go now (the override stays for a test switch only).
create or replace function public.org_fulfil_mode(p_org uuid) returns text
language sql stable security definer set search_path = '' as $$
  select coalesce((select fulfil_mode_override from public.org_shipping_settings where org_id = p_org), 'payg');
$$;

-- Adding a customer only makes the company active. The note argument is kept so older callers still work; it is ignored.
create or replace function public.admin_activate_customer(p_org uuid, p_note text default null) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not exists (select 1 from public.organizations where id = p_org) then raise exception 'Customer not found'; end if;
  update public.organizations set status = 'active' where id = p_org;
end $$;
revoke all on function public.admin_activate_customer(uuid, text) from public, anon, authenticated;

drop function if exists public.admin_set_service_note(uuid, text);

drop function if exists public.admin_customers();
create function public.admin_customers()
returns table (org_id uuid, name text, country text, status text, created_at timestamptz, owner_name text, owner_email text, open_requests bigint)
language sql stable security definer set search_path = '' as $$
  select o.id, o.name, o.country, o.status, o.created_at, p.full_name, p.email,
         (select count(*) from public.requests r where r.org_id = o.id and r.status <> 'resolved')
  from public.organizations o
  left join public.members m on m.org_id = o.id and m.role = 'owner'
  left join public.profiles p on p.user_id = m.user_id
  where public.has_staff_role('admin','support')
  order by o.created_at desc;
$$;
revoke all on function public.admin_customers() from public, anon;
grant execute on function public.admin_customers() to authenticated;

drop table if exists public.domain_orders cascade;
drop table if exists public.agreements cascade;
drop table if exists public.subscriptions cascade;
drop table if exists public.plans cascade;
drop table if exists public.stripe_subscriptions cascade;
drop table if exists public.stripe_orders cascade;
drop table if exists public.stripe_customers cascade;
drop table if exists public.stripe_events cascade;
