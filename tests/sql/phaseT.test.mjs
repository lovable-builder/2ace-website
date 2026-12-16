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


// ---------- orders ----------
const ship = { name: 'Jan Kowalski', line1: 'Prosta 1', postal: '00-001', city: 'Warszawa', country: 'PL', phone: '500600700' };
const ord = (conn, ref, over = {}) => svc(`select public.bridge_create_order($1,$2,$3::jsonb,$4,$5::jsonb) r`, [conn, ref, JSON.stringify(over.ship ?? ship), null, JSON.stringify(over.lines ?? [{ sku: 'REV-1', qty: 2 }])]);
const o1 = await ord(A.id, 'WC-1001');
ok('a paid shop order becomes a 2ACE order, reserved from stock', !o1.err && o1.rows[0].r.status === 'allocated' && /^ORD-/.test(o1.rows[0].r.ref) && o1.rows[0].r.duplicate === false);
ok('it is a marketplace order with the buyer address', (await one(`select channel, ship_name, ship_phone from public.orders where external_ref='WC-1001'`))[0].channel === 'marketplace');
ok('stock is reserved', (await one(`select reserved from public.stock_levels where product_id=$1`, [pa]))[0].reserved === 2);
ok('sending the same order again does not create a second one', (await ord(A.id, 'WC-1001')).rows[0].r.duplicate === true && (await one(`select count(*)::int n from public.orders where external_ref='WC-1001'`))[0].n === 1);
{ // A shop order is never refused for its address: it arrives as typed, is reserved, and says what to fix.
  const bad = await ord(A.id, 'WC-1002', { ship: { ...ship, name: 'Jan', phone: '', country: 'PO' }, lines: [{ sku: 'REV-1', qty: 1 }] });
  const row = (await one(`select id, status, ship_name, ship_phone, ship_country, address_issue from public.orders where external_ref='WC-1002'`))[0];
  ok('a bad address still becomes an order, reserved from stock', !bad.err && bad.rows[0].r.status === 'allocated' && row.status === 'allocated', bad.err);
  ok('it keeps what the buyer typed', row.ship_name === 'Jan' && row.ship_phone === null && row.ship_country === 'PO');
  ok('it says every problem, for staff and in the answer to the shop', /first name and a surname/.test(row.address_issue) && /phone number is missing/.test(row.address_issue) && /"PO" is not a country code/.test(row.address_issue) && bad.rows[0].r.address_issue === row.address_issue, row.address_issue);
  const nohouse = await ord(A.id, 'WC-1003', { ship: { ...ship, line1: 'Prosta' }, lines: [{ sku: 'REV-1', qty: 1 }] });
  ok('a missing house number arrives too, flagged', !nohouse.err && /house number/.test((await one(`select address_issue from public.orders where external_ref='WC-1003'`))[0].address_issue));
  ok('a clean address carries no flag', (await one(`select address_issue from public.orders where external_ref='WC-1001'`))[0].address_issue === null);
  const fixed = await call(admin, 'aal2', 'select public.update_order_ship($1,$2::jsonb)', [row.id, JSON.stringify(ship)]);
  ok('saving corrected details clears the flag', !fixed.err && (await one(`select address_issue, ship_country from public.orders where id=$1`, [row.id]))[0].address_issue === null, fixed.err);
  ok('the correction itself must pass every rule', !!(await call(admin, 'aal2', 'select public.update_order_ship($1,$2::jsonb)', [row.id, JSON.stringify({ ...ship, country: 'PO' })])).err);
  await W('select public.cancel_order($1)', [row.id]);
  await W('select public.cancel_order((select id from public.orders where external_ref=$1))', ['WC-1003']);
}
ok('an unknown SKU is refused', (await ord(A.id, 'WC-1004', { lines: [{ sku: 'NOPE', qty: 1 }] })).hint === 'sku_unknown');
ok('another customer\'s SKU is unknown to this key', (await ord(B.id, 'WC-1005', { lines: [{ sku: 'REV-1', qty: 1 }] })).rows[0].r.duplicate === false, 'B has its own REV-1');
ok('a bad quantity is refused', (await ord(A.id, 'WC-1006', { lines: [{ sku: 'REV-1', qty: 0 }] })).hint === 'validation_failed');
ok('a refused order leaves nothing behind', (await one(`select count(*)::int n from public.orders where external_ref in ('WC-1004','WC-1006')`))[0].n === 0);
ok('more than the stock gives a held order (safety net), not an error', (await ord(A.id, 'WC-1007', { lines: [{ sku: 'REV-1', qty: 50 }] })).rows[0].r.status === 'held');
ok('the shop can read its orders by number', (await svc(`select public.bridge_orders($1, array['WC-1001','WC-1007','WC-9999']) r`, [A.id])).rows[0].r.items.length === 2);
ok('another customer cannot read them', (await svc(`select public.bridge_orders($1, array['WC-1001']) r`, [B.id])).rows[0].r.items.length === 0);
ok('cancelling releases the reservation', (await svc(`select public.bridge_cancel_order($1,'WC-1001') r`, [A.id])).rows[0].r.status === 'cancelled' && (await one(`select reserved from public.stock_levels where product_id=$1`, [pa]))[0].reserved === 0);
ok('cancelling twice is harmless', (await svc(`select public.bridge_cancel_order($1,'WC-1001') r`, [A.id])).rows[0].r.status === 'cancelled');
ok('another customer cannot cancel it', (await svc(`select public.bridge_cancel_order($1,'WC-1007') r`, [B.id])).hint === 'not_found');
await one(`update public.orders set status='picking' where external_ref='WC-1007'`);
ok('an order being picked cannot be cancelled', (await svc(`select public.bridge_cancel_order($1,'WC-1007') r`, [A.id])).hint === 'order_not_cancellable');
const sid = (await one(`select id from public.orders where external_ref='WC-1007'`))[0].id;
await one(`update public.orders set status='shipped', shipped_at=now() where id=$1`, [sid]);
await one(`insert into public.shipments (order_id, org_id, status, env, service_id, carrier, service_name, tracking_numbers, cost_net, cost_gross, markup_percent, bill_net, bill_gross) values ($1,$2,'purchased','sandbox',1,'inpost','Kurier','{TRK123}',10,12.3,0,10,12.3)`, [sid, orgA]);
const rd = (await svc(`select public.bridge_orders($1, array['WC-1007']) r`, [A.id])).rows[0].r.items[0];
ok('once shipped the shop gets the carrier and tracking number', rd.status === 'shipped' && rd.shipment.tracking_numbers[0] === 'TRK123' && rd.shipment.carrier === 'inpost');
ok('and never sees what the label cost 2ACE', !JSON.stringify(rd).includes('cost') && !JSON.stringify(rd).includes('markup'));
ok('customers cannot call the order functions', !!(await call(ua, 'aal1', 'select public.bridge_create_order($1,$2,$3::jsonb,null,$4::jsonb)', [A.id, 'X', JSON.stringify(ship), '[]'])).err);
ok('a key without the orders scope is refused', await (async () => { await one(`update public.bridge_connections set scopes = array['products:read'] where id=$1`, [A.id]); const r = await ord(A.id, 'WC-1100'); await one(`update public.bridge_connections set scopes = array['products:read','stock:read','orders:write','orders:read'] where id=$1`, [A.id]); return r.hint === 'scope_denied'; })());

