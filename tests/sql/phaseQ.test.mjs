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


const pa = await pr(ua, orgA, 'LST-1', 'Lampa'), pb = await pr(ub, orgB, 'LST-1', 'Lampa B');
const good = { title: 'Lampa biurkowa LED z regulacją jasności i ładowarką USB', bullets: ['Regulowana jasność','Trzy barwy światła','Ładowarka USB w podstawie','Składane ramię','Zasilanie sieciowe'],
  intro: 'Lampa biurkowa o nowoczesnym kształcie. Pasuje do biurka w domu i w biurze.', features: ['Regulacja jasności','Trzy barwy światła','Port USB'], spec: [['Moc','8 W'],['Kolor','Biały'],['Zasilanie','Sieciowe']],
  tags: ['lampa','biurko','led'], category: ['Dom i ogród','Oświetlenie'], brand: null, price: 59.99, photos: [`${orgA}/${pa}/11111111-1111-1111-1111-111111111111.jpg`] };
const save = (u, org, prod, o = {}) => { const g = { ...good, ...o }; return call(u, 'aal1', 'select public.save_listing($1,$2,$3,$4,$5,$6,$7::jsonb,$8,$9,$10,$11,$12) id', [org, prod, g.title, g.bullets, g.intro, g.features, JSON.stringify(g.spec), g.tags, g.category, g.brand, g.price, g.photos]); };
const submit = (u, id) => call(u, 'aal1', 'select public.submit_listing($1)', [id]);
const review = (u, aal, id, ok, note, price) => call(u, aal, 'select public.review_listing($1,$2,$3,$4)', [id, ok, note ?? null, price ?? null]);

