// Bridge API: the door between 2ACE fulfilment and the 2acetech.pl Seller Hub (contract: docs/bridge/contract.md).
// It has its own authentication (a pairing code once, then a bearer key per seller), so verify_jwt is off. The Supabase service key lives only
// here, in function secrets. The organization is always taken from the key, never from the request.
// B1: POST /v1/pair, GET /v1/connection, POST /v1/connection/rotate-key. B2: read-only products/stock. L5: listings, publish confirmations and shop events. B3: create/cancel/read orders. v1.2: POST /v1/returns creates an idempotent announced draft after shop-admin acceptance. v1.3: order lines may carry the shop line totals and POST /v1/refunds records a shop refund (reporting only, no money moves). v1.4: POST /v1/orders/{ref}/prices fills prices of orders sent before prices were shared. v1.5: products, stock and listings carry the AIN; lines from the shop may name the product by `ain`.
import { admin } from '../_shared/auth.ts';
import { captureException } from '../_shared/monitor.ts';
import { bearer, errorBody, routePath, statusFor, validRefundIdempotencyKey, validReturnIdempotencyKey, uniqueSkus, validSku, validateOrderPricesRequest, validateRefundRequest, validateReturnRequest } from '../_shared/bridge.ts';

const out = (body: unknown, status = 200, extra: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...extra } });

class Fail extends Error { constructor(public code: string, message: string) { super(message); } }

// Postgres errors raised by our functions carry the contract code in `hint`.
function fromDb(e: { message: string; hint?: string | null }): never {
  throw new Fail(e.hint && statusFor(e.hint) !== 500 ? e.hint : 'internal', e.message);
}

async function authed(req: Request) {
  const key = bearer(req.headers.get('authorization'));
  if (!key) throw new Fail('unauthorized', 'Missing or malformed key');
  const { data, error } = await admin.rpc('bridge_authenticate', { p_key: key });
  if (error) fromDb(error);
  if (!data) throw new Fail('unauthorized', 'Unknown or revoked key');
  return data as { connection_id: string; org_id: string; org_status: string; fulfil_mode: string; scopes: string[]; key_prefix: string; last_seen_at: string | null };
}

// v1.5: lines that carry an AIN get the product's SKU filled in by 2ACE (an unknown AIN or one that disagrees with the SKU is refused).
async function resolveLines<T>(conn: string, scope: string, lines: T): Promise<T> {
  if (!Array.isArray(lines) || !lines.some((l) => l && typeof l === 'object' && (l as Record<string, unknown>).ain != null)) return lines;
  const { data, error } = await admin.rpc('bridge_resolve_lines', { p_conn: conn, p_scope: scope, p_lines: lines });
  if (error) fromDb(error);
  if (!uniqueSkus(data)) throw new Fail('validation_failed', 'The same product is on two lines');
  return data as T;
}

