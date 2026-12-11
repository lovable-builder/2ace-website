-- Business model (owner, 11 Dec 2026): 2ACE does all operations. Customers can create products, announce deliveries and approve
-- things that need them; everything else is read-only for them. Orders and returns are created by 2ACE staff (in the admin) or by
-- a trusted system with no signed-in customer (the marketplace bridge, webhooks).
--
-- This guard sits on the tables, so it covers every way of creating them: create_order, import_orders, create_return, and any
-- future function. A signed-in customer (auth.uid() set, not staff) is refused. Staff and server-side callers (service role, no uid) pass.
create or replace function public.block_customer_creates() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is not null and public.staff_role() is null then
    raise exception 'Orders and returns are created by 2ACE. Contact us if something is missing.' using errcode = '42501';
  end if;
  return new;
end $$;
revoke all on function public.block_customer_creates() from public, anon;

create trigger orders_customers_read_only before insert on public.orders
  for each row execute function public.block_customer_creates();
create trigger returns_customers_read_only before insert on public.returns
  for each row execute function public.block_customer_creates();
