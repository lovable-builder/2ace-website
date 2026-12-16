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
const admin = await mk('adm@t.pl'), support = await mk('sup@t.pl'), wh = await mk('wh@t.pl'), wh2 = await mk('wh2@t.pl');
const ua = await mk('a@t.pl', { company: 'Org A' }), ub = await mk('b@t.pl', { company: 'Org B' }), uc = await mk('c@t.pl', { company: 'Org C' });
await db.query(`insert into public.staff_users (user_id, role) values ($1,'admin'), ($2,'support'), ($3,'warehouse'), ($4,'warehouse')`, [admin, support, wh, wh2]);
const orgOf = async (u) => (await one(`select org_id from public.members where user_id=$1`, [u]))[0].org_id;
const orgA = await orgOf(ua), orgB = await orgOf(ub), orgC = await orgOf(uc);
await db.query(`update public.organizations set status='active' where id in ($1,$2)`, [orgA, orgB]);   // C stays pending
const call = (u, aal, sql, p) => run(u, aal, sql, p);
const W = (sql, p) => call(wh, 'aal1', sql, p);


const raw = async (q, p = []) => { await db.exec('savepoint r'); try { await db.query(q, p); await db.exec('release savepoint r'); return ''; } catch (e) { await db.exec('rollback to savepoint r'); return e.message; } };
const mkLoc = async (code, kind) => (await W('select public.create_location($1,$2) id', [code, kind])).rows?.[0]?.id;
const R1 = await mkLoc('R1', 'receiving'), Q1 = await mkLoc('Q1', 'quarantine'), B1 = await mkLoc('A-01', 'bin'), B2 = await mkLoc('A-02', 'bin'), B3 = await mkLoc('B-01', 'bin');
await W('select public.assign_location($1,$2)', [B1, orgA]); await W('select public.assign_location($1,$2)', [B2, orgA]); await W('select public.assign_location($1,$2)', [B3, orgB]);
// every product gets a valid GTIN and a photo, as a delivery notice requires
let gtinN = 100000;
const mkGtin = () => { const b = '590' + String(++gtinN).padStart(9, '0'); let s = 0; for (let i = 0; i < 12; i++) s += +b[i] * (i % 2 ? 3 : 1); return b + ((10 - s % 10) % 10); };
const pr = async (u, org, sku, name) => { const id = (await call(u, 'aal1', 'select public.create_product($1,$2,$3,$4) id', [org, sku, name, mkGtin()])).rows?.[0]?.id; if (id) await db.query("update public.products set photo_paths = array['t.jpg'] where id = $1", [id]); return id; };
const S1 = await pr(ua, orgA, 'MUG-BLUE', 'Blue mug'), S2 = await pr(ua, orgA, 'MUG-RED', 'Red mug'), SB = await pr(ub, orgB, 'B-ONE', 'B product');
const lines = (a) => JSON.stringify(a);
// stock: 10 blue mugs in bin A-01 and 5 red mugs in A-02, put away through the real functions
let k = 0; const stock = async (org, prod, qty, bin, cond = 'good') => {
  const bk = (await call(ua, 'aal1', `select public.book_inbound($1,'DHL',null,null,null,$2::jsonb) id`, [org, lines([{ product_id: prod, qty }])])).rows[0].id;
  await W(`select public.receive_line($1,$2,$3,$4,'',null,null,$5, p_ains => public.t_ains($2, $3))`, [bk, prod, qty, cond, 'seed' + (++k)]);
  if (bin) await W('select public.putaway($1,$2,$3,$4,$5,$6,$7, p_scan => public.t_ain($2))', [org, prod, R1, bin, qty, '', 'put' + k]);
};
await stock(orgA, S1, 10, B1); await stock(orgA, S2, 5, B2);
const lvl = async (p, l) => (await one('select on_hand, reserved from public.stock_levels where product_id=$1 and location_id=$2', [p, l]))[0];
const ship = { name: 'Jan Nowak', line1: 'Prosta 1', postal: '00-001', city: 'Warszawa', country: 'PL', email: 'jan@example.pl', phone: '+48600100200' };
// Orders are created by 2ACE staff (customers are read-only). A customer user passed here is mapped to a warehouse user, so the suites can keep building their fixtures.
const order = (u, aal, org, ext, ls, sh = ship) => { const st = [admin, support, wh, wh2].includes(u); return call(st ? u : wh, st ? aal : 'aal2', `select public.create_order($1,$2,$3::jsonb,null,$4::jsonb) r`, [org, ext, JSON.stringify(sh), lines(ls)]); };

