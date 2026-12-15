import { ROOT } from '../lib/root.mjs';
import { PGlite } from '@electric-sql/pglite';
import fs from 'node:fs';

const db = new PGlite();
const dir = ROOT + '/supabase/migrations/';
let pass = 0, fail = 0;
const ok = (name, condition, extra = '') => {
  condition ? pass++ : fail++;
  console.log((condition ? 'PASS ' : 'FAIL ') + name + (condition || !extra ? '' : `  -> ${extra}`));
};

await db.exec(`
  create role anon nologin; create role authenticated nologin; create role service_role nologin;
  create schema auth;
  create table auth.users (id uuid primary key default gen_random_uuid(), email text, raw_user_meta_data jsonb, aud text, role text, instance_id uuid);
  create function auth.uid() returns uuid language sql stable as $$
    select (nullif(current_setting('request.jwt.claims', true), '')::jsonb->>'sub')::uuid
  $$;
  create function auth.jwt() returns jsonb language sql stable as $$
    select coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb, '{}'::jsonb)
  $$;
  grant usage on schema auth to anon, authenticated, service_role;
  grant usage on schema public to anon, authenticated, service_role;
  grant select on auth.users to service_role;
  alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
  alter default privileges in schema public grant all on sequences to anon, authenticated, service_role;
  create schema storage;
  create table storage.buckets (id text primary key, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);
  create table storage.objects (id uuid primary key default gen_random_uuid(), bucket_id text, name text, owner uuid, created_at timestamptz default now());
  alter table storage.objects enable row level security;
  create function storage.foldername(name text) returns text[] language sql immutable as $$
    select (string_to_array(name, '/'))[1:array_length(string_to_array(name, '/'), 1) - 1]
  $$;
  grant usage on schema storage to anon, authenticated, service_role;
  grant all on storage.objects, storage.buckets to authenticated, service_role;
`);
for (const file of fs.readdirSync(dir).sort()) {
  if (!file.includes('logos')) await db.exec(fs.readFileSync(dir + file, 'utf8'));
}

await db.exec('begin');
const one = async (sql, params = []) => (await db.query(sql, params)).rows;
const runAs = async (user, aal, sql, params = []) => {
  await db.exec('savepoint actor');
  try {
    await db.exec('set local role authenticated');
    await db.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify({ sub: user, role: 'authenticated', aal })]);
    const result = await db.query(sql, params);
    await db.exec('reset role'); await db.exec('release savepoint actor');
    return { rows: result.rows };
  } catch (e) {
    await db.exec('rollback to savepoint actor'); await db.exec('reset role');
    return { err: e.message, hint: e.hint };
  }
};
const service = async (sql, params = []) => {
  await db.exec('savepoint service_call');
  try {
    await db.exec('set local role service_role');
    const result = await db.query(sql, params);
    await db.exec('reset role'); await db.exec('release savepoint service_call');
    return { rows: result.rows };
  } catch (e) {
    await db.exec('rollback to savepoint service_call'); await db.exec('reset role');
    return { err: e.message, hint: e.hint };
  }
};
// ---------- Seller money (20261215120000_seller_money.sql): sale amounts, refunds, statements, closed months, permissions ----------
const mkUser = async (email, company) => (await one(
  `insert into auth.users (email, raw_user_meta_data, aud, role) values ($1, $2::jsonb, 'authenticated', 'authenticated') returning id`,
  [email, JSON.stringify({ company })],
))[0].id;
const owner = await mkUser('owner@example.test', 'Money Org A');
const other = await mkUser('other@example.test', 'Money Org B');
const finance = await mkUser('finance@example.test', 'Finance Person');
const ops = await mkUser('ops@example.test', 'Ops Person');
const admin = await mkUser('admin@example.test', 'Admin');
const support = await mkUser('support@example.test', 'Support');
const warehouse = await mkUser('wh@example.test', 'Warehouse');
const orgA = (await one('select org_id from public.members where user_id=$1', [owner]))[0].org_id;
const orgB = (await one('select org_id from public.members where user_id=$1', [other]))[0].org_id;
await one(`insert into public.members (org_id, user_id, role) values ($1,$2,'finance'), ($1,$3,'operations')`, [orgA, finance, ops]);
await one(`insert into public.staff_users (user_id, role) values ($1,'admin'), ($2,'support'), ($3,'warehouse')`, [admin, support, warehouse]);
await one(`update public.organizations set status='active' where id in ($1,$2)`, [orgA, orgB]);

