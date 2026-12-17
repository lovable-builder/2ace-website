-- "We sell for you" (decisions D25, D25a) and Allegro through Base.com, step 1: the data.
-- 2ACE sells approved products of sell-for-you sellers on its own channels. Base.com holds the catalog (SKU = AIN) and
-- the Allegro offers; the edge function base-sync moves stock and prices out and paid Allegro orders in.

-- ---------- which service a seller uses ----------
alter table public.organizations add column if not exists service_plan text not null default 'fulfillment'
  check (service_plan in ('fulfillment', 'sell_for_you'));

create or replace function public.admin_set_service_plan(p_org uuid, p_plan text) returns void
language plpgsql security definer set search_path = '' as $$
declare old text;
begin
  if not public.has_staff_role('admin') then raise exception 'Only an admin can change the service plan'; end if;
  if p_plan not in ('fulfillment', 'sell_for_you') then raise exception 'Unknown service plan'; end if;
  select service_plan into old from public.organizations where id = p_org for update;
  if not found then raise exception 'Unknown customer'; end if;
  update public.organizations set service_plan = p_plan where id = p_org;
  perform public.audit_write(auth.uid(), 'staff', 'org.service_plan', 'organizations', p_org::text, p_org, jsonb_build_object('plan', old), jsonb_build_object('plan', p_plan), null, null);
end $$;
revoke all on function public.admin_set_service_plan(uuid, text) from public, anon;
grant execute on function public.admin_set_service_plan(uuid, text) to authenticated;

-- ---------- sell terms per product ----------
-- rate_pct: 2ACE's share of the gross price (25, or 30 in high-commission categories). min_gross: the seller's lowest price.
-- shop_gross: the price 2ACE sells at (never below min_gross). Only 'approved' products are sent to Base.com.
create table if not exists public.sell_terms (
  product_id uuid primary key references public.products(id) on delete cascade,
  org_id uuid not null references public.organizations(id) on delete cascade,
  rate_pct numeric(5,2) not null default 25 check (rate_pct in (25, 30)),
  min_gross numeric(10,2) not null check (min_gross > 0 and min_gross <= 1000000),
  shop_gross numeric(10,2) check (shop_gross is null or shop_gross >= min_gross),
  tax_percent numeric(5,2) not null default 23 check (tax_percent between 0 and 100),
  status text not null default 'proposed' check (status in ('proposed', 'approved', 'stopped')),
  proposed_by uuid references auth.users(id),
  decided_by uuid references auth.users(id),
  decided_at timestamptz,
  updated_at timestamptz not null default now(),
  check (status <> 'approved' or shop_gross is not null)
);
create index if not exists sell_terms_org_idx on public.sell_terms (org_id, status);
alter table public.sell_terms enable row level security;
create policy "staff read sell terms" on public.sell_terms for select using (public.has_staff_role('admin', 'support', 'warehouse'));
create policy "members read own sell terms" on public.sell_terms for select using (public.is_member(org_id));
revoke insert, update, delete, truncate on public.sell_terms from anon, authenticated;

-- The seller proposes (or changes) the lowest price they accept. A change sends an approved product back to 'proposed'
-- only when the new minimum is above the current shop price.
create or replace function public.propose_sell_terms(p_product uuid, p_min_gross numeric) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare o uuid; plan text; cur public.sell_terms;
begin
  select org_id into o from public.products where id = p_product;
  if o is null then raise exception 'Unknown product'; end if;
  perform public.wms_org_access(o);
  select service_plan into plan from public.organizations where id = o;
  if plan <> 'sell_for_you' then raise exception 'This account uses the warehouse service only'; end if;
  if p_min_gross is null or p_min_gross <= 0 or p_min_gross > 1000000 then raise exception 'Enter a minimum price above 0 PLN'; end if;
  p_min_gross := round(p_min_gross, 2);
  select * into cur from public.sell_terms where product_id = p_product for update;
  if not found then
    insert into public.sell_terms (product_id, org_id, min_gross, proposed_by) values (p_product, o, p_min_gross, auth.uid());
  else
    update public.sell_terms set min_gross = p_min_gross, proposed_by = auth.uid(), updated_at = now(),
      status = case when cur.status = 'approved' and (cur.shop_gross is null or cur.shop_gross < p_min_gross) then 'proposed' else cur.status end,
      shop_gross = case when cur.shop_gross is not null and cur.shop_gross < p_min_gross then null else cur.shop_gross end
    where product_id = p_product;
  end if;
  perform public.audit_write(auth.uid(), 'customer', 'sell_terms.propose', 'sell_terms', p_product::text, o, to_jsonb(cur), jsonb_build_object('min_gross', p_min_gross), null, null);
  return (select to_jsonb(t) from public.sell_terms t where product_id = p_product);
