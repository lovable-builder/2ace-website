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


const pair = async (org, sid) => { const c = (await mkConn(admin, 'aal2', org)).rows[0].r; const p = await svc(`select public.bridge_pair($1,$2,'t') r`, [c.code, sid]); return { id: p.rows[0].r.connection_id, key: p.rows[0].r.api_key }; };
const A = await pair(orgA, 'sa'), B = await pair(orgB, 'sb');
const pa1 = await pr(ua, orgA, 'AAA-1', 'Alpha one'), pa2 = await pr(ua, orgA, 'AAA-2', 'Alpha two'), pb1 = await pr(ub, orgB, 'AAA-1', 'Bravo same sku');
await one(`update public.products set weight_g=100, length_cm=10, width_cm=10, height_cm=5 where id=$1`, [pa1]);
const loc = async (code, kind, active = true) => (await one(`insert into public.locations (code, kind, active) values ($1,$2,$3) returning id`, [code, kind, active]))[0].id;
const bin = await loc('ZB-01', 'bin'), rcv = await loc('ZR-01', 'receiving'), qua = await loc('ZQ-01', 'quarantine'), off = await loc('ZB-OFF', 'bin', false);
const lv = (org, p, l, oh, rs = 0) => one(`insert into public.stock_levels (org_id, product_id, location_id, on_hand, reserved) values ($1,$2,$3,$4,$5)`, [org, p, l, oh, rs]);
await lv(orgA, pa1, bin, 10, 3); await lv(orgA, pa1, rcv, 4); await lv(orgA, pa1, qua, 2); await lv(orgA, pa1, off, 5); await lv(orgB, pb1, bin, 99);
const items = async (fn, args) => { const r = await svc(`select public.${fn} r`, args); return r.rows?.[0]?.r?.items ?? r; };
const ainOf = async (id) => (await one('select internal_code a from public.products where id=$1', [id]))[0].a;
const A1 = await ainOf(pa1), A2 = await ainOf(pa2), BA = await ainOf(pb1);
const prods = await items('bridge_products($1)', [A.id]);
ok('every product carries its AIN', prods.length > 0 && prods.every((p) => /^2A-\d{6}$/.test(p.ain) && p.ain === p.internal_code));
ok('a product can be looked up by its AIN', (await items('bridge_products($1, null, 100, $2)', [A.id, A1]))[0]?.sku === 'AAA-1');
ok('another customer\'s AIN finds nothing', (await items('bridge_products($1, null, 100, $2)', [A.id, BA])).length === 0);
const st = await items('bridge_stock($1, null, 100, $2)', [A.id, [A1]]);
ok('stock rows carry the AIN and can be asked for by AIN', st.length === 1 && st[0].sku === 'AAA-1' && st[0].ain === A1);
const res = async (conn, scope, l) => svc('select public.bridge_resolve_lines($1,$2,$3::jsonb) r', [conn, scope, lines(l)]);
const r1 = await res(A.id, 'orders:write', [{ ain: A1.toLowerCase(), qty: 2 }, { sku: 'AAA-2', qty: 1 }]);
ok('an AIN line gets its SKU filled in; a SKU-only line is left as it was', r1.rows?.[0]?.r?.[0]?.sku === 'AAA-1' && r1.rows[0].r[0].ain === A1 && r1.rows[0].r[1].sku === 'AAA-2' && !('ain' in r1.rows[0].r[1]), JSON.stringify(r1));
ok('an AIN with the matching SKU is accepted', !(await res(A.id, 'returns:write', [{ sku: 'AAA-1', ain: A1, qty: 1 }])).err);
ok('an AIN that disagrees with the SKU is refused', (await res(A.id, 'orders:write', [{ sku: 'AAA-2', ain: A1, qty: 1 }])).hint === 'ain_mismatch');
ok('another customer\'s AIN is refused (even with the same SKU)', (await res(A.id, 'orders:write', [{ sku: 'AAA-1', ain: BA, qty: 1 }])).hint === 'ain_unknown');
ok('a GTIN in the ain field is refused', (await res(A.id, 'orders:write', [{ ain: '5901234123457', qty: 1 }])).hint === 'validation_failed');
ok('the connection scope is checked', (await res(A.id, 'nope:write', [{ ain: A1, qty: 1 }])).hint === 'scope_denied');
const ls = await svc('select public.bridge_listings($1) r', [A.id]);
ok('listings still work', Array.isArray(ls.rows?.[0]?.r?.items));
ok('customers and the public cannot resolve lines', !!(await call(ua, 'aal1', `select public.bridge_resolve_lines($1,'orders:write','[]'::jsonb)`, [A.id])).err && !!(await asAnon(`select public.bridge_resolve_lines('${A.id}','orders:write','[]'::jsonb)`)).err);
await db.exec('rollback');
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
