// Base.com (formerly BaseLinker): the connection between our warehouse and the Allegro offers (decision D25).
// One run: (1) send stock and prices of approved "We sell for you" products to the Base catalog (SKU = AIN),
// (2) import new confirmed Allegro orders as warehouse orders. Everything here is pure and takes its I/O as arguments,
// so base.test.ts runs it against a fake Base and a fake database.
// API: POST https://api.baselinker.com/connector.php, header X-BLToken, form fields method + parameters (JSON). 100 requests a minute.

export const BASE_URL = 'https://api.baselinker.com/connector.php';

export type BaseCall = (method: string, params: Record<string, unknown>) => Promise<Record<string, unknown>>;
export type Rpc = (fn: string, args?: Record<string, unknown>) => Promise<unknown>;

export function baseClient(token: string, fetchFn: typeof fetch = fetch): BaseCall {
  return async (method, params) => {
    const body = new URLSearchParams({ method, parameters: JSON.stringify(params) });
    const res = await fetchFn(BASE_URL, { method: 'POST', headers: { 'X-BLToken': token, 'Content-Type': 'application/x-www-form-urlencoded' }, body });
    if (!res.ok) throw new Error(`Base ${method}: HTTP ${res.status}`);
    const j = await res.json() as Record<string, unknown>;
    if (j.status !== 'SUCCESS') throw new Error(`Base ${method}: ${j.error_code ?? 'ERROR'} ${j.error_message ?? ''}`.trim());
    return j;
  };
}

export type Settings = { enabled: boolean; inventory_id: number | null; price_group_id: number | null; warehouse_key: string | null; orders_from: number | null;
  courier_code?: string | null; courier_account_id?: number | null; sent_status_id?: number | null };
export type FeedItem = { product_id: string; ain: string; name: string; gtin: string | null; price: number; tax_percent: number; stock: number;
  base_product_id: number | null; sent_stock: number | null; sent_price: number | null };

const chunk = <T>(a: T[], n: number) => Array.from({ length: Math.ceil(a.length / n) }, (_, i) => a.slice(i * n, i * n + n));
const money = (x: number | string | null) => (x == null ? null : Math.round(Number(x) * 100) / 100);

// Step 1: the catalog. New products are added; stock or price that changed since the last run is updated in bulk.
export async function pushCatalog(call: BaseCall, rpc: Rpc, s: Settings) {
  const feed = (await rpc('base_feed')) as FeedItem[];
  const inv = s.inventory_id!, pg = String(s.price_group_id!), wk = s.warehouse_key!;
  let added = 0, stockUpdated = 0, priceUpdated = 0;
  for (const it of feed.filter((x) => x.base_product_id == null && x.stock > 0)) {
    const r = await call('addInventoryProduct', {
      inventory_id: inv, sku: it.ain, ean: it.gtin ?? '', tax_rate: Number(it.tax_percent),
      prices: { [pg]: money(it.price) }, stock: { [wk]: it.stock }, text_fields: { name: it.name },
    });
    await rpc('base_mark_product', { p_product: it.product_id, p_base_id: Number(r.product_id), p_stock: it.stock, p_price: money(it.price) });
    added++;
  }
  const known = feed.filter((x) => x.base_product_id != null);
  const stock = known.filter((x) => x.stock !== x.sent_stock), price = known.filter((x) => money(x.price) !== money(x.sent_price));
  for (const part of chunk(stock, 1000)) {
    await call('updateInventoryProductsStock', { inventory_id: inv, products: Object.fromEntries(part.map((x) => [String(x.base_product_id), { [wk]: x.stock }])) });
    for (const x of part) await rpc('base_mark_product', { p_product: x.product_id, p_base_id: x.base_product_id, p_stock: x.stock, p_price: null });
    stockUpdated += part.length;
  }
  for (const part of chunk(price, 1000)) {
    await call('updateInventoryProductsPrices', { inventory_id: inv, products: Object.fromEntries(part.map((x) => [String(x.base_product_id), { [pg]: money(x.price) }])) });
    for (const x of part) await rpc('base_mark_product', { p_product: x.product_id, p_base_id: x.base_product_id, p_stock: null, p_price: money(x.price) });
    priceUpdated += part.length;
  }
  return { added, stockUpdated, priceUpdated };
}