end $$;
revoke all on function public.propose_sell_terms(uuid, numeric) from public, anon;
grant execute on function public.propose_sell_terms(uuid, numeric) to authenticated;

-- An admin sets the rate, the shop price and the status (approve, stop, or back to proposed).
create or replace function public.admin_set_sell_terms(p_product uuid, p_rate numeric, p_min_gross numeric, p_shop_gross numeric, p_status text, p_tax numeric default 23) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare o uuid; plan text; cur public.sell_terms;
begin
  if not public.has_staff_role('admin') then raise exception 'Only an admin can set sell terms'; end if;
  select org_id into o from public.products where id = p_product;
  if o is null then raise exception 'Unknown product'; end if;
  select service_plan into plan from public.organizations where id = o;
  if plan <> 'sell_for_you' then raise exception 'Switch this customer to "We sell for you" first'; end if;
  if p_rate not in (25, 30) then raise exception 'The rate is 25 or 30 percent'; end if;
  if p_status not in ('proposed', 'approved', 'stopped') then raise exception 'Unknown status'; end if;
  if p_min_gross is null or p_min_gross <= 0 then raise exception 'Enter the seller''s minimum price'; end if;
  if p_shop_gross is not null and p_shop_gross < p_min_gross then raise exception 'The shop price cannot be below the seller''s minimum price'; end if;
  if p_status = 'approved' and p_shop_gross is null then raise exception 'Set the shop price before approving'; end if;
  if p_status = 'approved' and not exists (select 1 from public.products where id = p_product and active) then raise exception 'The product is switched off'; end if;
  select * into cur from public.sell_terms where product_id = p_product for update;
  insert into public.sell_terms (product_id, org_id, rate_pct, min_gross, shop_gross, tax_percent, status, decided_by, decided_at, updated_at)
  values (p_product, o, p_rate, round(p_min_gross, 2), round(p_shop_gross, 2), coalesce(p_tax, 23), p_status, auth.uid(), now(), now())
  on conflict (product_id) do update set rate_pct = excluded.rate_pct, min_gross = excluded.min_gross, shop_gross = excluded.shop_gross,
    tax_percent = excluded.tax_percent, status = excluded.status, decided_by = excluded.decided_by, decided_at = excluded.decided_at, updated_at = excluded.updated_at;
  perform public.audit_write(auth.uid(), 'staff', 'sell_terms.set', 'sell_terms', p_product::text, o, to_jsonb(cur),
    jsonb_build_object('rate', p_rate, 'min_gross', p_min_gross, 'shop_gross', p_shop_gross, 'status', p_status), null, null);
  return (select to_jsonb(t) from public.sell_terms t where product_id = p_product);
end $$;
revoke all on function public.admin_set_sell_terms(uuid, numeric, numeric, numeric, text, numeric) from public, anon;
grant execute on function public.admin_set_sell_terms(uuid, numeric, numeric, numeric, text, numeric) to authenticated;

-- ---------- orders from Allegro ----------
alter table public.orders add column if not exists sales_channel text check (sales_channel in ('2acetech', 'allegro'));
alter table public.orders add column if not exists base_order_id bigint;
alter table public.orders add column if not exists ship_point_id text;
alter table public.orders add column if not exists ship_point_name text;
alter table public.orders add column if not exists ship_method text;
create unique index if not exists orders_base_order_org on public.orders (base_order_id, org_id) where base_order_id is not null;

-- ---------- the Base.com connection ----------
create table if not exists public.base_settings (
  id boolean primary key default true check (id),
  enabled boolean not null default false,
  inventory_id bigint,            -- the Base catalog (getInventories)
  price_group_id bigint,          -- the price group Allegro offers read (gross PLN)
  warehouse_key text,             -- the stock key, e.g. bl_123 (getInventoryWarehouses)
  courier_code text,              -- for labels made in Base (getCouriersList)
  courier_account_id bigint,
  sent_status_id bigint,          -- the Base order status meaning "sent" (getOrderStatusList)
  orders_from bigint,             -- unix time: next getOrders starts at date_confirmed_from = this
  last_run_at timestamptz,
  last_ok_at timestamptz,
  last_error text,
  updated_at timestamptz not null default now()
);
insert into public.base_settings (id) values (true) on conflict do nothing;
alter table public.base_settings enable row level security;
create policy "staff read base settings" on public.base_settings for select using (public.has_staff_role('admin', 'support'));
revoke insert, update, delete, truncate on public.base_settings from anon, authenticated;

