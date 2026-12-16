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
// every product gets a valid GTIN and a photo, as a delivery notice requires
let gtinN = 100000;
const mkGtin = () => { const b = '590' + String(++gtinN).padStart(9, '0'); let s = 0; for (let i = 0; i < 12; i++) s += +b[i] * (i % 2 ? 3 : 1); return b + ((10 - s % 10) % 10); };
const pr = async (u, org, sku, name) => { const id = (await call(u, 'aal1', 'select public.create_product($1,$2,$3,$4) id', [org, sku, name, mkGtin()])).rows?.[0]?.id; if (id) await db.query("update public.products set photo_paths = array['t.jpg'] where id = $1", [id]); return id; };

const SA = await pr(ua, orgA, 'MUG-BLUE', 'Blue mug'), SB = await pr(ub, orgB, 'B-ONE', 'B product');
const notice = async (u, org, prod, boxes) => { const id = (await call(u, 'aal1', 'select public.save_notice_draft($1,$2,$3) id', [org, prod, boxes])).rows?.[0]?.id; await call(u, 'aal1', "select public.submit_notice($1,'DHL','TRK1')", [id]); return id; };
const nA = await notice(ua, orgA, SA, [10, 5]), nB = await notice(ub, orgB, SB, [7]);
const boxes = async (n) => (await one('select code, units from public.inbound_boxes where booking_id=$1 order by box_no', [n]));
const bA = await boxes(nA), bB = await boxes(nB);

ok('auto put-away is off by default now', (await one("select value from public.wms_settings where key='auto_putaway'"))[0].value === 'off');

// look-ups
const lk = async (c) => (await W('select public.wms_lookup($1) j', [c])).rows?.[0]?.j;
ok('a box label is recognised with customer, product and units', (await lk(bA[0].code))?.type === 'box' && (await lk(bA[0].code)).org_id === orgA && (await lk(bA[0].code)).units === 10 && (await lk(bA[0].code)).sku === 'MUG-BLUE');
const codeA = (await one('select internal_code from public.products where id=$1', [SA]))[0].internal_code;
const uk = await lk(codeA);
{ const bx = await lk(bA[0].code), g = (await one('select gtin from public.products where id=$1', [SA]))[0].gtin;
  ok('a box label also returns the product AIN (and its GTIN for information), for counting piece by piece', bx.ain === codeA && bx.internal_code === codeA && bx.gtin === g && bx.barcodes === undefined, JSON.stringify(bx)); }
ok('the AIN finds the product and its customer', uk?.type === 'product' && uk.via === 'ain' && uk.ain === codeA && uk.org_id === orgA && uk.id === SA, JSON.stringify(uk));
ok('a shelf code is still a location', (await lk('A-01'))?.type === 'location');
ok('an unknown code is none', (await lk('NOPE-1'))?.type === 'none');

// receive boxes onto ONE shared shelf, for two customers
const rb = (code, units, cond, shelf) => W('select public.receive_box($1,$2,$3,null,$4, p_ains => public.t_box_ains($1, $2)) j', [code, units, cond, shelf]);
let r1 = await rb(bA[0].code, 10, 'good', 'a-01');
ok('a box of customer A lands on the shelf in one step', r1.rows?.[0]?.j?.location === 'A-01' && r1.rows[0].j.shelved === true && r1.rows[0].j.matches === true, JSON.stringify(r1));
let r2 = await rb(bB[0].code, 7, 'good', 'A-01');
ok('a box of customer B lands on the SAME shelf', r2.rows?.[0]?.j?.location === 'A-01', JSON.stringify(r2));
const sl = await one(`select o.name, s.on_hand from public.stock_levels s join public.organizations o on o.id=s.org_id join public.locations l on l.id=s.location_id where l.code='A-01' order by o.name`);
ok('one shelf holds two customers, one ledger row each', sl.length === 2 && sl.map((x) => x.on_hand).sort().join() === '10,7', JSON.stringify(sl));
ok('nothing is left waiting in receiving', (await one(`select coalesce(sum(s.on_hand),0)::int n from public.stock_levels s join public.locations l on l.id=s.location_id where l.kind='receiving'`))[0].n === 0);
ok('the goods are sellable straight away', (await one(`select count(*)::int n from public.stock_levels s join public.locations l on l.id=s.location_id where l.kind='bin' and s.on_hand - s.reserved > 0`))[0].n === 2);

