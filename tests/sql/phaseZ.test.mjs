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
// stock: 10 blue mugs in bin A-01 and 5 red mugs in A-02, put away through the real functions
let k = 0; const stock = async (org, prod, qty, bin, cond = 'good') => {
  const bk = (await call(ua, 'aal1', `select public.book_inbound($1,'DHL',null,null,null,$2::jsonb) id`, [org, lines([{ product_id: prod, qty }])])).rows[0].id;
  await W(`select public.receive_line($1,$2,$3,$4,'',null,null,$5, p_ains => public.t_ains($2, $3))`, [bk, prod, qty, cond, 'seed' + (++k)]);
  if (bin) await W('select public.putaway($1,$2,$3,$4,$5,$6,$7, p_scan => public.t_ain($2))', [org, prod, R1, bin, qty, '', 'put' + k]);
};
await stock(orgA, S1, 10, B1); await stock(orgA, S2, 5, B2);
const lvl = async (p, l) => (await one('select on_hand, reserved from public.stock_levels where product_id=$1 and location_id=$2', [p, l]))[0];
const ship = { name: 'Jan Nowak', line1: 'Prosta 1', postal: '00-001', city: 'Warszawa', country: 'PL', email: 'jan@example.pl', phone: '+48600100200' };
// Orders are created by 2ACE staff (customers are read-only). A customer user passed here is mapped to a warehouse user, so the suites can keep building their fixtures.
const order = (u, aal, org, ext, ls, sh = ship) => { const st = [admin, support, wh, wh2].includes(u); return call(st ? u : wh, st ? aal : 'aal2', `select public.create_order($1,$2,$3::jsonb,null,$4::jsonb) r`, [org, ext, JSON.stringify(sh), lines(ls)]); };


// ---- before there is a packing station ----
let o1 = await order(ua, 'aal1', orgA, 'P-1', [{ product_id: S1, qty: 4 }, { product_id: S2, qty: 2 }]);
ok('the order is reserved first', o1.rows?.[0]?.r?.status === 'allocated', JSON.stringify(o1));
const O1 = o1.rows[0].r.id;
const allocOf = async (oid) => await one(`select a.id, a.product_id, a.qty, a.status, l.code from public.allocations a join public.locations l on l.id = a.location_id where a.order_id = $1 order by l.code`, [oid]);
let al = await allocOf(O1); const A1 = al.find((x) => x.product_id === S1), A2 = al.find((x) => x.product_id === S2);
// (a packing station is now created automatically on the first pick; see phaseD.test.mjs)
const PK = await mkLoc('PACK-1', 'pack');

// ================= AIN: the 2ACE Item Number is the only code that moves stock =================
const ain = async (p) => (await one('select internal_code from public.products where id=$1', [p]))[0].internal_code;
const AIN1 = await ain(S1), AIN2 = await ain(S2), AINB = await ain(SB);
const gtin1 = (await one('select gtin from public.products where id=$1', [S1]))[0].gtin;
ok('every product has an AIN in the 2A-000000 form', /^2A-\d{6}$/.test(AIN1) && AIN1 !== AIN2);

// ---- scanning finds only 2ACE codes ----
const look = async (c) => (await W('select public.wms_lookup($1) r', [c])).rows?.[0]?.r;
ok('the AIN finds the product', (await look(AIN1))?.id === S1 && (await look(AIN1)).ain === AIN1);
ok('the AIN works in lower case too', (await look(AIN1.toLowerCase()))?.id === S1);
ok('a GTIN finds nothing and says it is not an AIN', (await look(gtin1))?.type === 'none' && (await look(gtin1)).not_ain === true);
ok('a SKU finds nothing', (await look('MUG-BLUE'))?.type === 'none');

