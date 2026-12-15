-- Money for each seller: what sold, what was refunded and what 2ACE charged, in one place (bridge decision D13).
-- * Sale amounts arrive with the order lines (optional fields). They are the shop's own line totals at the moment of sale
--   (discounts included), so a later price change in the shop never changes a past month and nothing is recalculated.
--   This is reporting only: no money moves through 2ACE and there is no payout or commission (decision D5 unchanged).
-- * Refunds arrive from the shop when it refunds an order (POST /v1/refunds), once per refund (idempotent by external_ref).
-- * A sale counts when its order ships, a refund when it reaches us, a fee when it is created. Months are Polish time.
-- * One function, public.money_lines, produces every amount. Totals, the screens and every export are built from it,
--   so they can never disagree.
-- * Staff can close a month that has ended: its statement is frozen as a snapshot. Anything recorded later lands in a later month.

-- ---------- sale amounts on order lines ----------
alter table public.order_lines
  add column line_net numeric(12,2),
  add column line_gross numeric(12,2),
  add column tax_percent numeric(5,2),
  add column currency text;
alter table public.order_lines add constraint order_lines_price_check check (
  (line_net is null and line_gross is null and tax_percent is null and currency is null)
  or (line_net >= 0 and line_gross >= line_net and line_gross <= 1000000 and tax_percent between 0 and 100 and currency ~ '^[A-Z]{3}$'));
comment on column public.order_lines.line_gross is 'What the shopper paid for this line, VAT included, discounts included, as the shop calculated it. Null: price not recorded.';

-- The optional price of one order line, as sent: line_gross and tax_percent are required for a price, line_net is taken as sent
-- or worked out from them, currency defaults to PLN. Anything that does not add up gives null ("price not recorded"): an order is
-- never refused because of its price.
create or replace function public.money_line_price(p jsonb) returns jsonb
language plpgsql immutable set search_path = '' as $$
declare g numeric; n numeric; t numeric; c text;
begin
  if jsonb_typeof(p) is distinct from 'object' then return null; end if;
  begin
    g := nullif(btrim(coalesce(p->>'line_gross', '')), '')::numeric;
    n := nullif(btrim(coalesce(p->>'line_net', '')), '')::numeric;
    t := nullif(btrim(coalesce(p->>'tax_percent', '')), '')::numeric;
  exception when others then return null;
  end;
  c := upper(btrim(coalesce(p->>'currency', 'PLN')));
  if g is null or t is null or c !~ '^[A-Z]{3}$' then return null; end if;
  g := round(g, 2); t := round(t, 2);
  if g < 0 or g > 1000000 or t < 0 or t > 100 then return null; end if;
  n := coalesce(round(n, 2), round(g / (1 + t / 100), 2));
  if n < 0 or n > g then return null; end if;
  return jsonb_build_object('line_net', n, 'line_gross', g, 'tax_percent', t, 'currency', c);
end $$;
revoke all on function public.money_line_price(jsonb) from public, anon, authenticated;

-- ---------- refunds ----------
create table public.order_refunds (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete restrict,
  order_id uuid not null references public.orders(id) on delete restrict,
  product_id uuid not null references public.products(id),
  external_ref text not null check (length(external_ref) between 1 and 64),    -- the shop's refund number, RF-...
  qty integer not null default 0 check (qty between 0 and 100000),              -- 0: money only, nothing comes back
  amount_net numeric(12,2) not null check (amount_net >= 0),
  amount_gross numeric(12,2) not null check (amount_gross >= amount_net and amount_gross <= 1000000),
  tax_percent numeric(5,2) not null check (tax_percent between 0 and 100),
  currency text not null default 'PLN' check (currency ~ '^[A-Z]{3}$'),
  refunded_at timestamptz,                                                     -- when the shop says it refunded, for information
  source text not null default 'shop' check (source in ('shop', 'staff')),
  request_hash text not null,
  created_at timestamptz not null default now(),
  unique (org_id, external_ref, product_id)
);
create index order_refunds_org_idx on public.order_refunds (org_id, created_at);
create index order_refunds_order_idx on public.order_refunds (order_id);
alter table public.order_refunds enable row level security;
create policy "staff read order refunds" on public.order_refunds for select using (public.has_staff_role('admin', 'support'));
create policy "money roles read own order refunds" on public.order_refunds for select
  using (exists (select 1 from public.members m where m.org_id = order_refunds.org_id and m.user_id = auth.uid() and m.role in ('owner', 'finance')));
