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
const prods = await items('bridge_products($1)', [A.id]);
ok('the shop sees only its own products', ['AAA-1','AAA-2','MUG-BLUE','MUG-RED'].every((k) => prods.some((p) => p.sku === k)) && !JSON.stringify(prods).includes('Bravo') && (await one('select count(*)::int n from public.products where org_id=$1',[orgA]))[0].n === prods.length);
ok('a product shows its code, GTIN and whether it is ready', (() => { const a = prods.find((p) => p.sku === 'AAA-1'), b = prods.find((p) => p.sku === 'AAA-2'); return a.internal_code?.startsWith('2A-') && /^\d{8,14}$/.test(a.gtin || '') && a.ready === true && b.ready === false && b.missing.includes('weight_g'); })());
ok('the same SKU of another customer is invisible', (await items('bridge_products($1, null, 100, $2)', [A.id, 'AAA-1'])).length === 1 && (await items('bridge_products($1, null, 100, $2)', [B.id, 'AAA-1']))[0].name === 'Bravo same sku');
const st = await items('bridge_stock($1)', [A.id]);
const s1 = st.find((x) => x.sku === 'AAA-1'), s2 = st.find((x) => x.sku === 'AAA-2');
ok('on hand and reserved add up over all locations', s1.on_hand === 21 && s1.reserved === 3);
ok('sellable counts only active bins and pallets (on hand minus reserved)', s1.sellable === 7);
ok('receiving and quarantine are reported separately', s1.unplaced === 4 && s1.quarantined === 2);
ok('a product with no stock shows zeros', s2.on_hand === 0 && s2.sellable === 0);
ok('stock never includes another customer', !st.some((x) => x.on_hand === 99 || x.sellable === 99));
ok('sellable agrees with what the allocator can reserve', s1.sellable === (await one(`select coalesce(sum(sl.on_hand - sl.reserved),0)::int n from public.stock_levels sl join public.locations l on l.id = sl.location_id where sl.product_id=$1 and l.kind in ('bin','pallet') and l.active`, [pa1]))[0].n);
ok('each stock row has a seq that does not go backwards', typeof s1.seq === 'number' && (await items('bridge_stock($1)', [A.id]))[0].seq >= s1.seq);
ok('stock can be asked for chosen SKUs only', (await items('bridge_stock($1, null, 100, $2)', [A.id, ['AAA-2']])).length === 1);
for (let i = 0; i < 5; i++) await pr(ua, orgA, 'PG-' + i, 'Page ' + i);
const pg1 = (await svc(`select public.bridge_products($1, null, 3) r`, [A.id])).rows[0].r;
const pg2 = (await svc(`select public.bridge_products($1, $2, 3) r`, [A.id, pg1.next_cursor])).rows[0].r;
ok('pages of products follow the cursor with no overlap', pg1.items.length === 3 && !!pg1.next_cursor && pg2.items.length === 3 && !pg1.items.some((x) => pg2.items.some((y) => y.sku === x.sku)));
ok('the last page has no cursor', (await svc(`select public.bridge_products($1, $2, 100) r`, [A.id, pg2.next_cursor])).rows[0].r.next_cursor === null);
ok('a made-up connection is refused as unauthorized', (await svc(`select public.bridge_products('00000000-0000-0000-0000-000000000000')`)).hint === 'unauthorized');
await one(`update public.bridge_connections set scopes = array['events:read'] where id=$1`, [B.id]);
ok('a key without the scope is refused', (await svc(`select public.bridge_products($1)`, [B.id])).hint === 'scope_denied' && (await svc(`select public.bridge_stock($1)`, [B.id])).hint === 'scope_denied');
await one(`update public.organizations set status='past_due' where id=$1`, [orgA]);
ok('a customer that is not active is refused', (await svc(`select public.bridge_products($1)`, [A.id])).hint === 'org_not_active');
await one(`update public.organizations set status='active' where id=$1`, [orgA]);
await call(admin, 'aal2', 'select public.bridge_revoke_connection($1)', [A.id]);
ok('a revoked connection is refused', (await svc(`select public.bridge_stock($1)`, [A.id])).hint === 'unauthorized');
ok('customers and the public cannot call these functions', !!(await call(ua, 'aal1', 'select public.bridge_products($1)', [B.id])).err && !!(await asAnon('select public.bridge_stock($1)'.replace('$1', `'${B.id}'`))).err);
await db.exec('rollback');
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