let gtinN = 300000;
const gtin = () => {
  const body = '590' + String(++gtinN).padStart(9, '0');
  let sum = 0;
  for (let i = 0; i < 12; i++) sum += Number(body[i]) * (i % 2 ? 3 : 1);
  return body + ((10 - sum % 10) % 10);
};
const product = async (user, org, sku) => (await runAs(user, 'aal1', 'select public.create_product($1,$2,$3,$4) id', [org, sku, sku + ' name', gtin()])).rows?.[0]?.id;
const mug = await product(owner, orgA, 'MUG-1');
await product(owner, orgA, 'CUP-1');
await product(other, orgB, 'MUG-1');

const created = (await runAs(admin, 'aal2', 'select public.bridge_create_connection($1) value', [orgA])).rows[0].value;
const connA = (await service('select public.bridge_pair($1,$2,$3) value', [created.code, 'seller-money-a', 'Seller A'])).rows[0].value.connection_id;

const ship = { name: 'Jan Nowak', phone: '+48600100200', line1: 'Prosta 1', postal: '00-001', city: 'Warszawa', country: 'PL' };
const shopOrder = (ext, lines) => service('select public.bridge_create_order($1,$2,$3::jsonb,null,$4::jsonb) value', [connA, ext, JSON.stringify(ship), JSON.stringify(lines)]);
const o1 = await shopOrder('WC-1', [{ sku: 'MUG-1', qty: 2, line_net: 81.28, line_gross: 99.98, tax_percent: 23, currency: 'PLN' }, { sku: 'CUP-1', qty: 1 }]);
ok('a shop order with a price on one line and none on the other is accepted', o1.rows?.[0]?.value?.duplicate === false, o1.err);
const o2 = await shopOrder('WC-2', [{ sku: 'MUG-1', qty: 1, line_gross: '50.00', tax_percent: '23' }]);
const o3 = await shopOrder('WC-3', [{ sku: 'MUG-1', qty: 1, line_gross: 10, line_net: 8.13, tax_percent: 23 }]);
const o4 = await shopOrder('WC-4', [{ sku: 'MUG-1', qty: 1, line_gross: 'abc', tax_percent: 23 }, { sku: 'CUP-1', qty: 1, line_gross: 5, line_net: 9, tax_percent: 23 }]);
ok('a price that does not add up never refuses the order', o4.rows?.[0]?.value?.duplicate === false, o4.err);
const lines = await one(`select o.external_ref, p.sku, l.line_net, l.line_gross, l.tax_percent, l.currency from public.order_lines l join public.orders o on o.id=l.order_id join public.products p on p.id=l.product_id where o.org_id=$1 order by 1,2`, [orgA]);
const L = (ext, sku) => lines.find((x) => x.external_ref === ext && x.sku === sku);
ok('the shop line totals are kept exactly as sent', L('WC-1', 'MUG-1').line_gross === '99.98' && L('WC-1', 'MUG-1').line_net === '81.28' && L('WC-1', 'MUG-1').currency === 'PLN');
ok('a line without a price stays empty, not zero', L('WC-1', 'CUP-1').line_gross === null && L('WC-1', 'CUP-1').currency === null);
ok('net is worked out from gross and VAT when the shop sends no net (50.00 at 23% = 40.65)', L('WC-2', 'MUG-1').line_net === '40.65' && L('WC-2', 'MUG-1').currency === 'PLN');
ok('unreadable or impossible prices are stored as not recorded', L('WC-4', 'MUG-1').line_gross === null && L('WC-4', 'CUP-1').line_gross === null);