const s1 = await save(ua, orgA, pa); const lid = s1.rows?.[0]?.id;
ok('a seller saves a draft listing', !!lid && (await one('select status from public.product_listings where id=$1', [lid]))[0].status === 'draft', JSON.stringify(s1));
ok('saving again updates the same listing (one open listing per product)', (await save(ua, orgA, pa, { price: 61 })).rows?.[0]?.id === lid && (await one('select count(*)::int n from public.product_listings where product_id=$1', [pa]))[0].n === 1);
ok('another customer cannot write a listing for this product', !!(await save(ub, orgB, pa)).err && !!(await save(ub, orgA, pa)).err);
ok('a photo that belongs to another product or customer is refused', /uploaded for this product/.test((await save(ua, orgA, pa, { photos: [`${orgB}/${pb}/11111111-1111-1111-1111-111111111111.jpg`] })).err || '') && /uploaded for this product/.test((await save(ua, orgA, pa, { photos: ['p/1.jpg'] })).err || ''));
ok('more than 5 photos is refused', /5 photos/.test((await save(ua, orgA, pa, { photos: ['1','2','3','4','5','6'].map((n) => `${orgA}/${pa}/${n.repeat(8)}-1111-1111-1111-111111111111.jpg`) })).err || ''));
const bad = async (o, re, label) => { const x = await save(ua, orgA, pa, o); const sub = await submit(ua, x.rows?.[0]?.id); ok(label, re.test(sub.err || ''), sub.err); };
await bad({ title: 'Za krótki tytuł' }, /45 to 65/, 'a short title cannot be submitted');
await bad({ title: 'Lampa biurkowa LED z REGULACJĄ jasności i ładowarką USB' }, /capital/, 'a CAPITALS word in the title cannot be submitted');
await bad({ bullets: ['a','b','c'] }, /4 to 6/, 'fewer than 4 points cannot be submitted');
await bad({ bullets: ['Jeden dwa trzy cztery pięć sześć siedem osiem dziewięć dziesięć jedenaście','b','c','d'] }, /over 10 words/, 'a point over 10 words cannot be submitted');
await bad({ intro: 'Tylko jedno zdanie.' }, /sentences/, 'an introduction of one sentence cannot be submitted');
await bad({ tags: ['lampa','lampa','led'] }, /Tags/, 'repeated tags cannot be submitted');
await bad({ spec: [['a','b']] }, /specification/, 'a short specification table cannot be submitted');
await bad({ intro: 'Lampa z gwarancją na dwa lata. Pasuje wszędzie.' }, /not allowed/, 'a guarantee promise cannot be submitted');
await bad({ intro: 'To najlepsza lampa. Pasuje wszędzie.' }, /not allowed/, 'a superlative cannot be submitted');
await bad({ photos: [] }, /photo/, 'no photo cannot be submitted');
await bad({ price: null }, /price/i, 'no price cannot be submitted');
await save(ua, orgA, pa);
ok('a listing that meets the standard is submitted', !(await submit(ua, lid)).err && (await one('select status from public.product_listings where id=$1', [lid]))[0].status === 'submitted');
ok('a submitted listing cannot be submitted twice', !!(await submit(ua, lid)).err);
ok('a customer cannot approve', !!(await review(ua, 'aal1', lid, true)).err);
ok('warehouse staff cannot approve', !!(await review(wh, 'aal2', lid, true)).err);
ok('rejecting needs a reason', !!(await review(admin, 'aal2', lid, false)).err);
ok('staff reject with a reason, and the seller can read it', !(await review(admin, 'aal2', lid, false, 'Zdjęcie jest nieostre')).err && (await call(ua, 'aal1', 'select review_note, status from public.v_listings where id=$1', [lid])).rows[0].review_note === 'Zdjęcie jest nieostre');
ok('after rejection the seller can fix and resubmit', !(await save(ua, orgA, pa)).err && !(await submit(ua, lid)).err);
ok('support (second factor) approves and may correct the price', !(await review(support, 'aal2', lid, true, null, 64.99)).err && (await one('select status, price_pln::float p from public.product_listings where id=$1', [lid]))[0].p === 64.99);
ok('an approved listing is approved only, not published', (await one('select status from public.product_listings where id=$1', [lid]))[0].status === 'approved');
ok('editing an approved listing sends it back to draft', (await save(ua, orgA, pa)).rows?.[0]?.id === lid && (await one('select status from public.product_listings where id=$1', [lid]))[0].status === 'draft');
ok('inventory is not approved while there is no stock', (await call(ua, 'aal1', 'select inventory_ok from public.v_listings where id=$1', [lid])).rows[0].inventory_ok === false);
const loc = (await one(`insert into public.locations (code, kind) values ('ZL-01','bin') returning id`))[0].id;
await one(`insert into public.stock_levels (org_id, product_id, location_id, on_hand) values ($1,$2,$3,5)`, [orgA, pa, loc]);
ok('inventory is approved once stock is in the warehouse', (await call(ua, 'aal1', 'select inventory_ok from public.v_listings where id=$1', [lid])).rows[0].inventory_ok === true);
const bk = (await one(`insert into public.inbound_bookings (org_id, status) values ($1,'received') returning id`, [orgA]))[0].id;
await one(`insert into public.discrepancies (booking_id, org_id, product_id, kind, status) values ($1,$2,$3,'short','open')`, [bk, orgA, pa]);
ok('an open discrepancy takes the inventory approval away', (await call(ua, 'aal1', 'select inventory_ok from public.v_listings where id=$1', [lid])).rows[0].inventory_ok === false);
ok('a customer sees only their own listings', (await call(ub, 'aal1', 'select count(*)::int n from public.product_listings')).rows[0].n === 0 && (await call(ua, 'aal1', 'select count(*)::int n from public.product_listings')).rows[0].n === 1);
await submit(ua, lid);
ok('a seller can take back a submitted listing', !(await call(ua, 'aal1', 'select public.withdraw_listing($1)', [lid])).err && (await one('select status from public.product_listings where id=$1', [lid]))[0].status === 'draft');
ok('customers cannot write the table directly', !!(await call(ua, 'aal1', `update public.product_listings set status='published' where id=$1`, [lid])).err);
ok('review and submit are in the audit trail', (await one(`select count(*)::int n from public.audit_log where action like 'listing.%'`))[0].n >= 4);
await db.exec('rollback');
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
