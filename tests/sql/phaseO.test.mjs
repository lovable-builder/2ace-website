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

const svc = async (q, p = []) => { await db.exec('savepoint sv'); try { await db.exec('set local role service_role'); const r = await db.query(q, p); await db.exec('reset role'); await db.exec('release savepoint sv'); return { rows: r.rows }; } catch (e) { await db.exec('rollback to savepoint sv'); await db.exec('reset role'); return { err: e.message, hint: e.hint }; } };
const mkConn = (u, aal, org) => call(u, aal, 'select public.bridge_create_connection($1) r', [org]);

const c1 = await mkConn(admin, 'aal2', orgA);
const code = c1.rows?.[0]?.r?.code;
ok('an admin with a second factor creates a pairing code', /^[A-Z2-7]{4}-[A-Z2-7]{4}-[A-Z2-7]{4}$/.test(code || ''), JSON.stringify(c1));
ok('the code is stored hashed, never as plain text', (await one(`select count(*)::int n from public.bridge_connections where pairing_hash = $1`, [code?.replace(/-/g, '')]))[0].n === 0 && (await one(`select pairing_hash from public.bridge_connections`))[0].pairing_hash.length === 64);
ok('an admin without the second factor is refused', !!(await mkConn(admin, 'aal1', orgB)).err);
ok('warehouse staff cannot create codes', !!(await mkConn(wh, 'aal2', orgB)).err);
ok('support cannot create codes', !!(await mkConn(support, 'aal2', orgB)).err);
ok('a customer cannot create codes', !!(await mkConn(ua, 'aal2', orgA)).err);
ok('a pending (not active) customer cannot be connected', /must be active/.test((await mkConn(admin, 'aal2', orgC)).err || ''));
ok('a second code is refused while one is open', /already has a shop connection/.test((await mkConn(admin, 'aal2', orgA)).err || ''));
ok('customers cannot read the connections table', !!(await call(ua, 'aal1', 'select count(*) from public.bridge_connections')).err || (await call(ua, 'aal1', 'select count(*)::int n from public.bridge_connections')).rows?.[0]?.n === 0);
ok('the shop (anon) cannot call the pairing function', !!(await asAnon(`select public.bridge_pair('X','1')`)).err);
ok('a signed-in customer cannot call the pairing function', !!(await call(ua, 'aal1', `select public.bridge_pair($1,'7')`, [code])).err);
ok('a wrong code gives invalid_code', (await svc(`select public.bridge_pair('AAAA-AAAA-AAAA','7','x')`)).hint === 'invalid_code');
const p1 = await svc(`select public.bridge_pair($1, '7', 'Rimfya shop') r`, [code.toLowerCase()]);
const key = p1.rows?.[0]?.r?.api_key;
ok('the shop pairs with the code (any case) and gets the key once', /^ace_bk_live_[A-Za-z0-9_-]{43}$/.test(key || ''), JSON.stringify(p1));
ok('the key is stored hashed, with a short prefix', (await one(`select key_hash, key_prefix from public.bridge_connections where status='active'`))[0].key_hash.length === 64 && (await one(`select count(*)::int n from public.bridge_connections where key_hash = $1`, [key]))[0].n === 0);
ok('the code works only once', (await svc(`select public.bridge_pair($1,'8','y')`, [code])).hint === 'invalid_code');
ok('the key identifies the connection and the org', (await svc(`select public.bridge_authenticate($1) r`, [key])).rows[0].r.org_id === orgA);
ok('an unknown key identifies nobody', (await svc(`select public.bridge_authenticate('ace_bk_live_nope') r`)).rows[0].r === null);
ok('authenticating records last_seen_at', (await one(`select last_seen_at is not null s from public.bridge_connections where status='active'`))[0].s === true);
const await_list = (await call(admin, 'aal2', 'select * from public.bridge_list_connections()')).rows;
ok('the list shows no secrets, only the short prefix', (() => { const t = JSON.stringify((await_list)); return !/hash/.test(t) && !t.includes(key); })());
ok('support can see the list but not change it', !(await call(support, 'aal2', 'select * from public.bridge_list_connections()')).err && !!(await call(support, 'aal2', 'select public.bridge_revoke_connection($1)', [(await one('select id from public.bridge_connections limit 1'))[0].id])).err);
ok('a customer cannot see the list', !!(await call(ua, 'aal1', 'select * from public.bridge_list_connections()')).err);
const cid = (await one(`select id from public.bridge_connections where status='active'`))[0].id;
const rot = await svc(`select public.bridge_rotate_key($1) r`, [cid]); const key2 = rot.rows?.[0]?.r?.api_key;
ok('rotating gives a new key', !!key2 && key2 !== key);
ok('the new key works', (await svc(`select public.bridge_authenticate($1) r`, [key2])).rows[0].r?.org_id === orgA);
ok('the old key still works for 24 hours', (await svc(`select public.bridge_authenticate($1) r`, [key])).rows[0].r?.org_id === orgA);
await one(`update public.bridge_connections set prev_key_expires_at = now() - interval '1 minute'`);
ok('and stops working after that', (await svc(`select public.bridge_authenticate($1) r`, [key])).rows[0].r === null);
ok('a second org is a separate connection', !(await mkConn(admin, 'aal2', orgB)).err);
await one(`update public.bridge_connections set pairing_expires_at = now() - interval '1 minute' where status='pending'`);
ok('an expired code is replaced by a new one', !(await mkConn(admin, 'aal2', orgB)).err);
ok('revoking stops the key at once', !(await call(admin, 'aal2', 'select public.bridge_revoke_connection($1)', [cid])).err && (await svc(`select public.bridge_authenticate($1) r`, [key2])).rows[0].r === null);
ok('after revoking, a new code can be made', !(await mkConn(admin, 'aal2', orgA)).err);
ok('connecting, pairing and revoking are in the audit trail', (await one(`select count(*)::int n from public.audit_log where action like 'bridge.%'`))[0].n >= 6);
await db.exec('rollback');
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
