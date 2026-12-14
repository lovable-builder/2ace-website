import { ROOT } from '../lib/root.mjs';
import { PGlite } from '@electric-sql/pglite';
import fs from 'node:fs';

const db = new PGlite();
const dir = ROOT + '/supabase/migrations/';
let pass = 0, fail = 0;
const ok = (name, condition, extra = '') => {
  condition ? pass++ : fail++;
  console.log((condition ? 'PASS ' : 'FAIL ') + name + (condition || !extra ? '' : `  -> ${extra}`));
};

await db.exec(`
  create role anon nologin; create role authenticated nologin; create role service_role nologin;
  create schema auth;
  create table auth.users (id uuid primary key default gen_random_uuid(), email text, raw_user_meta_data jsonb, aud text, role text, instance_id uuid);
  create function auth.uid() returns uuid language sql stable as $$
    select (nullif(current_setting('request.jwt.claims', true), '')::jsonb->>'sub')::uuid
  $$;
  create function auth.jwt() returns jsonb language sql stable as $$
    select coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb, '{}'::jsonb)
  $$;
  grant usage on schema auth to anon, authenticated, service_role;
  grant usage on schema public to anon, authenticated, service_role;
  grant select on auth.users to service_role;
  alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
  alter default privileges in schema public grant all on sequences to anon, authenticated, service_role;
  create schema storage;
  create table storage.buckets (id text primary key, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);
  create table storage.objects (id uuid primary key default gen_random_uuid(), bucket_id text, name text, owner uuid, created_at timestamptz default now());
  alter table storage.objects enable row level security;
  create function storage.foldername(name text) returns text[] language sql immutable as $$
    select (string_to_array(name, '/'))[1:array_length(string_to_array(name, '/'), 1) - 1]
  $$;
  grant usage on schema storage to anon, authenticated, service_role;
  grant all on storage.objects, storage.buckets to authenticated, service_role;
`);
for (const file of fs.readdirSync(dir).sort()) {
  if (!file.includes('logos')) await db.exec(fs.readFileSync(dir + file, 'utf8'));
}

await db.exec('begin');
const one = async (sql, params = []) => (await db.query(sql, params)).rows;
const runAs = async (user, aal, sql, params = []) => {
  await db.exec('savepoint actor');
  try {
    await db.exec('set local role authenticated');
    await db.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify({ sub: user, role: 'authenticated', aal })]);
    const result = await db.query(sql, params);
    await db.exec('reset role'); await db.exec('release savepoint actor');
    return { rows: result.rows };
  } catch (e) {
    await db.exec('rollback to savepoint actor'); await db.exec('reset role');
    return { err: e.message, hint: e.hint };
  }
};
const service = async (sql, params = []) => {
  await db.exec('savepoint service_call');
  try {
    await db.exec('set local role service_role');
    const result = await db.query(sql, params);
    await db.exec('reset role'); await db.exec('release savepoint service_call');
    return { rows: result.rows };
  } catch (e) {
    await db.exec('rollback to savepoint service_call'); await db.exec('reset role');
    return { err: e.message, hint: e.hint };
  }
};
const mkUser = async (email, company) => (await one(
  `insert into auth.users (email, raw_user_meta_data, aud, role)
   values ($1, $2::jsonb, 'authenticated', 'authenticated') returning id`,
  [email, JSON.stringify({ company })],
))[0].id;
const userA = await mkUser('a@example.test', 'Return Org A');
const userB = await mkUser('b@example.test', 'Return Org B');
const admin = await mkUser('admin@example.test', 'Admin');
const orgA = (await one('select org_id from public.members where user_id=$1', [userA]))[0].org_id;
const orgB = (await one('select org_id from public.members where user_id=$1', [userB]))[0].org_id;
await one(`insert into public.staff_users (user_id, role) values ($1, 'admin')`, [admin]);
await one(`update public.organizations set status='active' where id in ($1,$2)`, [orgA, orgB]);

let gtinN = 100000;
const gtin = () => {
  const body = '590' + String(++gtinN).padStart(9, '0');
  let sum = 0;
  for (let i = 0; i < 12; i++) sum += Number(body[i]) * (i % 2 ? 3 : 1);
  return body + ((10 - sum % 10) % 10);
};
const product = async (user, org, sku) => (await runAs(
  user, 'aal1', 'select public.create_product($1,$2,$3,$4) id', [org, sku, sku, gtin()],
)).rows?.[0]?.id;
const productA = await product(userA, orgA, 'RETURN-1');
const productB = await product(userB, orgB, 'RETURN-1');
await product(userB, orgB, 'B-ONLY');