revoke insert, update, delete, truncate on public.order_refunds from anon, authenticated;

-- ---------- closed months ----------
create table public.ledger_periods (
  org_id uuid not null references public.organizations(id) on delete restrict,
  month date not null check (month = date_trunc('month', month)::date),
  closed_at timestamptz not null default now(),
  closed_by uuid references auth.users(id),
  snapshot jsonb not null,                                                     -- the statement exactly as it was when the month closed
  primary key (org_id, month)
);
alter table public.ledger_periods enable row level security;
create policy "staff read ledger periods" on public.ledger_periods for select using (public.has_staff_role('admin', 'support'));
create policy "money roles read own ledger periods" on public.ledger_periods for select
  using (exists (select 1 from public.members m where m.org_id = ledger_periods.org_id and m.user_id = auth.uid() and m.role in ('owner', 'finance')));
revoke insert, update, delete, truncate on public.ledger_periods from anon, authenticated;

-- ---------- who may see money ----------
-- Admin and support (both with a second factor, see staff_role), or the seller's owner or finance role. Returns 'admin', 'support' or 'customer'.
create or replace function public.money_access(p_org uuid) returns text
language plpgsql stable security definer set search_path = '' as $$
declare r text := public.staff_role();
begin
  if r in ('admin', 'support') then return r; end if;
  if auth.uid() is not null and exists (select 1 from public.members m where m.org_id = p_org and m.user_id = auth.uid() and m.role in ('owner', 'finance')) then
    return 'customer';
  end if;
  raise exception 'You do not have permission to see these amounts' using errcode = '42501';
end $$;
revoke all on function public.money_access(uuid) from public, anon, authenticated;

-- A day range in Polish time, as [start, end).
create or replace function public.money_range(p_from date, p_to date) returns tstzrange
language plpgsql stable set search_path = '' as $$
begin
  if p_from is null or p_to is null or p_from > p_to then raise exception 'Choose a start date on or before the end date'; end if;
  if p_to - p_from > 400 then raise exception 'Choose at most 400 days at a time'; end if;
  return tstzrange(p_from::timestamp at time zone 'Europe/Warsaw', (p_to + 1)::timestamp at time zone 'Europe/Warsaw', '[)');
end $$;
revoke all on function public.money_range(date, date) from public, anon, authenticated;

-- ---------- the one source of amounts ----------
-- type: sale (priced), sale_unpriced (shipped, but no price was recorded, or not in PLN), refund (negative amounts),
-- fee (charged to the seller: waiting, on an invoice or paid), fee_test (recorded but not charged: test period or sandbox).
-- Fees are shown as the seller sees them: never our label cost or markup.
create or replace function public.money_lines(p_org uuid, p_range tstzrange)
returns table (at timestamptz, type text, ref text, order_ref text, sku text, name text, qty numeric, net numeric, vat numeric, gross numeric, tax_percent numeric, kind text, status text)
language sql stable security definer set search_path = '' as $$
  select o.shipped_at,
         case when l.line_gross is not null and l.currency = 'PLN' then 'sale' else 'sale_unpriced' end,
         coalesce(o.external_ref, o.ref), o.ref, p.sku, p.name, l.qty::numeric,
         case when l.currency = 'PLN' then l.line_net end,
         case when l.currency = 'PLN' then l.line_gross - l.line_net end,
         case when l.currency = 'PLN' then l.line_gross end,
         case when l.currency = 'PLN' then l.tax_percent end,
         o.channel, o.status
  from public.orders o
  join public.order_lines l on l.order_id = o.id
  join public.products p on p.id = l.product_id
  where o.org_id = p_org and o.status <> 'cancelled' and o.shipped_at is not null and p_range @> o.shipped_at
  union all
  select r.created_at, 'refund', r.external_ref, o.ref, p.sku, p.name, r.qty::numeric,
         -r.amount_net, -(r.amount_gross - r.amount_net), -r.amount_gross, r.tax_percent, r.source, null
  from public.order_refunds r
  join public.orders o on o.id = r.order_id
  join public.products p on p.id = r.product_id
  where r.org_id = p_org and r.currency = 'PLN' and o.shipped_at is not null and p_range @> r.created_at
  union all
  select c.created_at,
         case when c.status in ('pending', 'queued', 'invoiced', 'paid') and c.env = 'production' then 'fee' else 'fee_test' end,
         coalesce(o.external_ref, o.ref, rt.ref, c.period), coalesce(o.ref, rt.ref), null,
         case when c.kind in ('credit', 'storage', 'adjustment') then c.note when c.kind = 'service' then coalesce(sp.label, c.service_key) else null end,
         c.qty, c.net, round(c.net * c.tax_percent / 100, 2), c.net + round(c.net * c.tax_percent / 100, 2), c.tax_percent::numeric, c.kind,
         case when c.status = 'waived' then 'test' else c.status end
  from public.shipping_charges c
  left join public.orders o on o.id = c.order_id
  left join public.returns rt on rt.id = c.return_id
  left join public.service_prices sp on sp.key = c.service_key
  where c.org_id = p_org and c.status <> 'void' and p_range @> c.created_at