// refusals
ok('scanning the same box twice is refused', /already scanned/.test((await rb(bA[0].code, 10, 'good', 'A-01')).err || ''));
ok('an unknown shelf is refused and the box stays unreceived', /No shelf has the code NOPE/.test((await rb(bA[1].code, 5, 'good', 'NOPE')).err || '') && (await one('select received_at from public.inbound_boxes where code=$1', [bA[1].code]))[0].received_at === null);
ok('the receiving area is not a shelf', /is not a shelf/.test((await rb(bA[1].code, 5, 'good', 'R1')).err || ''));
ok('damaged goods cannot be put on a shelf', /Only good goods go on a shelf/.test((await rb(bA[1].code, 5, 'damaged', 'A-01')).err || ''));
ok('a switched-off shelf is refused', await (async () => { await W('select public.set_location_active($1,false)', [B2]); return /No shelf has the code/.test((await rb(bA[1].code, 5, 'good', 'A-02')).err || ''); })());
await W('select public.set_location_active($1,true)', [B2]);

// without a shelf the goods wait in receiving; damaged goods go to quarantine
let r3 = await rb(bA[1].code, 4, 'good', null);
ok('without a shelf good goods wait in receiving (4 of 5 counted)', r3.rows?.[0]?.j?.location === 'R1' && r3.rows[0].j.matches === false, JSON.stringify(r3));
const nA2 = await notice(ua, orgA, SA, [3]); const bA2 = await boxes(nA2);
let r4 = await rb(bA2[0].code, 3, 'damaged', null);
ok('damaged goods go to quarantine', r4.rows?.[0]?.j?.location === 'Q1', JSON.stringify(r4));
// later put-away from receiving onto a shelf
const pa = await W(`select public.putaway($1,$2,$3,$4,4,'', 'k1', p_scan => public.t_ain($2))`, [orgA, SA, R1, B2]);
ok('put-away from receiving to another shelf works (no assignment needed)', !pa.err, JSON.stringify(pa));

// the database refuses cross-customer product mixups
ok('stock for a product of another customer is still refused', /does not belong to this customer/.test(await raw(`insert into public.stock_movements (org_id, product_id, location_id, qty, reason) values ($1,$2,$3,1,'adjust')`, [orgB, SA, B1])));

// what a customer can see
const visA = (await call(ua, 'aal1', `select code from public.locations order by code`)).rows?.map((x) => x.code) || [];
ok('customer A sees the shelves holding A goods and the shared areas', visA.includes('A-01') && visA.includes('A-02') && visA.includes('R1') && visA.includes('Q1'), JSON.stringify(visA));
ok('customer A does not see a shelf that holds only other customers goods', !visA.includes('B-01'), JSON.stringify(visA));
await W(`select public.putaway($1,$2,$3,$4,1,'', 'k2', p_scan => public.t_ain($2))`, [orgB, SB, B1, B3]);
const visB = (await call(ub, 'aal1', `select code from public.locations order by code`)).rows?.map((x) => x.code) || [];
ok('customer B sees B-01 once its goods are there', visB.includes('B-01'), JSON.stringify(visB));
ok('customer A still does not see B-01', !((await call(ua, 'aal1', `select code from public.locations`)).rows || []).some((x) => x.code === 'B-01'));


// ---- adding many shelves at once ----
const cs = await W(`select public.create_shelves('C-01-', 1, 12) r`);
ok('create_shelves makes a numbered range in one call', !cs.err && cs.rows[0].r.length === 12 && cs.rows[0].r[0] === 'C-01-01' && cs.rows[0].r[11] === 'C-01-12', JSON.stringify(cs));
ok('they are shelves, switched on, and assigned to nobody', (await one(`select count(*)::int n from public.locations where code like 'C-01-%' and kind='bin' and active`))[0].n === 12 && (await one(`select count(*)::int n from public.location_assignments`))[0].n === 0);
ok('an existing code stops the whole batch', /already exists/.test((await W(`select public.create_shelves('C-01-', 10, 15)`)).err || '') && (await one(`select count(*)::int n from public.locations where code like 'C-01-%'`))[0].n === 12);
ok('lower case is fixed and pallet places are allowed', (await W(`select public.create_shelves('pal-', 1, 3, 'pallet') r`)).rows?.[0]?.r?.[2] === 'PAL-03');
ok('more than 200 at once is refused', /at most 200/.test((await W(`select public.create_shelves('Z-', 1, 300)`)).err || ''));
ok('a bad range is refused', /Choose a range/.test((await W(`select public.create_shelves('Z-', 5, 2)`)).err || ''));
ok('the receiving area cannot be created as a shelf', /shelf or pallet/.test((await W(`select public.create_shelves('Z-', 1, 2, 'receiving')`)).err || ''));
ok('a customer cannot add shelves', !!(await call(ua, 'aal1', `select public.create_shelves('Q-', 1, 2)`)).err);
ok('support cannot add shelves', !!(await call(support, 'aal2', `select public.create_shelves('Q-', 1, 2)`)).err);
ok('adding shelves is audited once', (await one(`select count(*)::int n from public.audit_log where action='location.create_many'`))[0].n >= 2);


