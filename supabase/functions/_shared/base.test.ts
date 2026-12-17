import { allegroLabel, baseClient, markSent, pullOrders, pushCatalog, runSync, type BaseCall, type FeedItem, type Settings } from './base.ts';

const assertEquals = (a: unknown, b: unknown) => { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`got ${JSON.stringify(a)}, want ${JSON.stringify(b)}`); };
const S: Settings = { enabled: true, inventory_id: 11, price_group_id: 22, warehouse_key: 'bl_33', orders_from: 1000 };

function fakeBase(pages: Record<string, unknown>[][] = []) {
  const calls: { method: string; params: Record<string, unknown> }[] = [];
  let page = 0, nextId = 500;
  const call: BaseCall = async (method, params) => {
    calls.push({ method, params });
    if (method === 'addInventoryProduct') return { status: 'SUCCESS', product_id: nextId++ };
    if (method === 'getOrders') return { status: 'SUCCESS', orders: pages[page++] ?? [] };
    return { status: 'SUCCESS' };
  };
  return { call, calls };
}
function fakeDb(feed: FeedItem[], importer: (o: Record<string, unknown>) => unknown = () => ({ orders: [{}] })) {
  const rpcs: { fn: string; args?: Record<string, unknown> }[] = [];
  const rpc = async (fn: string, args?: Record<string, unknown>) => {
    rpcs.push({ fn, args });
    if (fn === 'base_feed') return feed;
    if (fn === 'base_import_order') return importer(args!.p as Record<string, unknown>);
    if (fn === 'base_settings_for_sync') return S;
    return null;
  };
  return { rpc, rpcs };
}
const item = (x: Partial<FeedItem>): FeedItem => ({ product_id: 'p', ain: '2A-000001', name: 'Lamp', gtin: '5901234123457', price: 179.99, tax_percent: 23, stock: 5,
  base_product_id: null, sent_stock: null, sent_price: null, ...x });

Deno.test('the client sends the token in the header and the parameters as JSON', async () => {
  let seen: RequestInit | undefined;
  const f = (async (_u: string, init: RequestInit) => { seen = init; return new Response(JSON.stringify({ status: 'SUCCESS', x: 1 })); }) as unknown as typeof fetch;
  const r = await baseClient('TOKEN', f)('getOrders', { a: 1 });
  assertEquals((seen!.headers as Record<string, string>)['X-BLToken'], 'TOKEN');
  assertEquals(new URLSearchParams(String(seen!.body)).get('parameters'), '{"a":1}');
  assertEquals(r.x, 1);
});

Deno.test('a Base error becomes an exception with its code', async () => {
  const f = (async () => new Response(JSON.stringify({ status: 'ERROR', error_code: 'ERROR_BAD_TOKEN', error_message: 'Invalid token' }))) as unknown as typeof fetch;
  let msg = '';
  try { await baseClient('x', f)('getOrders', {}); } catch (e) { msg = (e as Error).message; }
  assertEquals(msg, 'Base getOrders: ERROR_BAD_TOKEN Invalid token');
});

Deno.test('a new approved product is added to the catalog with SKU = AIN, price and stock', async () => {
  const b = fakeBase(), d = fakeDb([item({})]);
  const r = await pushCatalog(b.call, d.rpc, S);
  assertEquals(r, { added: 1, stockUpdated: 0, priceUpdated: 0 });
  assertEquals(b.calls[0].params, { inventory_id: 11, sku: '2A-000001', ean: '5901234123457', tax_rate: 23, prices: { '22': 179.99 }, stock: { bl_33: 5 }, text_fields: { name: 'Lamp' } });
  assertEquals(d.rpcs.find((x) => x.fn === 'base_mark_product')!.args, { p_product: 'p', p_base_id: 500, p_stock: 5, p_price: 179.99 });
});

Deno.test('a product with no stock is not added yet', async () => {
  const b = fakeBase();
  assertEquals((await pushCatalog(b.call, fakeDb([item({ stock: 0 })]).rpc, S)).added, 0);
  assertEquals(b.calls.length, 0);
});

Deno.test('only changed stock and prices are sent, in one bulk call each', async () => {
  const b = fakeBase();
  const feed = [item({ product_id: 'a', base_product_id: 1, stock: 4, sent_stock: 5, price: 10, sent_price: 10 }),
    item({ product_id: 'b', base_product_id: 2, stock: 3, sent_stock: 3, price: 12.5, sent_price: 11 }),
    item({ product_id: 'c', base_product_id: 3, stock: 0, sent_stock: 0, price: 9, sent_price: 9 })];
  const r = await pushCatalog(b.call, fakeDb(feed).rpc, S);
  assertEquals(r, { added: 0, stockUpdated: 1, priceUpdated: 1 });
  assertEquals(b.calls.map((c) => [c.method, c.params.products]), [['updateInventoryProductsStock', { '1': { bl_33: 4 } }], ['updateInventoryProductsPrices', { '2': { '22': 12.5 } }]]);
});

Deno.test('orders: Allegro only, confirmed only, from the cursor; the cursor moves to the last order seen', async () => {
  const b = fakeBase([[{ order_id: 1, date_confirmed: 1100 }, { order_id: 2, date_confirmed: 1200 }]]);
  const r = await pullOrders(b.call, fakeDb([]).rpc, S, 5000);
  assertEquals(b.calls[0].params, { date_confirmed_from: 1000, get_unconfirmed_orders: false, filter_order_source: 'allegro' });
  assertEquals(r, { imported: 2, duplicates: 0, problems: 0, failed: 0, cursor: 1200 });
});