create or replace function public.admin_set_base_settings(p jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare cur public.base_settings;
begin
  if not public.has_staff_role('admin') then raise exception 'Only an admin can change the Base.com connection'; end if;
  select * into cur from public.base_settings where id for update;
  update public.base_settings set
    enabled = coalesce((p->>'enabled')::boolean, enabled),
    inventory_id = case when p ? 'inventory_id' then nullif(p->>'inventory_id', '')::bigint else inventory_id end,
    price_group_id = case when p ? 'price_group_id' then nullif(p->>'price_group_id', '')::bigint else price_group_id end,
    warehouse_key = case when p ? 'warehouse_key' then nullif(btrim(p->>'warehouse_key'), '') else warehouse_key end,
    courier_code = case when p ? 'courier_code' then nullif(btrim(p->>'courier_code'), '') else courier_code end,
    courier_account_id = case when p ? 'courier_account_id' then nullif(p->>'courier_account_id', '')::bigint else courier_account_id end,
    sent_status_id = case when p ? 'sent_status_id' then nullif(p->>'sent_status_id', '')::bigint else sent_status_id end,
    orders_from = case when p ? 'orders_from' then nullif(p->>'orders_from', '')::bigint else orders_from end,
    updated_at = now()
  where id;
  if (select enabled from public.base_settings where id) and exists (select 1 from public.base_settings where id and (inventory_id is null or price_group_id is null or warehouse_key is null)) then
    raise exception 'Fill in the catalog, the price group and the stock key before switching the connection on';
  end if;
  perform public.audit_write(auth.uid(), 'staff', 'base.settings', 'base_settings', 'base', null, to_jsonb(cur), p, null, null);
  return (select to_jsonb(s) from public.base_settings s where id);
end $$;
revoke all on function public.admin_set_base_settings(jsonb) from public, anon;
grant execute on function public.admin_set_base_settings(jsonb) to authenticated;

-- Our product <-> its product in the Base catalog, and what we last sent.
create table if not exists public.base_products (
  product_id uuid primary key references public.products(id) on delete cascade,
  base_product_id bigint not null unique,
  sent_stock integer,
  sent_price numeric(10,2),
  sent_at timestamptz
);
alter table public.base_products enable row level security;
create policy "staff read base products" on public.base_products for select using (public.has_staff_role('admin', 'support', 'warehouse'));
revoke insert, update, delete, truncate on public.base_products from anon, authenticated;

-- Allegro orders we could not turn into warehouse orders (unknown AIN, product not approved, bad data). Staff fix and retry.
create table if not exists public.base_order_issues (
  base_order_id bigint primary key,
  external_order_id text,
  problem text not null,
  payload jsonb not null,
  first_seen_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  resolved_at timestamptz
);
alter table public.base_order_issues enable row level security;
create policy "staff read base order issues" on public.base_order_issues for select using (public.has_staff_role('admin', 'support', 'warehouse'));
revoke insert, update, delete, truncate on public.base_order_issues from anon, authenticated;

-- What base-sync sends to Base: every approved product of a sell-for-you seller, with sellable stock and the shop price.
create or replace function public.base_feed() returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object(
      'product_id', p.id, 'ain', p.internal_code, 'name', p.name, 'gtin', p.gtin, 'price', t.shop_gross, 'tax_percent', t.tax_percent,
      'base_product_id', bp.base_product_id, 'sent_stock', bp.sent_stock, 'sent_price', bp.sent_price,
      'stock', case when t.status = 'approved' and p.active then greatest(coalesce((
          select sum(sl.on_hand - sl.reserved) from public.stock_levels sl join public.locations l on l.id = sl.location_id
           where sl.org_id = p.org_id and sl.product_id = p.id and l.kind in ('bin', 'pallet') and l.active), 0), 0)::int else 0 end
    ) order by p.internal_code), '[]'::jsonb)
  from public.sell_terms t
  join public.products p on p.id = t.product_id
  join public.organizations o on o.id = t.org_id and o.service_plan = 'sell_for_you'
  left join public.base_products bp on bp.product_id = p.id
  where t.status = 'approved' or bp.product_id is not null;   -- stopped products stay in the feed with stock 0, so their offers end
$$;
revoke all on function public.base_feed() from public, anon, authenticated;
grant execute on function public.base_feed() to service_role;

create or replace function public.base_mark_product(p_product uuid, p_base_id bigint, p_stock integer, p_price numeric) returns void
language sql security definer set search_path = '' as $$
  insert into public.base_products (product_id, base_product_id, sent_stock, sent_price, sent_at) values (p_product, p_base_id, p_stock, p_price, now())
  on conflict (product_id) do update set base_product_id = excluded.base_product_id,
    sent_stock = coalesce(excluded.sent_stock, base_products.sent_stock), sent_price = coalesce(excluded.sent_price, base_products.sent_price), sent_at = now();