// ---- returned and damaged items: scan the unit label, one scan = one unit ----
const code = (await one('select internal_code from public.products where id=$1', [SA]))[0].internal_code;
const ru = (c, area, key) => W('select public.receive_unit($1,$2,1,null,$3) j', [c, area, key]);
const u1 = await ru(code, 'returns', 'u1'), u2 = await ru(code.toLowerCase(), 'returns', 'u2');
ok('scanning a unit label counts one returned unit for the right customer', u1.rows?.[0]?.j?.org_id === orgA && u1.rows[0].j.sku === 'MUG-BLUE' && u1.rows[0].j.location === 'RETURNS' && u1.rows[0].j.here === 1, JSON.stringify(u1));
ok('scanning again adds another (lower case is fine)', u2.rows?.[0]?.j?.here === 2);
ok('a repeated scan with the same key counts once', (await ru(code, 'returns', 'u2')).rows?.[0]?.j?.here === 2);
ok('the RETURNS area was created by itself, as a returns area', (await one(`select kind from public.locations where code='RETURNS'`))[0]?.kind === 'returns');
const d1 = await ru(code, 'damaged', 'd1');
ok('a damaged item goes to quarantine', d1.rows?.[0]?.j?.location === 'Q1' && d1.rows[0].j.here >= 1, JSON.stringify(d1));
ok('returned stock is not sellable until it is put on a shelf', (await one(`select coalesce(sum(s.on_hand),0)::int n from public.stock_levels s join public.locations l on l.id=s.location_id where l.code='RETURNS' and l.kind in ('bin','pallet')`))[0].n === 0);
const back = await W(`select public.putaway($1,$2,$3,$4,2,'', 'rb1', p_scan => public.t_ain($2))`, [orgA, SA, (await one(`select id from public.locations where code='RETURNS'`))[0].id, B1]);
ok('after checking, returned items are put on a shelf with the normal put-away', !back.err, JSON.stringify(back));
ok('an unknown code is refused with a clear message', /Not an AIN/.test((await ru('2A-999999', 'returns', 'x1')).err || ''));
ok('a product barcode is not a unit label', /Not an AIN/.test((await ru('5901234123457', 'returns', 'x2')).err || ''));
ok('only returned or damaged are valid areas', /returned or damaged/.test((await ru(code, 'shelf', 'x3')).err || ''));
ok('a customer cannot use it', !!(await call(ua, 'aal1', `select public.receive_unit($1,'returns')`, [code])).err);
ok('support cannot use it', !!(await call(support, 'aal2', `select public.receive_unit($1,'returns')`, [code])).err);
ok('each scan is audited', (await one(`select count(*)::int n from public.audit_log where action='return.unit'`))[0].n >= 3);
ok('the movement says it came from a returned unit', (await one(`select count(*)::int n from public.stock_movements where ref_type='return_unit' and reason='receive'`))[0].n >= 3);


// ---- add stock by hand onto a chosen shelf ----
const as2 = await W(`select public.add_stock($1,$2,6,'Opening stock','as-1','a-02') r`, [orgA, SA]);
ok('add stock puts the units on the chosen shelf', !as2.err && as2.rows[0].r.location === 'A-02' && as2.rows[0].r.qty === 6, JSON.stringify(as2));
ok('another customer can add stock to the same shelf', !(await W(`select public.add_stock($1,$2,2,null,'as-2','A-02')`, [orgB, SB])).err && (await one(`select count(distinct s.org_id)::int n from public.stock_levels s join public.locations l on l.id=s.location_id where l.code='A-02' and s.on_hand>0`))[0].n === 2);
ok('add stock without a shelf uses the first shelf', (await W(`select public.add_stock($1,$2,1) r`, [orgA, SA])).rows?.[0]?.r?.location === (await one(`select code from public.locations where kind='bin' and active order by code limit 1`))[0].code);
ok('add stock refuses an unknown shelf and the receiving area', /No shelf has the code/.test((await W(`select public.add_stock($1,$2,1,null,null,'NOPE')`, [orgA, SA])).err || '') && /is not a shelf/.test((await W(`select public.add_stock($1,$2,1,null,null,'R1')`, [orgA, SA])).err || ''));
ok('add stock still refuses another customers product', /not found for this customer/.test((await W(`select public.add_stock($1,$2,1)`, [orgA, SB])).err || ''));

console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