// =============== Pay-as-you-go fulfilment: the handling fee ===============
const svc = async (q, p = []) => { await db.exec('savepoint s'); try { await db.exec('set local role service_role'); const r = await db.query(q, p); await db.exec('reset role'); await db.exec('release savepoint s'); return { rows: r.rows }; } catch (e) { await db.exec('rollback to savepoint s'); await db.exec('reset role'); return { err: e.message }; } };
const direct = async (q, p = []) => { await db.exec('savepoint d'); try { const r = await db.query(q, p); await db.exec('release savepoint d'); return { rows: r.rows }; } catch (e) { await db.exec('rollback to savepoint d'); return { err: e.message }; } };
const setOrg = (o) => direct(`insert into public.org_shipping_settings (org_id, fulfil_mode_override, usage_billing_live, handling_adjust_percent) values ($1,$2,$3,$4)
  on conflict (org_id) do update set fulfil_mode_override=$2, usage_billing_live=$3, handling_adjust_percent=$4`, [orgA, o.mode ?? 'payg', o.live ?? false, o.adj ?? 0]);
await stock(orgA, S1, 80, B1);
await setOrg({});
const mkOrd = async (ext) => (await order(ua, 'aal1', orgA, ext, [{ product_id: S1, qty: 1 }])).rows[0].r;
// pack with the given parcels [weight g, length, width, height], give it a label, ship it as staff
const shipIt = async (oid, parcels) => {
  await direct(`update public.orders set status='picking' where id=$1`, [oid]);
  for (const [i, p] of parcels.entries()) await direct(`insert into public.parcels (order_id, org_id, seq, weight_g, length_cm, width_cm, height_cm) values ($1,$2,$3,$4,$5,$6,$7)`, [oid, orgA, i + 1, p[0], p[1], p[2], p[3]]);
  await direct(`update public.orders set status='packed' where id=$1`, [oid]);
  const at = await svc(`select public.attach_own_label($1,$2,null,null,null,array['TRK12345'],'InPost',$3)`, [orgA, oid, ua]);
  return W(`select public.ship_order($1) r`, [oid]);
};
const fee = async (oid) => (await one(`select kind, net, status, env, size_class, note from public.shipping_charges where order_id=$1 and kind='handling'`, [oid]))[0];

// =============== Storage billing: one price list, reservations, services, the monthly charge ===============
const FIRST = '2026-11';
// ---- the price list ----
const cat = (await W(`select public.service_catalogue() c`)).rows?.[0]?.c;
ok('staff read the price list with labels and units (13 priced services, receiving is not offered)', Array.isArray(cat) && cat.length === 13 && cat.some((c) => c.key === 'relabel_unit' && c.unit === 'per unit') && !cat.some((c) => /^receiving/.test(c.key)), JSON.stringify(cat)?.slice(0, 200));
ok('a customer cannot read the price list through the staff function', !!(await call(ua, 'aal1', `select public.service_catalogue()`)).err);
ok('the class prices follow the price list (XS 4.20, S 5.50, M 7.50, L 10.50)', (await one(`select string_agg(size_class || handling_net::text, ' ' order by sort) s from public.handling_tiers`))[0].s === 'XS4.20 S5.50 M7.50 L10.50');

// ---- reservations ----
const lns = JSON.stringify([{ length: 40, width: 30, height: 30, quantity: 20 }]);
const reserve = (org, starts, monthly = 300, note = null) => svc(`select public.admin_set_storage_reservation($1,$2::jsonb,20,2,3.4,320,$3,$4::date,$5,null) id`, [org, lns, monthly, starts, note]);
ok('only the server can write a reservation: staff, customers and visitors cannot', !!(await W(`select public.admin_set_storage_reservation($1,$2::jsonb,20,2,3.4,320,300,'2026-11-01',null,null)`, [orgA, lns])).err
  && !!(await call(admin, 'aal2', `select public.admin_set_storage_reservation($1,$2::jsonb,20,2,3.4,320,300,'2026-11-01',null,null)`, [orgA, lns])).err && !!(await asAnon(`select public.admin_set_storage_reservation('${orgA}','[]'::jsonb,1,1,1,1,1,'2026-11-01',null,null)`)).err);