$$;
revoke all on function public.money_lines(uuid, tstzrange) from public, anon, authenticated;

-- Totals of money_lines. Refund amounts are given as positive numbers here.
create or replace function public.money_totals(p_org uuid, p_range tstzrange) returns jsonb
language sql stable security definer set search_path = '' as $$
  with l as (select * from public.money_lines(p_org, p_range)),
  k as (select kind, sum(net) net from l where type = 'fee' group by kind)
  select jsonb_build_object(
    'orders_shipped', (select count(distinct order_ref) from l where type in ('sale', 'sale_unpriced')),
    'units_sold', coalesce((select sum(qty) from l where type in ('sale', 'sale_unpriced')), 0),
    'sales_net', coalesce((select sum(net) from l where type = 'sale'), 0),
    'sales_vat', coalesce((select sum(vat) from l where type = 'sale'), 0),
    'sales_gross', coalesce((select sum(gross) from l where type = 'sale'), 0),
    'unpriced_lines', (select count(*) from l where type = 'sale_unpriced'),
    'unpriced_units', coalesce((select sum(qty) from l where type = 'sale_unpriced'), 0),
    'refunds', (select count(distinct ref) from l where type = 'refund'),
    'refunds_net', coalesce((select -sum(net) from l where type = 'refund'), 0),
    'refunds_vat', coalesce((select -sum(vat) from l where type = 'refund'), 0),
    'refunds_gross', coalesce((select -sum(gross) from l where type = 'refund'), 0),
    'fees_net', coalesce((select sum(net) from l where type = 'fee'), 0),
    'fees_vat', coalesce((select sum(vat) from l where type = 'fee'), 0),
    'fees_gross', coalesce((select sum(gross) from l where type = 'fee'), 0),
    'fees_waiting_net', coalesce((select sum(net) from l where type = 'fee' and status = 'pending'), 0),
    'fees_by_kind', coalesce((select jsonb_object_agg(kind, net) from k), '{}'::jsonb),
    'test_fees_net', coalesce((select sum(net) from l where type = 'fee_test'), 0));
$$;
revoke all on function public.money_totals(uuid, tstzrange) from public, anon, authenticated;

-- The statement for a period, without any access check (callers check).
create or replace function public.money_statement(p_org uuid, p_from date, p_to date) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare rg tstzrange := public.money_range(p_from, p_to); og public.organizations; lines jsonb; n integer;
begin
  select * into og from public.organizations where id = p_org;
  if not found then raise exception 'Customer not found'; end if;
  select count(*) into n from public.money_lines(p_org, rg);
  select coalesce(jsonb_agg(jsonb_build_object('at', x.at, 'type', x.type, 'ref', x.ref, 'order_ref', x.order_ref, 'sku', x.sku, 'name', x.name, 'qty', x.qty,
           'net', x.net, 'vat', x.vat, 'gross', x.gross, 'tax_percent', x.tax_percent, 'kind', x.kind, 'status', x.status) order by x.at, x.type, x.ref, x.sku), '[]'::jsonb)
    into lines from (select * from public.money_lines(p_org, rg) order by at, type, ref, sku limit 5000) x;
  return jsonb_build_object(
    'org', jsonb_build_object('id', og.id, 'name', og.name, 'vat_id', og.vat_id, 'address_line', og.address_line, 'postal_code', og.postal_code, 'city', og.city, 'country', og.country),
    'from', p_from, 'to', p_to, 'currency', 'PLN', 'generated_at', now(),
    'totals', public.money_totals(p_org, rg), 'lines', lines, 'lines_total', n, 'lines_truncated', n > 5000);