// Shipping times around a month end, in Polish time: 22:30 UTC on 30 Nov is 23:30 in Warsaw (November); 23:30 UTC is 00:30 on 1 Dec.
await one(`update public.orders set status='shipped', shipped_at='2026-11-30 22:30:00+00' where org_id=$1 and external_ref='WC-1'`, [orgA]);
await one(`update public.orders set status='shipped', shipped_at='2026-11-30 23:30:00+00' where org_id=$1 and external_ref='WC-2'`, [orgA]);
await one(`update public.orders set status='cancelled', cancelled_at='2026-11-10 10:00:00+00', shipped_at=null where org_id=$1 and external_ref='WC-3'`, [orgA]);
const wc1 = (await one(`select id from public.orders where org_id=$1 and external_ref='WC-1'`, [orgA]))[0].id;
const charge = (kind, net, status, env, at, note = null) => one(
  `insert into public.shipping_charges (org_id, order_id, kind, seq, net, tax_percent, status, env, note, created_at) values ($1,$2,$3,1,$4,23,$5,$6,$7,$8)`,
  [orgA, kind === 'handling' || kind === 'label' ? wc1 : null, kind, net, status, env, note, at]);
await charge('label', 14.50, 'pending', 'production', '2026-11-15 10:00:00+00');
await charge('handling', 4.20, 'invoiced', 'production', '2026-11-15 10:00:00+00');
await charge('service', 5.00, 'waived', 'sandbox', '2026-11-16 10:00:00+00');
await charge('credit', -100.00, 'void', 'production', '2026-11-17 10:00:00+00', 'voided credit');

const stmt = async (user, aal, org, from, to) => runAs(user, aal, 'select public.seller_statement($1,$2::date,$3::date) v', [org, from, to]);
const nov = await stmt(owner, 'aal1', orgA, '2026-11-01', '2026-11-30');
const t = nov.rows?.[0]?.v?.totals;
ok('the owner reads the November statement', !!t, nov.err);
ok('sales: the order shipped at 23:30 on 30 November counts in November, the cancelled one never',
  Number(t.sales_gross) === 99.98 && Number(t.sales_net) === 81.28 && Number(t.sales_vat) === 18.70 && t.orders_shipped === 1, JSON.stringify(t));
ok('a shipped line without a price is counted as not recorded, not as 0 zł', t.unpriced_lines === 1 && Number(t.unpriced_units) === 1 && Number(t.units_sold) === 3, JSON.stringify(t));
ok('fees: VAT rounded per line (14.50 -> 3.34, 4.20 -> 0.97), test and voided charges left out',
  Number(t.fees_net) === 18.70 && Number(t.fees_vat) === 4.31 && Number(t.fees_gross) === 23.01 && Number(t.test_fees_net) === 5 && Number(t.fees_waiting_net) === 14.5, JSON.stringify(t));
ok('fees are split by kind', Number(t.fees_by_kind.label) === 14.5 && Number(t.fees_by_kind.handling) === 4.2 && !('credit' in t.fees_by_kind));
const novLines = nov.rows[0].v.lines;
ok('every line is listed, and the totals are the sums of the lines',
  novLines.length === 5 && novLines.filter((x) => x.type === 'fee').reduce((s, x) => s + Number(x.gross), 0).toFixed(2) === '23.01');
ok('the seller never sees our label cost or markup', !/cost_net|markup|bill_net|cost_gross/.test(JSON.stringify(nov.rows[0].v)));
ok('the statement carries the company name for the PDF header', nov.rows[0].v.org.name === 'Money Org A' && nov.rows[0].v.closed === false);

const dec1 = await stmt(owner, 'aal1', orgA, '2026-12-01', '2026-12-31');
ok('the order shipped at 00:30 Polish time on 1 December counts in December', Number(dec1.rows?.[0]?.v?.totals?.sales_gross) === 50 && dec1.rows[0].v.totals.orders_shipped === 1, dec1.err);