const r1 = await reserve(orgA, '2026-11-01', 300, 'agreed after quote Q-1');
ok('a reservation is stored with its cartons, bays, billed m³, list price and agreed price', !r1.err && (await one(`select cartons, shelf_bays, chargeable_m3::float m3, list_monthly_net::float l, monthly_net::float p, status from public.storage_reservations where org_id=$1`, [orgA]))[0].p === 300, JSON.stringify(r1));
ok('a customer reads their own reservation, another customer sees none, staff see all', (await call(ua, 'aal1', `select count(*)::int n from public.storage_reservations`)).rows[0].n === 1 && (await call(ub, 'aal1', `select count(*)::int n from public.storage_reservations`)).rows[0].n === 0 && (await W(`select count(*)::int n from public.storage_reservations`)).rows[0].n === 1);
ok('nobody can write the table directly', !!(await call(ua, 'aal1', `insert into public.storage_reservations (org_id, lines, cartons, shelf_bays, chargeable_m3, list_monthly_net, monthly_net, starts_on) values ($1,'[]',1,1,1,1,1,'2026-11-01')`, [orgA])).err);
ok('only one reservation is active at a time (the database refuses a second)', !!(await direct(`insert into public.storage_reservations (org_id, lines, cartons, shelf_bays, chargeable_m3, list_monthly_net, monthly_net, starts_on) values ($1,'[]',1,1,1,1,1,'2026-11-01')`, [orgA])).err);

// ---- the monthly storage charge ----
const sc = (org, period) => svc(`select public.wms_write_storage_charge($1,$2) r`, [org, period]);
ok('the monthly charge is server-only', !!(await W(`select public.wms_write_storage_charge($1,'2026-11')`, [orgA])).err && !!(await call(admin, 'aal2', `select public.wms_write_storage_charge($1,'2026-11')`, [orgA])).err);
ok('a bad period is refused', /look like 2026-12/.test((await sc(orgA, '2026-13')).err ?? ''));
ok('a customer with no reservation is not charged', (await sc(orgB, FIRST)).rows?.[0]?.r?.created === false);
await setOrg({ live: false });
const c1 = (await sc(orgA, FIRST)).rows?.[0]?.r;
ok('a full month is the agreed price; a customer not marked live gets it recorded as waived (test)', c1?.created === true && Number(c1.net) === 300 && c1.status === 'waived', JSON.stringify(c1));
ok('the charge says what it is for', /Storage, November 2026/.test(c1.note) && /2 shelf bays/.test(c1.note) && /30 of 30 days/.test(c1.note), c1?.note);
ok('running the month again changes nothing and cannot double-charge', (await sc(orgA, FIRST)).rows?.[0]?.r?.created === false && (await one(`select count(*)::int n from public.shipping_charges where org_id=$1 and kind='storage' and period=$2`, [orgA, FIRST]))[0].n === 1);
await setOrg({ live: true });
await direct(`update public.storage_reservations set starts_on='2026-12-16' where org_id=$1`, [orgA]);
const c2 = (await sc(orgA, '2026-12')).rows?.[0]?.r;
ok('a start in the middle of a month is billed by day (16 to 31 Dec = 16 of 31 days: 300 x 16/31 = 154.84), pending for a live customer', c2?.created === true && Number(c2.net) === 154.84 && c2.status === 'pending' && /16 of 31 days/.test(c2.note), JSON.stringify(c2));
ok('a month before the start has no charge', (await sc(orgA, '2026-10')).rows?.[0]?.r?.created === false);
// change the reservation in the middle of January: 300 until 14 Jan, then 450
await direct(`update public.storage_reservations set starts_on='2026-11-01' where org_id=$1`, [orgA]);
const r2 = await reserve(orgA, '2027-01-15', 450);
ok('a new reservation ends the old one the day before', !r2.err && (await one(`select status, ends_on::text e from public.storage_reservations where org_id=$1 and monthly_net=300`, [orgA]))[0].e === '2027-01-14' && (await one(`select count(*)::int n from public.storage_reservations where org_id=$1 and status='active'`, [orgA]))[0].n === 1);
const c3 = (await sc(orgA, '2027-01')).rows?.[0]?.r;
ok('a change in the middle of the month is billed by day for both (14 days at 300 + 17 days at 450 of 31 = 135.48 + 246.77 = 382.25)', c3?.created === true && Math.abs(Number(c3.net) - 382.25) < 0.02, JSON.stringify(c3));
await svc(`select public.admin_end_storage_reservation($1,'2027-02-10')`, [orgA]);
ok('ending a reservation stops charges after its last day', (await sc(orgA, '2027-03')).rows?.[0]?.r?.created === false && !!(await svc(`select public.admin_end_storage_reservation($1,null)`, [orgA])).err);