end $$;
revoke all on function public.money_statement(uuid, date, date) from public, anon, authenticated;

-- What the seller (owner or finance) and staff read. A whole closed month comes back exactly as it was closed; staff also see
-- whether anything recorded for that month has changed since (for example a charge voided later).
create or replace function public.seller_statement(p_org uuid, p_from date, p_to date) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare acc text := public.money_access(p_org); lp public.ledger_periods; live jsonb;
begin
  if p_from = date_trunc('month', p_from)::date and p_to = (date_trunc('month', p_from) + interval '1 month - 1 day')::date then
    select * into lp from public.ledger_periods where org_id = p_org and month = p_from;
    if found then
      live := public.money_totals(p_org, public.money_range(p_from, p_to));
      return lp.snapshot || jsonb_build_object('closed', true, 'closed_at', lp.closed_at)
        || case when acc <> 'customer' then jsonb_build_object('changed_since_close', live is distinct from lp.snapshot->'totals', 'live_totals', live) else '{}'::jsonb end;
    end if;
  end if;
  return public.money_statement(p_org, p_from, p_to) || jsonb_build_object('closed', false);
end $$;
revoke all on function public.seller_statement(uuid, date, date) from public, anon;
grant execute on function public.seller_statement(uuid, date, date) to authenticated;

-- The last p_months calendar months (Polish time), oldest first, for the chart.
create or replace function public.seller_money_months(p_org uuid, p_months integer default 12) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare acc text := public.money_access(p_org); m date; t jsonb; out jsonb := '[]'::jsonb; n integer := least(greatest(coalesce(p_months, 12), 1), 24);
  cur date := date_trunc('month', (now() at time zone 'Europe/Warsaw'))::date;
begin
  for i in reverse n - 1 .. 0 loop
    m := (cur - make_interval(months => i))::date;
    t := public.money_totals(p_org, public.money_range(m, (m + interval '1 month - 1 day')::date));
    out := out || jsonb_build_array(jsonb_build_object('month', to_char(m, 'YYYY-MM'), 'sales_gross', t->'sales_gross', 'refunds_gross', t->'refunds_gross',
      'fees_gross', t->'fees_gross', 'orders_shipped', t->'orders_shipped'));
  end loop;
  return out;
end $$;
revoke all on function public.seller_money_months(uuid, integer) from public, anon;
grant execute on function public.seller_money_months(uuid, integer) to authenticated;

-- Staff: every seller in one table. Label cost against what was billed (our margin) is for admins only.
create or replace function public.finance_overview(p_from date, p_to date) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare r text := public.wms_staff('admin', 'support'); rg tstzrange := public.money_range(p_from, p_to); out jsonb := '[]'::jsonb; og record; t jsonb; lab jsonb; whole boolean;
begin
  whole := p_from = date_trunc('month', p_from)::date and p_to = (date_trunc('month', p_from) + interval '1 month - 1 day')::date;
  for og in select o.id, o.name, o.status from public.organizations o order by o.name loop
    t := public.money_totals(og.id, rg);
    if og.status <> 'active' and (t->>'orders_shipped')::integer = 0 and (t->>'fees_net')::numeric = 0 and (t->>'refunds')::integer = 0 and (t->>'test_fees_net')::numeric = 0 then continue; end if;
    lab := null;
    if r = 'admin' then
      select jsonb_build_object('labels', count(*), 'cost_net', coalesce(sum(s.cost_net), 0), 'bill_net', coalesce(sum(s.bill_net), 0)) into lab
      from public.shipments s where s.org_id = og.id and s.status = 'purchased' and s.env = 'production' and rg @> coalesce(s.purchased_at, s.created_at);
    end if;
    out := out || jsonb_build_array(jsonb_build_object('org_id', og.id, 'name', og.name, 'status', og.status, 'totals', t, 'labels', lab,
      'closed', whole and exists (select 1 from public.ledger_periods p where p.org_id = og.id and p.month = p_from)));
  end loop;
  return jsonb_build_object('from', p_from, 'to', p_to, 'role', r, 'sellers', out);
end $$;
revoke all on function public.finance_overview(date, date) from public, anon;
grant execute on function public.finance_overview(date, date) to authenticated;