Deno.serve(async (req) => {
  const rid = crypto.randomUUID();
  const path = routePath(new URL(req.url).pathname);
  try {
    if (req.method === 'POST' && path === '/pair') {
      let b: Record<string, unknown>;
      try { b = await req.json(); } catch { throw new Fail('bad_json', 'The body is not valid JSON'); }
      const { data, error } = await admin.rpc('bridge_pair', { p_code: String(b.code ?? ''), p_external_seller_id: String(b.external_seller_id ?? ''), p_label: b.seller_label == null ? null : String(b.seller_label) });
      if (error) fromDb(error);
      return out(data);
    }
    if (req.method === 'GET' && path === '/connection') {
      const c = await authed(req);
      return out({ connection_id: c.connection_id, status: 'active', org_status: c.org_status, fulfil_mode: c.fulfil_mode, scopes: c.scopes, key_prefix: c.key_prefix, last_seen_at: c.last_seen_at });
    }
    if (req.method === 'POST' && path === '/connection/rotate-key') {
      const c = await authed(req);
      const { data, error } = await admin.rpc('bridge_rotate_key', { p_conn: c.connection_id });
      if (error) fromDb(error);
      return out(data);
    }
    if (req.method === 'GET' && (path === '/products' || path === '/stock' || path.startsWith('/products/'))) {
      const c = await authed(req);
      const q = new URL(req.url).searchParams, limit = Number(q.get('limit') ?? 100), after = q.get('cursor') || null;
      if (!Number.isFinite(limit) || limit < 1 || limit > 200) throw new Fail('validation_failed', 'limit must be 1-200');
      if (path === '/stock') {
        const skus = (q.get('skus') ?? '').split(',').map((x) => x.trim()).filter(Boolean);
        if (skus.some((x) => !validSku(x))) throw new Fail('validation_failed', 'Invalid sku');
        const { data, error } = await admin.rpc('bridge_stock', { p_conn: c.connection_id, p_after: after, p_limit: limit, p_skus: skus.length ? skus : null });
        if (error) fromDb(error);
        return out(data);
      }
      const sku = path === '/products' ? null : decodeURIComponent(path.slice('/products/'.length));
      if (sku !== null && !validSku(sku)) throw new Fail('validation_failed', 'Invalid sku');
      const { data, error } = await admin.rpc('bridge_products', { p_conn: c.connection_id, p_after: after, p_limit: limit, p_sku: sku });
      if (error) fromDb(error);
      if (sku !== null) { const one = (data as { items: unknown[] }).items[0]; if (!one) throw new Fail('not_found', 'Unknown sku'); return out(one); }
      return out(data);
    }
    if (req.method === 'GET' && path === '/listings') {
      const c = await authed(req);
      const { data, error } = await admin.rpc('bridge_listings', { p_conn: c.connection_id, p_limit: 20 });
      if (error) fromDb(error);
      const items = (data as { items: Record<string, unknown>[] }).items;
      for (const it of items) {                       // the shop downloads the photos from these links (valid for one hour)
        const paths = (it.photo_paths as string[]) ?? [];
        const signed = paths.length ? (await admin.storage.from('products').createSignedUrls(paths, 3600)).data ?? [] : [];
        it.photo_urls = signed.map((x) => x.signedUrl).filter(Boolean);
        delete it.photo_paths;
      }
      return out({ items });
    }
    const pub = /^\/listings\/([0-9a-f-]{36})\/published$/i.exec(path);
    if (req.method === 'POST' && pub) {
      const c = await authed(req);
      let b: Record<string, unknown>;
      try { b = await req.json(); } catch { throw new Fail('bad_json', 'The body is not valid JSON'); }
      const { error } = await admin.rpc('bridge_listing_published', { p_conn: c.connection_id, p_listing: pub[1], p_external: String(b.external_id ?? '') });
      if (error) fromDb(error);
      return out({ ok: true });
    }
    const evt = /^\/listings\/([0-9a-f-]{36})\/shop-event$/i.exec(path);
    if (req.method === 'POST' && evt) {
      const c = await authed(req);
      let b: Record<string, unknown>;
      try { b = await req.json(); } catch { throw new Fail('bad_json', 'The body is not valid JSON'); }
      const { data, error } = await admin.rpc('bridge_listing_shop_event', { p_conn: c.connection_id, p_listing: evt[1], p_event: String(b.event ?? ''), p_note: b.note == null ? null : String(b.note) });
      if (error) fromDb(error);
      return out({ ok: true, status: data });
    }
    if (req.method === 'POST' && path === '/orders') {
      const c = await authed(req);
      let b: Record<string, unknown>;
      try { b = await req.json(); } catch { throw new Fail('bad_json', 'The body is not valid JSON'); }
      if (b.delivery && (b.delivery as Record<string, unknown>).pickup_point_id) throw new Fail('unsupported_delivery', 'Only courier delivery is supported');
      let lines: unknown = b.lines ?? [], error: { message: string; hint?: string | null } | null = null, data: unknown = null;
      try { lines = await resolveLines(c.connection_id, 'orders:write', lines); } catch (e) { if (!(e instanceof Fail)) throw e; error = { message: e.message, hint: e.code }; }
      if (!error) ({ data, error } = await admin.rpc('bridge_create_order', { p_conn: c.connection_id, p_external_ref: String(b.external_ref ?? ''), p_ship: b.ship ?? {}, p_notes: b.notes == null ? null : String(b.notes), p_lines: lines }));
      if (error) {
        // A refused shop order never reaches the Orders list: keep it in the audit log with the reason, so 2ACE staff can see it too.
        await admin.from('audit_log').insert({ actor_role: 'bridge', action: 'bridge.order.refused', entity: 'bridge_connections', entity_id: c.connection_id, org_id: c.org_id,
          after: { external_ref: String(b.external_ref ?? '').slice(0, 64), code: error.hint ?? 'internal', reason: String(error.message).slice(0, 300) } }).then(() => undefined, () => undefined);
        fromDb(error);
      }
      return out(data, (data as { duplicate?: boolean }).duplicate ? 200 : 201);
    }
    if (req.method === 'POST' && path === '/returns') {
      const c = await authed(req);
      let raw: unknown;
      try { raw = await req.json(); } catch { throw new Fail('bad_json', 'The body is not valid JSON'); }
      const parsed = validateReturnRequest(raw);
      if (!parsed.ok) throw new Fail('validation_failed', `Invalid return request (${parsed.field})`);
      if (!validReturnIdempotencyKey(req.headers.get('Idempotency-Key'), parsed.value.external_ref)) {
        throw new Fail('validation_failed', 'Idempotency-Key must be return:{external_ref}');
      }
      const b = parsed.value;
      const { data, error } = await admin.rpc('bridge_create_return', {
        p_conn: c.connection_id,
        p_external_ref: b.external_ref,
        p_order_external_ref: b.order_external_ref,
        p_idempotency_key: req.headers.get('Idempotency-Key'),
        p_reason: b.reason,
        p_buyer: b.buyer,
        p_lines: await resolveLines(c.connection_id, 'returns:write', b.lines),
      });
      if (error) fromDb(error);
      const replayed = (data as { duplicate?: boolean }).duplicate === true;
      return out(data, replayed ? 200 : 201, replayed ? { 'Idempotency-Replayed': 'true' } : {});
    }
    if (req.method === 'POST' && path === '/refunds') {
      const c = await authed(req);
      let raw: unknown;
      try { raw = await req.json(); } catch { throw new Fail('bad_json', 'The body is not valid JSON'); }
      const parsed = validateRefundRequest(raw);
      if (!parsed.ok) throw new Fail('validation_failed', `Invalid refund (${parsed.field})`);
      if (!validRefundIdempotencyKey(req.headers.get('Idempotency-Key'), parsed.value.external_ref)) {
        throw new Fail('validation_failed', 'Idempotency-Key must be refund:{external_ref}');
      }
      const b = parsed.value;
      const { data, error } = await admin.rpc('bridge_create_refund', { p_conn: c.connection_id, p_external_ref: b.external_ref, p_order_external_ref: b.order_external_ref, p_refunded_at: b.refunded_at, p_lines: await resolveLines(c.connection_id, 'orders:write', b.lines) });
      if (error) fromDb(error);
      const replayed = (data as { duplicate?: boolean }).duplicate === true;
      return out(data, replayed ? 200 : 201, replayed ? { 'Idempotency-Replayed': 'true' } : {});
    }
    const op = /^\/orders\/([^/]{1,64})\/prices$/.exec(path);
    if (req.method === 'POST' && op) {
      const c = await authed(req);
      let raw: unknown;
      try { raw = await req.json(); } catch { throw new Fail('bad_json', 'The body is not valid JSON'); }
      const parsed = validateOrderPricesRequest(raw);
      if (!parsed.ok) throw new Fail('validation_failed', `Invalid prices (${parsed.field})`);
      const { data, error } = await admin.rpc('bridge_set_order_prices', { p_conn: c.connection_id, p_order_external_ref: decodeURIComponent(op[1]), p_lines: await resolveLines(c.connection_id, 'orders:write', parsed.value.lines) });
      if (error) fromDb(error);
      return out(data);
    }
    const oc = /^\/orders\/([^/]{1,64})\/cancel$/.exec(path);
    if (req.method === 'POST' && oc) {
      const c = await authed(req);
      const { data, error } = await admin.rpc('bridge_cancel_order', { p_conn: c.connection_id, p_external_ref: decodeURIComponent(oc[1]) });
      if (error) fromDb(error);
      return out(data);
    }
    if (req.method === 'GET' && path === '/orders') {
      const c = await authed(req);
      const refs = (new URL(req.url).searchParams.get('external_refs') ?? '').split(',').map((x) => x.trim()).filter(Boolean);
      if (!refs.length || refs.length > 100) throw new Fail('validation_failed', 'Send 1 to 100 order numbers in external_refs');
      const { data, error } = await admin.rpc('bridge_orders', { p_conn: c.connection_id, p_external_refs: refs });
      if (error) fromDb(error);
      return out(data);
    }
    throw new Fail('not_found', 'No such endpoint');
  } catch (e) {
    if (e instanceof Fail) return out(errorBody(e.code, e.message, rid), statusFor(e.code), { 'X-Request-Id': rid });
    await captureException(e, { fn: 'bridge-api', action: path });
    return out(errorBody('internal', 'Something went wrong', rid), 500, { 'X-Request-Id': rid });
  }
});
