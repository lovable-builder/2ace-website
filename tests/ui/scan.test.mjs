import { ACE_CONFIG } from '../lib/ace-config.mjs';
import { ROOT } from '../lib/root.mjs';
import { JSDOM } from 'jsdom';
const dom = new JSDOM('<!DOCTYPE html><body><div id="app"></div></body>', { url: 'https://2ace.pl/scan' });
Object.defineProperty(globalThis, 'navigator', { value: dom.window.navigator, configurable: true });
Object.assign(globalThis, { window: dom.window, document: dom.window.document, Node: dom.window.Node, sessionStorage: dom.window.sessionStorage, confirm: () => true });
globalThis.crypto ??= (await import('node:crypto')).webcrypto; window.confirm = () => true;
let pass = 0, fail = 0; const ok = (n, c, x = '') => { c ? pass++ : fail++; console.log((c ? 'PASS ' : 'FAIL ') + n + (c || !x ? '' : '  -> ' + x)); };
const tick = (ms = 40) => new Promise((r) => setTimeout(r, ms)); const text = () => document.body.textContent.replace(/\s+/g, ' ');
const DB = { products: [{ id: 'p1', photo_paths: ['o1/p1/a.jpg'] }], staff_users: [{ user_id: 'u', role: 'warehouse', active: true }],
  inbound_bookings: [{ id: 'b1', org_id: 'o1', ref: 'IN-000001', status: 'receiving', expected_date: '2026-11-01', carrier: 'DHL', tracking: 'T1', inbound_lines: [{ expected_qty: 10 }] }],
  inbound_lines: [{ booking_id: 'b1', product_id: 'p1', expected_qty: 10, products: { sku: 'SKU-1', name: 'Blue mug' } }],
  receipt_lines: [{ booking_id: 'b1', product_id: 'p1', qty: 4, condition: 'good' }],
  stock_levels: [{ org_id: 'o1', product_id: 'p1', location_id: 'l1', lot: '', on_hand: 6, reserved: 0, locations: { code: 'R1', kind: 'receiving' } }] };
const mkQuery = (table) => { const f = []; let one = false; const q = new Proxy({}, { get(_, k) { if (k === 'then') return (res) => { const r = (DB[table] || []).filter((row) => f.every((fn) => fn(row))); if (DB.__err && DB.__err[table]) return res({ data: null, error: { message: DB.__err[table] } }); return res({ data: one ? (r[0] ?? null) : r, error: null }); }; return (...a) => { if (k === 'eq') f.push((row) => row[a[0]] === a[1]); else if (k === 'in') f.push((row) => a[1].includes(row[a[0]])); else if (k === 'maybeSingle') one = true; return q; }; } }); return q; };
const rpcs = [];
const uploads = []; const fetches = []; globalThis.fetch = async (u, o) => { const b = JSON.parse(o.body); fetches.push([String(u), b]); if (b.action === 'shipping.auto' && globalThis.__auto) return globalThis.__auto(b); return { ok: true, json: async () => ({}) }; };
const sb = { storage: { from: () => ({ createSignedUrl: async (p) => ({ data: { signedUrl: 'https://x/' + p } }), upload: async (p, b, o) => { uploads.push(p); return { error: null }; } }) }, auth: { getSession: async () => ({ data: { session: { user: { id: 'u' }, access_token: 'tok' } } }) }, from: mkQuery,
  rpc: async (n, a) => { rpcs.push([n, a]); const hook = (DB.__rpc || {})[n]; if (hook) { const r = hook(a); return r && r.__error ? { data: null, error: { message: r.__error } } : { data: r, error: null }; } if (n === 'wms_orgs') return { data: [{ id: 'o1', name: 'Acme' }], error: null };
    if (n === 'wms_lookup') { if (a.p_code === '590') return { data: { type: 'none', not_ain: true }, error: null }; if (a.p_code === '2A-000001') return { data: { type: 'product', id: 'p1', org_id: 'o1', sku: 'SKU-1', name: 'Blue mug', ain: '2A-000001', ambiguous: false }, error: null }; if (a.p_code === '2A-000077') return { data: { type: 'product', id: 'p9', org_id: 'o2', sku: 'OTHER', name: 'Other', ain: '2A-000077', ambiguous: false }, error: null }; if (a.p_code === 'A-01-01') return { data: { type: 'location', id: 'l2', code: 'A-01-01', kind: 'bin' }, error: null }; return { data: { type: 'none' }, error: null }; }
    if (n === 'receive_line') return { data: { condition: a.p_condition, receipt_id: 'rl1' }, error: null }; if (n === 'putaway' && a.p_to === 'bad') return { data: null, error: { message: 'not assigned' } };
    return { data: { discrepancies: DB.__disc ? 1 : 0 }, error: null }; } };
