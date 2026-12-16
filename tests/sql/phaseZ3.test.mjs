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
const svcq = async (q, p = []) => { await db.exec('savepoint sv'); try { await db.exec('set local role anon'); const r = await db.query(q, p); await db.exec('reset role'); await db.exec('release savepoint sv'); return { rows: r.rows }; } catch (e) { await db.exec('rollback to savepoint sv'); await db.exec('reset role'); return { err: e.message }; } };
const tariff = async () => (await svcq('select public.storage_tariff() t')).rows[0].t;
let t = await tariff();
ok('the calculator tariff shows today\'s discounts by default', t.tiers[1].from == 10 && Number(t.tiers[1].discount) === 0.08 && t.tiers[2].from == 30 && Number(t.tiers[2].discount) === 0.15 && Number(t.rangePercent) === 8, JSON.stringify(t));
ok('no promotion by default', t.promo === null);
ok('an admin changes the discounts', !(await call(admin, 'aal2', `select public.set_storage_settings('{"tier1_from_m3":5,"tier1_discount":0.1,"range_percent":0.05}'::jsonb)`)).err);
t = await tariff();
ok('the calculator shows the new discounts at once', t.tiers[1].from == 5 && Number(t.tiers[1].discount) === 0.1 && Number(t.rangePercent) === 5, JSON.stringify(t));
ok('a second tier below the first is refused', !!(await call(admin, 'aal2', `select public.set_storage_settings('{"tier2_from_m3":2}'::jsonb)`)).err);
ok('a text value is refused', !!(await call(admin, 'aal2', `select public.set_storage_settings('{"margin":"x"}'::jsonb)`)).err);
ok('only an admin changes settings', !!(await call(wh, 'aal2', `select public.set_storage_settings('{"tier1_discount":0.2}'::jsonb)`)).err && !!(await call(ua, 'aal2', `select public.set_storage_promo(true)`)).err);
ok('an admin switches the promotion on with an end', !(await call(admin, 'aal2', `select public.set_storage_promo(true, now() + interval '3 days')`)).err);
t = await tariff();
ok('the calculator sees the promotion and its end', t.promo?.free === true && !!t.promo.until, JSON.stringify(t.promo));
ok('an end in the past is refused', !!(await call(admin, 'aal2', `select public.set_storage_promo(true, now() - interval '1 hour')`)).err);
await db.query(`update public.storage_settings set promo_until = now() - interval '1 minute'`);
ok('an ended promotion is no longer shown', (await tariff()).promo === null);
ok('switching it off clears it', !(await call(admin, 'aal2', `select public.set_storage_promo(false)`)).err && (await tariff()).promo === null);
ok('switched on without an end it stays on', !(await call(admin, 'aal2', `select public.set_storage_promo(true)`)).err && (await tariff()).promo?.until === null);
await db.exec('rollback');
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
