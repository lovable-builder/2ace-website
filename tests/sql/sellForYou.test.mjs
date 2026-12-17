import { ROOT } from '../lib/root.mjs';
import { PGlite } from '@electric-sql/pglite';
import fs from 'node:fs';
const dir = ROOT + '/supabase/migrations/';
const db = new PGlite();
let pass = 0, fail = 0;
const ok = (name, cond, extra = '') => { cond ? pass++ : fail++; console.log((cond ? 'PASS ' : 'FAIL ') + name + (cond || !extra ? '' : '  -> ' + extra)); };

await db.exec(`
create role anon nologin; create role authenticated nologin; create role service_role nologin;
create schema auth;
create table auth.users (id uuid primary key default gen_random_uuid(), email text, raw_user_meta_data jsonb, aud text, role text, instance_id uuid);
`);
await db.exec(`create function auth.uid() returns uuid language sql stable as $$ select (nullif(current_setting('request.jwt.claims', true), '')::jsonb->>'sub')::uuid $$;
create function auth.jwt() returns jsonb language sql stable as $$ select coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb, '{}'::jsonb) $$;
grant usage on schema auth to anon, authenticated, service_role; grant usage on schema public to anon, authenticated, service_role;
grant select on auth.users to service_role;
alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
alter default privileges in schema public grant all on sequences to anon, authenticated, service_role;`);
await db.exec(`create schema storage;
create table storage.buckets (id text primary key, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);
create table storage.objects (id uuid primary key default gen_random_uuid(), bucket_id text, name text, owner uuid, created_at timestamptz default now());
alter table storage.objects enable row level security;
create function storage.foldername(name text) returns text[] language sql immutable as $$ select (string_to_array(name, '/'))[1:array_length(string_to_array(name, '/'), 1) - 1] $$;
grant usage on schema storage to anon, authenticated, service_role; grant all on storage.objects, storage.buckets to authenticated, service_role;`);
for (const f of fs.readdirSync(dir).sort()) { if (f.includes('logos')) continue; await db.exec(fs.readFileSync(dir + f, 'utf8')); }
await db.exec(fs.readFileSync(new URL('./ain-helpers.sql', import.meta.url), 'utf8'));
await db.exec("update public.wms_settings set value='off'");   // these suites test the classic two-step flow; auto mode has its own suite

const as = async (uid, aal, q, params = []) => {
  await db.exec('savepoint s');
  try {
    await db.exec('set local role authenticated');
    await db.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify({ sub: uid, role: 'authenticated', aal })]);
    const r = await db.query(q, params); return { rows: r.rows };
  } catch (e) { return { err: e.message }; }
  finally { await db.exec('rollback to savepoint s'); await db.exec('reset role'); }
};
// Same, but keeps the changes (for steps that build state).
const run = async (uid, aal, q, params = []) => {
  await db.exec('savepoint s');
  try {
    await db.exec('set local role authenticated');
    await db.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify({ sub: uid, role: 'authenticated', aal })]);
    const r = await db.query(q, params); await db.exec('reset role'); await db.exec('release savepoint s'); return { rows: r.rows };
  } catch (e) { await db.exec('rollback to savepoint s'); await db.exec('reset role'); return { err: e.message }; }
};
const asAnon = async (q) => { await db.exec('savepoint s'); try { await db.exec('set local role anon'); await db.query(`select set_config('request.jwt.claims','{"role":"anon"}',true)`); return { rows: (await db.query(q)).rows }; } catch (e) { return { err: e.message }; } finally { await db.exec('rollback to savepoint s'); await db.exec('reset role'); } };
const one = async (q, p = []) => (await db.query(q, p)).rows;

await db.exec('begin');
const mk = async (email, meta = {}) => (await one(`insert into auth.users (email, raw_user_meta_data, aud, role) values ($1, $2, 'authenticated','authenticated') returning id`, [email, JSON.stringify(meta)]))[0].id;
const admin = await mk('adm@t.pl'), wh = await mk('wh@t.pl'), ua = await mk('a@t.pl', { company: 'Org A' }), ub = await mk('b@t.pl', { company: 'Org B' }), uc = await mk('c@t.pl', { company: 'Org C' });
await db.query(`insert into public.staff_users (user_id, role) values ($1,'admin'), ($2,'warehouse')`, [admin, wh]);
const orgOf = async (u) => (await one(`select org_id from public.members where user_id=$1`, [u]))[0].org_id;
const orgA = await orgOf(ua), orgB = await orgOf(ub), orgC = await orgOf(uc);
await db.query(`update public.organizations set status='active'`);
const call = (u, aal, sql, p) => run(u, aal, sql, p);
const A = (sql, p) => call(admin, 'aal2', sql, p);
const raw = async (q, p = []) => { await db.exec('savepoint r'); try { const r = await db.query(q, p); await db.exec('release savepoint r'); return { rows: r.rows }; } catch (e) { await db.exec('rollback to savepoint r'); return { err: e.message }; } };
let gtinN = 300000;
const mkGtin = () => { const b = '590' + String(++gtinN).padStart(9, '0'); let s = 0; for (let i = 0; i < 12; i++) s += +b[i] * (i % 2 ? 3 : 1); return b + ((10 - s % 10) % 10); };
const prod = async (u, org, sku, name) => (await call(u, 'aal1', 'select public.create_product($1,$2,$3,$4) id', [org, sku, name, mkGtin()])).rows?.[0]?.id;
const ainOf = async (p) => (await one('select internal_code from public.products where id=$1', [p]))[0].internal_code;

