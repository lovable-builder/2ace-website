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
const tiers = (s) => JSON.stringify([{ size_class: 'XS', max_weight_g: 500, max_side_cm: 35, handling_net: 3.5, return_net: 3.9 }, { size_class: 'S', max_weight_g: 1000, max_side_cm: 40, handling_net: s, return_net: 3.9 }, { size_class: 'M', max_weight_g: 5000, max_side_cm: 60, handling_net: 7.5, return_net: 3.9 }, { size_class: 'L', max_weight_g: 10000, max_side_cm: 80, handling_net: 10.5, return_net: 3.9 }]);
const tariff = async () => (await asAnon(`select public.storage_tariff() t`)).rows[0].t;
const reserve = (org, starts, m3 = 10, monthly = 300) => one(`select public.admin_set_storage_reservation($1, '[{"length":40,"width":30,"height":30,"quantity":10}]'::jsonb, 10, 2, $2, $3, $3, $4::date, null, null) id`, [org, m3, monthly, starts]);
const res = async (org) => (await one(`select free_until::text, free_max_m3 from public.storage_reservations where org_id=$1 and status='active'`, [org]))[0];
const charge = async (org, period) => (await one(`select public.wms_write_storage_charge($1, $2) r`, [org, period]))[0].r;

// --- storage promotion ---
await reserve(orgC, '2026-11-01');   // C already stores with us before the offer
ok('the offer takes 1 to 3 free months only', !!(await call(admin, 'aal2', `select public.set_storage_promo(true, now() + interval '30 days', 4)`)).err && !!(await call(admin, 'aal2', `select public.set_storage_promo(true, now() + interval '30 days', 0)`)).err);
ok('only an admin switches the offer on', !!(await call(wh, 'aal2', `select public.set_storage_promo(true, now() + interval '30 days', 2)`)).err);
const on = await call(admin, 'aal2', `select public.set_storage_promo(true, now() + interval '30 days', 2, 5)`);
ok('an admin switches on 2 free months up to 5 m³', !on.err, on.err);
const t = await tariff();
ok('the calculator gets the months, the free volume and the end', t.promo?.free === true && t.promo.months === 2 && Number(t.promo.maxM3) === 5 && !!t.promo.until);
await reserve(orgA, '2026-12-01', 4, 300);
ok('a new customer starting now gets the free months on the reservation', (await res(orgA)).free_until === '2027-02-01' && Number((await res(orgA)).free_max_m3) === 5);
await reserve(orgC, '2026-12-01');
ok('a customer who already stored with us does not get the offer', (await res(orgC)).free_until === null);
await reserve(orgA, '2026-12-15', 4, 400);
ok('changing the reservation keeps the same free period', (await res(orgA)).free_until === '2027-02-01');
const dec = await charge(orgA, '2026-12'), feb = await charge(orgA, '2027-02');
ok('a free month under the free volume is billed 0 and says why', Number(dec.net) === 0 && /free \(promotion\)/.test(dec.note), JSON.stringify(dec));
ok('after the free months the full price is billed', Number(feb.net) === 400, JSON.stringify(feb));
await reserve(orgB, '2026-12-01', 10, 300);
const b = await charge(orgB, '2026-12');
ok('above the free volume only the part above it is billed', Number(b.net) === 150 && /free up to 5\.00 m³/.test(b.note), JSON.stringify(b));
ok('an admin can take the free period back for one customer', !(await call(admin, 'aal2', `select public.set_reservation_free($1, null)`, [orgB])).err && (await res(orgB)).free_until === null);
ok('switching the offer off hides it and new customers no longer get it', !(await call(admin, 'aal2', `select public.set_storage_promo(false)`)).err && (await tariff()).promo === null);