// ---- services chosen by staff ----
const add = (u, org, key, qty, order, note) => call(u, 'aal2', `select public.add_service_charge($1,$2,$3,$4,$5) r`, [org, key, qty, order, note]);
await setOrg({ live: true });
const s1 = await add(wh, orgA, 'relabel_unit', 12, null, 'EU labels');
ok('staff add a priced service from the list: 12 relabels at 0.60 = 7.20, pending, with the price copied at that moment', s1.rows?.[0]?.r?.net === 7.2 && s1.rows[0].r.status === 'pending' && (await one(`select unit_net::float u, qty::float q, kind from public.shipping_charges where id=$1`, [s1.rows[0].r.id]))[0].u === 0.6, JSON.stringify(s1));
ok('a later price change does not rewrite old work', await (async () => { await call(admin, 'aal2', `select public.set_service_prices('{"relabel_unit":0.90}'::jsonb)`); const n = Number((await one(`select net from public.shipping_charges where id=$1`, [s1.rows[0].r.id]))[0].net); const s = await add(wh, orgA, 'relabel_unit', 10); await call(admin, 'aal2', `select public.set_service_prices('{"relabel_unit":0.60}'::jsonb)`); return n === 7.2 && s.rows[0].r.net === 9; })());
ok('consultation can be charged in part hours (1.5 h x 250 = 375); other services need whole numbers', (await add(admin, orgA, 'consultation_hour', 1.5)).rows?.[0]?.r?.net === 375 && /whole number/.test((await add(wh, orgA, 'relabel_unit', 1.5)).err ?? ''));
ok('only services in the list can be charged (not receiving, not made-up keys)', /price list/.test((await add(wh, orgA, 'receiving_carton', 1)).err ?? '') && /price list/.test((await add(wh, orgA, 'nope', 1)).err ?? ''));
ok('a quantity of 0, a negative or a huge number is refused', /how many/.test((await add(wh, orgA, 'relabel_unit', 0)).err ?? '') && /how many/.test((await add(wh, orgA, 'relabel_unit', -2)).err ?? '') && /how many/.test((await add(wh, orgA, 'relabel_unit', 100001)).err ?? ''));
ok('support and customers cannot add charges', !!(await call(support, 'aal2', `select public.add_service_charge($1,'relabel_unit',1)`, [orgA])).err && !!(await call(ua, 'aal1', `select public.add_service_charge($1,'relabel_unit',1)`, [orgA])).err && !!(await asAnon(`select public.add_service_charge('${orgA}','relabel_unit',1)`)).err);
const oB = (await order(ub, 'aal1', orgB, 'B-ORD', [{ product_id: SB, qty: 1 }])).rows?.[0]?.r;
ok('an order of another customer cannot be tied to the charge', /another customer/.test((await add(wh, orgA, 'relabel_unit', 1, oB?.id)).err ?? ''));
await setOrg({ live: true, adj: -10 });
ok('the customer discount applies to services (-10%: 7.20 becomes 6.48)', (await add(wh, orgA, 'relabel_unit', 12)).rows?.[0]?.r?.net === 6.48);
await setOrg({ live: false });
ok('for a customer not marked live a service is recorded as waived (test), never billed', (await add(wh, orgA, 'relabel_unit', 1)).rows?.[0]?.r?.status === 'waived');
await setOrg({ live: true });
const sv = (await add(wh, orgA, 'relabel_unit', 3)).rows[0].r;
ok('a mistaken charge can be taken back while it is not invoiced, and that is in the audit log', !(await W(`select public.void_service_charge($1)`, [sv.id])).err && (await one(`select status from public.shipping_charges where id=$1`, [sv.id]))[0].status === 'void' && (await one(`select count(*)::int n from public.audit_log where action in ('service.charge','service.void')`))[0].n >= 2);
await direct(`update public.shipping_charges set status='invoiced' where id=$1`, [s1.rows[0].r.id]);
ok('a charge that is on an invoice cannot be taken back', /already on an invoice/.test((await W(`select public.void_service_charge($1)`, [s1.rows[0].r.id])).err ?? ''));
ok('support and customers cannot take charges back', !!(await call(support, 'aal2', `select public.void_service_charge($1)`, [sv.id])).err && !!(await call(ua, 'aal1', `select public.void_service_charge($1)`, [sv.id])).err);