const makeConnection = async (org, seller) => {
  const created = (await runAs(admin, 'aal2', 'select public.bridge_create_connection($1) value', [org])).rows[0].value;
  const paired = (await service('select public.bridge_pair($1,$2,$3) value', [created.code, seller, seller])).rows[0].value;
  return paired.connection_id;
};
const connA = await makeConnection(orgA, 'seller-return-a');
const connB = await makeConnection(orgB, 'seller-return-b');

const addOrder = async (org, productId, externalRef, status, channel = 'marketplace', qty = 2) => {
  const orderId = (await one(
    `insert into public.orders (org_id, external_ref, channel, status, ship_name, ship_line1, ship_postal, ship_city, ship_country)
     values ($1,$2,$3,$4,'Jan Nowak','Prosta 1','00-001','Warszawa','PL') returning id`,
    [org, externalRef, channel, status],
  ))[0].id;
  await one('insert into public.order_lines (order_id, org_id, product_id, qty) values ($1,$2,$3,$4)', [orderId, org, productId, qty]);
  return orderId;
};
await addOrder(orgA, productA, 'WC-1001', 'shipped');
await addOrder(orgA, productA, 'WC-1002', 'shipped');
await addOrder(orgA, productA, 'WC-NEW', 'new');
await addOrder(orgA, productA, 'WC-MANUAL', 'shipped', 'manual');
await addOrder(orgB, productB, 'WC-1001', 'shipped');

const buyerA = {
  name: 'Private Buyer Marker', phone: '+48600100200', line1: 'Private Street 99',
  postal: '00-001', city: 'Warszawa', country: 'PL', email: 'private-marker@example.test',
};
const makeCall = (conn, externalRef, orderExternalRef, lines, buyer = buyerA) => service(
  'select public.bridge_create_return($1,$2,$3,$4,$5,$6::jsonb,$7::jsonb) value',
  [conn, externalRef, orderExternalRef, `return:${externalRef}`, 'Return reason', JSON.stringify(buyer), JSON.stringify(lines)],
);
const first = await makeCall(connA, 'WD-1001', 'WC-1001', [{ sku: 'RETURN-1', qty: 1 }]);
const firstValue = first.rows?.[0]?.value;
ok('a valid marketplace shipment creates an announced return', firstValue?.status === 'announced' && firstValue?.duplicate === false, first.err);
const replay = await makeCall(connA, 'WD-1001', 'WC-1001', [{ sku: ' RETURN-1 ', qty: 1 }], {
  name: '  Private   Buyer Marker  ', phone: '+48600100200', line1: ' Private Street 99 ',
  postal: '00-001', city: 'Warszawa', country: 'pl', email: ' private-marker@example.test ',
});
ok('same-tenant retry replays the same return identity and status',
  replay.rows?.[0]?.value?.duplicate === true
    && replay.rows[0].value.id === firstValue?.id
    && replay.rows[0].value.ref === firstValue?.ref
    && replay.rows[0].value.status === 'announced', replay.err);
const linesConflict = await makeCall(connA, 'WD-1001', 'WC-1001', [{ sku: 'RETURN-1', qty: 2 }]);
ok('same key with different lines fails explicitly', linesConflict.hint === 'idempotency_key_reuse', linesConflict.err);
const orderConflict = await makeCall(connA, 'WD-1001', 'WC-1002', [{ sku: 'RETURN-1', qty: 1 }]);
ok('same key with a different order fails explicitly', orderConflict.hint === 'idempotency_key_reuse', orderConflict.err);

const foreign = await makeCall(connB, 'WD-1001', 'WC-1002', [{ sku: 'RETURN-1', qty: 1 }]);
ok('a connection cannot announce against another tenant order', foreign.hint === 'not_found', foreign.err);
const sameReferenceOtherTenant = await makeCall(connB, 'WD-1001', 'WC-1001', [{ sku: 'RETURN-1', qty: 1 }]);
ok('the same withdrawal reference is isolated by authenticated connection',
  sameReferenceOtherTenant.rows?.[0]?.value?.status === 'announced'
    && sameReferenceOtherTenant.rows[0].value.id !== firstValue?.id, sameReferenceOtherTenant.err);