const pa = await prod(ua, orgA, 'LAMP-1', 'Desk lamp'), pa2 = await prod(ua, orgA, 'MUG-1', 'Mug'), pb = await prod(ub, orgB, 'CASE-1', 'Phone case');
ok('products created', !!pa && !!pa2 && !!pb);
const bin = (await one(`insert into public.locations (code, kind) values ('SY-01','bin') returning id`))[0].id;
await one(`insert into public.stock_levels (org_id, product_id, location_id, on_hand) values ($1,$2,$3,10), ($1,$4,$3,4), ($5,$6,$3,7)`, [orgA, pa, bin, pa2, orgB, pb]);

// --- service plan ---
ok('a seller on the warehouse service cannot propose prices', !!(await call(ua, 'aal1', 'select public.propose_sell_terms($1, 120)', [pa])).err);
ok('only an admin changes the service plan', !!(await call(wh, 'aal2', `select public.admin_set_service_plan($1,'sell_for_you')`, [orgA])).err && !!(await call(ua, 'aal2', `select public.admin_set_service_plan($1,'sell_for_you')`, [orgA])).err);
ok('an admin switches A and B to We sell for you', !(await A(`select public.admin_set_service_plan($1,'sell_for_you')`, [orgA])).err && !(await A(`select public.admin_set_service_plan($1,'sell_for_you')`, [orgB])).err);

// --- sell terms ---
const prop = await call(ua, 'aal1', 'select public.propose_sell_terms($1, 120) t', [pa]);
ok('the seller proposes a minimum price', !prop.err && prop.rows[0].t.status === 'proposed' && Number(prop.rows[0].t.min_gross) === 120, prop.err);
ok('a seller cannot propose for another seller\'s product', !!(await call(ub, 'aal1', 'select public.propose_sell_terms($1, 50)', [pa])).err);
ok('a minimum of 0 is refused', !!(await call(ua, 'aal1', 'select public.propose_sell_terms($1, 0)', [pa])).err);
ok('the seller cannot approve', !!(await call(ua, 'aal2', `select public.admin_set_sell_terms($1, 25, 120, 149.99, 'approved')`, [pa])).err);
ok('the rate is 25 or 30 only', !!(await A(`select public.admin_set_sell_terms($1, 20, 120, 149.99, 'approved')`, [pa])).err);
ok('the shop price cannot be below the minimum', !!(await A(`select public.admin_set_sell_terms($1, 25, 120, 99, 'approved')`, [pa])).err);
ok('approving needs a shop price', !!(await A(`select public.admin_set_sell_terms($1, 25, 120, null, 'approved')`, [pa])).err);
ok('an admin approves A\'s lamp at 149.99', !(await A(`select public.admin_set_sell_terms($1, 25, 120, 149.99, 'approved')`, [pa])).err);
ok('an admin approves B\'s case at 30%', !(await A(`select public.admin_set_sell_terms($1, 30, 30, 39.99, 'approved')`, [pb])).err);
ok('the seller sees their own terms, not others', (await call(ua, 'aal1', 'select count(*)::int n from public.sell_terms')).rows[0].n === 1);
const up = await call(ua, 'aal1', 'select public.propose_sell_terms($1, 160) t', [pa]);
ok('raising the minimum above the shop price sends it back to proposed', !up.err && up.rows[0].t.status === 'proposed' && up.rows[0].t.shop_gross === null, up.err);
await A(`select public.admin_set_sell_terms($1, 25, 160, 179.99, 'approved')`, [pa]);