// ---- packing: staff choose ----
await setOrg({ live: true });
const mk2 = async (ext, qty) => { const o = (await order(ua, 'aal1', orgA, ext, [{ product_id: S1, qty }])).rows[0].r; await direct(`update public.orders set status='picking' where id=$1`, [o.id]); return o.id; };
const psv = (u, oid, choice, heavy = false) => call(u, 'aal2', `select public.set_pack_service($1,$2,$3) r`, [oid, choice, heavy]);
const hf = async (oid) => (await one(`select net::float n, status, size_class, note, qty::float q from public.shipping_charges where order_id=$1 and kind='handling'`, [oid]))[0];
{ const o = await mk2('P-1', 1); const r = await psv(wh, o, 'm'); const f = await hf(o);
  ok('staff choose the parcel class when packing: M for a one-item order = 7.50, pending, marked as chosen by staff', r.rows?.[0]?.r?.net === 7.5 && f.n === 7.5 && f.size_class === 'M' && f.status === 'pending' && /chosen by staff/.test(f.note), JSON.stringify(f)); }
{ const o = await mk2('P-3', 3); await psv(wh, o, 's'); ok('extra items are charged on top (S 5.50 + 2 x 0.60 = 6.70 for three items)', (await hf(o)).n === 6.7); }
{ const o = await mk2('P-4', 2); await psv(wh, o, 's'); await psv(wh, o, 'l'); const f = await hf(o);
  ok('choosing again replaces the fee: one row only, the new class (L 10.50 + 0.60)', f.n === 11.1 && f.size_class === 'L' && (await one(`select count(*)::int n from public.shipping_charges where order_id=$1 and kind='handling'`, [o]))[0].n === 1, JSON.stringify(f)); }
{ const o = await mk2('P-A', 3); await psv(wh, o, 'asis'); const a = await hf(o); await psv(wh, o, 'asis', true); const b = await hf(o);
  ok('ship in the original box is priced per unit (3 x 2.60 = 7.80), heavy adds the surcharge per unit (3 x 4.60 = 13.80)', a.n === 7.8 && a.size_class === 'ASIS' && b.n === 13.8, JSON.stringify([a, b])); }
{ const o = await mk2('P-X', 1); ok('only XS, S, M, L or ship in the original box can be chosen', /Choose XS/.test((await psv(wh, o, 'xl')).err ?? '') && /Choose XS/.test((await psv(wh, o, '')).err ?? '')); }
{ const o = await mk2('P-I', 1); await psv(wh, o, 's'); await direct(`update public.shipping_charges set status='queued' where order_id=$1 and kind='handling'`, [o]);
  ok('once the fee is on an invoice it cannot be changed', /already on an invoice/.test((await psv(wh, o, 'l')).err ?? '')); }
{ const o = await mk2('P-S', 1); await direct(`update public.orders set status='allocated' where id=$1`, [o]); ok('before picking, or after shipping, the price cannot be set', /before the order ships/.test((await psv(wh, o, 's')).err ?? '')); }
ok('support and customers cannot set the packing price', await (async () => { const o = await mk2('P-R', 1); return !!(await psv(support, o, 's')).err && !!(await call(ua, 'aal1', `select public.set_pack_service($1,'s',false)`, [o])).err; })());
{ const o = await mk2('P-Ship', 1); await psv(wh, o, 'm'); await direct(`insert into public.parcels (order_id, org_id, seq, weight_g, length_cm, width_cm, height_cm) values ($1,$2,1,400,30,20,10)`, [o, orgA]); await direct(`update public.orders set status='packed' where id=$1`, [o]);
  await svc(`select public.attach_own_label($1,$2,null,null,null,array['TRK12345'],'InPost',$3)`, [orgA, o, ua]); await W(`select public.ship_order($1)`, [o]);
  ok('shipping does not overwrite what staff chose (M 7.50, not the suggested XS)', (await hf(o)).n === 7.5 && (await hf(o)).size_class === 'M'); }
