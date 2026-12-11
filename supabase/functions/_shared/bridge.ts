// Pure helpers for the Bridge API (kept apart from the network code so they can be tested).

// "/functions/v1/bridge-api/v1/pair" or "/bridge-api/v1/pair" or "/v1/pair" -> "/pair"
export function routePath(pathname: string): string {
  const i = pathname.lastIndexOf('/v1/');
  const rest = i >= 0 ? pathname.slice(i + 3) : pathname;
  return rest.length > 1 ? rest.replace(/\/+$/, '') : rest;
}

export function bearer(header: string | null): string {
  const m = /^Bearer\s+(ace_bk_(?:live|test)_[A-Za-z0-9_-]{20,80})$/.exec(header ?? '');
  return m ? m[1] : '';
}

// Database functions raise with hint = '<code>'; this maps it to the HTTP status of the contract (section 7.1).
const STATUS: Record<string, number> = {
  bad_json: 400, validation_failed: 400, invalid_code: 400, unauthorized: 401, scope_denied: 403, connection_suspended: 403, org_not_active: 403,
  not_found: 404, idempotency_in_progress: 409, order_not_cancellable: 409, locked_after_stock: 409, inbound_not_cancellable: 409, cursor_expired: 410,
  sku_unknown: 422, product_not_ready: 422, product_inactive: 422, ship_invalid: 422, unsupported_delivery: 422, fulfil_mode_unsupported: 422,
  return_exceeds_order: 422, order_not_shipped: 422, idempotency_key_reuse: 422, rate_limited: 429,
};
export function statusFor(code: string): number { return STATUS[code] ?? 500; }

export function errorBody(code: string, message: string, requestId: string, details?: Record<string, unknown>) {
  return { error: { code, message, ...(details ? { details } : {}), request_id: requestId } };
}

// Stricter than the database so a sku is URL-safe (contract 3.3).
export const validSku = (s: string): boolean => /^[0-9A-Za-z._-]{1,60}$/.test(s);