Deno.test('orders: duplicates and problems are counted, not failures', async () => {
  const b = fakeBase([[{ order_id: 1, date_confirmed: 1100 }, { order_id: 2, date_confirmed: 1150 }]]);
  const d = fakeDb([], (o) => (o.order_id === 1 ? { duplicate: true } : { problem: 'Unknown AIN 2A-9' }));
  assertEquals(await pullOrders(b.call, d.rpc, S, 5000), { imported: 0, duplicates: 1, problems: 1, failed: 0, cursor: 1150 });
});

Deno.test('orders: a failed import keeps the cursor, so the window is read again next run', async () => {
  const b = fakeBase([[{ order_id: 1, date_confirmed: 1100 }]]);
  const d = fakeDb([], () => { throw new Error('db down'); });
  assertEquals((await pullOrders(b.call, d.rpc, S, 5000)).cursor, 1000);
});

Deno.test('orders: a full page reads the next page from the last second seen', async () => {
  const full = Array.from({ length: 100 }, (_, i) => ({ order_id: i + 1, date_confirmed: 1001 + i }));
  const b = fakeBase([full, [{ order_id: 101, date_confirmed: 1200 }]]);
  const r = await pullOrders(b.call, fakeDb([]).rpc, S, 5000);
  assertEquals(b.calls.map((c) => c.params.date_confirmed_from), [1000, 1100]);
  assertEquals(r.cursor, 1200);
});

Deno.test('first run starts two days back', async () => {
  const b = fakeBase([[]]);
  await pullOrders(b.call, fakeDb([]).rpc, { ...S, orders_from: null }, 1_000_000);
  assertEquals(b.calls[0].params.date_confirmed_from, 1_000_000 - 172800);
});

Deno.test('switched off or no token: nothing is called, a missing token is reported', async () => {
  const d = fakeDb([]);
  const off = async (fn: string) => (fn === 'base_settings_for_sync' ? { ...S, enabled: false } : null);
  assertEquals(await runSync({ call: null, rpc: off, nowSec: 1 }), { skipped: 'The Base.com connection is switched off' });
  assertEquals(await runSync({ call: null, rpc: d.rpc, nowSec: 1 }), { skipped: 'No token' });
  assertEquals(d.rpcs.at(-1)!.args, { p_ok: false, p_error: 'BASE_API_TOKEN is not set in the Supabase secrets' });
});

const PDF = btoa('%PDF-1.4 test');
function labelBase(packages: Record<string, unknown>[], label: Record<string, unknown> = { extension: 'pdf', label: PDF }) {
  const calls: { method: string; params: Record<string, unknown> }[] = [];
  const call: BaseCall = async (method, params) => {
    calls.push({ method, params });
    if (method === 'getOrderPackages') return { status: 'SUCCESS', packages };
    if (method === 'createPackage') return { status: 'SUCCESS', package_id: 77, package_number: 'AL123' };
    if (method === 'getLabel') return { status: 'SUCCESS', ...label };
    return { status: 'SUCCESS' };
  };
  return { call, calls };
}

Deno.test('label: a shipment already in Base is used, nothing new is created', async () => {
  const b = labelBase([{ package_id: 5, courier_package_nr: 'TRK1', courier_code: 'allegrokurier' }]);
  const r = await allegroLabel(b.call, 900, { courier_code: 'other' }, 1);
  assertEquals(b.calls.map((c) => c.method), ['getOrderPackages', 'getLabel']);
  assertEquals(b.calls[1].params, { courier_code: 'allegrokurier', package_id: 5, package_number: 'TRK1' });
  assertEquals([r.tracking, r.courier, r.package_id, new TextDecoder().decode(r.bytes).slice(0, 5)], [['TRK1'], 'allegrokurier', 5, '%PDF-']);
});

Deno.test('label: no shipment yet, so it is created with the chosen courier and the parcel weight', async () => {
  const b = labelBase([]);
  const r = await allegroLabel(b.call, 900, { courier_code: 'allegrokurier', courier_account_id: 3 }, 1.234);
  assertEquals(b.calls[1].params, { order_id: 900, courier_code: 'allegrokurier', account_id: 3, fields: [], packages: [{ weight: 1.23 }] });
  assertEquals([r.package_id, r.tracking], [77, ['AL123']]);
});

Deno.test('label: no shipment and no courier chosen, or a label that is not a PDF, is refused clearly', async () => {
  let m1 = '', m2 = '';
  try { await allegroLabel(labelBase([]).call, 900, { courier_code: null }, 1); } catch (e) { m1 = (e as Error).message; }
  try { await allegroLabel(labelBase([{ package_id: 5, courier_code: 'x' }], { extension: 'zpl', label: btoa('^XA') }).call, 900, {}, 1); } catch (e) { m2 = (e as Error).message; }
  assertEquals([m1.startsWith('There is no shipment'), m2.includes('PDF')], [true, true]);
});

Deno.test('sent: shipped Allegro orders get the chosen status in Base, once', async () => {
  const b = fakeBase();
  const rpcs: string[] = [];
  const rpc = async (fn: string, args?: Record<string, unknown>) => { rpcs.push(fn + (args ? JSON.stringify(args) : '')); return fn === 'base_orders_to_mark_sent' ? [900, 901] : null; };
  assertEquals(await markSent(b.call, rpc, { ...S, sent_status_id: 44 }), { sent: 2 });
  assertEquals(b.calls.map((c) => c.params), [{ order_id: 900, status_id: 44 }, { order_id: 901, status_id: 44 }]);
  assertEquals(rpcs.filter((x) => x.startsWith('base_mark_sent')), ['base_mark_sent{"p_base_order":900}', 'base_mark_sent{"p_base_order":901}']);
  assertEquals(await markSent(b.call, rpc, S), { sent: 0 });
});