// ---- receiving needs one AIN scan per piece ----
const bk = (await call(ua, 'aal1', `select public.book_inbound($1,'DHL',null,null,null,$2::jsonb) id`, [orgA, lines([{ product_id: S1, qty: 3 }])])).rows[0].id;
const rl = (ains, key = null) => W(`select public.receive_line($1,$2,3,'good','',null,null,$3,$4::text[]) r`, [bk, S1, key, ains]);
ok('receiving without scans is refused', /Scan the AIN label/.test((await rl(null)).err || ''));
ok('receiving by GTIN is refused', /not an AIN/.test((await rl([gtin1, gtin1, gtin1])).err || ''));
ok('receiving with the AIN of another product is refused', /Wrong item/.test((await rl([AIN1, AIN2, AIN1])).err || ''));
ok('receiving with the AIN of another customer is refused', /Wrong item/.test((await rl([AIN1, AINB, AIN1])).err || ''));
ok('two scans for three pieces is refused', /You scanned 2 AIN labels for 3 pieces/.test((await rl([AIN1, AIN1])).err || ''));
const okr = await rl([AIN1, AIN1.toLowerCase(), ' ' + AIN1 + ' '], 'ain-r1');
ok('three AIN scans receive three pieces', !okr.err && okr.rows[0].r.ain === AIN1, JSON.stringify(okr));
const mv = (await one(`select ain, scanned, qty from public.stock_movements where idempotency_key='ain-r1'`))[0];
ok('the ledger row keeps the AIN and every scan', mv.ain === AIN1 && mv.scanned.length === 3 && mv.scanned.every((s) => s === AIN1), JSON.stringify(mv));
ok('every movement in the ledger carries its AIN', (await one(`select count(*)::int n from public.stock_movements where ain is null or ain <> (select internal_code from public.products p where p.id = product_id)`))[0].n === 0);

// ---- putting away needs the AIN ----
const put = (scan, key) => W('select public.putaway($1,$2,$3,$4,3,$5,$6,$7)', [orgA, S1, R1, B1, '', key, scan]);
ok('putting away without the AIN is refused', /Scan the AIN label/.test((await put(null, 'pa-x1')).err || ''));
ok('putting away with the GTIN is refused', /not an AIN/.test((await put(gtin1, 'pa-x2')).err || ''));
ok('putting away with the wrong AIN is refused', /Wrong item/.test((await put(AIN2, 'pa-x3')).err || ''));
ok('putting away with the right AIN works and is recorded', !(await put(AIN1, 'pa-ok')).err && (await one(`select scanned from public.stock_movements where idempotency_key='pa-ok:in'`))[0].scanned[0] === AIN1);

// ---- picking: the shelf, then every piece ----
const o = await order(ua, 'aal1', orgA, 'AIN-1', [{ product_id: S1, qty: 2 }]);
const O = o.rows[0].r.id; const A = (await allocOf(O))[0];
const pick = (bin, ains, key) => W('select public.pick_line($1,$2,$3,$4::text[]) r', [A.id, key, bin, ains]);
ok('picking without scanning the shelf is refused', /Scan the shelf label first/.test((await pick(null, [AIN1, AIN1], 'pk1')).err || ''));
ok('picking from the wrong shelf is refused', /Wrong shelf/.test((await pick('A-02', [AIN1, AIN1], 'pk2')).err || ''));
ok('picking with too few scans is refused', /You scanned 1 AIN labels for 2 pieces/.test((await pick(A.code, [AIN1], 'pk3')).err || ''));
ok('picking a wrong item is refused', /Wrong item/.test((await pick(A.code, [AIN1, AIN2], 'pk4')).err || ''));
ok('picking by GTIN is refused', /not an AIN/.test((await pick(A.code, [gtin1, gtin1], 'pk5')).err || ''));
ok('a refused pick moved nothing', (await one(`select status from public.allocations where id=$1`, [A.id]))[0].status === 'reserved');
ok('the right shelf and two AIN scans pick the line', !(await pick(A.code.toLowerCase(), [AIN1, AIN1], 'pk-ok')).err);
ok('the pick in the ledger keeps both scans', (await one(`select scanned from public.stock_movements where idempotency_key='pk-ok:out'`))[0].scanned.length === 2);