// --- the feed to Base ---
const feed = (await one('select public.base_feed() f'))[0].f;
const lamp = feed.find((x) => x.product_id === pa);
ok('the feed has approved products only', feed.length === 2 && !feed.find((x) => x.product_id === pa2));
ok('the feed sends the AIN, the shop price and the sellable stock', lamp.ain === await ainOf(pa) && Number(lamp.price) === 179.99 && lamp.stock === 10);
ok('the feed is for the sync only', !!(await call(admin, 'aal2', 'select public.base_feed()')).err);
await one('select public.base_mark_product($1, 9001, 10, 179.99)', [pa]);
await A(`select public.admin_set_sell_terms($1, 25, 160, 179.99, 'stopped')`, [pa]);
const feed2 = (await one('select public.base_feed() f'))[0].f;
ok('a stopped product stays in the feed with stock 0, so its offer ends', feed2.find((x) => x.product_id === pa)?.stock === 0);
await A(`select public.admin_set_sell_terms($1, 25, 160, 179.99, 'approved')`, [pa]);

// --- Allegro orders ---
const aA = await ainOf(pa), aB = await ainOf(pb), aA2 = await ainOf(pa2);
const order = (id, products, extra = {}) => ({ order_id: id, external_order_id: 'AL-' + id, order_source: 'allegro', email: 'jan@example.pl', phone: '+48 600 100 200',
  delivery_fullname: 'Jan Kowalski', delivery_address: 'ul. Długa 5', delivery_postcode: '00-001', delivery_city: 'Warszawa', delivery_country_code: 'PL',
  delivery_method: 'Allegro Paczkomaty InPost', products, ...extra });
const imp = async (o) => (await raw('select public.base_import_order($1::jsonb) r', [JSON.stringify(o)]));
const r1 = await imp(order(501, [{ sku: aA, quantity: 2, price_brutto: 179.99, tax_rate: 23 }, { sku: aB.toLowerCase(), quantity: 1, price_brutto: 39.99, tax_rate: 23 }],
  { delivery_point_id: 'WAW01M', delivery_point_name: 'Paczkomat WAW01M' }));
ok('an Allegro order with two sellers becomes two warehouse orders', !r1.err && r1.rows[0].r.orders.length === 2, r1.err);
const made = await one(`select org_id, external_ref, channel, sales_channel, ship_point_id, base_order_id from public.orders where base_order_id = 501 order by external_ref`);
ok('each order is tagged Allegro and keeps the locker', made.every((o) => o.channel === 'marketplace' && o.sales_channel === 'allegro' && o.ship_point_id === 'WAW01M') && made[0].external_ref === 'AL-501'.replace('AL-501', 'ALLEGRO-AL-501-1'));
const lines = await one(`select l.qty, l.line_gross::text g, l.line_net::text n from public.order_lines l join public.orders o on o.id = l.order_id where o.base_order_id = 501 and o.org_id = $1`, [orgA]);
ok('line price is the gross price × quantity, net from 23% VAT', lines.length === 1 && lines[0].qty === 2 && lines[0].g === '359.98' && lines[0].n === '292.67');
const again = await imp(order(501, [{ sku: aA, quantity: 2, price_brutto: 179.99, tax_rate: 23 }]));
ok('importing the same order again creates nothing', again.rows[0].r.duplicate === true && (await one('select count(*)::int n from public.orders where base_order_id = 501'))[0].n === 2);
const r2 = await imp(order(502, [{ sku: aA, quantity: 1, price_brutto: 179.99, tax_rate: 23 }, { sku: aA, quantity: 1, price_brutto: 179.99, tax_rate: 23 }]));
ok('the same AIN twice becomes one line of 2', !r2.err && (await one(`select sum(l.qty)::int q, count(*)::int n from public.order_lines l join public.orders o on o.id = l.order_id where o.base_order_id = 502`))[0].q === 2);
const bad = await imp(order(503, [{ sku: '2A-999999', quantity: 1, price_brutto: 10, tax_rate: 23 }]));
ok('an unknown AIN creates no order and is listed for staff', bad.rows[0].r.problem?.includes('Unknown AIN') && (await one('select count(*)::int n from public.orders where base_order_id = 503'))[0].n === 0
  && (await one('select problem from public.base_order_issues where base_order_id = 503'))[0].problem.includes('2A-999999'));