window.supabase = { createClient: () => sb }; window.ACE_CONFIG = ACE_CONFIG;
await import('file://' + ROOT + '/assets/admin/scan.js'); await tick();
const click = async (label) => { [...document.querySelectorAll('button')].find((b) => b.textContent.includes(label)).click(); await tick(); };
const scan = async (code) => { const i = document.querySelector('input.scan'); i.value = code; i.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter' })); await tick(); };
const scanN = async (code, n) => { for (let i = 0; i < n; i++) await scan(code); };

ok('home shows Receive and Put away', /Receive/.test(text()) && /Put away/.test(text()));
await click('Receive'); ok('Receive opens the box-label scan first', /Scan the label on the box/.test(text()) && /No box label/.test(text())); await click('No box label'); ok('delivery list shows the open delivery with customer name', /IN-000001/.test(text()) && /Acme/.test(text()));
await click('IN-000001'); ok('delivery shows progress 4 / 10', /4 \/ 10 good/.test(text()));
await scan('nope'); ok('an unknown code gives an error', /Unknown code. Scan the AIN label/.test(text()));
await scan('590'); ok('a product barcode (GTIN) is refused: only the AIN is accepted', /That is not an AIN/.test(text()) && !/Pieces scanned/.test(text()));
await scan('2A-000077'); ok('an AIN of another customer is refused', /belongs to another customer/.test(text()));
await scan('2A-000001'); ok('the card shows the product photo so the right item is picked', !!document.querySelector('img.pimg[src="https://x/o1/p1/a.jpg"]'));
ok('the first AIN scan opens the card with 1 piece scanned', /SKU-1 · AIN 2A-000001/.test(text()) && /Pieces scanned\s*1/.test(text()) && !document.querySelector('input.qty'));
await scanN('2A-000001', 5); ok('every further AIN scan counts one piece', /Pieces scanned\s*6/.test(text()));
await scan('590'); ok('a GTIN while counting is refused and not counted', /That is not an AIN/.test(text()) && /Pieces scanned\s*6/.test(text()));
await scan('2A-000099'); ok('another product\'s AIN while counting is refused', /Wrong item: 2A-000099/.test(text()) && /Pieces scanned\s*6/.test(text()));
await click('Good');
const rl = rpcs.find(([n]) => n === 'receive_line'); ok('Good posts 6 pieces with their 6 AIN scans and a key, against the right delivery', rl && rl[1].p_qty === 6 && rl[1].p_ains.length === 6 && rl[1].p_ains.every((x) => x === '2A-000001') && rl[1].p_condition === 'good' && rl[1].p_booking === 'b1' && rl[1].p_key.length > 8, JSON.stringify(rl));
await scan('2A-000001'); { const f = document.querySelector('input[type=file]'); Object.defineProperty(f, 'files', { value: [new window.File(['x'], 'a.jpg', { type: 'image/jpeg' })] }); }
await click('Damaged'); await tick(120);
ok('damaged with a photo: uploaded to org/booking and attached', uploads.length === 1 && /^o1\/b1\/[0-9a-f-]{36}\.jpg$/.test(uploads[0]) && rpcs.some(([n, a]) => n === 'add_receipt_photos' && a.p_line === 'rl1'), JSON.stringify([uploads, rpcs.map((r) => r[0])]));
rpcs.length = 0; DB.__disc = true;
await click('Finish delivery'); ok('finishing calls receive_close', rpcs.some(([n]) => n === 'receive_close'));
ok('differences trigger the customer email through admin-api', fetches.some(([u, b]) => /functions\/v1\/admin-api$/.test(u) && b.action === 'discrepancy.notify' && b.booking_id === 'b1'), JSON.stringify(fetches));
await click('‹'); await click('Put away'); await scan('590'); ok('put away refuses the product barcode', /That is not an AIN/.test(text()));
await scan('2A-000001'); ok('put away card shows the photo too', !!document.querySelector('img.pimg'));
ok('put away finds stock waiting in receiving', /6 waiting at R1/.test(text()), text().slice(0, 200));
await scan('nope'); ok('scanning a non-bin as destination is refused', /Scan the shelf label/.test(text()));
await scan('A-01-01'); const pa = rpcs.find(([n]) => n === 'putaway');
ok('scanning the bin posts the move with a key and the AIN that was scanned', pa && pa[1].p_org === 'o1' && pa[1].p_from === 'l1' && pa[1].p_to === 'l2' && pa[1].p_qty === 6 && pa[1].p_key && pa[1].p_scan === '2A-000001', JSON.stringify(pa));
ok('XSS-safe: nothing from data became markup', !document.querySelector('img'));


// ---------- receive by box label ----------
{
  const home2 = async () => { for (let i = 0; i < 8 && !document.querySelector('.tiles'); i++) { const b = document.querySelector('.back'); if (!b) break; b.click(); await tick(); } };
  await home2();
  DB.__rpc = { wms_lookup: (a) => ({ 'IN-000001-01': { type: 'box', id: 'bx1', code: 'IN-000001-01', org_id: 'o1', product_id: 'p1', booking_id: 'b1', sku: 'SKU-1', name: 'Blue mug', units: 10, received: false, ain: '2A-000001' },
      'IN-000001-02': { type: 'box', id: 'bx2', code: 'IN-000001-02', org_id: 'o1', product_id: 'p1', booking_id: 'b1', sku: 'SKU-1', name: 'Blue mug', units: 5, received: true, received_units: 5 },
      'A-02-03': { type: 'location', id: 'l9', code: 'A-02-03', kind: 'bin' }, R1: { type: 'location', id: 'l1', code: 'R1', kind: 'receiving' }, '2A-000001': { type: 'product', id: 'p1', sku: 'SKU-1' } }[a.p_code] || { type: 'none' }),
    receive_box: (a) => ({ condition: a.p_condition, location: a.p_shelf || (a.p_condition === 'damaged' ? 'Q1' : 'R1'), shelved: !!a.p_shelf, receipt_id: 'rb1', declared: 10, matches: a.p_units === 10, boxes_left: globalThis.__left ?? 1 }),
    receive_close: () => ({ discrepancies: globalThis.__closeDisc ? 2 : 0 }) };
  await click('Receive'); await scan('IN-000001-02'); ok('a box scanned twice is refused with its count', /already scanned \(5 units\)/.test(text()));
  await scan('2A-000001'); ok('an AIN is not a box label', /not a box label/.test(text()));
  await scan('zzz'); ok('an unknown label is refused', /Unknown label/.test(text()));
  await scan('IN-000001-01');
  ok('the box opens straight on scanning every piece: no GTIN step', /Scan the AIN label on each piece/.test(text()) && /0 \/ 10/.test(text()) && !/GTIN/.test(text()) && /Acme/.test(text()) && !!document.querySelector('img.pimg'));
  await scanN('2A-000001', 10);
  ok('the box card names the customer, the product and the declared units', /Acme/.test(text()) && /SKU-1/.test(text()) && /label says 10/.test(text()) && !document.querySelector('input.qty'));
  await click('Good');
  ok('Good asks for the shelf label next, with a way to skip', /scan the shelf label/i.test(text()) && /Leave in the receiving area/.test(text()));
  await scan('R1'); ok('a receiving-area label is not accepted as a shelf', /not a shelf label/.test(text()));
  rpcs.length = 0; await scan('A-02-03'); const rb = rpcs.find(([n]) => n === 'receive_box');
  ok('scanning the shelf books the box in one call, with the 10 AIN scans', rb && rb[1].p_code === 'IN-000001-01' && rb[1].p_units === 10 && rb[1].p_ains.length === 10 && rb[1].p_condition === 'good' && rb[1].p_shelf === 'A-02-03', JSON.stringify(rb));
  ok('the result says what is where and how many boxes are left', /10 × SKU-1 on shelf A-02-03/.test(text()) && /1 box\(es\) left/.test(text()) && !rpcs.some(([n]) => n === 'receive_close'), text().slice(0, 240));
  ok('successful box put-away shows the carton and red destination marker', /Carton moving to shelf/.test(document.querySelector('.warehouse-animation')?.textContent || '') && /A-02-03/.test(document.querySelector('.warehouse-animation')?.textContent || '') && !!document.querySelector('.warehouse-animation-arrow'));
  await scan('IN-000001-01'); await scanN('2A-000001', 8); await click('Done scanning'); await click('Good'); rpcs.length = 0; await click('Leave in the receiving area');
  const rb2 = rpcs.find(([n]) => n === 'receive_box');
  ok('skipping the shelf leaves the goods in receiving and flags a count difference', rb2 && rb2[1].p_shelf === null && rb2[1].p_units === 8 && rb2[1].p_ains.length === 8 && /Count differs from the label \(10\)/.test(text()) && /put it on a shelf later/i.test(text()), text().slice(0, 240));
  await scan('IN-000001-01'); await scanN('2A-000001', 10); rpcs.length = 0; await click('Damaged');
  ok('Damaged books to quarantine without asking for a shelf', rpcs.some(([n, a]) => n === 'receive_box' && a.p_condition === 'damaged' && a.p_shelf === null) && /quarantine/i.test(text()));
  globalThis.__left = 0; globalThis.__closeDisc = true; await scan('IN-000001-01'); await scanN('2A-000001', 10); rpcs.length = 0; await click('Good'); await scan('A-02-03');
  ok('the last box closes the delivery and reports the differences by itself', rpcs.some(([n, a]) => n === 'receive_close' && a.p_booking === 'b1') && /2 difference\(s\) recorded/.test(text()) && fetches.some(([, b]) => b.action === 'discrepancy.notify'), text().slice(0, 260));
  delete DB.__rpc; delete globalThis.__left; delete globalThis.__closeDisc;
}

// ---------- receive piece by piece: the AIN label on every piece, nothing else ----------
{
  const home2 = async () => { for (let i = 0; i < 8 && !document.querySelector('.tiles'); i++) { const b = document.querySelector('.back'); if (!b) break; b.click(); await tick(); } };
  await home2(); sessionStorage.clear();
  const BOX = { type: 'box', id: 'bx5', code: 'IN-000002-01', org_id: 'o1', product_id: 'p1', booking_id: 'b2', sku: 'SKU-1', name: 'Blue mug', units: 3, received: false, ain: '2A-000014', internal_code: '2A-000014', gtin: '5901234123457' };
  DB.__rpc = { wms_lookup: (a) => ({ 'IN-000002-01': BOX, 'A-02-03': { type: 'location', id: 'l9', code: 'A-02-03', kind: 'bin' } }[a.p_code] || { type: 'none' }),
    receive_box: (a) => ({ condition: a.p_condition, location: a.p_shelf, shelved: !!a.p_shelf, receipt_id: 'rb5', declared: 3, matches: a.p_units === 3, boxes_left: 1 }) };
  await click('Receive'); await scan('IN-000002-01');
  ok('a box goes straight to scanning the AIN of every piece', /Scan the AIN label on each piece/.test(text()) && /0 \/ 3/.test(text()) && !/Count by hand/.test(text()));
  await scan('5901234123457'); ok('the GTIN is refused and not counted', /That is not an AIN/.test(text()) && /0 \/ 3/.test(text()));
  await scan('2A-000014'); await scan('2a-000014'); ok('each AIN scan counts one piece (lower case too)', /2 \/ 3/.test(text()));
  await scan('2A-000099'); ok('an AIN of another product is refused and not counted', /Wrong item: 2A-000099 is not SKU-1/.test(text()) && /2 \/ 3/.test(text()));
  await scan('IN-000002-01'); ok('the box label while counting is refused', /That is the box label/.test(text()) && /2 \/ 3/.test(text()));
  await click('Undo last'); ok('undo takes one piece off', /1 \/ 3/.test(text()));
  ok('the count survives in the tab (a reload does not lose it)', sessionStorage.getItem('count:IN-000002-01') === '1');
  await scan('2A-000014'); await scan('2A-000014');
  ok('reaching the label count goes to Good / Damaged with the scanned number', /All 3 pieces scanned/.test(text()) && /Pieces scanned \(label says 3\)\s*3/.test(text()) && sessionStorage.getItem('count:IN-000002-01') === null);
  await click('Good'); rpcs.length = 0; await scan('A-02-03'); const rb = rpcs.find(([n]) => n === 'receive_box');
  ok('the box is booked with the scanned count and every AIN', rb && rb[1].p_units === 3 && rb[1].p_ains.join() === '2A-000014,2A-000014,2A-000014' && rb[1].p_shelf === 'A-02-03', JSON.stringify(rb));
  await scan('IN-000002-01'); await scan('2A-000014'); await click('Done scanning');
  ok('Done scanning stops early with the number scanned', /Pieces scanned \(label says 3\)\s*1/.test(text()));
  await click('Good'); rpcs.length = 0; await scan('A-02-03'); const rb2 = rpcs.find(([n]) => n === 'receive_box');
  ok('a short box is booked with its one scan', rb2 && rb2[1].p_units === 1 && rb2[1].p_ains.length === 1, JSON.stringify(rb2));
  await scan('IN-000002-01'); await click('Done scanning'); ok('nothing scanned cannot be booked', /Scan the AIN label on at least one piece/.test(text()));
  delete DB.__rpc; sessionStorage.clear();
}

// ---------- pick and pack ----------
const toHome = async () => { for (let i = 0; i < 8 && !/Collect the items of an order/.test(text()); i++) { const b = document.querySelector('.back'); if (!b) break; b.click(); await tick(); } };
await toHome(); ok('home now has Pick, Pack and Returns tiles too', /Pick/.test(text()) && /Pack/.test(text()) && document.querySelectorAll('.tile').length === 6);
// ---------- returns and damaged items ----------
{
  await toHome();
  DB.__rpc = { receive_unit: (a) => (a.p_code === '2A-NOPE' ? { __error: 'Unknown 2ACE code. Scan the 2ACE label stuck on the item' } : { product_id: a.p_code === '2A-000002' ? 'p2' : 'p1', org_id: 'o1', sku: a.p_code === '2A-000002' ? 'MUG-RED' : 'SKU-1', name: a.p_code === '2A-000002' ? 'Red mug' : 'Blue mug', location: a.p_area === 'damaged' ? 'QUARANTINE' : 'RETURNS', area: a.p_area, qty: 1, here: ++globalThis.__here }) };
  globalThis.__here = 0;
  await click('Returns'); ok('Returns offers returned items, damaged items, and put back on shelf', /Returned items/.test(text()) && /Damaged items/.test(text()) && /Put back on shelf/.test(text()));
  await click('Returned items'); ok('the scan screen says one scan counts one item', /One scan counts one item/.test(text()) && !!document.querySelector('input.scan'));
  rpcs.length = 0; await scan('2A-000001');
  const ru = rpcs.find(([n]) => n === 'receive_unit');
  ok('one scan posts exactly one unit with a key, to the returns area', ru && ru[1].p_code === '2A-000001' && ru[1].p_qty === 1 && ru[1].p_area === 'returns' && ru[1].p_key.length > 8, JSON.stringify(ru));
  ok('the screen says whose item it was and how many are in the area', /\+1 SKU-1 for Acme \(1 in RETURNS\)/.test(text()), text().slice(0, 200));
  await scan('2A-000001'); await scan('2A-000002');
  ok('the session list counts per product', /SKU-1.*\+2 this session/.test(text()) && /MUG-RED.*\+1 this session/.test(text()), text().slice(0, 300));
  await scan('2A-NOPE'); ok('an unknown label is refused with the reason, and nothing is added to the list', /Unknown 2ACE code/.test(text()) && !/NOPE/.test(document.querySelector('.list')?.textContent || ''));
  document.querySelector('.back').click(); await tick(); await click('Damaged items'); rpcs.length = 0; await scan('2A-000001');
  ok('damaged items go to the damaged area', rpcs.some(([n, a]) => n === 'receive_unit' && a.p_area === 'damaged') && /QUARANTINE/.test(text()), text().slice(0, 200));
  delete DB.__rpc; await toHome();
}
DB.orders = [
  { id: 'od1', org_id: 'o1', ref: 'ORD-000001', status: 'allocated', ship_name: 'Jan Nowak', ship_line1: 'Prosta 1', ship_postal: '00-001', ship_city: 'Warszawa', ship_country: 'PL', created_at: '2026-10-05T10:00:00Z', allocations: [{ status: 'reserved' }, { status: 'reserved' }] },
  { id: 'od2', org_id: 'o1', ref: 'ORD-000002', status: 'picking', ship_name: 'Anna', ship_line1: 'Str 5', ship_postal: '10115', ship_city: 'Berlin', ship_country: 'DE', created_at: '2026-10-05T11:00:00Z', allocations: [{ status: 'picked' }, { status: 'picked' }] },
  { id: 'od3', org_id: 'o1', ref: 'ORD-000003', status: 'held', ship_name: 'X', ship_line1: 'a', ship_postal: '1', ship_city: 'C', ship_country: 'PL', created_at: '2026-10-05T12:00:00Z', allocations: [] }];
DB.allocations = [
  { id: 'al2', order_id: 'od1', qty: 2, status: 'reserved', product_id: 'p2', location_id: 'lB', locations: { code: 'A-02-01' }, products: { sku: 'MUG-RED', name: 'Red mug', photo_paths: [], internal_code: '2A-000002' } },
  { id: 'al1', order_id: 'od1', qty: 4, status: 'reserved', product_id: 'p1', location_id: 'l2', locations: { code: 'A-01-01' }, products: { sku: 'MUG-BLUE', name: 'Blue mug', photo_paths: ['o1/p1/a.jpg'], internal_code: '2A-000001' } },
  { id: 'al3', order_id: 'od2', qty: 2, status: 'picked', product_id: 'p1', location_id: 'l2', locations: { code: 'A-01-01' }, products: { sku: 'MUG-BLUE', name: 'Blue mug', photo_paths: [], internal_code: '2A-000001' } },
  { id: 'al4', order_id: 'od2', qty: 1, status: 'picked', product_id: 'p2', location_id: 'lB', locations: { code: 'A-02-01' }, products: { sku: 'MUG-RED', name: 'Red mug', photo_paths: [], internal_code: '2A-000002' } }];
DB.__rpc = { wms_lookup: (a) => { const m = { 'A-01-01': { type: 'location', id: 'l2', code: 'A-01-01', kind: 'bin' }, 'A-02-01': { type: 'location', id: 'lB', code: 'A-02-01', kind: 'bin' }, '590': { type: 'product', id: 'p1', org_id: 'o1', sku: 'MUG-BLUE', name: 'Blue mug', ambiguous: false }, '600': { type: 'product', id: 'p2', org_id: 'o1', sku: 'MUG-RED', name: 'Red mug', ambiguous: false }, '700': { type: 'product', id: 'p9', org_id: 'o1', sku: 'OTHER', name: 'Other', ambiguous: false } }; return m[a.p_code] || { type: 'none' }; },
  pick_line: () => ({ remaining: DB.__remaining ?? 1, replayed: false }), pack_order: (a) => ({ parcels: a.p_parcels.length, replayed: false }), report_pick_problem: () => null };
await click('Pick');
ok('the pick list shows orders with lines left to pick, and hides the rest', /ORD-000001/.test(text()) && /2 lines to pick/.test(text()) && !/ORD-000002/.test(text()) && !/ORD-000003/.test(text()), text().slice(0, 200));
await click('ORD-000001');
ok('lines are walked in bin order: the first stop is A-01-01 with its photo', /Go to A-01-01/.test(text()) && /MUG-BLUE/.test(text()) && /Pick\s*4/.test(text()) && !!document.querySelector('img.pimg'), text().slice(0, 200));
ok('the whole order is listed with what comes next', /A-02-01 · MUG-RED/.test(text()));
ok('the shelf is shown and must be scanned first: there is no tap-to-pick', /Go to shelf A-01-01 and scan its label/.test(text()) && ![...document.querySelectorAll('button')].some((b) => /^Picked/.test(b.textContent)));
rpcs.length = 0;
await scan('2A-000001'); ok('a piece before the shelf is refused', /Scan the shelf label first \(A-01-01\)/.test(text()));
await scan('A-02-01'); ok('the wrong shelf is refused', /Wrong shelf. This line is at A-01-01/.test(text()));
await scan('a-01-01'); ok('the right shelf is accepted (any case) and asks for each piece', /Right shelf A-01-01/.test(text()) && /0 \/ 4/.test(text()) && /Scan the AIN label \(2A-000001\) on each piece/.test(text()));
await scan('2A-000002'); ok('a wrong item is refused, naming the one needed', /Wrong item: 2A-000002. This line needs MUG-BLUE \(2A-000001\)/.test(text()) && /0 \/ 4/.test(text()));
await scan('590'); ok('a product barcode is refused', /That is not an AIN/.test(text()) && /0 \/ 4/.test(text()));
await scanN('2A-000001', 2); ok('each AIN scan counts one piece', /2 \/ 4/.test(text()));
await click('Undo last piece'); ok('undo takes one piece off', /1 \/ 4/.test(text()));
ok('nothing is booked until every piece is scanned', !rpcs.some(([n]) => n === 'pick_line'));
await scanN('2A-000001', 3);
ok('successful pick shows the item and red destination marker', /Item picked from shelf/.test(document.querySelector('.warehouse-animation')?.textContent || '') && /A-01-01/.test(document.querySelector('.warehouse-animation')?.textContent || '') && !!document.querySelector('.warehouse-animation-arrow'));
const pl = rpcs.find(([n]) => n === 'pick_line'); ok('the last scan books the line with the shelf, the 4 AIN scans and a repeat-safe key', pl && pl[1].p_allocation === 'al1' && pl[1].p_bin === 'A-01-01' && pl[1].p_ains.length === 4 && pl[1].p_ains.every((x) => x === '2A-000001') && typeof pl[1].p_key === 'string' && pl[1].p_key.length > 8, JSON.stringify(pl));
ok('after a pick the screen says how many remain', /Picked. 1 to go/.test(text()));
// the problem path
await click("Can't find it"); ok('"Can\'t find it" asks what is wrong and warns the order will stop', /What is wrong\?/.test(text()) && /goes on hold/.test(text()));
{ const t = document.querySelector('textarea'); t.value = 'Bin A-01-01 is empty'; rpcs.length = 0; await click('Stop this order'); }
const rp = rpcs.find(([n]) => n === 'report_pick_problem'); ok('the problem is reported with the note', rp && rp[1].p_order === 'od1' && rp[1].p_note === 'Bin A-01-01 is empty', JSON.stringify(rp));
ok('the order is stopped and the list returns', /Order stopped and put on hold/.test(text()) && /lines to pick|Nothing to pick/.test(text()));
// all picked -> pack
DB.allocations = DB.allocations.map((a) => ({ ...a, status: 'picked' })); DB.orders[0].allocations = [{ status: 'picked' }, { status: 'picked' }]; DB.orders[0].status = 'picking';
await toHome(); await click('Pick');
ok('an order with nothing left to pick is no longer on the pick list', /Nothing to pick right now/.test(text()));
await toHome(); await click('Pack');
ok('the pack list shows only picked orders', /ORD-000001/.test(text()) && /ORD-000002/.test(text()) && !/ORD-000003/.test(text()) && /Picked, ready to pack/.test(text()));
await click('ORD-000002');
ok('packing shows who it ships to and what to scan', /Berlin/.test(text()) && /MUG-BLUE/.test(text()) && /0 \/ 2 scanned/.test(text()) && /Scan the AIN label on every piece/.test(text()));
ok('there is no way to count a piece without scanning it', !/no barcode/.test(text()) && /Print AIN label/.test(text()));
await scan('2A-000099'); ok('an item not on the order is refused', /2A-000099 is not in this order/.test(text()));
await scan('590'); ok('a product barcode is refused', /That is not an AIN/.test(text()));
await scan('2A-000001'); ok('a scan counts one unit', /1 \/ 2 scanned/.test(text()));
DB.handling_tiers = [{ size_class: 'XS', max_weight_g: 500, max_side_cm: 35, handling_net: 4.2, sort: 1 }, { size_class: 'S', max_weight_g: 1000, max_side_cm: 40, handling_net: 5.5, sort: 2 }, { size_class: 'M', max_weight_g: 5000, max_side_cm: 60, handling_net: 7.5, sort: 3 }, { size_class: 'L', max_weight_g: 20000, max_side_cm: 120, handling_net: 10.5, sort: 4 }];
DB.__rpc.service_catalogue = () => [{ key: 'pick_asis', label: 'Ship in its own box', net: 2.6, unit: 'per unit' }, { key: 'asis_heavy_surcharge', label: 'Heavy', net: 2, unit: 'per unit' }, { key: 'pick_extra_item', label: 'Extra item', net: 0.6, unit: 'per item' }, { key: 'return_basic', label: 'Return, basic', net: 4.5, unit: 'per return' }, { key: 'return_inspect', label: 'Return, inspected', net: 8, unit: 'per return' }, { key: 'relabel_unit', label: 'Relabelling', net: 0.6, unit: 'per unit' }];
DB.__rpc.set_pack_service = () => ({ net: 7.5 });
await scan('2A-000001'); await scan('2A-000001'); ok('scanning more than ordered is refused', /You already scanned all 2 of MUG-BLUE/.test(text()) && /2 \/ 2 scanned/.test(text()));
await scan('2A-000002'); ok('the last piece scanned completes the order', /Everything is in/.test(text()), text().slice(0, 300));
ok('when everything is counted the parcel form appears', /Everything is in/.test(text()) && /Parcel 1/.test(text()) && document.querySelectorAll('input[type=number]').length === 4);
{ const f = [...document.querySelectorAll('input[type=number]')]; f[0].value = '1.8'; f[1].value = '30'; f[2].value = '20'; f[3].value = '15'; f.forEach((i) => i.dispatchEvent(new window.Event('input'))); }
await click('Add another parcel'); ok('a second parcel can be added', /Parcel 2/.test(text()));
{ const f = [...document.querySelectorAll('input[type=number]')]; f[4].value = '0.9'; f[5].value = '25.5'; f[6].value = '18'; f[7].value = '10'; f.forEach((i) => i.dispatchEvent(new window.Event('input'))); }
rpcs.length = 0; await click('Finish packing');
const po = rpcs.find(([n]) => n === 'pack_order');
ok('finishing sends the order and each parcel with weight in grams and sizes in cm', po && po[1].p_order === 'od2' && po[1].p_ains.join() === '2A-000001,2A-000001,2A-000002' && po[1].p_parcels.length === 2 && po[1].p_parcels[0].weight_g === 1800 && po[1].p_parcels[0].length_cm === 30 && po[1].p_parcels[1].weight_g === 900 && po[1].p_parcels[1].width_cm === 18 && po[1].p_parcels[1].length_cm === 25.5, JSON.stringify(po));
ok('the screen confirms the packing', /ORD-000002 packed in 2 parcels/.test(text()));
ok('successful packing shows the sealed parcel at the packing station with its marker', /Parcel packed at the station/.test(document.querySelector('.warehouse-animation')?.textContent || '') && !!document.querySelector('.warehouse-animation-arrow'));
{ const sp = rpcs.find(([n]) => n === 'set_pack_service'); ok('the packing price is set after packing: the class chosen from the weight and size (2 parcels of 1.8 kg: M), nothing guessed by the server', sp && sp[1].p_order === 'od2' && sp[1].p_choice === 'm' && sp[1].p_heavy === false, JSON.stringify(sp)); }
DB.__rpc.pack_order = () => ({ __error: 'Parcel 1: enter a weight between 1 g and 70 kg' });
await toHome(); await click('Pack'); await click('ORD-000002');
{ await scan('2A-000001'); await scan('2A-000001'); await scan('2A-000002'); const f = [...document.querySelectorAll('input[type=number]')]; f[0].value = '0'; f.forEach((i) => i.dispatchEvent(new window.Event('input'))); await click('Finish packing'); }
ok('a server refusal is shown and the screen stays on the parcel form', /enter a weight between 1 g and 70 kg/.test(text()) && /Parcel 1/.test(text()));

// ---------- automatic label right after packing ----------
const packOne = async () => {
  DB.__rpc.pack_order = (a) => ({ parcels: a.p_parcels.length, replayed: false }); rpcs.length = 0; fetches.length = 0;
  await toHome(); await click('Pack'); await click('ORD-000002');
  await scan('2A-000001'); await scan('2A-000001'); await scan('2A-000002');
  const f = [...document.querySelectorAll('input[type=number]')]; f[0].value = '1.2'; f[1].value = '20'; f[2].value = '15'; f[3].value = '10'; f.forEach((i) => i.dispatchEvent(new window.Event('input')));
  await click('Finish packing'); await tick(80);
};
const reply = (status, body) => () => ({ ok: status < 400, json: async () => body });
globalThis.__auto = reply(200, { status: 'skipped', reason: 'off', message: 'Automatic labels are switched off.' });
await packOne();
ok('packing asks the server for an automatic label, for that order', fetches.some(([u, b]) => /admin-api$/.test(u) && b.action === 'shipping.auto' && b.order_id === 'od2') && rpcs.some(([n]) => n === 'pack_order'));
ok('with automatic labels off the screen says what it always said', /ORD-000002 packed in 3 parcel|ORD-000002 packed in 1 parcel/.test(text()) && /Ready for its label/.test(text()) && !/No label created/.test(text()), text().slice(0, 200));
globalThis.__auto = reply(200, { status: 'bought', service: 'DPD · package', shipment: { carrier: 'dpd', tracking_numbers: ['WB123', 'WB124'], cost_gross: 15.38 } });
await packOne(); ok('when a label was bought it says which carrier, the tracking, and where to print it', /Label bought: DPD · package, tracking WB123, WB124\. Print it from the admin panel/.test(text()) && !document.querySelector('.msg.bad'), text().slice(0, 250));
ok('automatic label purchase shows the applied label on the packed parcel', /Shipping label applied/.test(document.querySelector('.warehouse-animation')?.textContent || '') && !!document.querySelector('.warehouse-animation-label') && !!document.querySelector('.warehouse-animation-arrow'));
globalThis.__auto = reply(200, { status: 'needs_person', message: 'This label costs 95,00 zł, above the 80,00 zł limit per label. An admin has to confirm it.', tried: ['DPD'] });
await packOne(); ok('when a limit stops it the order is still packed, the reason is shown as a warning, and staff are told what to do', /packed in/.test(text()) && /No label created automatically: This label costs 95,00 zł/.test(text()) && /Create it from the admin panel/.test(text()) && !!document.querySelector('.msg.bad'), text().slice(0, 300));
globalThis.__auto = reply(200, { status: 'skipped', reason: 'own_label', message: "The customer provided their own label, so none is bought." });
await packOne(); ok('an order with the customer\'s own label says so and shows no warning', /customer provided their own label/.test(text()) && !document.querySelector('.msg.bad'));
globalThis.__auto = reply(403, { error: 'Buying labels is switched off. An admin turns it on with the server setting SHIPPING_ENABLED=true.' });
await packOne(); ok('a refusal from the server is shown, and the order is still packed', /packed in/.test(text()) && /No label created automatically: Buying labels is switched off/.test(text()) && !!document.querySelector('.msg.bad'));
globalThis.__auto = () => { throw new Error('offline'); };
await packOne(); ok('no connection: the order is still packed and the message says to use the admin panel', /packed in/.test(text()) && /no connection/.test(text()) && !!document.querySelector('.msg.bad'));
globalThis.__auto = reply(200, { status: 'bought', service: 'X', shipment: {} });
DB.__rpc.pack_order = () => ({ __error: 'Not everything has been picked yet' }); fetches.length = 0;
await toHome(); await click('Pack'); await click('ORD-000002'); await scan('2A-000001'); await scan('2A-000001'); await scan('2A-000002'); { const f = [...document.querySelectorAll('input[type=number]')]; f[0].value = '1'; f.forEach((i) => i.dispatchEvent(new window.Event('input'))); } await click('Finish packing'); await tick(60);
ok('if packing itself fails, no label is ever requested', !fetches.some(([, b]) => b.action === 'shipping.auto') && /Not everything has been picked yet/.test(text()));
globalThis.__auto = null;

// ---------- the pick screen must never claim "All picked" when it cannot know ----------
{
  const base = { org_id: 'o1', ship_name: 'Jan', ship_line1: 'a', ship_postal: '1', ship_city: 'Warszawa', ship_country: 'PL', created_at: '2026-10-05T10:00:00Z' };
  const saveO = DB.orders, saveA = DB.allocations;
  const open = async (order, allocs, err) => {
    DB.orders = [{ ...base, id: 'px', ref: 'ORD-000077', status: order, allocations: [{ status: 'reserved' }] }]; DB.allocations = allocs.map((a) => ({ order_id: 'px', id: 'al' + a.status, qty: 1, product_id: 'p1', location_id: 'l2', locations: { code: 'A-01-01' }, products: { sku: 'MUG', name: 'Mug', photo_paths: [] }, ...a }));
    DB.__err = err ? { allocations: err } : null; await toHome(); await click('Pick'); await click('ORD-000077');
  };
  await open('allocated', [{ status: 'reserved' }], 'Could not embed because more than one relationship was found for allocations and locations');
  ok('if the lines cannot be loaded the real reason is shown, not "All picked"', /Could not load the lines of this order: Could not embed/.test(text()) && !/All picked/.test(text()) && !document.querySelector('button.big'), text().slice(0, 200));
  await open('allocated', [], null); ok('an order with no reserved lines says there is nothing to pick, with no Pack button', /Nothing to pick/.test(text()) && !/All picked/.test(text()) && !/Pack this order/.test(text()));
  await open('allocated', [{ status: 'picked' }], null); ok('an order that is still "reserved" but has no line to pick does not offer packing either', /Nothing left to pick here/.test(text()) && !/Pack this order/.test(text()));
  await open('picking', [{ status: 'picked' }], null); ok('a picking order with everything picked still offers packing', /All picked/.test(text()) && !!document.querySelector('button.big'));
  // packing an order that has not been picked is refused kindly, whatever route got there
  DB.orders = [{ ...base, id: 'px', ref: 'ORD-000077', status: 'picking', allocations: [{ status: 'picked' }] }]; DB.__err = null;
  await toHome(); await click('Pack'); DB.orders = [{ ...base, id: 'px', ref: 'ORD-000077', status: 'allocated', allocations: [{ status: 'picked' }] }]; await click('ORD-000077'); await tick(60);
  ok('opening the pack screen for an order that was never picked says to pick it first and goes back to the list', /reserved, not picked yet\. Pick it first/.test(text()) && !document.querySelector('input.scan') && !!document.querySelector('.msg.bad'), text().slice(0, 200));
  DB.orders = saveO; DB.allocations = saveA; DB.__err = null;
}

// ---------- receiving says where the goods went ----------
await toHome(); DB.__rpc = { receive_line: () => ({ condition: 'good', receipt_id: 'rl9', location: 'ACME-01' }) };
await click('Receive'); await click('No box label'); await click('IN-000001'); await scanN('2A-000001', 3); await click('Good');
ok('receiving good goods says they are stored in the customer\'s bin and available now', /Stored in ACME-01. Available now/.test(text()), text().slice(0, 200));
DB.__rpc = { receive_line: () => ({ condition: 'unexpected', receipt_id: 'rl9', location: 'RECEIVING' }) };
await scan('2A-000001'); await click('Good');
ok('goods that were not on the delivery are still flagged', /NOT on the booking/.test(text()));

// ---------- services and return fees ----------
{
  DB.__rpc = { ...DB.__rpc, service_catalogue: () => [{ key: 'return_basic', label: 'Return, basic', net: 4.5, unit: 'per return' }, { key: 'return_inspect', label: 'Return, inspected', net: 8, unit: 'per return' }, { key: 'relabel_unit', label: 'Relabelling', net: 0.6, unit: 'per unit' }] };
  await toHome(); rpcs.length = 0;
  await click('Services'); ok('Services lists the price list with prices', /Relabelling · 0,60 zł per unit/.test(text()) && /Choose the customer/.test(text()));
  DB.__rpc.add_service_charge = (a) => ({ net: Math.round(a.p_qty * 0.6 * 100) / 100, status: 'pending', id: 'c1' });
  const [c, v] = document.querySelectorAll('select'); c.value = 'o1'; v.value = 'relabel_unit'; document.querySelector('input.qty').value = '12';
  await click('Add the charge'); const ad = rpcs.find(([n]) => n === 'add_service_charge');
  ok('adding a service sends the customer, the service key and the quantity', ad && ad[1].p_org === 'o1' && ad[1].p_key === 'relabel_unit' && ad[1].p_qty === 12, JSON.stringify(ad)); ok('and says what was charged', /Added 7,20 zł for Acme/.test(text()));
  await click('Add the charge'); ok('a second charge needs no new screen', /Added/.test(text()));
  await toHome(); await click('Returns'); await click('Returned items'); ok('returned items show the fee choice with prices', /No fee/.test(text()) && /Basic 4,50 zł/.test(text()) && /With inspection 8,00 zł/.test(text()));
  DB.__rpc.receive_unit = (a) => ({ product_id: 'p1', org_id: 'o1', sku: 'SKU-1', name: 'Blue mug', here: 1, location: 'RETURNS', fee: a.p_fee ? { net: 8 } : null });
  rpcs.length = 0; await scan('2A-000001'); ok('with no fee chosen nothing is charged', rpcs.find(([n]) => n === 'receive_unit')[1].p_fee === null);
  await click('With inspection'); rpcs.length = 0; await scan('2A-000001'); const ru = rpcs.find(([n]) => n === 'receive_unit');
  ok('with inspection chosen the scan carries the fee and the screen says it', ru[1].p_fee === 'return_inspect' && /charged 8,00 zł/.test(text()), JSON.stringify(ru) + text().slice(0, 200));
  await toHome(); await click('Returns'); await click('Damaged items'); ok('damaged items have no fee choice', !/No fee/.test(text()));
}

console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
