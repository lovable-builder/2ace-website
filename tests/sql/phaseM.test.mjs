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

await db.exec("update public.wms_settings set value='on' where key='auto_putaway'");
const draft = (u, org, p, boxes, units = null, id = null) => call(u, 'aal1', 'select public.save_notice_draft($1,$2,$3::int[],$4,null,$5) id', [org, p, boxes, units, id]);
const submit = (u, id, car = 'DHL', trk = 'JD0001', exp = null) => call(u, 'aal1', 'select public.submit_notice($1,$2,$3,$4)', [id, car, trk, exp]);

// ---- A3: draft first, airway bill later ----
const d1 = (await draft(ua, orgA, S1, [6, 4])).rows?.[0]?.id;
ok('a customer saves a draft with two boxes', !!d1);
const bk = (await one('select status, tracking, ref from public.inbound_bookings where id=$1', [d1]))[0];
ok('the draft has no airway bill yet and is a draft', bk.status === 'draft' && bk.tracking === null);
ok('a draft is not counted as incoming stock', (await one('select incoming from public.v_inventory_by_product where product_id=$1', [S1]))[0].incoming === 0);
const bxs = await one('select code, units, box_no from public.inbound_boxes where booking_id=$1 order by box_no', [d1]);
ok('every box has its own code', bxs.length === 2 && bxs[0].code === bk.ref + '-01' && bxs[1].code === bk.ref + '-02' && bxs[0].units === 6 && bxs[1].units === 4, JSON.stringify(bxs));
ok('the notice expects the sum of the boxes', (await one('select expected_qty from public.inbound_lines where booking_id=$1', [d1]))[0].expected_qty === 10);
ok('a draft can be changed (boxes are rebuilt)', !(await draft(ua, orgA, S1, [5, 5, 5], null, d1)).err && (await one('select count(*)::int n from public.inbound_boxes where booking_id=$1', [d1]))[0].n === 3);
ok('units must match the boxes', /do not add up/.test((await draft(ua, orgA, S1, [5, 5], 12)).err || ''));
ok('an empty box is refused', /at least 1 unit/.test((await draft(ua, orgA, S1, [5, 0])).err || ''));
ok('one unit count alone makes one box', (await one('select count(*)::int n from public.inbound_boxes where booking_id=$1', [(await draft(ua, orgA, S2, null, 7)).rows[0].id]))[0].n === 1);
ok("a customer cannot draft for another customer's product", /not found|permission/.test((await draft(ua, orgA, SB, [1])).err || ''));
ok('a customer cannot draft for another organization', !!(await draft(ua, orgB, SB, [1])).err);
ok('the warehouse cannot receive a draft', /already|draft/.test((await W('select public.receive_line($1,$2,1,$3, p_ains => public.t_ains($2, 1))', [d1, S1, 'good'])).err || '') || !!(await W('select public.receive_line($1,$2,1,$3, p_ains => public.t_ains($2, 1))', [d1, S1, 'good'])).err);
ok('sending needs carrier and airway bill', /airway bill/.test((await submit(ua, d1, 'DHL', '')).err || ''));
ok("another customer cannot send the notice", !!(await submit(ub, d1)).err);
ok('the customer sends the notice with the airway bill', !(await submit(ua, d1, 'DHL', 'JD0001')).err);
ok('sent notice is booked with its airway bill', (await one('select status, tracking, carrier from public.inbound_bookings where id=$1', [d1]))[0].status === 'booked');
ok('sent notice counts as incoming', (await one('select incoming from public.v_inventory_by_product where product_id=$1', [S1]))[0].incoming === 15);
ok('a sent notice cannot be edited or sent twice', /draft/.test((await draft(ua, orgA, S1, [1], null, d1)).err || '') && /already sent/.test((await submit(ua, d1)).err || ''));
const d2 = (await draft(ua, orgA, S2, [3])).rows[0].id;
ok('a draft can be deleted', !(await call(ua, 'aal1', 'select public.delete_notice_draft($1)', [d2])).err && (await one('select count(*)::int n from public.inbound_bookings where id=$1', [d2]))[0].n === 0);
ok('a sent notice cannot be deleted as a draft', /Only a draft/.test((await call(ua, 'aal1', 'select public.delete_notice_draft($1)', [d1])).err || ''));
ok('the sending is in the audit trail', (await one(`select count(*)::int n from public.audit_log where action='inbound.submit'`))[0].n === 1);
const pend = (await call(uc, 'aal1', 'select public.save_notice_draft($1,$2,$3::int[],null,null,null)', [orgC, S1, [1]]));
ok('a pending (not active) customer cannot draft a notice', !!pend.err);

// ---- A4/A5: scan the box ----
const rb = (code, n, c = 'good') => call(wh, 'aal2', 'select public.receive_box($1,$2,$3, p_ains => public.t_box_ains($1, $2)) r', [code, n, c]);
ok('a customer cannot scan boxes', !!(await call(ua, 'aal1', 'select public.receive_box($1,5, p_ains => public.t_box_ains($1, 5))', [bk.ref + '-01'])).err);
const s1 = await rb(bk.ref + '-01', 5);
ok('scanning a box books the units in', !s1.err && s1.rows[0].r.matches === true && s1.rows[0].r.boxes_left === 2, JSON.stringify(s1));
ok('the units are on the shelf at once', (await one('select on_hand from public.v_inventory_by_product where product_id=$1', [S1]))[0].on_hand === 5);
ok('the same box cannot be scanned twice', /already scanned/.test((await rb(bk.ref + '-01', 5)).err || ''));
ok('an unknown code is refused', /No box/.test((await rb('IN-999999-01', 1)).err || ''));
const s2 = await rb(bk.ref + '-02', 4);
ok('a box with different units than declared is flagged', s2.rows[0].r.matches === false && s2.rows[0].r.declared === 5);
const s3 = await rb(bk.ref.toLowerCase() + '-03', 5);
ok('codes are not case sensitive; last box leaves none', s3.rows[0].r.boxes_left === 0);
const cl = await W('select public.receive_close($1) r', [d1]);
ok('closing records the short count as a difference (14 of 15)', !cl.err && (await one(`select kind, expected_qty, received_qty from public.discrepancies where booking_id=$1`, [d1]))[0].kind === 'short');
await db.exec('rollback');
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