-- Admin: close a month that has ended, for one seller or (p_org null) for every seller with an active account or any amount.
create or replace function public.close_money_month(p_month date, p_org uuid default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare r text := public.wms_staff('admin'); m date := date_trunc('month', p_month)::date; m_end date := (date_trunc('month', p_month) + interval '1 month - 1 day')::date;
  og record; snap jsonb; n integer := 0;
begin
  if p_month is null then raise exception 'Choose a month'; end if;
  if m >= date_trunc('month', (now() at time zone 'Europe/Warsaw'))::date then raise exception 'Only a month that has ended can be closed'; end if;
  for og in select o.id, o.status from public.organizations o where p_org is null or o.id = p_org loop
    if exists (select 1 from public.ledger_periods where org_id = og.id and month = m) then
      if p_org is not null then raise exception 'This month is already closed'; end if;
      continue;
    end if;
    snap := public.money_statement(og.id, m, m_end);
    if p_org is null and og.status <> 'active' and (snap->>'lines_total')::integer = 0 then continue; end if;
    insert into public.ledger_periods (org_id, month, closed_by, snapshot) values (og.id, m, auth.uid(), snap);
    perform public.wms_audit(r, 'money.close_month', 'ledger_periods', to_char(m, 'YYYY-MM'), og.id, jsonb_build_object('month', to_char(m, 'YYYY-MM'), 'totals', snap->'totals'));
    n := n + 1;
  end loop;
  if p_org is not null and n = 0 then raise exception 'Customer not found'; end if;
  return jsonb_build_object('month', to_char(m, 'YYYY-MM'), 'closed', n);
end $$;
revoke all on function public.close_money_month(date, uuid) from public, anon;
grant execute on function public.close_money_month(date, uuid) to authenticated;

-- Admin: reopen a closed month (a reason is required). The frozen statement is kept in the audit log.
create or replace function public.reopen_money_month(p_org uuid, p_month date, p_reason text) returns void
language plpgsql security definer set search_path = '' as $$
declare r text := public.wms_staff('admin'); lp public.ledger_periods; why text := nullif(left(btrim(coalesce(p_reason, '')), 300), '');
begin
  if why is null then raise exception 'Say why the month is reopened'; end if;
  delete from public.ledger_periods where org_id = p_org and month = date_trunc('month', p_month)::date returning * into lp;
  if not found then raise exception 'This month is not closed'; end if;
  perform public.audit_write(auth.uid(), r, 'money.reopen_month', 'ledger_periods', to_char(lp.month, 'YYYY-MM'), p_org, lp.snapshot, null, why, null);
end $$;
revoke all on function public.reopen_money_month(uuid, date, text) from public, anon;
grant execute on function public.reopen_money_month(uuid, date, text) to authenticated;

-- ---------- refunds from the shop ----------
-- One call per shop refund and seller. Every line names a product of that order. The refunded quantity and amount can never be
-- more than the order line (the amount check needs the line's price). A repeat with the same lines is answered as a duplicate.
create or replace function public.bridge_create_refund(p_conn uuid, p_external_ref text, p_order_external_ref text, p_refunded_at timestamptz, p_lines jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare o uuid := public.bridge_org(p_conn, 'orders:write'); ext text := btrim(coalesce(p_external_ref, '')); ord public.orders; ln jsonb; pid uuid; ol public.order_lines;
  q integer; pr jsonb; seen uuid[] := '{}'; hash text; old text; total numeric := 0; n integer := 0;
begin
  if ext !~ '^RF-[A-Za-z0-9._-]{1,61}$' then raise exception 'external_ref must look like RF-...' using hint = 'validation_failed'; end if;
  if jsonb_typeof(p_lines) is distinct from 'array' or jsonb_array_length(p_lines) = 0 or jsonb_array_length(p_lines) > 50 then raise exception 'The refund needs 1 to 50 lines' using hint = 'validation_failed'; end if;
  hash := md5(coalesce(btrim(p_order_external_ref), '') || '|' || (select string_agg(btrim(coalesce(x->>'sku', '')) || ':' || coalesce(x->>'qty', '0') || ':' || coalesce(x->>'line_gross', '') || ':' || coalesce(x->>'line_net', '') || ':' || coalesce(x->>'tax_percent', ''), ',' order by btrim(coalesce(x->>'sku', ''))) from jsonb_array_elements(p_lines) x));
  select request_hash into old from public.order_refunds where org_id = o and external_ref = ext limit 1;
  if found then
    if old is distinct from hash then raise exception 'This refund number was already used with different lines' using hint = 'idempotency_key_reuse'; end if;
    return (select jsonb_build_object('external_ref', ext, 'order_ref', min(od.ref), 'lines', count(*), 'amount_gross', sum(r.amount_gross), 'duplicate', true)
            from public.order_refunds r join public.orders od on od.id = r.order_id where r.org_id = o and r.external_ref = ext);
  end if;
  select * into ord from public.orders where org_id = o and external_ref = btrim(coalesce(p_order_external_ref, ''));
  if not found then raise exception 'No order % for this seller', coalesce(p_order_external_ref, '') using hint = 'not_found'; end if;
  for ln in select * from jsonb_array_elements(p_lines) loop
    select id into pid from public.products where org_id = o and sku = btrim(coalesce(ln->>'sku', ''));
    if pid is null then raise exception 'Unknown SKU %', coalesce(ln->>'sku', '') using hint = 'sku_unknown'; end if;
    if pid = any(seen) then raise exception 'Each SKU can appear once per refund' using hint = 'validation_failed'; end if;
    seen := seen || pid;
    select * into ol from public.order_lines where order_id = ord.id and product_id = pid;
    if not found then raise exception 'The product % is not on order %', ln->>'sku', ord.external_ref using hint = 'refund_exceeds_order'; end if;
    begin q := coalesce(nullif(ln->>'qty', '')::integer, 0); exception when others then q := null; end;
    if q is null or q < 0 or q > 100000 then raise exception 'Refund quantities must be between 0 and 100000' using hint = 'validation_failed'; end if;
    pr := public.money_line_price(ln);
    if pr is null or pr->>'currency' <> 'PLN' then raise exception 'Each refund line needs line_gross and tax_percent in PLN' using hint = 'validation_failed'; end if;
    if q + coalesce((select sum(r.qty) from public.order_refunds r where r.order_id = ord.id and r.product_id = pid), 0) > ol.qty then
      raise exception 'More units of % refunded than were ordered', ln->>'sku' using hint = 'refund_exceeds_order';
    end if;
    if ol.line_gross is not null and (pr->>'line_gross')::numeric + coalesce((select sum(r.amount_gross) from public.order_refunds r where r.order_id = ord.id and r.product_id = pid), 0) > ol.line_gross then
      raise exception 'More money refunded for % than was paid for it', ln->>'sku' using hint = 'refund_exceeds_order';
    end if;
    insert into public.order_refunds (org_id, order_id, product_id, external_ref, qty, amount_net, amount_gross, tax_percent, currency, refunded_at, source, request_hash)
    values (o, ord.id, pid, ext, q, (pr->>'line_net')::numeric, (pr->>'line_gross')::numeric, (pr->>'tax_percent')::numeric, 'PLN', p_refunded_at, 'shop', hash);
    total := total + (pr->>'line_gross')::numeric; n := n + 1;
  end loop;
  perform public.audit_write(null, 'bridge', 'refund.create', 'orders', ord.id::text, o, null,
    jsonb_build_object('external_ref', ext, 'order_ref', ord.ref, 'lines', n, 'amount_gross', total), null, null);
  return jsonb_build_object('external_ref', ext, 'order_ref', ord.ref, 'lines', n, 'amount_gross', total, 'duplicate', false);
end $$;
revoke all on function public.bridge_create_refund(uuid, text, text, timestamptz, jsonb) from public, anon, authenticated;
grant execute on function public.bridge_create_refund(uuid, text, text, timestamptz, jsonb) to service_role;

-- ---------- orders now keep the optional price of each line ----------
-- Unchanged from 20261212080000_shop_orders_never_refused.sql except the order_lines insert.
create or replace function public.bridge_create_order(p_conn uuid, p_external_ref text, p_ship jsonb, p_notes text, p_lines jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare o uuid := public.bridge_org(p_conn, 'orders:write'); ext text := nullif(btrim(coalesce(p_external_ref, '')), ''); oid uuid; oref text; st text; ln jsonb; q integer; pid uuid; seen uuid[] := '{}';
  sh jsonb := case when jsonb_typeof(p_ship) = 'object' then p_ship else '{}'::jsonb end;
  probs text[]; chk jsonb; cc text; em text; issue text; pr jsonb;
begin
  if ext is null or length(ext) > 64 then raise exception 'external_ref is required (64 characters at most)' using hint = 'validation_failed'; end if;
  select id, ref, status into oid, oref, st from public.orders where org_id = o and external_ref = ext;
  if found then return jsonb_build_object('ref', oref, 'status', st, 'duplicate', true); end if;
  if jsonb_typeof(p_lines) is distinct from 'array' or jsonb_array_length(p_lines) = 0 or jsonb_array_length(p_lines) > 100 then raise exception 'The order needs 1 to 100 lines' using hint = 'validation_failed'; end if;

  -- The delivery details as they arrived. Clean ones are normalised the usual way; anything else is kept as typed and noted.
  probs := public.wms_ship_problems(sh);
  if cardinality(probs) = 0 then
    chk := public.wms_check_ship(sh);
  else
    issue := left(array_to_string(probs, ' '), 1000);
  end if;
  cc := upper(btrim(coalesce(sh->>'country', '')));
  if not (cc ~ '^[A-Z]{2}$') then cc := 'XX'; end if;                        -- the column only takes two letters; the problem above names what was sent
  em := nullif(btrim(coalesce(sh->>'email', '')), '');
  if em is not null and em !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then em := null; end if;   -- kept out of the address, named in address_issue
  insert into public.orders (org_id, external_ref, channel, ship_name, ship_company, ship_email, ship_phone, ship_line1, ship_line2, ship_postal, ship_city, ship_country, notes, address_issue)
  values (o, ext, 'marketplace',
    left(coalesce(chk->>'name', regexp_replace(btrim(coalesce(sh->>'name', '')), '\s+', ' ', 'g')), 120),
    nullif(left(btrim(coalesce(sh->>'company', '')), 120), ''), left(em, 200),
    nullif(left(coalesce(chk->>'phone', btrim(coalesce(sh->>'phone', ''))), 40), ''),
    left(btrim(coalesce(sh->>'line1', '')), 160), nullif(left(btrim(coalesce(sh->>'line2', '')), 160), ''),
    left(coalesce(chk->>'postal', btrim(coalesce(sh->>'postal', ''))), 20), left(btrim(coalesce(sh->>'city', '')), 100),
    coalesce(chk->>'country', cc), nullif(left(btrim(coalesce(p_notes, '')), 500), ''), issue)
  returning id, ref into oid, oref;

  for ln in select * from jsonb_array_elements(p_lines) loop
    begin q := (ln->>'qty')::integer; exception when others then q := null; end;
    if q is null or q < 1 or q > 100000 then raise exception 'Quantities must be between 1 and 100000' using hint = 'validation_failed'; end if;
    select id into pid from public.products where org_id = o and sku = btrim(coalesce(ln->>'sku', ''));
    if pid is null then raise exception 'Unknown SKU %', coalesce(ln->>'sku', '') using hint = 'sku_unknown'; end if;
    if not exists (select 1 from public.products where id = pid and active) then raise exception 'The product % is switched off', ln->>'sku' using hint = 'product_inactive'; end if;
    if pid = any(seen) then raise exception 'Each SKU can appear once per order' using hint = 'validation_failed'; end if;
    seen := seen || pid;
    pr := public.money_line_price(ln);
    insert into public.order_lines (order_id, org_id, product_id, qty, line_net, line_gross, tax_percent, currency)
    values (oid, o, pid, q, (pr->>'line_net')::numeric, (pr->>'line_gross')::numeric, (pr->>'tax_percent')::numeric, pr->>'currency');
  end loop;
  st := public.wms_allocate(oid);
  perform public.audit_write(null, 'bridge', 'order.create', 'orders', oid::text, o, null,
    jsonb_build_object('ref', oref, 'status', st, 'lines', jsonb_array_length(p_lines), 'channel', 'marketplace') || case when issue is null then '{}'::jsonb else jsonb_build_object('address_issue', issue) end, null, null);
  return jsonb_build_object('ref', oref, 'status', st, 'duplicate', false) || case when issue is null then '{}'::jsonb else jsonb_build_object('address_issue', issue) end;
end $$;
revoke all on function public.bridge_create_order(uuid, text, jsonb, text, jsonb) from public, anon, authenticated;
grant execute on function public.bridge_create_order(uuid, text, jsonb, text, jsonb) to service_role;

-- Unchanged from 20261014000000_order_label_fields.sql except the order_lines insert (manual and CSV orders may carry a price).
create or replace function public.create_order(
  p_org uuid, p_external_ref text, p_ship jsonb, p_notes text, p_lines jsonb, p_channel text default 'manual'
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare r text := public.wms_org_access(p_org); chk jsonb; oid uuid; oref text; st text; ln jsonb; q integer; pid uuid; seen uuid[] := '{}'; ext text := nullif(btrim(coalesce(p_external_ref, '')), '');
  nm text := btrim(coalesce(p_ship->>'name', '')); l1 text := btrim(coalesce(p_ship->>'line1', '')); pc text := btrim(coalesce(p_ship->>'postal', '')); ct text := btrim(coalesce(p_ship->>'city', '')); cc text := upper(btrim(coalesce(p_ship->>'country', '')));
  em text := nullif(btrim(coalesce(p_ship->>'email', '')), ''); pr jsonb;
begin
  if r = 'customer' and not exists (select 1 from public.organizations where id = p_org and status = 'active') then raise exception 'Your plan is not active yet'; end if;
  if p_channel not in ('manual','csv') then raise exception 'Unknown channel'; end if;
  if ext is not null then
    select id, ref, status into oid, oref, st from public.orders where org_id = p_org and external_ref = ext;
    if found then return jsonb_build_object('id', oid, 'ref', oref, 'status', st, 'duplicate', true); end if;
  end if;
  chk := public.wms_check_ship(p_ship);   -- everything the shipping label needs, or a clear message saying what to fix
  nm := chk->>'name'; pc := chk->>'postal'; cc := chk->>'country';
  if nm = '' or length(nm) > 120 then raise exception 'The recipient name is required'; end if;
  if l1 = '' or length(l1) > 160 then raise exception 'The recipient street address is required'; end if;
  if pc = '' or length(pc) > 20 then raise exception 'The recipient postal code is required'; end if;
  if ct = '' or length(ct) > 100 then raise exception 'The recipient city is required'; end if;
  if cc !~ '^[A-Z]{2}$' then raise exception 'Use a two-letter country code, for example PL or DE'; end if;
  if em is not null and em !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then raise exception 'The recipient email looks wrong'; end if;
  if jsonb_typeof(p_lines) is distinct from 'array' or jsonb_array_length(p_lines) = 0 then raise exception 'Add at least one product'; end if;
  if jsonb_array_length(p_lines) > 100 then raise exception 'Too many lines in one order (100 maximum)'; end if;
  insert into public.orders (org_id, external_ref, channel, ship_name, ship_company, ship_email, ship_phone, ship_line1, ship_line2, ship_postal, ship_city, ship_country, notes, created_by)
  values (p_org, ext, p_channel, left(nm, 120), nullif(left(btrim(coalesce(p_ship->>'company', '')), 120), ''), em, chk->>'phone',
          left(l1, 160), nullif(left(btrim(coalesce(p_ship->>'line2', '')), 160), ''), left(pc, 20), left(ct, 100), cc, nullif(left(btrim(coalesce(p_notes, '')), 500), ''), auth.uid())
  returning id, ref into oid, oref;
  for ln in select * from jsonb_array_elements(p_lines) loop
    q := (ln->>'qty')::integer;
    if q is null or q < 1 or q > 100000 then raise exception 'Quantities must be between 1 and 100,000'; end if;
    if ln ? 'product_id' and ln->>'product_id' is not null then
      pid := (ln->>'product_id')::uuid;
      if not exists (select 1 from public.products where id = pid and org_id = p_org and active) then raise exception 'A product on this order was not found or is switched off'; end if;
    else
      select id into pid from public.products where org_id = p_org and sku = btrim(coalesce(ln->>'sku', '')) and active;
      if pid is null then raise exception 'Unknown SKU %', coalesce(ln->>'sku', ''); end if;
    end if;
    if pid = any(seen) then raise exception 'Each product can appear once per order'; end if;
    seen := seen || pid;
    pr := public.money_line_price(ln);
    insert into public.order_lines (order_id, org_id, product_id, qty, line_net, line_gross, tax_percent, currency)
    values (oid, p_org, pid, q, (pr->>'line_net')::numeric, (pr->>'line_gross')::numeric, (pr->>'tax_percent')::numeric, pr->>'currency');
  end loop;
  st := public.wms_allocate(oid);
  perform public.wms_audit(r, 'order.create', 'orders', oid::text, p_org, jsonb_build_object('ref', oref, 'status', st, 'lines', jsonb_array_length(p_lines), 'channel', p_channel));
  return jsonb_build_object('id', oid, 'ref', oref, 'status', st, 'duplicate', false);
end $$;
