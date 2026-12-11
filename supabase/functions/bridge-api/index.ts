// Bridge API: the door between 2ACE fulfilment and the 2acetech.pl Seller Hub (contract: docs/bridge/contract.md).
// It has its own authentication (a pairing code once, then a bearer key per seller), so verify_jwt is off. The Supabase service key lives only
// here, in function secrets. The organization is always taken from the key, never from the request.
// B1 covers the connection: POST /v1/pair, GET /v1/connection, POST /v1/connection/rotate-key.
import { admin } from '../_shared/auth.ts';
import { captureException } from '../_shared/monitor.ts';
import { bearer, errorBody, routePath, statusFor } from '../_shared/bridge.ts';

const out = (body: unknown, status = 200, extra: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...extra } });

class Fail extends Error { constructor(public code: string, message: string) { super(message); } }

// Postgres errors raised by our functions carry the contract code in `hint`.
function fromDb(e: { message: string; hint?: string | null }): never {
  throw new Fail(e.hint && e.hint in { invalid_code: 1, validation_failed: 1, unauthorized: 1 } ? e.hint : 'internal', e.message);
}

async function authed(req: Request) {
  const key = bearer(req.headers.get('authorization'));
  if (!key) throw new Fail('unauthorized', 'Missing or malformed key');
  const { data, error } = await admin.rpc('bridge_authenticate', { p_key: key });
  if (error) fromDb(error);
  if (!data) throw new Fail('unauthorized', 'Unknown or revoked key');
  return data as { connection_id: string; org_id: string; org_status: string; fulfil_mode: string; scopes: string[]; key_prefix: string; last_seen_at: string | null };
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
    throw new Fail('not_found', 'No such endpoint');
  } catch (e) {
    if (e instanceof Fail) return out(errorBody(e.code, e.message, rid), statusFor(e.code), { 'X-Request-Id': rid });
    await captureException(e, { fn: 'bridge-api', action: path });
    return out(errorBody('internal', 'Something went wrong', rid), 500, { 'X-Request-Id': rid });
  }
});