const notShipped = await makeCall(connA, 'WD-1002', 'WC-NEW', [{ sku: 'RETURN-1', qty: 1 }]);
ok('non-shipped marketplace order is rejected', notShipped.hint === 'order_not_shipped', notShipped.err);
const notMarketplace = await makeCall(connA, 'WD-1003', 'WC-MANUAL', [{ sku: 'RETURN-1', qty: 1 }]);
ok('non-marketplace order is rejected without revealing it as a bridge order', notMarketplace.hint === 'not_found', notMarketplace.err);
const tooMany = await makeCall(connA, 'WD-1004', 'WC-1001', [{ sku: 'RETURN-1', qty: 2 }]);
ok('open return quantities cannot exceed the order quantity', tooMany.hint === 'return_exceeds_order', tooMany.err);
const foreignSku = await makeCall(connA, 'WD-1005', 'WC-1002', [{ sku: 'B-ONLY', qty: 1 }]);
ok('SKU ownership is checked against the connection organization', foreignSku.hint === 'sku_unknown', foreignSku.err);
const wrongKey = await service(
  'select public.bridge_create_return($1,$2,$3,$4,$5,$6::jsonb,$7::jsonb)',
  [connA, 'WD-1006', 'WC-1002', 'return:WD-something-else', 'Return reason', JSON.stringify(buyerA), JSON.stringify([{ sku: 'RETURN-1', qty: 1 }])],
);
ok('SQL rejects an idempotency key that does not match the return reference', wrongKey.hint === 'validation_failed', wrongKey.err);

const companyName = await makeCall(connA, 'WD-1007', 'WC-1002', [{ sku: 'RETURN-1', qty: 1 }], {
  ...buyerA, name: 'RIMFYA 1',
});
ok('a non-letters-only buyer name still creates an announced return',
  companyName.rows?.[0]?.value?.status === 'announced' && companyName.rows[0].value.duplicate === false, companyName.err);
const noHouse = await makeCall(connA, 'WD-1008', 'WC-1002', [{ sku: 'RETURN-1', qty: 1 }], {
  ...buyerA, line1: 'Prosta',
});
ok('a Polish street without a house number still creates an announced return',
  noHouse.rows?.[0]?.value?.status === 'announced' && noHouse.rows[0].value.duplicate === false, noHouse.err);
const noHouseReplay = await makeCall(connA, 'WD-1008', 'WC-1002', [{ sku: 'RETURN-1', qty: 1 }], {
  ...buyerA, line1: ' Prosta ',
});
ok('a return with non-standard address replays idempotently',
  noHouseReplay.rows?.[0]?.value?.duplicate === true && noHouseReplay.rows[0].value.id === noHouse.rows?.[0]?.value?.id, noHouseReplay.err);

const unauthorized = await runAs(userA, 'aal1',
  'select public.bridge_create_return($1,$2,$3,$4,$5,$6::jsonb,$7::jsonb)',
  [connA, 'WD-9999', 'WC-1001', 'return:WD-9999', 'x', JSON.stringify(buyerA), JSON.stringify([{ sku: 'RETURN-1', qty: 1 }])],
);
ok('customers cannot execute the service-role-only function', !!unauthorized.err);

const rows = await one(`select id, org_id, bridge_connection_id, bridge_request_hash, status from public.returns order by created_at`);
ok('returns are written only after successful requests and remain tenant-scoped',
  rows.length === 4 && rows[0].org_id === orgA && rows[1].org_id === orgB && rows[2].org_id === orgA && rows[3].org_id === orgA
    && rows[0].bridge_connection_id === connA && rows[1].bridge_connection_id === connB
    && /^[0-9a-f]{64}$/.test(rows[0].bridge_request_hash) && rows.every((r) => r.status === 'announced'));
const audit = JSON.stringify(await one(`select after from public.audit_log where action='bridge.return.announce'`));
ok('return audit data contains no buyer personal information',
  !['Private Buyer Marker', '+48600100200', 'Private Street 99', 'private-marker@example.test'].some((value) => audit.includes(value)));

await db.exec('rollback');
await db.close();
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