const notOk = await imp(order(504, [{ sku: aA2, quantity: 1, price_brutto: 20, tax_rate: 23 }]));
ok('a product that is not approved is not sold', notOk.rows[0].r.problem?.includes('not approved'));
const mixed = await imp(order(505, [{ sku: aA, quantity: 1, price_brutto: 179.99, tax_rate: 23 }, { sku: '2A-999999', quantity: 1, price_brutto: 10, tax_rate: 23 }]));
ok('one bad line holds the whole order (nothing half-imported)', !!mixed.rows[0].r.problem && (await one('select count(*)::int n from public.orders where base_order_id = 505'))[0].n === 0);
await A(`select public.admin_set_sell_terms($1, 25, 15, 19.99, 'approved')`, [pa2]);
const fixed = await imp(order(504, [{ sku: aA2, quantity: 1, price_brutto: 20, tax_rate: 23 }]));
ok('once fixed, the retried order imports and the issue closes', !fixed.err && fixed.rows[0].r.orders?.length === 1 && (await one('select resolved_at is not null r from public.base_order_issues where base_order_id = 504'))[0].r);
ok('the import is for the sync only', !!(await call(admin, 'aal2', 'select public.base_import_order($1::jsonb)', [JSON.stringify(order(506, [{ sku: aA, quantity: 1, price_brutto: 1, tax_rate: 23 }]))])).err);
const reserved = (await one('select sum(reserved)::int r from public.stock_levels where product_id = $1', [pa]))[0].r;
ok('imported orders reserve stock, and the feed shows less', reserved === 4 && (await one('select public.base_feed() f'))[0].f.find((x) => x.product_id === pa).stock === 6);

// --- the Allegro label and "sent" back to Base ---
const parts = await one(`select id, org_id from public.orders where base_order_id = 501 order by external_ref`);
const lbl = async (o, path) => { await one(`insert into storage.objects (bucket_id, name) values ('labels', $1)`, [path]);
  return raw(`select public.attach_base_label($1, $2, array['TRK1'], 'allegrokurier', 77, $3, 'warehouse') r`, [o.id, path, wh]); };
const path0 = `${parts[0].org_id}/${parts[0].id}/11111111-1111-1111-1111-111111111111.pdf`;
const l1 = await lbl(parts[0], path0);
const own = await one(`select tracking_numbers, carrier_name, uploaded_by from public.own_labels where order_id = $1 and voided_at is null`, [parts[0].id]);
ok('the Allegro label is attached like an own label, so the order can ship', !l1.err && own[0]?.carrier_name === 'Allegro: allegrokurier' && own[0].tracking_numbers[0] === 'TRK1'
  && (await one('select label_source, base_package_id::int p from public.orders where id = $1', [parts[0].id]))[0].p === 77, l1.err);
ok('a label file in another order\'s folder is refused', !!(await lbl(parts[1], `${parts[0].org_id}/${parts[0].id}/22222222-2222-2222-2222-222222222222.pdf`)).err);
const again2 = await lbl(parts[0], `${parts[0].org_id}/${parts[0].id}/33333333-3333-3333-3333-333333333333.pdf`);
ok('pressing again replaces the label and hands back the old file to delete', again2.rows?.[0]?.r?.replaced_path === path0);
ok('a non-Allegro order cannot get an Allegro label', !!(await raw(`select public.attach_base_label(gen_random_uuid(), 'x', null, null, null, $1, 'warehouse')`, [wh])).err);
ok('staff cannot call it directly (only the checked staff function can)', !!(await call(wh, 'aal2', `select public.attach_base_label($1, 'x', null, null, null, $2, 'warehouse')`, [parts[0].id, wh])).err);
await one(`update public.orders set status = 'shipped', shipped_at = now() where id = $1`, [parts[0].id]);
ok('a split Allegro order is not "sent" while one part is still here', !(await one('select public.base_orders_to_mark_sent() id')).some((r) => Number(r.id) === 501));
await one(`update public.orders set status = 'shipped', shipped_at = now() where id = $1`, [parts[1].id]);
ok('once every part has shipped it is reported to Base', (await one('select public.base_orders_to_mark_sent() id')).some((r) => Number(r.id) === 501));
await one('select public.base_mark_sent(501)');
ok('and only once', !(await one('select public.base_orders_to_mark_sent() id')).some((r) => Number(r.id) === 501));

// --- settings ---
ok('switching the connection on needs the catalog details', !!(await A(`select public.admin_set_base_settings('{"enabled":true}'::jsonb)`)).err);
ok('an admin fills in the connection and switches it on', !(await A(`select public.admin_set_base_settings('{"inventory_id":"11","price_group_id":"22","warehouse_key":"bl_33","enabled":true}'::jsonb)`)).err);
ok('a warehouse worker cannot change it', !!(await call(wh, 'aal2', `select public.admin_set_base_settings('{"enabled":false}'::jsonb)`)).err);
await one('select public.base_report_run(true, null, 1700000000)');
ok('a clean run moves the order cursor', (await one('select orders_from::bigint f from public.base_settings'))[0].f === '1700000000' || Number((await one('select orders_from f from public.base_settings'))[0].f) === 1700000000);

await db.exec('rollback');
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
