-- A6: the customer approves what 2ACE proposes in four situations: the delivery differs from the notice, goods arrived damaged,
-- a return came back in grade B or C, and a write-off. 2ACE raises the case, the customer decides, 2ACE then acts.

create table public.customer_approvals (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  kind text not null check (kind in ('delivery_difference','damaged_goods','return_grade','write_off')),
  product_id uuid references public.products(id),
  qty integer check (qty is null or qty >= 0),
  ref_type text, ref_id text,
  summary text not null check (length(btrim(summary)) between 3 and 500),
  proposal text not null check (length(btrim(proposal)) between 3 and 500),
  status text not null default 'pending' check (status in ('pending','approved','rejected','withdrawn')),
  decision_note text, decided_by uuid references auth.users(id), decided_at timestamptz,
  raised_by uuid references auth.users(id), created_at timestamptz not null default now()
);
create index customer_approvals_org_idx on public.customer_approvals (org_id, status, created_at desc);
alter table public.customer_approvals enable row level security;
create policy "staff read customer_approvals" on public.customer_approvals for select using (public.has_staff_role('admin','support','warehouse'));
create policy "members read own customer_approvals" on public.customer_approvals for select using (public.is_member(org_id));
revoke insert, update, delete, truncate on public.customer_approvals from anon, authenticated;

-- Staff raise a case for the customer to decide.
create or replace function public.request_customer_approval(p_org uuid, p_kind text, p_summary text, p_proposal text, p_product uuid default null, p_qty integer default null, p_ref_type text default null, p_ref_id text default null)
returns uuid language plpgsql security definer set search_path = '' as $$
declare r text := public.wms_staff('admin','warehouse'); v_id uuid;
begin
  if p_kind not in ('delivery_difference','damaged_goods','return_grade','write_off') then raise exception 'Unknown kind of approval'; end if;
  if not exists (select 1 from public.organizations where id = p_org) then raise exception 'Customer not found'; end if;
  if p_product is not null and not exists (select 1 from public.products where id = p_product and org_id = p_org) then raise exception 'That product does not belong to this customer'; end if;
  insert into public.customer_approvals (org_id, kind, product_id, qty, ref_type, ref_id, summary, proposal, raised_by)
  values (p_org, p_kind, p_product, p_qty, nullif(btrim(p_ref_type), ''), nullif(btrim(p_ref_id), ''), btrim(coalesce(p_summary, '')), btrim(coalesce(p_proposal, '')), auth.uid()) returning customer_approvals.id into v_id;
  perform public.wms_audit(r, 'approval.request', 'customer_approvals', v_id::text, p_org, jsonb_build_object('kind', p_kind, 'qty', p_qty));
  return v_id;
end $$;

-- Only the customer decides. Approving a difference on a delivery closes that difference.
create or replace function public.decide_approval(p_id uuid, p_approve boolean, p_note text default null) returns void
language plpgsql security definer set search_path = '' as $$
declare a public.customer_approvals; r text;
begin
  select * into a from public.customer_approvals where id = p_id for update;
  if not found then raise exception 'Approval not found'; end if;
  if public.staff_role() is not null then raise exception 'Only the customer can decide this' using errcode = '42501'; end if;
  r := public.wms_org_access(a.org_id);
  if a.status <> 'pending' then raise exception 'This was already decided'; end if;
  update public.customer_approvals set status = case when p_approve then 'approved' else 'rejected' end, decision_note = nullif(left(btrim(coalesce(p_note, '')), 500), ''), decided_by = auth.uid(), decided_at = now() where id = p_id;
  if p_approve and a.ref_type = 'discrepancy' and a.ref_id ~ '^[0-9a-f-]{36}$' then
    update public.discrepancies set status = 'resolved', resolution = left('Approved by the customer: ' || a.proposal, 1000), resolved_by = auth.uid(), resolved_at = now()
     where id = a.ref_id::uuid and org_id = a.org_id and status = 'open';
  end if;
  perform public.wms_audit(r, case when p_approve then 'approval.approve' else 'approval.reject' end, 'customer_approvals', p_id::text, a.org_id, jsonb_build_object('kind', a.kind));
end $$;

create or replace function public.withdraw_approval(p_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare r text := public.wms_staff('admin','warehouse'); a public.customer_approvals;
begin
  select * into a from public.customer_approvals where id = p_id for update;
  if not found then raise exception 'Approval not found'; end if;
  if a.status <> 'pending' then raise exception 'This was already decided'; end if;
  update public.customer_approvals set status = 'withdrawn' where id = p_id;
  perform public.wms_audit(r, 'approval.withdraw', 'customer_approvals', p_id::text, a.org_id, '{}'::jsonb);
end $$;

revoke all on function public.request_customer_approval(uuid, text, text, text, uuid, integer, text, text), public.decide_approval(uuid, boolean, text), public.withdraw_approval(uuid) from public, anon;
grant execute on function public.request_customer_approval(uuid, text, text, text, uuid, integer, text, text), public.decide_approval(uuid, boolean, text), public.withdraw_approval(uuid) to authenticated;