// --- add-on sales ---
const sp = async (k) => (await one(`select net::float, regular_net::float, sale_until from public.service_prices where key=$1`, [k]))[0];
const rows = (r) => JSON.stringify(r);
ok('a sale price must be below the normal price', !!(await call(admin, 'aal2', `select public.set_price_list($1::jsonb)`, [rows([{ key: 'relabel_unit', price: 0.6, sale: 0.7 }])])).err);
ok('only an admin sets sales', !!(await call(wh, 'aal2', `select public.set_price_list($1::jsonb)`, [rows([{ key: 'relabel_unit', price: 0.6, sale: 0.4 }])])).err);
const s1 = await call(admin, 'aal2', `select public.set_price_list($1::jsonb)`, [rows([{ key: 'pick_s', price: 5.5, sale: 4.5, sale_until: new Date(Date.now() + 864e5).toISOString() }, { key: 'relabel_unit', price: 0.7, sale: null }])]);
ok('an admin puts pick S on sale and changes relabelling', !s1.err, s1.err);
ok('during the sale the sale price is charged and the normal price is kept', (await sp('pick_s')).net === 4.5 && (await sp('pick_s')).regular_net === 5.5 && (await sp('relabel_unit')).net === 0.7 && (await sp('relabel_unit')).regular_net === null);
ok('the handling tariff follows the sale price', Number((await one(`select handling_net from public.handling_tiers where size_class='S'`))[0].handling_net) === 4.5);
const tt = (await tariff()).services;
ok('the calculator gets the sale and the crossed-out normal price', Number(tt.pick_s.net) === 4.5 && Number(tt.pick_s.regular) === 5.5 && !!tt.pick_s.saleUntil && tt.relabel_unit.regular === undefined);
const c1 = await call(wh, 'aal2', `select public.add_service_charge($1, 'pick_s', 2) r`, [orgA]);
ok('staff charging during the sale use the sale price', !c1.err && Number(c1.rows[0].r.net) === 9, c1.err || JSON.stringify(c1.rows[0].r));
ok('the old single-price save changes the normal price during a sale', !(await call(admin, 'aal2', `select public.set_service_prices('{"pick_s":6}'::jsonb)`)).err && (await sp('pick_s')).net === 4.5 && (await sp('pick_s')).regular_net === 6);
await db.query(`update public.service_prices set sale_until = now() - interval '1 minute' where key='pick_s'`);
ok('an ended sale is not shown even before the clean-up runs', Number((await tariff()).services.pick_s.net) === 6 && (await tariff()).services.pick_s.regular === undefined);
const c2 = await call(wh, 'aal2', `select public.add_service_charge($1, 'pick_s', 1) r`, [orgA]);
ok('charging after the sale ended uses the normal price again', !c2.err && Number(c2.rows[0].r.net) === 6 && (await sp('pick_s')).regular_net === null, c2.err || JSON.stringify(c2.rows[0].r));
ok('the handling tariff is back on the normal price', Number((await one(`select handling_net from public.handling_tiers where size_class='S'`))[0].handling_net) === 6);
const all = await call(admin, 'aal2', `select public.set_price_list($1::jsonb)`, [rows([{ key: 'pick_extra_item', price: 0.6, sale: 0.4 }, { key: 'pick_xs', price: 4.2, sale: 3.5 }, { key: 'return_basic', price: 4.5, sale: 3.9 }, { key: 'relabel_unit', price: 0.7, sale: 0.5 }])]);
ok('a sale on every kind of add-on saves (extra item, a pick class, returns, relabelling)', !all.err, all.err);
ok('the extra-item sale price is what is charged', (await sp('pick_extra_item')).net === 0.4 && (await sp('pick_extra_item')).regular_net === 0.6);
ok('the tariff extra-parcel fee follows the sale', Number((await one(`select value from public.billing_rates where key='handling_extra_parcel'`))[0].value) === 0.4);
const tsave = await run(admin, 'aal2', `select public.set_handling_tiers($1::jsonb, '{"handling_extra_parcel":0.4,"return_extra_parcel":0.9}'::jsonb)`, [tiers(5.5)]);
ok('saving the handling tariff during a sale works and keeps the sale', !tsave.err && (await sp('pick_extra_item')).net === 0.4 && (await sp('pick_extra_item')).regular_net === 0.6, tsave.err);
const tsave2 = await run(admin, 'aal2', `select public.set_handling_tiers($1::jsonb, '{"handling_extra_parcel":0.8,"return_extra_parcel":0.9}'::jsonb)`, [tiers(5.5)]);
ok('a tariff price at or above the normal price ends that sale', !tsave2.err && (await sp('pick_extra_item')).net === 0.8 && (await sp('pick_extra_item')).regular_net === null, tsave2.err);
ok('the clean-up cannot be called from outside', !!(await call(admin, 'aal2', `select public.wms_end_expired_sales()`)).err);
await db.exec('rollback');
console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