$$;
revoke all on function public.base_mark_product(uuid, bigint, integer, numeric) from public, anon, authenticated;
grant execute on function public.base_mark_product(uuid, bigint, integer, numeric) to service_role;

-- One paid Allegro order from Base (the getOrders object) becomes one warehouse order per seller.
-- Lines are matched by SKU = AIN. Safe to call again: an order already imported is reported as a duplicate.
-- Anything that cannot be imported goes to base_order_issues and nothing is created.
create or replace function public.base_import_order(p jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare bid bigint; ext text; ln jsonb; ain text; q integer; pid uuid; o uuid; st public.sell_terms; problem text;
  orgs uuid[] := '{}'; n integer := 0; k integer; oid uuid; oref text; ostatus text; made jsonb := '[]'::jsonb;
  sh jsonb; probs text[]; chk jsonb; issue text; cc text; em text; pr jsonb; g numeric; t numeric; is_point boolean;
begin
  begin bid := (p->>'order_id')::bigint; exception when others then bid := null; end;
  if bid is null then raise exception 'order_id is required' using hint = 'validation_failed'; end if;
  ext := nullif(btrim(coalesce(p->>'external_order_id', '')), '');
  if exists (select 1 from public.orders where base_order_id = bid) then
    return jsonb_build_object('duplicate', true, 'orders', (select jsonb_agg(jsonb_build_object('ref', ref, 'status', status)) from public.orders where base_order_id = bid));
  end if;
  if jsonb_typeof(p->'products') is distinct from 'array' or jsonb_array_length(p->'products') = 0 then problem := 'The order has no products';
  elsif jsonb_array_length(p->'products') > 100 then problem := 'The order has more than 100 lines';
  end if;

  -- Check every line before creating anything.
  create temp table if not exists _bl (org_id uuid, product_id uuid, qty integer, unit_gross numeric, tax numeric) on commit drop;
  delete from _bl;
  if problem is null then
    for ln in select * from jsonb_array_elements(p->'products') loop
      ain := upper(btrim(coalesce(ln->>'sku', '')));
      begin q := (ln->>'quantity')::integer; exception when others then q := null; end;
      begin g := round((ln->>'price_brutto')::numeric, 2); exception when others then g := null; end;
      begin t := round((ln->>'tax_rate')::numeric, 2); exception when others then t := null; end;
      select id, org_id into pid, o from public.products where internal_code = ain;
      if pid is null then problem := 'Unknown AIN ' || coalesce(nullif(ain, ''), '(empty SKU)'); exit; end if;
      select * into st from public.sell_terms where product_id = pid;
      if st.product_id is null or st.status <> 'approved' then problem := 'Product ' || ain || ' is not approved for selling'; exit; end if;
      if not exists (select 1 from public.organizations where id = o and service_plan = 'sell_for_you') then problem := 'The owner of ' || ain || ' is not on "We sell for you"'; exit; end if;
      if q is null or q < 1 or q > 100000 then problem := 'Bad quantity for ' || ain; exit; end if;
      if g is null or g < 0 then problem := 'Bad price for ' || ain; exit; end if;
      if t is null or t < 0 or t > 100 then t := st.tax_percent; end if;
      if exists (select 1 from _bl where product_id = pid) then
        update _bl set qty = qty + q where product_id = pid;     -- the same AIN twice in one Allegro order: one line
      else
        insert into _bl values (o, pid, q, g, t);
      end if;
    end loop;
  end if;

  if problem is not null then
    insert into public.base_order_issues (base_order_id, external_order_id, problem, payload) values (bid, ext, problem, p)
    on conflict (base_order_id) do update set problem = excluded.problem, payload = excluded.payload, last_seen_at = now(), resolved_at = null;
    return jsonb_build_object('duplicate', false, 'problem', problem);
  end if;

  -- The delivery address, and the pickup point when the buyer chose a locker or a point.
  sh := jsonb_build_object('name', coalesce(nullif(btrim(p->>'delivery_fullname'), ''), btrim(coalesce(p->>'invoice_fullname', ''))),
    'company', p->>'delivery_company', 'email', p->>'email', 'phone', p->>'phone', 'line1', p->>'delivery_address',
    'postal', p->>'delivery_postcode', 'city', p->>'delivery_city', 'country', coalesce(nullif(p->>'delivery_country_code', ''), 'PL'));
  is_point := nullif(btrim(coalesce(p->>'delivery_point_id', '')), '') is not null;
  if is_point and nullif(btrim(coalesce(sh->>'line1', '')), '') is null then
    sh := sh || jsonb_build_object('line1', p->>'delivery_point_address', 'postal', p->>'delivery_point_postcode', 'city', p->>'delivery_point_city');
  end if;
  probs := public.wms_ship_problems(sh);
  if cardinality(probs) = 0 then chk := public.wms_check_ship(sh); else issue := left(array_to_string(probs, ' '), 1000); end if;
  cc := upper(btrim(coalesce(sh->>'country', '')));
  if not (cc ~ '^[A-Z]{2}$') then cc := 'XX'; end if;
  em := nullif(btrim(coalesce(sh->>'email', '')), '');
  if em is not null and em !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then em := null; end if;

  select array_agg(distinct org_id) into orgs from _bl;
  foreach o in array orgs loop
    n := n + 1;
    insert into public.orders (org_id, external_ref, channel, sales_channel, base_order_id, ship_name, ship_company, ship_email, ship_phone,
      ship_line1, ship_line2, ship_postal, ship_city, ship_country, ship_point_id, ship_point_name, ship_method, notes, address_issue)
    values (o, left('ALLEGRO-' || coalesce(ext, bid::text) || case when cardinality(orgs) > 1 then '-' || n else '' end, 64), 'marketplace', 'allegro', bid,
      left(coalesce(chk->>'name', regexp_replace(btrim(coalesce(sh->>'name', '')), '\s+', ' ', 'g')), 120),
      nullif(left(btrim(coalesce(sh->>'company', '')), 120), ''), left(em, 200),
      nullif(left(coalesce(chk->>'phone', btrim(coalesce(sh->>'phone', ''))), 40), ''),
      left(btrim(coalesce(sh->>'line1', '')), 160), null,
      left(coalesce(chk->>'postal', btrim(coalesce(sh->>'postal', ''))), 20), left(btrim(coalesce(sh->>'city', '')), 100),
      coalesce(chk->>'country', cc),
      case when is_point then left(btrim(p->>'delivery_point_id'), 60) end,
      case when is_point then left(btrim(coalesce(p->>'delivery_point_name', '')), 160) end,
      nullif(left(btrim(coalesce(p->>'delivery_method', '')), 120), ''),
      'Allegro ' || coalesce(ext, '') || ' (Base ' || bid || ')', issue)
    returning id, ref into oid, oref;
    for pid, q, g, t in select product_id, qty, unit_gross, tax from _bl where org_id = o loop
      pr := public.money_line_price(jsonb_build_object('line_gross', g * q, 'tax_percent', t));
      insert into public.order_lines (order_id, org_id, product_id, qty, line_net, line_gross, tax_percent, currency)
      values (oid, o, pid, q, (pr->>'line_net')::numeric, (pr->>'line_gross')::numeric, (pr->>'tax_percent')::numeric, 'PLN');
    end loop;
    ostatus := public.wms_allocate(oid);
    perform public.audit_write(null, 'base', 'order.create', 'orders', oid::text, o, null,
      jsonb_build_object('ref', oref, 'status', ostatus, 'channel', 'allegro', 'base_order_id', bid) || case when issue is null then '{}'::jsonb else jsonb_build_object('address_issue', issue) end, null, null);
    made := made || jsonb_build_object('ref', oref, 'status', ostatus);
  end loop;
  update public.base_order_issues set resolved_at = now() where base_order_id = bid and resolved_at is null;
  return jsonb_build_object('duplicate', false, 'orders', made);
end $$;
revoke all on function public.base_import_order(jsonb) from public, anon, authenticated;
grant execute on function public.base_import_order(jsonb) to service_role;

-- base-sync reports each run here (and moves the order cursor forward only after a clean run).
create or replace function public.base_report_run(p_ok boolean, p_error text default null, p_orders_from bigint default null) returns void
language sql security definer set search_path = '' as $$
  update public.base_settings set last_run_at = now(),
    last_ok_at = case when p_ok then now() else last_ok_at end,
    last_error = case when p_ok then null else left(p_error, 2000) end,
    orders_from = coalesce(p_orders_from, orders_from)
  where id;
$$;
revoke all on function public.base_report_run(boolean, text, bigint) from public, anon, authenticated;
grant execute on function public.base_report_run(boolean, text, bigint) to service_role;

create or replace function public.base_settings_for_sync() returns jsonb
language sql stable security definer set search_path = '' as $$ select to_jsonb(s) from public.base_settings s where id $$;
revoke all on function public.base_settings_for_sync() from public, anon, authenticated;
grant execute on function public.base_settings_for_sync() to service_role;