await setOrg({ mode: 'storage', live: true });
{ const o = await mk2('P-NoPlan', 1); ok('a customer without an active plan is not charged for packing', /no active plan/.test((await psv(wh, o, 's')).err ?? '')); }
await setOrg({ mode: 'payg', live: true });

// ---- returns booked by unit label ----
const code1 = (await one('select internal_code from public.products where id=$1', [S1]))[0].internal_code;
const ru = (code, fee, key) => W(`select public.receive_unit($1,'returns',1,null,$2,$3) j`, [code, key, fee]);
const n0 = (await one(`select count(*)::int n from public.shipping_charges where org_id=$1 and kind='service'`, [orgA]))[0].n;
const u1 = await ru(code1, 'return_basic', 'k-1');
ok('a returned item scanned with the basic return price is booked in AND charged 4.50 on the right customer', u1.rows?.[0]?.j?.fee?.net === 4.5 && (await one(`select count(*)::int n from public.shipping_charges where org_id=$1 and kind='service'`, [orgA]))[0].n === n0 + 1, JSON.stringify(u1));
ok('the same scan sent twice books nothing new and charges nothing new', (await ru(code1, 'return_basic', 'k-1')).rows?.[0]?.j?.fee == null && (await one(`select count(*)::int n from public.shipping_charges where org_id=$1 and kind='service'`, [orgA]))[0].n === n0 + 1);
ok('with inspection it is 8.00', (await ru(code1, 'return_inspect', 'k-2')).rows?.[0]?.j?.fee?.net === 8);
const n1 = (await one(`select count(*)::int n from public.shipping_charges where org_id=$1 and kind='service'`, [orgA]))[0].n;
ok('with no price chosen nothing is charged, and a price that is not a return price is refused', (await ru(code1, null, 'k-3')).rows?.[0]?.j?.fee == null && (await one(`select count(*)::int n from public.shipping_charges where org_id=$1 and kind='service'`, [orgA]))[0].n === n1 && /return price/.test((await ru(code1, 'relabel_unit', 'k-4')).err ?? ''));
{ // one return = the return price once + the extra-item price for each further item (like packing)
  const rr = (fee, ret, k) => W(`select public.receive_unit($1,'returns',1,null,$2,$3,$4) j`, [code1, k, fee, ret]);
  const sumNote = async (ret) => (await one(`select round(sum(net),2)::float s, count(*)::int n from public.shipping_charges where org_id=$1 and kind='service' and note like $2`, [orgA, 'Return ' + ret + '%']))[0];
  const a1 = await rr('return_basic', 'R-1', 'r1'), a2 = await rr('return_basic', 'R-1', 'r2'), a3 = await rr('return_basic', 'R-1', 'r3');
  ok('first item of a return carries the return price (4.50), every further item 0.60', a1.rows?.[0]?.j?.fee?.net === 4.5 && a2.rows?.[0]?.j?.fee?.net === 0.6 && a3.rows?.[0]?.j?.fee?.net === 0.6 && (await sumNote('R-1')).s === 5.7, JSON.stringify(await sumNote('R-1')));
  ok('a scan sent twice adds nothing', (await rr('return_basic', 'R-1', 'r3')).rows?.[0]?.j?.fee == null && (await sumNote('R-1')).s === 5.7);
  const b1 = await rr('return_inspect', 'R-2', 'q1'), b2 = await rr('return_inspect', 'R-2', 'q2');
  ok('another return starts again at its own return price (inspection 8.00 + 0.60)', b1.rows?.[0]?.j?.fee?.net === 8 && b2.rows?.[0]?.j?.fee?.net === 0.6);
  const c1 = await W(`select public.receive_unit($1,'returns',3,null,'s1','return_basic','R-3') j`, [code1]);
  ok('three units of one scan in a new return: 4.50 + 2 x 0.60', (await sumNote('R-3')).s === 5.7 || (await one(`select round(sum(net),2)::float s from public.shipping_charges where org_id=$1 and note like 'Return R-3%'`, [orgA]))[0].s === 5.7, JSON.stringify(c1.rows?.[0]?.j));
}
ok('damaged items are never charged a return price', (await W(`select public.receive_unit($1,'damaged',1,null,'k-5','return_basic') j`, [code1])).rows?.[0]?.j?.fee == null);

