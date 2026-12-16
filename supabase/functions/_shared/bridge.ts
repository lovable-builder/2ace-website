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
  sku_unknown: 422, ain_unknown: 422, ain_mismatch: 422, product_not_ready: 422, product_inactive: 422, ship_invalid: 422, unsupported_delivery: 422, fulfil_mode_unsupported: 422,
  return_exceeds_order: 422, refund_exceeds_order: 422, order_not_shipped: 422, idempotency_key_reuse: 422, rate_limited: 429,
};
export function statusFor(code: string): number { return STATUS[code] ?? 500; }

export function errorBody(code: string, message: string, requestId: string, details?: Record<string, unknown>) {
  return { error: { code, message, ...(details ? { details } : {}), request_id: requestId } };
}

// Stricter than the database so a sku is URL-safe (contract 3.3).
export const validSku = (s: string): boolean => /^[0-9A-Za-z._-]{1,60}$/.test(s);

// The AIN (2ACE Item Number, contract v1.5): 2ACE's own code for a product, unique across all customers. A line may name its
// product by `ain`; then `sku` is optional and 2ACE fills it in (and refuses an AIN that disagrees with the SKU sent).
export const validAin = (s: string): boolean => /^2A-[0-9]{6}$/.test(s.trim().toUpperCase());

// sku and/or ain of one shop line -> { sku, ain? } (sku '' when only the AIN was sent), or null when neither is valid.
export function lineIdentity(line: Record<string, unknown>): { sku: string; ain?: string } | null {
  const hasAin = line.ain !== undefined && line.ain !== null;
  if (hasAin && (typeof line.ain !== 'string' || !validAin(line.ain))) return null;
  const ain = hasAin ? (line.ain as string).trim().toUpperCase() : undefined;
  if (line.sku === undefined || line.sku === null || (typeof line.sku === 'string' && !line.sku.trim() && ain)) return ain ? { sku: '', ain } : null;
  if (typeof line.sku !== 'string' || !validSku(line.sku.trim())) return null;
  return ain ? { sku: line.sku.trim(), ain } : { sku: line.sku.trim() };
}
const lineKey = (id: { sku: string; ain?: string }) => id.ain ?? id.sku;
// After 2ACE filled the SKUs in from the AINs, one product may still appear only once.
export const uniqueSkus = (lines: unknown): boolean => !Array.isArray(lines) || new Set(lines.map((l) => (l as { sku?: unknown })?.sku)).size === lines.length;

export type ReturnRequest = {
  external_ref: string;
  order_external_ref: string;
  reason: string;
  buyer: {
    name: string;
    phone: string;
    line1: string;
    line2?: string;
    postal: string;
    city: string;
    country: string;
    email?: string;
  };
  lines: Array<{ sku: string; ain?: string; qty: number }>;
};

export function validateReturnRequest(value: unknown): { ok: true; value: ReturnRequest } | { ok: false; field: string } {
  const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
  if (!record(value)) return { ok: false, field: 'body' };
  const { external_ref, order_external_ref, reason, buyer, lines } = value;
  if (typeof external_ref !== 'string' || !/^WD-[A-Za-z0-9._-]{1,61}$/.test(external_ref)) return { ok: false, field: 'external_ref' };
  if (typeof order_external_ref !== 'string' || !/^WC-[A-Za-z0-9._-]{1,61}$/.test(order_external_ref)) return { ok: false, field: 'order_external_ref' };
  if (typeof reason !== 'string' || reason.length > 500) return { ok: false, field: 'reason' };
  if (!record(buyer)) return { ok: false, field: 'buyer' };

  const required = ['name', 'phone', 'line1', 'postal', 'city', 'country'] as const;
  const limits: Record<(typeof required)[number], number> = { name: 120, phone: 30, line1: 160, postal: 20, city: 100, country: 2 };
  for (const field of required) {
    const v = buyer[field];
    if (typeof v !== 'string' || !v.trim() || v.length > limits[field]) return { ok: false, field: `buyer.${field}` };
  }
  if (!/^[A-Za-z]{2}$/.test(buyer.country as string)) return { ok: false, field: 'buyer.country' };
  for (const field of ['line2', 'email'] as const) {
    const v = buyer[field];
    if (v !== undefined && (typeof v !== 'string' || v.length > (field === 'line2' ? 160 : 254))) return { ok: false, field: `buyer.${field}` };
  }
  if (buyer.email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(buyer.email as string)) return { ok: false, field: 'buyer.email' };

  if (!Array.isArray(lines) || lines.length < 1 || lines.length > 50) return { ok: false, field: 'lines' };
  const seen = new Set<string>();
  const normalizedLines: ReturnRequest['lines'] = [];
  for (const line of lines) {
    const id = record(line) ? lineIdentity(line) : null;
    if (!id || !Number.isInteger(line.qty) || (line.qty as number) < 1 || (line.qty as number) > 100000) {
      return { ok: false, field: 'lines' };
    }
    if (seen.has(lineKey(id))) return { ok: false, field: 'lines' };
    seen.add(lineKey(id));
    normalizedLines.push({ ...id, qty: line.qty as number });
  }

  return {
    ok: true,
    value: {
      external_ref,
      order_external_ref,
      reason,
      buyer: {
        name: buyer.name as string,
        phone: buyer.phone as string,
        line1: buyer.line1 as string,
        ...(buyer.line2 === undefined ? {} : { line2: buyer.line2 as string }),
        postal: buyer.postal as string,
        city: buyer.city as string,
        country: buyer.country as string,
        ...(buyer.email === undefined ? {} : { email: buyer.email as string }),
      },
      lines: normalizedLines,
    },
  };
}