// Refunds from the shop.
const refund = (ext, order, ls) => service('select public.bridge_create_refund($1,$2,$3,now(),$4::jsonb) value', [connA, ext, order, JSON.stringify(ls)]);
const r1 = await refund('RF-1', 'WC-1', [{ sku: 'MUG-1', qty: 1, line_gross: 49.99, line_net: 40.64, tax_percent: 23 }]);
ok('a refund for a shipped order is recorded', r1.rows?.[0]?.value?.duplicate === false && Number(r1.rows[0].value.amount_gross) === 49.99, r1.err);
const r1again = await refund('RF-1', 'WC-1', [{ sku: 'MUG-1', qty: 1, line_gross: 49.99, line_net: 40.64, tax_percent: 23 }]);
ok('the same refund sent twice is recorded once', r1again.rows?.[0]?.value?.duplicate === true && (await one(`select count(*)::int n from public.order_refunds`))[0].n === 1, r1again.err);
const reuse = await refund('RF-1', 'WC-1', [{ sku: 'MUG-1', qty: 1, line_gross: 10, tax_percent: 23 }]);
ok('the same refund number with other lines is refused', reuse.hint === 'idempotency_key_reuse', reuse.err);
const tooMany = await refund('RF-2', 'WC-1', [{ sku: 'MUG-1', qty: 2, line_gross: 1, tax_percent: 23 }]);
ok('more units refunded than ordered is refused', tooMany.hint === 'refund_exceeds_order', tooMany.err);
const tooMuch = await refund('RF-3', 'WC-1', [{ sku: 'MUG-1', qty: 0, line_gross: 50.00, tax_percent: 23 }]);
ok('more money refunded than was paid for the line is refused (99.98 paid, 49.99 already back)', tooMuch.hint === 'refund_exceeds_order', tooMuch.err);
const notOnOrder = await refund('RF-4', 'WC-2', [{ sku: 'CUP-1', qty: 1, line_gross: 1, tax_percent: 23 }]);
ok('a product that is not on the order cannot be refunded', notOnOrder.hint === 'refund_exceeds_order', notOnOrder.err);
const noPrice = await refund('RF-5', 'WC-2', [{ sku: 'MUG-1', qty: 1 }]);
ok('a refund line needs an amount', noPrice.hint === 'validation_failed', noPrice.err);
const unknownOrder = await refund('RF-6', 'WC-404', [{ sku: 'MUG-1', qty: 1, line_gross: 1, tax_percent: 23 }]);
ok('a refund for an unknown order is refused', unknownOrder.hint === 'not_found', unknownOrder.err);
const badRef = await refund('WC-7', 'WC-1', [{ sku: 'MUG-1', qty: 1, line_gross: 1, tax_percent: 23 }]);
ok('a refund number must start with RF-', badRef.hint === 'validation_failed', badRef.err);
const customerRefund = await runAs(owner, 'aal1', `select public.bridge_create_refund($1,'RF-9','WC-1',now(),'[]'::jsonb)`, [connA]);
ok('only the bridge (service role) can record a shop refund', !!customerRefund.err);
const directInsert = await runAs(owner, 'aal1', `insert into public.order_refunds (org_id, order_id, product_id, external_ref, amount_net, amount_gross, tax_percent, request_hash) values ($1,$2,$3,'RF-X',0,0,23,'x')`, [orgA, wc1, mug]);
ok('nobody writes refunds directly', !!directInsert.err);

// The refund reaches us now (December 2026 in this test run): it lands in the month it arrives, never back in November.
const now = (await one(`select to_char(now() at time zone 'Europe/Warsaw', 'YYYY-MM-01') m, to_char((date_trunc('month', now() at time zone 'Europe/Warsaw') + interval '1 month - 1 day'), 'YYYY-MM-DD') e`))[0];
const cur = await stmt(owner, 'aal1', orgA, now.m, now.e);
ok('a refund counts in the month it reaches us', Number(cur.rows?.[0]?.v?.totals?.refunds_gross) === 49.99 && cur.rows[0].v.totals.refunds === 1, cur.err);
ok('refund amounts are negative lines and positive totals', cur.rows[0].v.lines.some((x) => x.type === 'refund' && Number(x.gross) === -49.99 && Number(x.net) === -40.64));
const novAfter = await stmt(owner, 'aal1', orgA, '2026-11-01', '2026-11-30');
ok('November did not change when the refund arrived', Number(novAfter.rows[0].v.totals.refunds_gross) === 0 && Number(novAfter.rows[0].v.totals.sales_gross) === 99.98);

