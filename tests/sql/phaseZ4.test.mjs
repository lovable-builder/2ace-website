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
const mk = async (email) => (await one(`insert into auth.users (email, raw_user_meta_data, aud, role) values ($1, '{}', 'authenticated','authenticated') returning id`, [email]))[0].id;
const admin = await mk('adm@t.pl');
await db.query(`insert into public.staff_users (user_id, role) values ($1,'admin')`, [admin]);
const price = async (k) => Number((await one(`select net from public.service_prices where key=$1`, [k]))[0].net);
const tariff = async () => { const t = await asAnon(`select public.storage_tariff() t`); return t.rows[0].t.services; };
const tiers = (s) => JSON.stringify([{ size_class: 'XS', max_weight_g: 500, max_side_cm: 35, handling_net: 4.2, return_net: 4.5 }, { size_class: 'S', max_weight_g: 1000, max_side_cm: 40, handling_net: s, return_net: 4.5 }, { size_class: 'M', max_weight_g: 5000, max_side_cm: 60, handling_net: 7.5, return_net: 4.5 }, { size_class: 'L', max_weight_g: 10000, max_side_cm: 80, handling_net: 10.5, return_net: 4.5 }]);

ok('a price-list save reaches the public calculator tariff', !(await run(admin, 'aal2', `select public.set_service_prices('{"pick_m":8.25}'::jsonb)`)).err && (await tariff()).pick_m.net === 8.25);
ok('the price-list save also updates the handling tariff', Number((await one(`select handling_net from public.handling_tiers where size_class='M'`))[0].handling_net) === 8.25);
const r = await run(admin, 'aal2', `select public.set_handling_tiers($1::jsonb, '{"handling_extra_parcel":0.75,"return_extra_parcel":0.9}'::jsonb)`, [tiers(6.1)]);
ok('a handling tariff save works', !r.err, r.err);
ok('a tariff save writes its pick price into the price list', await price('pick_s') === 6.1 && await price('pick_m') === 7.5);
ok('a tariff save writes the extra-item price into the price list', await price('pick_extra_item') === 0.75);
ok('the calculator tariff shows the tariff prices', (await tariff()).pick_s.net === 6.1 && (await tariff()).pick_extra_item.net === 0.75);
ok('a later price-list save still wins and the two stay equal', !(await run(admin, 'aal2', `select public.set_service_prices('{"pick_s":5.9}'::jsonb)`)).err && await price('pick_s') === 5.9 && Number((await one(`select handling_net from public.handling_tiers where size_class='S'`))[0].handling_net) === 5.9);
ok('nobody but an admin at the second factor can change prices', !!(await run(admin, 'aal1', `select public.set_service_prices('{"pick_s":1}'::jsonb)`)).err && await price('pick_s') === 5.9);
ok('the sync helpers cannot be called from outside', !!(await run(admin, 'aal2', `select public.wms_tariff_to_price_list()`)).err);
// The live database runs with safeupdate: an UPDATE or DELETE without WHERE is refused. Check every function as it now stands.
const bare = [];
for (const { proname, prosrc } of await one(`select p.proname, p.prosrc from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public'`)) {
  const low = prosrc.toLowerCase().replace(/--[^\n]*/g, '');
  for (const m of low.matchAll(/\b(update\s+public\.\w+(\s+\w+)?\s+set\b|delete\s+from\s+public\.\w+)[^;]*/g)) {
    let d = 0, top = ''; for (const c of m[0]) { if (c === '(') d++; else if (c === ')') d--; else if (d === 0) top += c; }
    if (!/\bwhere\b/.test(top)) bare.push(proname + ': ' + m[0].replace(/\s+/g, ' ').slice(0, 80));
  }
}
ok('no database function updates or deletes without a WHERE clause', !bare.length, bare.join(' | '));
await db.exec('rollback');
console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
