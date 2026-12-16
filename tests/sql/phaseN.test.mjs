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

const b0 = (await call(ua, 'aal1', 'select public.save_notice_draft($1,$2,$3::int[],null,null,null) id', [orgA, S1, [5]])).rows[0].id;
await call(ua, 'aal1', 'select public.submit_notice($1,$2,$3,null)', [b0, 'DHL', 'T1']);
await call(wh, 'aal2', 'select public.receive_box($1,3, p_ains => public.t_box_ains($1, 3))', [(await one('select code from public.inbound_boxes where booking_id=$1', [b0]))[0].code]);
await call(wh, 'aal2', 'select public.receive_close($1)', [b0]);

const ask = (u, org, kind = 'write_off', extra = {}) => call(u, 'aal2', 'select public.request_customer_approval($1,$2,$3,$4,$5,$6,$7,$8) id', [org, kind, extra.summary ?? 'Two mugs broke in storage', extra.proposal ?? 'Write off 2 units', extra.product ?? S1, extra.qty ?? 2, extra.rt ?? null, extra.rid ?? null]);
const decide = (u, id, yes, note = null) => call(u, 'aal1', 'select public.decide_approval($1,$2,$3)', [id, yes, note]);

const a1 = (await ask(wh, orgA)).rows?.[0]?.id;
ok('the warehouse raises a write-off for the customer to approve', !!a1);
ok('a customer cannot raise approvals themselves', !!(await ask(ua, orgA)).err);
ok('support cannot raise approvals (read-only)', !!(await ask(support, orgA)).err);
ok('an unknown kind is refused', /Unknown kind/.test((await ask(wh, orgA, 'free_money')).err || ''));
ok("a product of another customer is refused", /does not belong/.test((await ask(wh, orgA, 'write_off', { product: SB })).err || ''));
ok('the customer sees it', (await call(ua, 'aal1', 'select count(*)::int n from public.customer_approvals')).rows[0].n === 1);
ok('another customer does not', (await call(ub, 'aal1', 'select count(*)::int n from public.customer_approvals')).rows[0].n === 0);
ok('staff cannot decide for the customer', /Only the customer/.test((await call(wh, 'aal2', 'select public.decide_approval($1,true,null)', [a1])).err || ''));
ok('another customer cannot decide', !!(await decide(ub, a1, true)).err);
ok('the customer approves', !(await decide(ua, a1, true, 'ok')).err);
const st1 = (await one('select status, decision_note, decided_at is not null d from public.customer_approvals where id=$1', [a1]))[0];
ok('the decision is stored with its note and time', st1.status === 'approved' && st1.decision_note === 'ok' && st1.d === true);
ok('it cannot be decided twice', /already decided/.test((await decide(ua, a1, false)).err || ''));
const a2 = (await ask(wh, orgA, 'return_grade', { summary: 'Return R-1 came back with scratches (grade B)', proposal: 'Sell as grade B', product: S2, qty: 1 })).rows[0].id;
ok('the customer can reject', !(await decide(ua, a2, false, 'no, send them back')).err && (await one('select status from public.customer_approvals where id=$1', [a2]))[0].status === 'rejected');
// approving a delivery difference closes the difference
const dd = (await one(`select id from public.discrepancies where status='open' limit 1`))[0];
ok('there is an open discrepancy to approve', !!dd);
const a3 = (await ask(wh, orgA, 'delivery_difference', { summary: 'Fewer arrived', proposal: 'Accept the short delivery', rt: 'discrepancy', rid: dd.id })).rows[0].id;
await decide(ua, a3, true);
ok('approving a difference resolves it', (await one('select status, resolution from public.discrepancies where id=$1', [dd.id]))[0].status === 'resolved');
const a4 = (await ask(wh, orgA, 'damaged_goods')).rows[0].id;
ok('staff can withdraw a pending approval', !(await call(wh, 'aal2', 'select public.withdraw_approval($1)', [a4])).err && (await one('select status from public.customer_approvals where id=$1', [a4]))[0].status === 'withdrawn');
ok('a withdrawn approval cannot be decided', /already decided/.test((await decide(ua, a4, true)).err || ''));
ok('the decisions are in the audit trail', (await one(`select count(*)::int n from public.audit_log where action in ('approval.approve','approval.reject')`))[0].n === 3);
await db.exec('rollback');
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