// Manual orders may carry a price too.
const manual = await runAs(admin, 'aal2', `select public.create_order($1,'M-1',$2::jsonb,null,$3::jsonb) v`, [orgA, JSON.stringify(ship), JSON.stringify([{ sku: 'MUG-1', qty: 1, line_gross: 10, tax_percent: 23 }])]);
ok('a manual order made by staff keeps its optional price', !manual.err && (await one(`select l.line_net from public.order_lines l join public.orders o on o.id=l.order_id where o.external_ref='M-1'`))[0].line_net === '8.13', manual.err);

// Who may see money.
ok('the finance role reads the statement', !(await stmt(finance, 'aal1', orgA, '2026-11-01', '2026-11-30')).err);
ok('the operations role does not', !!(await stmt(ops, 'aal1', orgA, '2026-11-01', '2026-11-30')).err);
ok('another seller does not', !!(await stmt(other, 'aal1', orgA, '2026-11-01', '2026-11-30')).err);
ok('warehouse staff do not', !!(await stmt(warehouse, 'aal1', orgA, '2026-11-01', '2026-11-30')).err);
ok('admin without a second factor does not', !!(await stmt(admin, 'aal1', orgA, '2026-11-01', '2026-11-30')).err);
ok('support with a second factor does', !(await stmt(support, 'aal2', orgA, '2026-11-01', '2026-11-30')).err);
ok('more than 400 days at once is refused', !!(await stmt(owner, 'aal1', orgA, '2025-01-01', '2026-11-30')).err);
const finRefund = await runAs(owner, 'aal1', 'select count(*)::int n from public.order_refunds');
const opsRefund = await runAs(ops, 'aal1', 'select count(*)::int n from public.order_refunds');
ok('refund rows are readable by the owner but not by the operations role', finRefund.rows?.[0]?.n === 1 && opsRefund.rows?.[0]?.n === 0);

// Staff overview.
const ovAdmin = await runAs(admin, 'aal2', `select public.finance_overview('2026-11-01','2026-11-30') v`);
const rowA = ovAdmin.rows?.[0]?.v?.sellers?.find((x) => x.org_id === orgA);
ok('the finance overview lists every seller with the same totals as the statement', rowA && JSON.stringify(rowA.totals) === JSON.stringify(t), ovAdmin.err);
ok('admins see label cost against what was billed', rowA && rowA.labels && rowA.labels.labels === 0);
const ovSupport = await runAs(support, 'aal2', `select public.finance_overview('2026-11-01','2026-11-30') v`);
ok('support sees the overview without our label cost', ovSupport.rows?.[0]?.v?.sellers?.find((x) => x.org_id === orgA)?.labels === null, ovSupport.err);
ok('warehouse staff cannot open the overview', !!(await runAs(warehouse, 'aal1', `select public.finance_overview('2026-11-01','2026-11-30')`)).err);
ok('sellers cannot open the overview', !!(await runAs(owner, 'aal1', `select public.finance_overview('2026-11-01','2026-11-30')`)).err);

const months = await runAs(owner, 'aal1', 'select public.seller_money_months($1, 12) v', [orgA]);
ok('the chart gets 12 months, oldest first, ending with this month', months.rows?.[0]?.v?.length === 12 && months.rows[0].v[11].month === now.m.slice(0, 7), months.err);