// ---------- edits made in the shop ----------
const live = (await one(`select id from public.product_listings where product_id=$1 and status='published'`, [pa]))[0].id;
ok('an edit in the shop marks the live listing and keeps what changed', (await ev(A.id, live, 'edited', 'tytuł, cena')).rows[0].r === 'published' && (await one('select shop_edit_note from public.product_listings where id=$1', [live]))[0].shop_edit_note === 'tytuł, cena');
ok('the seller sees the mark', (await call(ua, 'aal1', 'select shop_edit_note from public.v_listings where id=$1', [live])).rows[0].shop_edit_note === 'tytuł, cena');
ok('another customer cannot mark it', (await ev(B.id, live, 'edited', 'x')).hint === 'not_found');
ok('the seller can dismiss the mark', !(await call(ua, 'aal1', 'select public.ack_shop_edit($1)', [live])).err && (await one('select shop_edit_note from public.product_listings where id=$1', [live]))[0].shop_edit_note === null);
ok('another customer cannot dismiss it', !!(await call(ub, 'aal1', 'select public.ack_shop_edit($1)', [live])).err);
await ev(A.id, live, 'edited', 'opis');
await save(ua, orgA, pa, { price: 70 }); const rv = (await one(`select id from public.product_listings where product_id=$1 and status='draft'`, [pa]))[0].id;
await submit(ua, rv); await review(admin, rv, true); await svc(`select public.bridge_listing_published($1,$2,'777')`, [A.id, rv]);
ok('publishing a new version clears the mark', (await one('select shop_edit_note from public.product_listings where id=$1', [rv]))[0].shop_edit_note === null);
ok('edits on a listing that is not live are ignored', (await ev(A.id, live, 'edited', 'x')).rows[0].r === 'superseded');
await db.exec('rollback');
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