// ---- packing: every piece scanned into the parcel ----
const parcel = JSON.stringify([{ weight_g: 500, length_cm: 20, width_cm: 15, height_cm: 10 }]);
const pack = (ains) => W('select public.pack_order($1,$2::jsonb,$3::text[]) r', [O, parcel, ains]);
ok('packing without scans is refused', /Scan the AIN label on every piece/.test((await pack(null)).err || ''));
ok('packing one piece short is refused', /1 scanned, the order needs 2/.test((await pack([AIN1])).err || ''));
ok('packing an extra item is refused', /not in this order/.test((await pack([AIN1, AIN1, AIN2])).err || ''));
ok('packing by GTIN is refused', /not an AIN/.test((await pack([AIN1, AIN1, gtin1])).err || ''));
ok('packing with every AIN works and is recorded', !(await pack([AIN1, AIN1])).err && (await one('select packed_ains from public.orders where id=$1', [O]))[0].packed_ains.length === 2);

// ---- returns: every piece back is scanned and the return line keeps the AIN ----
const BUYER = { name: 'Anna Nowak', phone: '+48 600 100 200', line1: 'Lipowa 5', postal: '31-000', city: 'Krakow', country: 'PL', email: 'anna@example.pl' };
const rt = (await call(wh, 'aal2', `select public.create_return($1,null,$2::jsonb,'Too small',$3::jsonb) r`, [orgA, JSON.stringify(BUYER), JSON.stringify([{ product_id: S1, qty: 2 }])])).rows?.[0]?.r;
const RID = rt?.id ?? rt; const line = (await one('select id, ain from public.return_lines where return_id=$1', [RID]))[0];
ok('a new return line knows its AIN from the start', line?.ain === AIN1, JSON.stringify(line));
await W('select public.receive_return($1,900,30)', [RID]);
const grade = (ains) => W(`select public.grade_return_line($1,2,'A',null,$2::text[]) r`, [line.id, ains]);
ok('grading a return without scans is refused', /Scan the AIN label/.test((await grade(null)).err || ''));
ok('grading a return with the wrong item is refused', /Wrong item/.test((await grade([AIN1, AIN2])).err || ''));
ok('grading with both AINs puts them back and records the scans', !(await grade([AIN1, AIN1])).err && (await one('select scanned_qty, ain from public.return_lines where id=$1', [line.id]))[0].scanned_qty === 2);
ok('the returned movement keeps the scans', (await one(`select scanned from public.stock_movements where idempotency_key=$1`, ['return:' + line.id]))[0].scanned.length === 2);
ok('a return scanned by AIN at the returns desk is recorded with its scan', !(await W(`select public.receive_unit($1,'returns',1,null,'ru-1')`, [AIN1])).err && (await one(`select scanned from public.stock_movements where idempotency_key='ru-1'`))[0].scanned[0] === AIN1);
ok('a GTIN at the returns desk is refused', /Not an AIN/.test((await W(`select public.receive_unit($1,'returns',1,null,'ru-2')`, [gtin1])).err || ''));

// ---- the AIN never changes and is never a SKU ----
ok('the AIN cannot be changed', /never changes/.test(await raw('update public.products set internal_code = $2 where id = $1', [S1, '2A-999999'])));
ok('a SKU cannot be changed into an AIN', /cannot look like an AIN/.test(await raw('update public.products set sku = $2 where id = $1', [S2, '2A-000777'])));
ok('a new product needs the seller SKU', /Enter your own SKU/.test((await call(ua, 'aal1', 'select public.create_product($1,$2,$3)', [orgA, '', 'No sku'])).err || ''));
ok('the ledger is still append-only', /cannot|not allowed|append/i.test(await raw(`update public.stock_movements set ain = 'X' where idempotency_key = 'ain-r1'`)));

await db.exec('rollback');
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