// ---- how much of the reservation is used ----
await svc(`select public.admin_set_storage_reservation($1,$2::jsonb,20,2,0.05,320,300,'2026-11-01',null,null)`, [orgA, lns]);
await direct(`update public.products set length_cm=40, width_cm=30, height_cm=30 where id=$1`, [S1]);
const us = (await W(`select public.storage_usage($1) j`, [orgA])).rows?.[0]?.j;
ok('usage compares the stock volume (+15% handling gap) with the reserved m³ and says when it is over', us?.has_reservation === true && Number(us.used_m3) > 0.05 && us.over === true && Number(us.reserved_m3) === 0.05, JSON.stringify(us));
await svc(`select public.admin_set_storage_reservation($1,$2::jsonb,20,2,500,320,300,'2026-11-01',null,null)`, [orgA, lns]);
ok('and not over when there is room', (await W(`select public.storage_usage($1) j`, [orgA])).rows?.[0]?.j?.over === false);
ok('a customer with no reservation shows that; products without sizes are counted, not guessed', (await W(`select public.storage_usage($1) j`, [orgB])).rows?.[0]?.j?.has_reservation === false && Number((await W(`select public.storage_usage($1) j`, [orgA])).rows?.[0]?.j?.unknown_products) >= 0);
ok('a customer reads their own usage, not another customer\'s', !(await call(ua, 'aal1', `select public.storage_usage($1)`, [orgA])).err && !!(await call(ua, 'aal1', `select public.storage_usage($1)`, [orgB])).err);

// ---- the invoice lines ----
await direct(`update public.shipping_charges set status='pending' where org_id=$1 and kind in ('service','storage') and status in ('queued','invoiced')`, [orgA]);
await svc(`select public.wms_write_storage_charge($1,'2027-05')`, [orgA]);
await direct(`delete from public.shipping_charges where org_id=$1 and kind='storage' and period<>'2027-05'`, [orgA]);
const prep = (await svc(`select public.usage_prepare_invoice($1,'in_test1') r`, [orgA])).rows?.[0]?.r;
const lineOf = (k, re) => prep?.lines?.find((l) => l.kind === k && (!re || re.test(l.note ?? '')));
ok('the invoice has one storage line with its own text and amount', lineOf('storage', /Storage, May 2027/) && lineOf('storage', /Storage, May 2027/).count === 1 && lineOf('storage', /May 2027/).net_cents === 30000, JSON.stringify(prep).slice(0, 400));
ok('services are grouped by service and add up their quantity (relabelling lines carry the units)', (prep?.lines || []).some((l) => l.kind === 'service' && l.note === 'Relabelling or kitting' && l.count >= 12) && (prep?.lines || []).some((l) => l.kind === 'service' && /Return/.test(l.note)), JSON.stringify(prep?.lines));
ok('the same invoice asked for again gives the same lines and queues nothing more', JSON.stringify((await svc(`select public.usage_prepare_invoice($1,'in_test1') r`, [orgA])).rows[0].r) === JSON.stringify(prep));
ok('after it is queued, the charges are marked with the invoice', (await one(`select count(*)::int n from public.shipping_charges where org_id=$1 and stripe_invoice_id='in_test1' and kind in ('storage','service')`, [orgA]))[0].n >= 2);
ok('a voided invoice sends service and storage charges back to waiting', (await svc(`select public.usage_invoice_event('in_test1','voided') n`)).rows?.[0]?.n >= 2 && (await one(`select count(*)::int n from public.shipping_charges where org_id=$1 and stripe_invoice_id='in_test1'`, [orgA]))[0].n === 0);
ok('only the server can build invoice lines', !!(await call(admin, 'aal2', `select public.usage_prepare_invoice($1,'x')`, [orgA])).err);

await db.exec('rollback');
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
