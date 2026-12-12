import { ROOT } from '../lib/root.mjs';
import { PGlite } from '@electric-sql/pglite';
import fs from 'node:fs';
const dir = ROOT + '/supabase/migrations/';
const db = new PGlite();
let pass = 0, fail = 0;
const ok = (name, cond, extra = '') => { cond ? pass++ : fail++; console.log((cond ? 'PASS ' : 'FAIL ') + name + (cond || !extra ? '' : '  -> ' + extra)); };
await db.exec(`create role anon nologin; create role authenticated nologin; create role service_role nologin; create schema auth;
create table auth.users (id uuid primary key default gen_random_uuid(), email text, raw_user_meta_data jsonb, aud text, role text, instance_id uuid);
create function auth.uid() returns uuid language sql stable as $$ select (nullif(current_setting('request.jwt.claims', true), '')::jsonb->>'sub')::uuid $$;
create function auth.jwt() returns jsonb language sql stable as $$ select coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb, '{}'::jsonb) $$;
grant usage on schema auth to anon, authenticated, service_role; grant usage on schema public to anon, authenticated, service_role;
alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
alter default privileges in schema public grant all on sequences to anon, authenticated, service_role;
create schema storage; create table storage.buckets (id text primary key, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);
create table storage.objects (id uuid primary key default gen_random_uuid(), bucket_id text, name text, owner uuid, created_at timestamptz default now());
alter table storage.objects enable row level security;
create function storage.foldername(name text) returns text[] language sql immutable as $$ select (string_to_array(name, '/'))[1:array_length(string_to_array(name, '/'), 1) - 1] $$;
grant usage on schema storage to anon, authenticated, service_role; grant all on storage.objects, storage.buckets to authenticated, service_role;`);
for (const f of fs.readdirSync(dir).sort()) { if (f.includes('logos')) continue; await db.exec(fs.readFileSync(dir + f, 'utf8')); }
const n = async (t) => Number((await db.query(`select count(*)::int c from public.${t}`)).rows[0].c);

// An account with a product, a shelf, stock, a shop connection, a delivery and an order.
await db.exec(`insert into auth.users (id, email) values ('00000000-0000-0000-0000-0000000000a1', 'a@x.pl');
insert into public.organizations (id, name, status) values ('00000000-0000-0000-0000-0000000000b1', 'Acme', 'active');
insert into public.members (org_id, user_id, role) values ('00000000-0000-0000-0000-0000000000b1', '00000000-0000-0000-0000-0000000000a1', 'owner');
insert into public.products (id, org_id, sku, name) values ('00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-0000000000b1', 'S1', 'Mug');
insert into public.locations (id, code, kind) values ('00000000-0000-0000-0000-0000000000d1', 'A-01', 'bin');
insert into public.location_assignments (location_id, org_id) values ('00000000-0000-0000-0000-0000000000d1', '00000000-0000-0000-0000-0000000000b1');
insert into public.bridge_connections (org_id) values ('00000000-0000-0000-0000-0000000000b1');
select public.wms_post('00000000-0000-0000-0000-0000000000b1', '00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-0000000000d1', 5, 'adjust', 'test', 't', '', null, null, 'seed');`);
ok('seed: stock and movement exist', (await n('stock_movements')) === 1 && (await n('stock_levels')) === 1);
let blocked = false; try { await db.exec('delete from public.stock_movements'); } catch { blocked = true; }
ok('the stock history is protected before the flush', blocked);
const subs = await n('subscriptions'), plans = await n('plans');

await db.exec(fs.readFileSync(ROOT + '/supabase/maintenance/flush-warehouse.sql', 'utf8'));
for (const t of ['products', 'locations', 'stock_levels', 'stock_movements', 'bridge_connections', 'inbound_bookings', 'orders', 'returns', 'product_listings']) ok('flushed: ' + t + ' is empty', (await n(t)) === 0);
ok('accounts are kept', (await n('organizations')) === 1 && (await n('members')) === 1);
ok('plans and subscriptions are untouched', (await n('plans')) === plans && (await n('subscriptions')) === subs);
const on = (await db.query("select count(*)::int c from pg_trigger where tgrelid = 'public.stock_movements'::regclass and tgname like 'stock_movements_no_%' and tgenabled = 'O'")).rows[0].c;
ok('both stock history guards are switched back on', on === 2, String(on));
let t2 = false; try { await db.exec('truncate public.stock_movements'); } catch { t2 = true; }
ok('truncate is blocked again after the flush', t2);
const code = (await db.query("select '2A-' || lpad(nextval('public.product_code_seq')::text, 6, '0') c")).rows[0].c;
ok('product codes start again at 2A-000001', code === '2A-000001', code);
console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
