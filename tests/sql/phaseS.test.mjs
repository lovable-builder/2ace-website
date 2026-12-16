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
const pa = await pr(ua, orgA, 'REV-1', 'Lampa'), pb = await pr(ub, orgB, 'REV-1', 'Lampa B');
const ph = (o, p) => `${o}/${p}/11111111-1111-1111-1111-111111111111.jpg`;
const good = (org, prod) => ({ title: 'Lampa biurkowa LED z regulacją jasności i ładowarką USB', bullets: ['Regulowana jasność','Trzy barwy światła','Ładowarka USB w podstawie','Składane ramię'], intro: 'Lampa biurkowa o nowoczesnym kształcie. Pasuje do biurka w domu i w biurze.', features: ['Regulacja jasności','Trzy barwy światła','Port USB'], spec: [['Moc','8 W'],['Kolor','Biały'],['Zasilanie','Sieciowe']], tags: ['lampa','biurko','led'], category: ['Dom'], brand: null, price: 59.99, photos: [ph(org, prod)] });
const save = (u, org, prod, o = {}) => { const g = { ...good(org, prod), ...o }; return call(u, 'aal1', 'select public.save_listing($1,$2,$3,$4,$5,$6,$7::jsonb,$8,$9,$10,$11,$12) id', [org, prod, g.title, g.bullets, g.intro, g.features, JSON.stringify(g.spec), g.tags, g.category, g.brand, g.price, g.photos]); };
const submit = (u, id) => call(u, 'aal1', 'select public.submit_listing($1)', [id]);
const review = (u, id, ok, note) => call(u, 'aal2', 'select public.review_listing($1,$2,$3,null)', [id, ok, note ?? null]);
const st = async (id) => (await one('select status from public.product_listings where id=$1', [id]))[0].status;
const ev = (conn, id, e, n) => svc(`select public.bridge_listing_shop_event($1,$2,$3,$4) r`, [conn, id, e, n ?? null]);
const loc = (await one(`insert into public.locations (code, kind) values ('ZS-01','bin') returning id`))[0].id;
await one(`insert into public.stock_levels (org_id, product_id, location_id, on_hand) values ($1,$2,$3,5), ($4,$5,$3,5)`, [orgA, pa, loc, orgB, pb]);

// a listing goes live
const l1 = (await save(ua, orgA, pa)).rows[0].id; await submit(ua, l1); await review(admin, l1, true);
ok('the shop publishes the approved listing', !(await svc(`select public.bridge_listing_published($1,$2,'777')`, [A.id, l1])).err && (await st(l1)) === 'published');

// editing the live listing = a revision
const r1 = await save(ua, orgA, pa, { price: 79.99, title: 'Lampa biurkowa LED nowa wersja z regulacją i ładowarką USB' });
const rid = r1.rows?.[0]?.id;
ok('editing a live listing starts a separate revision; the live one is untouched', !!rid && rid !== l1 && (await st(l1)) === 'published' && (await st(rid)) === 'draft' && (await one('select price_pln::float p from public.product_listings where id=$1', [l1]))[0].p === 59.99);
ok('the revision knows which live listing it replaces', (await one('select revision_of from public.product_listings where id=$1', [rid]))[0].revision_of === l1);
ok('saving again updates the same revision (one open listing per product)', (await save(ua, orgA, pa, { price: 81.99, title: 'Lampa biurkowa LED nowa wersja z regulacją i ładowarką USB' })).rows[0].id === rid && (await one(`select count(*)::int n from public.product_listings where product_id=$1 and status <> 'published'`, [pa]))[0].n === 1);
ok('the revision goes through the same checks', !!(await submit(ua, (await save(ua, orgA, pa, { title: 'Za krótki' })).rows[0].id)).err);
await save(ua, orgA, pa, { price: 81.99, title: 'Lampa biurkowa LED nowa wersja z regulacją i ładowarką USB' });
ok('the revision is submitted and approved like any listing', !(await submit(ua, rid)).err && !(await review(support, rid, true)).err && (await st(rid)) === 'approved');
ok('the shop is offered the approved revision (to update the existing product)', (await svc(`select public.bridge_listings($1) r`, [A.id])).rows[0].r.items.some((x) => x.id === rid));
ok('once the shop confirms, the revision is live and the old version is replaced', !(await svc(`select public.bridge_listing_published($1,$2,'777')`, [A.id, rid])).err && (await st(rid)) === 'published' && (await st(l1)) === 'superseded');
ok('there is always exactly one live listing per product', (await one(`select count(*)::int n from public.product_listings where product_id=$1 and status='published'`, [pa]))[0].n === 1);

// the shop tells 2ACE what happened in WordPress
ok('an unknown event is refused', (await ev(A.id, rid, 'exploded')).hint === 'validation_failed');
ok('another customer\'s key cannot report on this listing', (await ev(B.id, rid, 'trashed')).hint === 'not_found');
ok('a deleted product makes the live listing "removed" and keeps the reason', (await ev(A.id, rid, 'trashed')).rows[0].r === 'removed' && (await one('select status, removed_reason from public.product_listings where id=$1', [rid]))[0].removed_reason === 'trashed');
ok('the seller sees it as removed in their screen', (await call(ua, 'aal1', 'select status, removed_reason from public.v_listings where id=$1', [rid])).rows[0].status === 'removed');
ok('the same event twice changes nothing', (await ev(A.id, rid, 'deleted')).rows[0].r === 'removed');
ok('a product restored in the shop becomes live again', (await ev(A.id, rid, 'republished')).rows[0].r === 'published' && (await st(rid)) === 'published');
await ev(A.id, rid, 'unpublished');
ok('the seller can edit a removed listing and send it again', (await save(ua, orgA, pa)).rows[0].id === rid && (await st(rid)) === 'draft' && !(await submit(ua, rid)).err);
ok('removal is in the audit trail', (await one(`select count(*)::int n from public.audit_log where action like 'listing.removed_in_shop' or action = 'listing.back_in_shop'`))[0].n >= 3);
ok('a draft listing ignores shop events', (await ev(A.id, rid, 'trashed')).rows[0].r === 'submitted');
ok('customers and the public cannot call this function', !!(await call(ua, 'aal1', 'select public.bridge_listing_shop_event($1,$2,$3)', [A.id, rid, 'trashed'])).err);
await db.exec('rollback');
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