// Closing a month.
ok('support cannot close a month', !!(await runAs(support, 'aal2', `select public.close_money_month('2026-11-01', $1)`, [orgA])).err);
ok('a month that has not ended cannot be closed', !!(await runAs(admin, 'aal2', `select public.close_money_month($1::date, $2)`, [now.m, orgA])).err);
const close = await runAs(admin, 'aal2', `select public.close_money_month('2026-11-01', $1) v`, [orgA]);
ok('an admin closes November', close.rows?.[0]?.v?.closed === 1, close.err);
ok('closing twice is refused', !!(await runAs(admin, 'aal2', `select public.close_money_month('2026-11-01', $1)`, [orgA])).err);
await charge('adjustment', 3.00, 'pending', 'production', '2026-11-20 10:00:00+00', 'late correction');
const frozen = await stmt(owner, 'aal1', orgA, '2026-11-01', '2026-11-30');
ok('a closed month reads exactly as it was closed', frozen.rows?.[0]?.v?.closed === true && JSON.stringify(frozen.rows[0].v.totals) === JSON.stringify(t) && !('changed_since_close' in frozen.rows[0].v), frozen.err);
const frozenStaff = await stmt(admin, 'aal2', orgA, '2026-11-01', '2026-11-30');
ok('staff are told when something changed after the close', frozenStaff.rows?.[0]?.v?.changed_since_close === true && Number(frozenStaff.rows[0].v.live_totals.fees_net) === 21.7, frozenStaff.err);
ok('a reopen needs a reason', !!(await runAs(admin, 'aal2', `select public.reopen_money_month($1,'2026-11-01','')`, [orgA])).err);
const reopen = await runAs(admin, 'aal2', `select public.reopen_money_month($1,'2026-11-01','Late label correction')`, [orgA]);
ok('an admin reopens the month and it reads live again', !reopen.err && (await stmt(owner, 'aal1', orgA, '2026-11-01', '2026-11-30')).rows[0].v.closed === false, reopen.err);
const audits = await one(`select action from public.audit_log where action like 'money.%' order by id`);
ok('closing and reopening are in the audit log', audits.map((x) => x.action).join(',') === 'money.close_month,money.reopen_month');
const closeAll = await runAs(admin, 'aal2', `select public.close_money_month('2026-10-01') v`);
ok('closing a month for every seller closes each active seller once', closeAll.rows?.[0]?.v?.closed === 2 + (await one(`select count(*)::int n from public.organizations where status='active' and id not in ($1,$2)`, [orgA, orgB]))[0].n, closeAll.err);

// Prices sent late (v1.4): orders sent before the shop shared prices get them, once, and a recorded price never changes.
await shopOrder('WC-P1', [{ sku: 'MUG-1', qty: 2 }]);
const setPrices = (order, ls) => service('select public.bridge_set_order_prices($1,$2,$3::jsonb) value', [connA, order, JSON.stringify(ls)]);
const p1 = await setPrices('WC-P1', [{ sku: 'MUG-1', qty: 2, line_gross: '99.98', tax_percent: '23', currency: 'PLN' }]);
ok('a late price fills a line that had none', p1.rows?.[0]?.value?.priced === 1, p1.err);
const lp = (await one(`select l.line_gross::text g, l.line_net::text n from public.order_lines l join public.orders o on o.id=l.order_id where o.external_ref='WC-P1'`))[0];
ok('the late price is stored with net worked out from VAT', lp.g === '99.98' && lp.n === '81.28', JSON.stringify(lp));
const p2 = await setPrices('WC-P1', [{ sku: 'MUG-1', qty: 2, line_gross: '1.00', tax_percent: '23' }]);
const lp2 = (await one(`select l.line_gross::text g from public.order_lines l join public.orders o on o.id=l.order_id where o.external_ref='WC-P1'`))[0];
ok('a recorded price is never changed', p2.rows?.[0]?.value?.priced === 0 && p2.rows[0].value.already_priced === 1 && lp2.g === '99.98', p2.err);
const pq = await setPrices('WC-2', [{ sku: 'MUG-1', qty: 5, line_gross: '1.00', tax_percent: '23' }]);
ok('a late price must be for the whole order line (same quantity)', pq.hint === 'validation_failed', pq.err);
const pu = await setPrices('WC-404', [{ sku: 'MUG-1', qty: 1, line_gross: '1.00', tax_percent: '23' }]);
ok('a late price for an unknown order is refused', pu.hint === 'not_found', pu.err);
const pc = await runAs(owner, 'aal1', `select public.bridge_set_order_prices($1,'WC-P1','[]'::jsonb)`, [connA]);
ok('only the bridge (service role) can set late prices', !!pc.err);

await db.exec('rollback');
await db.close();
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