export const validReturnIdempotencyKey = (key: string | null, externalRef: string): boolean => key === `return:${externalRef}`;

// POST /v1/refunds (contract v1.3): the shop refunded money for some lines of an order. Amounts are the shop's own line totals,
// positive numbers, in PLN. qty 0 means money only (nothing comes back). Idempotency-Key must be refund:{external_ref}.
export type RefundRequest = {
  external_ref: string;
  order_external_ref: string;
  refunded_at: string | null;
  lines: Array<{ sku: string; ain?: string; qty: number; line_gross: number; line_net: number | null; tax_percent: number }>;
};

const amount = (v: unknown): number | null => {
  const n = typeof v === 'number' ? v : typeof v === 'string' && /^\d{1,7}(\.\d{1,2})?$/.test(v.trim()) ? Number(v) : NaN;
  return Number.isFinite(n) && n >= 0 && n <= 1000000 && Math.abs(n * 100 - Math.round(n * 100)) < 1e-6 ? n : null;   // at most two decimals
};

export function validateRefundRequest(value: unknown): { ok: true; value: RefundRequest } | { ok: false; field: string } {
  const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
  if (!record(value)) return { ok: false, field: 'body' };
  const { external_ref, order_external_ref, refunded_at, lines, currency } = value;
  if (typeof external_ref !== 'string' || !/^RF-[A-Za-z0-9._-]{1,61}$/.test(external_ref)) return { ok: false, field: 'external_ref' };
  if (typeof order_external_ref !== 'string' || !/^WC-[A-Za-z0-9._-]{1,61}$/.test(order_external_ref)) return { ok: false, field: 'order_external_ref' };
  if (currency !== undefined && currency !== 'PLN') return { ok: false, field: 'currency' };
  let at: string | null = null;
  if (refunded_at !== undefined && refunded_at !== null) {
    if (typeof refunded_at !== 'string' || refunded_at.length > 40 || Number.isNaN(Date.parse(refunded_at))) return { ok: false, field: 'refunded_at' };
    at = new Date(refunded_at).toISOString();
  }
  if (!Array.isArray(lines) || lines.length < 1 || lines.length > 50) return { ok: false, field: 'lines' };
  const seen = new Set<string>();
  const out: RefundRequest['lines'] = [];
  for (const line of lines) {
    const id = record(line) ? lineIdentity(line) : null;
    if (!id) return { ok: false, field: 'lines' };
    const qty = line.qty === undefined ? 0 : line.qty;
    if (!Number.isInteger(qty) || (qty as number) < 0 || (qty as number) > 100000) return { ok: false, field: 'lines' };
    const gross = amount(line.line_gross), tax = amount(line.tax_percent);
    const net = line.line_net === undefined || line.line_net === null ? null : amount(line.line_net);
    if (gross === null || tax === null || tax > 100 || (line.line_net !== undefined && line.line_net !== null && (net === null || net > gross))) return { ok: false, field: 'lines' };
    if (seen.has(lineKey(id))) return { ok: false, field: 'lines' };
    seen.add(lineKey(id));
    out.push({ ...id, qty: qty as number, line_gross: gross, line_net: net, tax_percent: tax });
  }
  return { ok: true, value: { external_ref, order_external_ref, refunded_at: at, lines: out } };
}

export const validRefundIdempotencyKey = (key: string | null, externalRef: string): boolean => key === `refund:${externalRef}`;

// POST /v1/orders/{external_ref}/prices (contract v1.4): sale prices for an order sent before the shop shared them. Each line is the
// whole order line (same qty). 2ACE fills only lines without a price and never changes a recorded one, so a repeat is harmless.
export type OrderPricesRequest = { lines: Array<{ sku: string; ain?: string; qty: number; line_gross: number; line_net: number | null; tax_percent: number }> };

export function validateOrderPricesRequest(value: unknown): { ok: true; value: OrderPricesRequest } | { ok: false; field: string } {
  const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
  if (!record(value)) return { ok: false, field: 'body' };
  const { lines, currency } = value;
  if (currency !== undefined && currency !== 'PLN') return { ok: false, field: 'currency' };
  if (!Array.isArray(lines) || lines.length < 1 || lines.length > 100) return { ok: false, field: 'lines' };
  const seen = new Set<string>();
  const out: OrderPricesRequest['lines'] = [];
  for (const line of lines) {
    const id = record(line) ? lineIdentity(line) : null;
    if (!id) return { ok: false, field: 'lines' };
    if (!Number.isInteger(line.qty) || (line.qty as number) < 1 || (line.qty as number) > 100000) return { ok: false, field: 'lines' };
    if (line.currency !== undefined && line.currency !== 'PLN') return { ok: false, field: 'lines' };
    const gross = amount(line.line_gross), tax = amount(line.tax_percent);
    const net = line.line_net === undefined || line.line_net === null ? null : amount(line.line_net);
    if (gross === null || tax === null || tax > 100 || (line.line_net !== undefined && line.line_net !== null && (net === null || net > gross))) return { ok: false, field: 'lines' };
    if (seen.has(lineKey(id))) return { ok: false, field: 'lines' };
    seen.add(lineKey(id));
    out.push({ ...id, qty: line.qty as number, line_gross: gross, line_net: net, tax_percent: tax });
  }
  return { ok: true, value: { lines: out } };
}
