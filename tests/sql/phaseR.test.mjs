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



const pair = async (org, sid) => { const c = (await mkConn(admin, 'aal2', org)).rows[0].r; const p = await svc(`select public.bridge_pair($1,$2,'t') r`, [c.code, sid]); return { id: p.rows[0].r.connection_id }; };
const A = await pair(orgA, 'sa'), B = await pair(orgB, 'sb');
const pa = await pr(ua, orgA, 'PUB-1', 'Lampa'), pb = await pr(ub, orgB, 'PUB-1', 'Lampa B');
const ph = (o, p) => `${o}/${p}/11111111-1111-1111-1111-111111111111.jpg`;
const mkl = async (org, prod, st) => (await one(`insert into public.product_listings (org_id, product_id, status, title, bullets, intro, features, spec_rows, tags, category, price_pln, photo_paths, decided_at)
  values ($1,$2,$3,'Lampa biurkowa LED z regulacją jasności i ładowarką USB','{a,b,c,d}','Jeden. Dwa.','{x,y,z}','[["Moc","8 W"],["Kolor","Biały"],["Zasilanie","Sieciowe"]]','{l,b,e}','{Dom}',59.99,$4, now()) returning id`, [org, prod, st, [ph(org, prod)]]))[0].id;
const la = await mkl(orgA, pa, 'approved'), lb = await mkl(orgB, pb, 'approved');
const list = async (id) => (await svc(`select public.bridge_listings($1) r`, [id])).rows[0].r.items;
ok('an approved listing is not offered while its inventory is not approved', (await list(A.id)).length === 0);
const loc = (await one(`insert into public.locations (code, kind) values ('ZP-01','bin') returning id`))[0].id;
await one(`insert into public.stock_levels (org_id, product_id, location_id, on_hand) values ($1,$2,$3,5), ($4,$5,$3,5)`, [orgA, pa, loc, orgB, pb]);
const items = await list(A.id);
ok('once the stock is in, the approved listing is offered with everything the shop needs', items.length === 1 && items[0].id === la && items[0].sku === 'PUB-1' && items[0].gtin && items[0].price_pln === 59.99 && items[0].photo_paths.length === 1);
ok('the shop never sees another customer\'s listing', !items.some((x) => x.id === lb) && (await list(B.id))[0].id === lb);
await one(`update public.product_listings set status='submitted' where id=$1`, [la]);
ok('a listing that is not approved is not offered', (await list(A.id)).length === 0);
await one(`update public.product_listings set status='approved' where id=$1`, [la]);
ok('another customer\'s key cannot confirm this listing', (await svc(`select public.bridge_listing_published($1,$2,'55')`, [B.id, la])).hint === 'not_found');
ok('confirming needs the shop product id', (await svc(`select public.bridge_listing_published($1,$2,'')`, [A.id, la])).hint === 'validation_failed');
ok('the shop confirms a listing is live', !(await svc(`select public.bridge_listing_published($1,$2,'1234')`, [A.id, la])).err && (await one('select status, external_product_id from public.product_listings where id=$1', [la]))[0].status === 'published');
ok('confirming twice is harmless', !(await svc(`select public.bridge_listing_published($1,$2,'1234')`, [A.id, la])).err);
ok('a published listing is no longer offered', (await list(A.id)).length === 0);
ok('a listing that was never approved cannot be confirmed', (await svc(`select public.bridge_listing_published($1,$2,'9')`, [B.id, await mkl(orgB, await pr(ub, orgB, 'PUB-2', 'x'), 'draft')])).hint === 'validation_failed');
ok('customers and the public cannot call these functions', !!(await call(ua, 'aal1', 'select public.bridge_listings($1)', [A.id])).err && !!(await asAnon(`select public.bridge_listings('${A.id}')`)).err);
ok('publishing is in the audit trail', (await one(`select count(*)::int n from public.audit_log where action='listing.published'`))[0].n === 1);
await db.exec('rollback');
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