// Step 2: orders. Confirmed Allegro orders from the cursor on, 100 a page. The import is duplicate-safe, so the cursor stays on the
// last second seen (not +1) and a second with more orders than one page can hold is read again rather than skipped.
// If any import fails, the cursor does not move, and the whole window is tried again next run.
export async function pullOrders(call: BaseCall, rpc: Rpc, s: Settings, nowSec: number) {
  const start = s.orders_from ?? nowSec - 2 * 86400;   // first run: the last two days
  let from = start, imported = 0, duplicates = 0, problems = 0, failed = 0, maxSeen = start;
  for (let page = 0; page < 20; page++) {
    const r = await call('getOrders', { date_confirmed_from: from, get_unconfirmed_orders: false, filter_order_source: 'allegro' });
    const orders = (r.orders ?? []) as Record<string, unknown>[];
    for (const o of orders) {
      maxSeen = Math.max(maxSeen, Number(o.date_confirmed) || 0);
      try {
        const res = (await rpc('base_import_order', { p: o })) as { duplicate?: boolean; problem?: string };
        if (res?.duplicate) duplicates++; else if (res?.problem) problems++; else imported++;
      } catch { failed++; }
    }
    if (orders.length < 100) break;
    const next = Math.max(...orders.map((o) => Number(o.date_confirmed) || 0));
    if (next <= from) break;   // 100+ orders in one second: the next run reads it again
    from = next;
  }
  return { imported, duplicates, problems, failed, cursor: failed ? start : maxSeen };
}

// Step 3: orders that left the building get the "sent" status in Base (Base passes it on to Allegro). Skipped until an admin picks the status.
export async function markSent(call: BaseCall, rpc: Rpc, s: Settings) {
  if (!s.sent_status_id) return { sent: 0 };
  const ids = ((await rpc('base_orders_to_mark_sent')) ?? []) as (number | string)[];
  for (const id of ids) {
    await call('setOrderStatus', { order_id: Number(id), status_id: Number(s.sent_status_id) });
    await rpc('base_mark_sent', { p_base_order: Number(id) });
  }
  return { sent: ids.length };
}

// The Allegro label for one order. If the shipment already exists in Base (made there by hand, or by an earlier press), its label is used;
// otherwise it is created with the courier the admin chose. The label must come back as a PDF: our printers and the scan app expect one.
export type AllegroLabel = { bytes: Uint8Array; tracking: string[]; courier: string; package_id: number };
export async function allegroLabel(call: BaseCall, baseOrderId: number, s: Pick<Settings, 'courier_code' | 'courier_account_id'>, weightKg: number): Promise<AllegroLabel> {
  const r = await call('getOrderPackages', { order_id: baseOrderId });
  let pk = ((r.packages ?? []) as Record<string, unknown>[])[0];
  if (!pk) {
    if (!s.courier_code) throw new Error('There is no shipment for this order in Base yet. Create it in the Base panel, or choose the Allegro courier in the Base.com settings.');
    const c = await call('createPackage', {
      order_id: baseOrderId, courier_code: s.courier_code, ...(s.courier_account_id ? { account_id: Number(s.courier_account_id) } : {}),
      fields: [], packages: [{ weight: Math.max(0.1, Math.round(weightKg * 100) / 100) }],
    });
    pk = { package_id: c.package_id, courier_package_nr: c.package_number, courier_code: s.courier_code };
  }
  const courier = String(pk.courier_code ?? s.courier_code ?? '');
  const l = await call('getLabel', { courier_code: courier, package_id: Number(pk.package_id), package_number: String(pk.courier_package_nr ?? '') });
  const ext = String(l.extension ?? '').toLowerCase();
  if (ext !== 'pdf') throw new Error(`Base sent the label as "${ext || 'unknown'}". Set the label format to PDF in the courier settings in Base.`);
  const bin = atob(String(l.label ?? ''));
  const bytes = Uint8Array.from(bin, (ch) => ch.charCodeAt(0));
  if (bytes.length < 5 || bin.slice(0, 5) !== '%PDF-') throw new Error('Base sent a label that is not a PDF');
  const tracking = [pk.courier_package_nr].filter((x) => x != null && String(x).trim() !== '').map(String);
  return { bytes, tracking, courier, package_id: Number(pk.package_id) };
}

export async function runSync(deps: { call: BaseCall | null; rpc: Rpc; nowSec: number }) {
  const s = (await deps.rpc('base_settings_for_sync')) as Settings;
  if (!s?.enabled) return { skipped: 'The Base.com connection is switched off' };
  if (!deps.call) { await deps.rpc('base_report_run', { p_ok: false, p_error: 'BASE_API_TOKEN is not set in the Supabase secrets' }); return { skipped: 'No token' }; }
  try {
    const catalog = await pushCatalog(deps.call, deps.rpc, s);
    const orders = await pullOrders(deps.call, deps.rpc, s, deps.nowSec);
    const sent = await markSent(deps.call, deps.rpc, s);
    await deps.rpc('base_report_run', { p_ok: orders.failed === 0, p_error: orders.failed ? `${orders.failed} orders could not be imported; retrying` : null, p_orders_from: orders.cursor });
    return { catalog, orders, sent };
  } catch (e) {
    await deps.rpc('base_report_run', { p_ok: false, p_error: String((e as Error).message ?? e) });
    throw e;
  }
}
