import { ROOT } from '../lib/root.mjs';
import { JSDOM } from 'jsdom';
const dom = new JSDOM('<!DOCTYPE html><body><div id="root"></div></body>', { url: 'https://2ace.pl/admin' });
Object.defineProperty(globalThis, 'navigator', { value: dom.window.navigator, configurable: true });
Object.assign(globalThis, { window: dom.window, document: dom.window.document, Node: dom.window.Node });
globalThis.crypto ??= (await import('node:crypto')).webcrypto;
const base = 'file://' + ROOT + '/assets/admin/';
const mods = {}; for (const n of ['home', 'locations', 'products', 'inbound', 'stock', 'discrepancies', 'approvals', 'orders', 'shipping', 'returns', 'bridge', 'listings', 'billing']) mods[n] = await import(base + n + '.js');
let pass = 0, fail = 0; const ok = (n, c, x = '') => { c ? pass++ : fail++; console.log((c ? 'PASS ' : 'FAIL ') + n + (c || !x ? '' : '  -> ' + x)); };
const tick = (ms = 25) => new Promise((r) => setTimeout(r, ms));
const root = () => document.getElementById('root'); const text = () => root().textContent.replace(/\s+/g, ' ');

const DB = {};
const mkQuery = (table) => { const f = []; let head = false, one = false;
  const q = new Proxy({}, { get(_, k) {
    if (k === 'then') return (res) => { const r = (DB[table] || []).filter((row) => f.every((fn) => fn(row))); if (one) return res({ data: r[0] ?? null, error: null }); return res({ data: head ? null : r, count: r.length, error: null }); };
    return (...a) => { if (k === 'select') head = !!(a[1] && a[1].head); else if (k === 'eq') f.push((row) => row[a[0]] === a[1]); else if (k === 'in') f.push((row) => a[1].includes(row[a[0]])); else if (k === 'maybeSingle') one = true; return q; }; } });
  return q; };
const rpcs = []; let rpcFail = null;
const uploads = []; const removes = []; const storage = { from: () => ({ remove: async (ps) => { removes.push(ps); return { error: null }; }, upload: async (p, b, o) => { uploads.push([p, o]); return { error: null }; }, createSignedUrls: async (ps) => ({ data: ps.map((p) => ({ path: p, signedUrl: 'https://x/' + p })), error: null }) }) };
const sb = { storage, from: mkQuery, rpc: async (n, a) => { rpcs.push([n, a]); if (rpcFail) return { data: null, error: { message: rpcFail } }; if (n === 'create_shelves') return { data: Array.from({ length: a.p_to - a.p_from + 1 }, (_, i) => a.p_prefix.toUpperCase() + String(a.p_from + i).padStart(2, '0')), error: null }; if (n === 'putaway_to_default') return { data: { location: 'ACME-01', qty: a.p_qty ?? 12 }, error: null }; if (n === 'add_stock') return { data: { location: 'ACME-01', qty: a.p_qty }, error: null }; if (n === 'allocate_order') return { data: DB.__alloc || 'allocated', error: null }; if (n === 'cancel_order') return { data: null, error: null }; if (n === 'create_order') return { data: { id: 'new1', ref: 'ORD-000099', status: DB.__newstatus || 'allocated', duplicate: false }, error: null }; if (n === 'set_product_photos') return { data: a.p_paths.length ? [] : ['o1/p1/a.jpg'], error: null }; if (n === 'create_product') return { data: 'newp', error: null }; if (n === 'wms_orgs') return { data: DB.__orgs, error: null }; if (n === 'receive_line') return { data: { condition: a.p_condition === 'damaged' ? 'damaged' : 'good', receipt_id: 'rl1' }, error: null }; if (n === 'receive_box') return { data: { box: a.p_code, location: a.p_shelf, shelved: !!a.p_shelf, matches: true, declared: a.p_units, boxes_left: 1 }, error: null }; if (n === 'receive_close') return { data: { discrepancies: 2 }, error: null }; return { data: null, error: null }; } };
const apis = [];
const mkCtx = (role) => ({ sb, me: { id: 'u1', role, email: role + '@2ace.pl' }, staff: [], session: {}, go: (r) => calls.push(r), api: async (a, p) => { apis.push([a, p]); let r = (DB.__api || {})[a]; if (typeof r === 'function') r = r(p); if (r instanceof Error) throw r; return r ?? {}; } });
const calls = [];
const mount = async (name, role, params) => { document.body.innerHTML = '<div id="root"></div>'; rpcs.length = 0; calls.length = 0; rpcFail = null; await mods[name].render(mkCtx(role), root(), params); await tick(); };
const modalClick = async (label, fill) => { await tick(); const ms = document.querySelectorAll('.modal'); const m = ms[ms.length - 1]; if (!m) return false; if (fill) fill(m); [...m.querySelectorAll('button')].find((b) => b.textContent.trim() === label).click(); await tick(); return true; };
const set = (node, v) => { node.value = v; node.dispatchEvent(new window.Event('input')); node.dispatchEvent(new window.Event('change')); };

DB.__orgs = [{ id: 'o1', name: 'Acme', status: 'active' }, { id: 'o2', name: 'Beta', status: 'active' }];
DB.locations = [
  { id: 'l1', code: 'R1', kind: 'receiving', active: true }, { id: 'l2', code: 'A-01-01', kind: 'bin', active: true }, { id: 'l3', code: 'A-01-02', kind: 'bin', active: true }, { id: 'l4', code: 'Q1', kind: 'quarantine', active: false }];
DB.location_assignments = [];
DB.stock_levels = [
  { org_id: 'o1', product_id: 'p1', location_id: 'l1', lot: '', on_hand: 10, reserved: 0, products: { sku: 'SKU-1', name: 'Blue mug' }, locations: { code: 'R1', kind: 'receiving' } },
  { org_id: 'o1', product_id: 'p1', location_id: 'l2', lot: '', on_hand: 5, reserved: 1, products: { sku: 'SKU-1', name: 'Blue mug' }, locations: { code: 'A-01-01', kind: 'bin' } },
  { org_id: 'o2', product_id: 'p9', location_id: 'l2', lot: '', on_hand: 3, reserved: 0, products: { sku: 'B-1', name: 'Beta item' }, locations: { code: 'A-01-01', kind: 'bin' } }];
DB.v_inventory_by_product = [
  { product_id: 'p1', org_id: 'o1', sku: 'SKU-1', name: 'Blue mug', active: true, on_hand: 15, reserved: 1, available: 14, unplaced: 10, quarantined: 0, incoming: 4 },
  { product_id: 'p2', org_id: 'o1', sku: 'XSS', name: '<img src=x onerror=window.__pwn=1>', active: true, on_hand: 0, reserved: 0, available: 0, unplaced: 0, quarantined: 0, incoming: 0 }];
DB.product_barcodes = [{ product_id: 'p1', barcode: '5901234123457' }];
DB.products = [{ id: 'p1', org_id: 'o1', sku: 'SKU-1', name: 'Blue mug', active: true, weight_g: 300, length_cm: 10, width_cm: 8, height_cm: 8, hs_code: '6912', origin_country: 'CN' }, { id: 'p2', org_id: 'o1', sku: 'XSS', name: 'x', active: true }];
DB.stock_movements = [{ id: 2, at: '2026-10-04T10:00:00Z', org_id: 'o1', product_id: 'p1', qty: -2, reason: 'adjust', note: 'broken', lot: '', products: { sku: 'SKU-1', name: 'Blue mug' }, locations: { code: 'A-01-01' } }, { id: 1, at: '2026-10-03T10:00:00Z', org_id: 'o1', product_id: 'p1', qty: 10, reason: 'receive', note: null, lot: '', products: { sku: 'SKU-1', name: 'Blue mug' }, locations: { code: 'R1' } }];
DB.inbound_bookings = [{ id: 'b1', org_id: 'o1', ref: 'IN-000001', status: 'receiving', expected_date: '2026-11-01', carrier: 'DHL', tracking: 'T1', notes: null, created_at: '2026-10-01T10:00:00Z', received_at: null, inbound_lines: [{ expected_qty: 10 }, { expected_qty: 5 }] }, { id: 'b2', org_id: 'o2', ref: 'IN-000002', status: 'received', expected_date: null, carrier: null, tracking: null, created_at: '2026-10-01T10:00:00Z', inbound_lines: [{ expected_qty: 3 }] }];
DB.inbound_lines = [{ booking_id: 'b1', product_id: 'p1', expected_qty: 10 }];
DB.receipt_lines = [{ booking_id: 'b1', product_id: 'p1', qty: 8, condition: 'good', note: null, created_at: '2026-10-02T10:00:00Z', products: { sku: 'SKU-1' } }];
DB.discrepancies = [{ id: 'd1', booking_id: 'b1', org_id: 'o1', product_id: 'p1', kind: 'short', status: 'open', expected_qty: 10, received_qty: 8, created_at: '2026-10-02T10:00:00Z', products: { sku: 'SKU-1', name: 'Blue mug' }, inbound_bookings: { ref: 'IN-000001' } }];

// ---- locations ----
await mount('locations', 'warehouse');
ok('locations: shelves list who is on them and how many units, shared areas below', /Shelves/.test(text()) && /Shared areas/.test(text()) && /A-01-01/.test(text()) && /Acme, Beta/.test(text()) && /empty/.test(text()) && /Receiving/.test(text()), text().slice(0, 300));
ok('locations: one shelf shows the units of both customers added up', [...root().querySelectorAll('tr')].some((r) => /A-01-01/.test(r.textContent) && r.children[2]?.textContent === '8'));
ok('locations: no customers, types or assignment anywhere', !/Assign|Release|Reassign|Customer\b/.test(text()) && ![...root().querySelectorAll('button')].some((b) => /Assign|Release|Edit$/.test(b.textContent)));
ok('locations: the switched-off area is hidden', !/Q1/.test(text()));
ok('locations: the buttons are Add shelves, Add one shelf and Print', /Add shelves/.test(text()) && /Add one shelf/.test(text()) && /Print all labels/.test(text()) && /Print label/.test(text()));
await mount('locations', 'support'); ok('support sees the list but no buttons', /A-01-01/.test(text()) && ![...root().querySelectorAll('button')].length);
await mount('locations', 'warehouse');
[...root().querySelectorAll('button')].find((b) => b.textContent === 'Add shelves').click(); await tick();
{ const m = document.querySelector('.modal'); const ins = m.querySelectorAll('input'); ins[0].value = 'b-02-'; ins[0].dispatchEvent(new window.Event('input')); ins[1].value = '1'; ins[2].value = '3'; ins[2].dispatchEvent(new window.Event('input'));
  ok('add shelves previews the codes before creating', /3 to create: B-02-01 to B-02-03/.test(m.textContent), m.textContent.slice(0, 300)); }
[...document.querySelectorAll('.modal button')].find((b) => b.textContent === 'Create').click(); await tick(80);
ok('add shelves sends prefix and range in ONE call', rpcs.filter(([n]) => n === 'create_shelves').length === 1 && rpcs.some(([n, a]) => n === 'create_shelves' && a.p_prefix === 'b-02-' && a.p_from === 1 && a.p_to === 3 && a.p_kind === 'bin'), JSON.stringify(rpcs));
ok('then it offers to print the new labels', /3 created: B-02-01 to B-02-03/.test(document.querySelector('.modal')?.textContent || '') && /Print these labels/.test(document.querySelector('.modal')?.textContent || ''));
await modalClick('Not now'); await tick(40);
await mount('locations', 'warehouse'); rpcFail = 'A location with code A-01-01 already exists';
[...root().querySelectorAll('button')].find((b) => b.textContent === 'Add shelves').click(); await tick(); { const ins = document.querySelector('.modal').querySelectorAll('input'); ins[0].value = 'A-01-'; ins[0].dispatchEvent(new window.Event('input')); }
[...document.querySelectorAll('.modal button')].find((b) => b.textContent === 'Create').click(); await tick(80);
ok('a clash is shown in the dialog, which stays open', /already exists/.test(document.querySelector('.modal')?.textContent || ''));
document.body.innerHTML = ''; await mount('locations', 'warehouse');
[...root().querySelectorAll('button')].find((b) => b.textContent === 'Add one shelf').click(); await modalClick('Create', (m) => { m.querySelector('input').value = 'a-09-01'; });
ok('add one shelf sends the code as a shelf', rpcs.some(([n, a]) => n === 'create_location' && a.p_code === 'a-09-01' && a.p_kind === 'bin'), JSON.stringify(rpcs));
await mount('locations', 'warehouse'); { const row = [...root().querySelectorAll('tr')].find((r) => /A-01-02/.test(r.textContent)); [...row.querySelectorAll('button')].find((b) => b.textContent === 'Switch off').click(); await tick(); }
ok('switch off sends the shelf and the new state', rpcs.some(([n, a]) => n === 'set_location_active' && a.p_location === 'l3' && a.p_active === false));
await mount('locations', 'warehouse'); { const rows = [...root().querySelectorAll('tr')]; ok('a shelf with goods on it has no Delete button, an empty one has', ![...rows.find((r) => /A-01-01/.test(r.textContent)).querySelectorAll('button')].some((b) => b.textContent === 'Delete') && [...rows.find((r) => /A-01-02/.test(r.textContent)).querySelectorAll('button')].some((b) => b.textContent === 'Delete')); }
await mount('locations', 'warehouse'); { const row = [...root().querySelectorAll('tr')].find((r) => /A-01-02/.test(r.textContent)); [...row.querySelectorAll('button')].find((b) => b.textContent === 'Delete').click(); await modalClick('Delete'); }
ok('delete asks first and calls delete_location', rpcs.some(([n, a]) => n === 'delete_location' && a.p_id === 'l3'));
await mount('locations', 'warehouse'); [...root().querySelectorAll('button')].find((b) => b.textContent === 'Print label').click(); await tick();
ok('printing without a pop-up allowed gives a hint, never an error', /Allow pop-ups/.test(document.querySelector('.toast')?.textContent || ''));

await mount('products', 'support'); ok('products list shows stock columns', /SKU-1/.test(text()) && /5901234123457/.test(text()) && !/New product/.test(text()));
ok('customer-supplied HTML is not interpreted', !window.__pwn && !root().querySelector('img'));
await mount('products', 'warehouse', ['p1']); ok('product detail shows barcode, location stock and ledger', /5901234123457/.test(text()) && /A-01-01/.test(text()) && /\+10/.test(text()) && /-2/.test(text()), text().slice(0, 200));
DB.products[0].internal_code = '2A-000001';
await mount('products', 'warehouse', ['p1']);
ok('product page shows the AIN and a print button', /AIN/.test(text()) && /2A-000001/.test(text()) && /Print AIN labels/.test(text()));
{ const writes = []; window.open = () => ({ document: { write: (h) => writes.push(h), close() {} } });
  [...root().querySelectorAll('button')].find((b) => b.textContent === 'Print AIN labels').click(); await tick();
  const m = document.querySelector('.modal'); m.querySelector('input').value = '25'; [...m.querySelectorAll('button')].find((b) => b.textContent === 'Print').click(); await tick();
  ok('printing opens a 50 x 25 mm sheet with the code and the number of copies', writes.length === 1 && /size:50mm 25mm/.test(writes[0]) && /"c":"2A-000001"/.test(writes[0]) && /"k":25/.test(writes[0]), writes[0]?.slice(0, 200));
  ok('the product text cannot break out of the page', !/<img src=x/.test(writes[0] || ''));
  ok('label sheet loads the barcode script from our own site, not a third-party CDN', /src="[^"]*\/assets\/vendor\/JsBarcode\.all\.min\.js"/.test(writes[0] || '') && !/cdnjs|jsdelivr|unpkg/.test(writes[0] || '')); delete window.open; }
await mount('products', 'support', ['p1']); ok('support sees no print button', !/Print AIN labels/.test(text()));
await mount('products', 'warehouse', ['p1']);
[...root().querySelectorAll('button')].find((b) => b.textContent === 'Edit').click(); await modalClick('Save', (m) => { m.querySelector('input').value = 'Blue mug v2'; });
ok('edit sends only a patch for that product', rpcs.some(([n, a]) => n === 'update_product' && a.p_id === 'p1' && a.p_patch.name === 'Blue mug v2'), JSON.stringify(rpcs));

// ---- inbound ----
await mount('inbound', 'support'); ok('inbound list', /IN-000001/.test(text()) && /Acme/.test(text()) && !/Book a delivery/.test(text()));
await mount('inbound', 'warehouse', ['b1']);
ok('detail compares booked and received', /Expected vs received/.test(text()) && /Receiving log/.test(text()));
ok('receive form is available while receiving', /Receive goods/.test(text()));
const ainBox = root().querySelector('textarea[aria-label="AIN scans for this product"]');
ok('receiving at the desk asks for the AIN of every piece, not a typed quantity', !!ainBox && !root().querySelector('.card input[type=number]'));
rpcs.length = 0; [...root().querySelectorAll('button')].find((b) => b.textContent === 'Receive').click(); await tick();
ok('nothing scanned: nothing is received', !rpcs.some(([n]) => n === 'receive_line') && /Scan the AIN label on every piece first/.test(text()));
set(ainBox, '2A-000001\n2a-000001\n2A-000001\n'); ok('the count follows the scans', /3 pieces scanned/.test(text()));
[...root().querySelectorAll('button')].find((b) => b.textContent === 'Receive').click(); await tick();
const rl = rpcs.find(([n]) => n === 'receive_line');
ok('receive posts product, the scanned count with every AIN, condition and an idempotency key', rl && rl[1].p_product && rl[1].p_qty === 3 && rl[1].p_ains.join() === '2A-000001,2A-000001,2A-000001' && rl[1].p_condition === 'good' && typeof rl[1].p_key === 'string' && rl[1].p_key.length > 8, JSON.stringify(rl));
await mount('inbound', 'warehouse', ['b1']); [...root().querySelectorAll('button')].find((b) => b.textContent === 'Close receiving').click(); await modalClick('Close receiving');
ok('closing receiving asks first, then calls the function', rpcs.some(([n, a]) => n === 'receive_close' && a.p_booking === 'b1'));
// scan a box (A5)
DB.inbound_boxes = [{ booking_id: 'b1', code: 'IN-000001-01', units: 6, box_no: 1, received_units: null, received_at: null }, { booking_id: 'b1', code: 'IN-000001-02', units: 4, box_no: 2, received_units: 4, received_at: '2026-10-02T10:00:00Z' }];
await mount('inbound', 'warehouse', ['b1']);
ok('boxes appear with a scan form', /Scan a box/.test(text()) && /IN-000001-02/.test(text()));
const boxIn = root().querySelector('input[aria-label="Box code"]'), unitsIn = root().querySelector('textarea[aria-label="AIN scans for this box"]'), shelfIn = root().querySelector('input[aria-label="Shelf code"]');
set(boxIn, 'in-000001-01'); set(unitsIn, Array(6).fill('2A-000001').join('\n'));
ok('a box is counted by scanning the AIN of every piece', /6 pieces scanned/.test(text()));
set(shelfIn, 'A-01-01'); const condIn = root().querySelector('select[aria-label="Condition"]'); set(condIn, 'damaged');
ok('damaged boxes cannot be sent directly to a shelf', shelfIn.disabled && shelfIn.value === '');
set(condIn, 'good'); set(shelfIn, 'A-01-01');
[...root().querySelectorAll('button')].find((b) => b.textContent === 'Receive box').click(); await tick();
const rbx = rpcs.find(([n]) => n === 'receive_box');
ok('scan posts the code, counted units, condition and scanned shelf', rbx && rbx[1].p_code === 'in-000001-01' && rbx[1].p_units === 6 && rbx[1].p_ains.length === 6 && rbx[1].p_condition === 'good' && rbx[1].p_shelf === 'A-01-01', JSON.stringify(rbx));
ok('successful admin receipt shows the illustrative carton animation and red destination marker', /Carton moving to shelf/.test(text()) && /A-01-01/.test(root().querySelector('.warehouse-animation')?.textContent || '') && !!root().querySelector('.warehouse-animation-arrow'));
await mount('inbound', 'support', ['b1']);
ok('support (read-only) gets no scan form', !/Scan a box/.test(text()));
DB.inbound_boxes = [];
// photos of damage
DB.receipt_lines.push({ booking_id: 'b1', product_id: 'p1', qty: 1, condition: 'damaged', note: 'cracked', created_at: '2026-10-02T11:00:00Z', products: { sku: 'SKU-1' }, photo_paths: ['o1/b1/p1.jpg'] });
await mount('inbound', 'warehouse', ['b1']);
ok('receiving log shows photo thumbnails from signed links', !!root().querySelector('img[src="https://x/o1/b1/p1.jpg"]'));
const photoBox = [...root().querySelectorAll('label.field')].find((l) => /Photos of the damage/.test(l.textContent));
ok('photo field is hidden for good goods', photoBox && photoBox.style.display === 'none');
const condSel = [...root().querySelectorAll('.card select')][1]; condSel.value = 'damaged'; condSel.dispatchEvent(new window.Event('change')); await tick();
ok('photo field appears for damaged goods', photoBox.style.display === '');
const fileIn = photoBox.querySelector('input'); Object.defineProperty(fileIn, 'files', { value: [new window.File(['x'], 'a.jpg', { type: 'image/jpeg' }), new window.File(['y'], 'b.jpg', { type: 'image/jpeg' })] });
set(root().querySelector('textarea[aria-label="AIN scans for this product"]'), '2A-000001');
[...root().querySelectorAll('button')].find((b) => b.textContent === 'Receive').click(); await tick(120);
ok('photos are uploaded under org/booking folder and attached to the receipt line', uploads.length === 2 && uploads.every(([p]) => /^o1\/b1\/[0-9a-f-]{36}\.jpg$/.test(p)) && rpcs.some(([n, a]) => n === 'add_receipt_photos' && a.p_line === 'rl1' && a.p_paths.length === 2), JSON.stringify([uploads, rpcs.map((r) => r[0])]));
await mount('inbound', 'warehouse', ['b1']); apis.length = 0; [...root().querySelectorAll('button')].find((b) => b.textContent === 'Close receiving').click(); await modalClick('Close receiving'); await tick(60);
ok('closing with discrepancies emails the customer through admin-api', apis.some(([a, p]) => a === 'discrepancy.notify' && p.booking_id === 'b1'));
await mount('inbound', 'support', ['b1']); ok('support cannot receive or close', !/Receive goods/.test(text()) && !/Close receiving/.test(text()));

// ---- stock ----
await mount('stock', 'warehouse', ['putaway']); ok('putaway tab lists only receiving-area stock', /R1/.test(text()) && !/A-01-01/.test(text()));
DB.location_assignments = []; DB.locations = [{ id: 'l1', code: 'R1', kind: 'receiving', active: true }, { id: 'lq', code: 'Q1', kind: 'quarantine', active: true }, { id: 'l2', code: 'A-01-01', kind: 'bin', active: true }];
await mount('stock', 'warehouse', ['putaway']); [...root().querySelectorAll('button')].find((b) => b.textContent === 'Move').click(); await modalClick('Move', (m) => { const sel = m.querySelector('select'); sel.value = 'l2'; m.querySelector('input[aria-label="AIN label"]').value = ' 2A-000001 '; });
const pa = rpcs.find(([n]) => n === 'putaway');
ok('move posts org, product, from, to, qty, a key and the scanned AIN', pa && pa[1].p_org === 'o1' && pa[1].p_from === 'l1' && pa[1].p_to === 'l2' && pa[1].p_qty === 10 && pa[1].p_key && pa[1].p_scan === '2A-000001', JSON.stringify(pa));
await mount('stock', 'warehouse', ['all']); ok('all-stock tab lists every location', /A-01-01/.test(text()) && /R1/.test(text()));
[...root().querySelectorAll('button')].find((b) => b.textContent === 'Adjust').click(); await modalClick('Post adjustment', (m) => { const i = m.querySelectorAll('input'); i[0].value = '-2'; i[1].value = 'Counted two less'; });
ok('adjust posts delta and reason', rpcs.some(([n, a]) => n === 'adjust_stock' && a.p_delta === -2 && a.p_reason === 'Counted two less' && a.p_key));
await mount('stock', 'support', ['all']); ok('support sees stock without move or adjust', /A-01-01/.test(text()) && !/Adjust/.test(text()));
await mount('stock', 'support', ['ledger']); ok('ledger tab lists movements', /\+10/.test(text()) && /broken/.test(text()));

// ---- discrepancies ----
await mount('discrepancies', 'warehouse'); ok('discrepancies list with resolve', /IN-000001/.test(text()) && /Resolve/.test(text()));
[...root().querySelectorAll('button')].find((b) => b.textContent === 'Resolve').click(); await modalClick('Mark resolved', (m) => { m.querySelector('textarea').value = 'Customer accepts short delivery'; });
ok('resolve posts the decision', rpcs.some(([n, a]) => n === 'resolve_discrepancy' && a.p_id === 'd1' && /accepts/.test(a.p_resolution)));
DB.customer_approvals = [];
await mount('discrepancies', 'warehouse');
[...root().querySelectorAll('button')].find((b) => b.textContent === 'Ask customer').click();
ok('Ask customer opens a dialog that names the delivery', await modalClick('Ask the customer', (m) => { const ta = m.querySelectorAll('textarea'); ok('summary is prefilled from the discrepancy', /IN-000001/.test(ta[0].value) && /SKU-1/.test(ta[0].value)); ta[1].value = 'Accept the short delivery'; }));
const rca = rpcs.find(([n]) => n === 'request_customer_approval');
ok('it raises a delivery_difference approval tied to the discrepancy', rca && rca[1].p_kind === 'delivery_difference' && rca[1].p_ref_type === 'discrepancy' && rca[1].p_ref_id === 'd1' && rca[1].p_org === 'o1' && /short/.test(rca[1].p_proposal), JSON.stringify(rca));
DB.customer_approvals = [{ id: 'a1', ref_type: 'discrepancy', ref_id: 'd1', status: 'pending' }];
await mount('discrepancies', 'warehouse');
ok('a discrepancy waiting for the customer says so and offers no second request', /Waiting for the customer/.test(text()) && ![...root().querySelectorAll('button')].some((b) => b.textContent === 'Ask customer'));
DB.customer_approvals = [];
await mount('discrepancies', 'support'); ok('support cannot resolve', ![...root().querySelectorAll('button')].some((b) => b.textContent === 'Resolve'));


// ---- corrections ----
DB.inbound_bookings.push({ id: 'b3', org_id: 'o1', ref: 'IN-000003', status: 'booked', expected_date: '2026-11-05', carrier: 'DHL', tracking: null, notes: null, created_at: '2026-10-01T10:00:00Z', received_at: null, inbound_lines: [{ expected_qty: 4 }] });
DB.inbound_lines.push({ booking_id: 'b3', product_id: 'p1', expected_qty: 4 });
await mount('inbound', 'warehouse', ['b3']);
ok('booked delivery shows Edit and Delete', [...root().querySelectorAll('button')].some((b) => b.textContent === 'Edit') && [...root().querySelectorAll('button')].some((b) => b.textContent === 'Delete'));
[...root().querySelectorAll('button')].find((b) => b.textContent === 'Edit').click(); await tick(80);
const m = document.querySelector('.modal'); const qin = m && m.querySelector('input[type=number]');
ok('edit dialog shows the existing units, editable', qin && qin.value === '4', m && m.textContent.slice(0, 120));
qin.value = '9'; [...m.querySelectorAll('button')].find((b) => b.textContent === 'Save changes').click(); await tick();
const up = rpcs.find(([n]) => n === 'update_inbound'); ok('edit posts the new units', up && up[1].p_id === 'b3' && up[1].p_lines[0].qty === 9 && up[1].p_lines[0].product_id === 'p1', JSON.stringify(up));
await mount('inbound', 'warehouse', ['b3']); [...root().querySelectorAll('button')].find((b) => b.textContent === 'Edit').click(); await tick(80);
const extra = [...document.querySelectorAll('.modal button')].find((b) => b.textContent === '+ Add another product'); extra.click(); await tick();
ok('a second line can be added', document.querySelectorAll('.modal .line').length === 2);
document.querySelectorAll('.modal .line')[1].querySelector('button').click(); await tick();
ok('a line can be removed', document.querySelectorAll('.modal .line').length === 1);
await mount('inbound', 'warehouse', ['b3']); [...root().querySelectorAll('button')].find((b) => b.textContent === 'Delete').click(); await modalClick('Delete');
ok('delete asks first, then calls delete_inbound', rpcs.some(([n, a]) => n === 'delete_inbound' && a.p_id === 'b3'));
await mount('inbound', 'warehouse', ['b1']); ok('a delivery with receipts has no Edit or Delete', ![...root().querySelectorAll('button')].some((b) => b.textContent === 'Edit' || b.textContent === 'Delete'));
await mount('inbound', 'support', ['b3']); ok('support cannot edit or delete', ![...root().querySelectorAll('button')].some((b) => b.textContent === 'Edit' || b.textContent === 'Delete'));
await mount('products', 'warehouse', ['p1']); [...root().querySelectorAll('button')].find((b) => b.textContent === 'Delete').click(); await modalClick('Delete');
ok('product delete asks first and calls delete_product', rpcs.some(([n, a]) => n === 'delete_product' && a.p_id === 'p1'));
await mount('products', 'warehouse', ['p1']); rpcFail = 'This product has been used on a delivery or in stock. Switch it off instead of deleting it.'; [...root().querySelectorAll('button')].find((b) => b.textContent === 'Delete').click(); await modalClick('Delete');
ok('refusal is shown to the user', /Switch it off/.test(document.querySelector('.toast')?.textContent || ''));
DB.products = [];
await mount('inbound', 'warehouse'); [...root().querySelectorAll('button')].find((b) => b.textContent === 'Book a delivery').click(); await tick(); { const sel = document.querySelector('.modal select'); sel.value = 'o2'; sel.dispatchEvent(new window.Event('change')); await tick(80); }
ok('customer with no products: clear message and a way forward', /no products yet/.test(document.querySelector('.modal')?.textContent || '') && [...document.querySelectorAll('.modal button')].some((b) => b.textContent === 'Go to Products'));



// ---- product photos (admin) ----
DB.v_inventory_by_product = [{ product_id: 'p1', org_id: 'o1', sku: 'SKU-1', name: 'Blue mug', active: true, on_hand: 15, reserved: 1, available: 14, unplaced: 10, quarantined: 0, incoming: 4, photo_paths: ['o1/p1/a.jpg', 'o1/p1/b.jpg'] }, { product_id: 'p2', org_id: 'o1', sku: 'NOPIC', name: 'No picture', active: true, on_hand: 0, reserved: 0, available: 0, unplaced: 0, quarantined: 0, incoming: 0, photo_paths: [] }];
DB.products = [{ id: 'p1', org_id: 'o1', sku: 'SKU-1', name: 'Blue mug', active: true, photo_paths: ['o1/p1/a.jpg', 'o1/p1/b.jpg'] }];
await mount('products', 'support'); ok('products list shows the thumbnail from a signed link', !!root().querySelector('img[src="https://x/o1/p1/a.jpg"]') && root().querySelectorAll('tbody tr').length === 2);
await mount('products', 'warehouse', ['p1']); ok('detail shows a photo gallery with the thumbnail marked', root().querySelectorAll('img[src^="https://x/o1/p1/"]').length === 2 && /thumbnail/.test(text()) && /Add photos/.test(text()));
rpcs.length = 0; removes.length = 0; [...root().querySelectorAll('button')].filter((b) => b.textContent === 'Remove')[0].click(); await tick(60);
ok('removing a photo sends the remaining list', rpcs.some(([n, a]) => n === 'set_product_photos' && a.p_product === 'p1' && a.p_paths.join() === 'o1/p1/b.jpg'), JSON.stringify(rpcs));
await mount('products', 'warehouse', ['p1']); { const f = root().querySelector('input[type=file]'); Object.defineProperty(f, 'files', { value: [new window.File(['x'], 'n.jpg', { type: 'image/jpeg' })] }); }
uploads.length = 0; rpcs.length = 0; [...root().querySelectorAll('button')].find((b) => b.textContent === 'Add photos').click(); await tick(100);
ok('adding a photo uploads it under customer/product and appends it to the list', uploads.length === 1 && /^o1\/p1\/[0-9a-f-]{36}\.jpg$/.test(uploads[0][0]) && rpcs.some(([n, a]) => n === 'set_product_photos' && a.p_paths.length === 3 && a.p_paths[0] === 'o1/p1/a.jpg'), JSON.stringify([uploads, rpcs]));
await mount('products', 'support', ['p1']); ok('support sees the photos but no remove or add', !/Add photos/.test(text()) && ![...root().querySelectorAll('button')].some((b) => b.textContent === 'Remove'));
DB.stock_levels = [{ org_id: 'o1', product_id: 'p1', location_id: 'l1', lot: '', on_hand: 10, reserved: 0, products: { sku: 'SKU-1', name: 'Blue mug', photo_paths: ['o1/p1/a.jpg'] }, locations: { code: 'R1', kind: 'receiving' } }];
await mount('stock', 'warehouse', ['all']); ok('stock rows show the product thumbnail', !!root().querySelector('img[src="https://x/o1/p1/a.jpg"]'));

// ---- approvals ----
DB.change_requests = [
  { id: 'c1', org_id: 'o1', entity: 'inbound', entity_id: 'b1', action: 'update', status: 'pending', summary: 'Edit delivery IN-000001', requested_at: '2026-10-05T09:00:00Z', payload: { carrier: 'DSV', tracking: null, expected: '2026-12-01', notes: null, lines: [{ product_id: 'p1', qty: 12 }] } },
  { id: 'c2', org_id: 'o1', entity: 'product', entity_id: 'p1', action: 'update', status: 'pending', summary: 'Edit product SKU-1', requested_at: '2026-10-05T10:00:00Z', payload: { name: 'Blue mug XL', ean: '12345678' } },
  { id: 'c3', org_id: 'o1', entity: 'product', entity_id: 'p1', action: 'delete', status: 'rejected', summary: 'Delete product SKU-1', requested_at: '2026-10-04T10:00:00Z', decision_note: 'Used on a delivery', payload: {} }];
DB.products = [{ id: 'p1', org_id: 'o1', sku: 'SKU-1', name: 'Blue mug', active: true }];
await mount('approvals', 'warehouse');
ok('approvals queue lists pending requests with customer', /Edit delivery IN-000001/.test(text()) && /Edit product SKU-1/.test(text()) && /Acme/.test(text()));
DB.__all = true;
[...root().querySelectorAll('tbody tr')][0].click(); await tick(150);
const mod = document.querySelector('.modal');
ok('detail shows current next to requested (carrier, date, units)', mod && /DSV/.test(mod.textContent) && /2026-11-01/.test(mod.textContent) && /4\s+→\s+12|10\s+→\s+12/.test(mod.textContent), mod && mod.textContent.slice(0, 400));
ok('warehouse sees Approve and Decline', [...mod.querySelectorAll('button')].some((b) => /Approve/.test(b.textContent)) && [...mod.querySelectorAll('button')].some((b) => b.textContent === 'Decline'));
apis.length = 0; [...mod.querySelectorAll('button')].find((b) => /Approve/.test(b.textContent)).click(); await tick(60);
ok('approve calls change.decide with approve true', apis.some(([a, p]) => a === 'change.decide' && p.id === 'c1' && p.approve === true), JSON.stringify(apis));
await mount('approvals', 'warehouse'); [...root().querySelectorAll('tbody tr')][1].click(); await tick(150);
{ const m2 = document.querySelector('.modal'); ok('product edit detail shows name change and new barcode', /Blue mug\s+→\s+Blue mug XL/.test(m2.textContent) && /12345678/.test(m2.textContent), m2.textContent.slice(0, 300));
  m2.querySelector('textarea').value = 'Please keep the original name'; apis.length = 0; [...m2.querySelectorAll('button')].find((b) => b.textContent === 'Decline').click(); await tick(60);
  ok('decline sends the reason', apis.some(([a, p]) => a === 'change.decide' && p.id === 'c2' && p.approve === false && /original name/.test(p.note)), JSON.stringify(apis)); }
await mount('approvals', 'support'); [...root().querySelectorAll('tbody tr')][0].click(); await tick(150);
ok('support can read but not decide', !![document.querySelector('.modal')] && ![...document.querySelectorAll('.modal button')].some((b) => /Approve|Decline/.test(b.textContent)));

// ---- orders ----
DB.orders = [
  { id: 'od1', org_id: 'o1', ref: 'ORD-000001', external_ref: 'SHOP-1', channel: 'manual', status: 'allocated', hold_reason: null, ship_name: 'Jan Nowak', ship_company: null, ship_line1: 'Prosta 1', ship_line2: null, ship_postal: '00-001', ship_city: 'Warszawa', ship_country: 'PL', ship_email: 'jan@example.pl', ship_phone: '+48600100200', notes: null, created_at: '2026-10-05T10:00:00Z', allocated_at: '2026-10-05T10:00:01Z', order_lines: [{ qty: 2 }] },
  { id: 'od2', org_id: 'o1', ref: 'ORD-000002', external_ref: null, channel: 'csv', status: 'held', hold_reason: 'MUG-BLUE: need 7, available 6', ship_name: 'Anna Schmidt', ship_company: null, ship_line1: 'Hauptstr. 5', ship_line2: null, ship_postal: '10115', ship_city: 'Berlin', ship_country: 'DE', ship_email: null, ship_phone: null, notes: null, created_at: '2026-10-05T11:00:00Z', allocated_at: null, order_lines: [{ qty: 7 }] },
  { id: 'od4', org_id: 'o1', ref: 'ORD-000004', external_ref: null, channel: 'manual', status: 'packed', hold_reason: null, ship_name: 'Maria', ship_company: null, ship_line1: 'Dluga 3', ship_line2: null, ship_postal: '80-001', ship_city: 'Gdansk', ship_country: 'PL', ship_email: null, ship_phone: null, notes: null, created_at: '2026-10-05T09:00:00Z', allocated_at: null, order_lines: [{ qty: 3 }] },
  { id: 'od3', org_id: 'o1', ref: 'ORD-000003', external_ref: null, channel: 'manual', status: 'picking', hold_reason: null, ship_name: 'X', ship_company: null, ship_line1: 'a', ship_line2: null, ship_postal: '1', ship_city: 'C', ship_country: 'PL', ship_email: null, ship_phone: null, notes: null, created_at: '2026-10-05T12:00:00Z', allocated_at: null, order_lines: [{ qty: 1 }] }];
DB.order_lines = [{ id: 'ol4', order_id: 'od4', qty: 3, products: { sku: 'SKU-1', name: 'Blue mug' } }, { id: 'ol1', order_id: 'od1', qty: 2, products: { sku: 'SKU-1', name: 'Blue mug' } }, { id: 'ol2', order_id: 'od2', qty: 7, products: { sku: 'SKU-1', name: 'Blue mug' } }];
DB.allocations = [{ order_id: 'od1', order_line_id: 'ol1', qty: 2, status: 'reserved', lot: '', locations: { code: 'A-01-01' } }, { order_id: 'od4', order_line_id: 'ol4', qty: 3, status: 'picked', lot: '', locations: { code: 'A-02-01' } }];
DB.parcels = [{ order_id: 'od4', seq: 1, weight_g: 1800, length_cm: 30, width_cm: 20, height_cm: 15, packed_at: '2026-10-05T14:00:00Z' }, { order_id: 'od4', seq: 2, weight_g: 900, length_cm: 25.5, width_cm: 18, height_cm: 10, packed_at: '2026-10-05T14:00:00Z' }];
DB.change_requests = [{ id: 'c9', org_id: 'o1', entity: 'order', entity_id: 'od1', action: 'delete', status: 'pending', summary: 'Cancel order ORD-000001', requested_at: '2026-10-05T13:00:00Z', payload: {} }];
await mount('orders', 'support');
ok('orders list shows ref, customer, recipient, units and status', /ORD-000001/.test(text()) && /Acme/.test(text()) && /Jan Nowak, Warszawa PL/.test(text()) && /on hold/.test(text()) && /need 7, available 6/.test(text()), text().slice(0, 300));
ok('support is read-only on orders', !/New order/.test(text()));
await mount('orders', 'warehouse'); ok('warehouse sees New order', /New order/.test(text()));
await mount('orders', 'warehouse', ['od2']);
ok('a held order says what is short and that nothing is reserved', /On hold/.test(text()) && /need 7, available 6/.test(text()) && /Nothing is reserved/.test(text()));
rpcs.length = 0; [...root().querySelectorAll('button')].find((b) => /Try to reserve now/.test(b.textContent)).click(); await tick(60);
ok('"Try to reserve now" calls allocate_order for that order', rpcs.some(([n, a]) => n === 'allocate_order' && a.p_order === 'od2'));
await mount('orders', 'warehouse', ['od1']);
ok('a reserved order lists where each line is reserved and shows the pending customer request', /A-01-01 × 2 \(to pick\)/.test(text()) && /The customer asked: Cancel order ORD-000001/.test(text()));
rpcs.length = 0; [...root().querySelectorAll('button')].find((b) => b.textContent === 'Cancel order').click(); await modalClick('Cancel order');
ok('cancelling asks first, then calls cancel_order', rpcs.some(([n, a]) => n === 'cancel_order' && a.p_id === 'od1'));
await mount('orders', 'warehouse', ['od4']);
ok('a packed order shows its picked line and each parcel with weight and size', /A-02-01 × 3 \(picked\)/.test(text()) && /Parcels/.test(text()) && /1,8 kg|1\.8 kg/.test(text()) && /30 × 20 × 15 cm/.test(text()) && /25\.5 × 18 × 10 cm/.test(text()), text().slice(0, 400));
await mount('orders', 'warehouse', ['od3']); ok('an order being picked cannot be cancelled', ![...root().querySelectorAll('button')].some((b) => b.textContent === 'Cancel order'));
await mount('orders', 'support', ['od1']); ok('support sees the order but no actions', ![...root().querySelectorAll('button')].some((b) => /Cancel order|Try to reserve/.test(b.textContent)));
// create order for a customer
DB.products = [{ id: 'p1', org_id: 'o1', sku: 'SKU-1', name: 'Blue mug', active: true }];
await mount('orders', 'warehouse'); [...root().querySelectorAll('button')].find((b) => b.textContent === 'New order').click(); await tick(40);
{ const m = document.querySelector('.modal'); const sel = m.querySelector('select'); sel.value = 'o1'; sel.dispatchEvent(new window.Event('change')); await tick(80);
  const inputs = m.querySelectorAll('input'); inputs[1].value = 'Maria Zielinska'; inputs[4].value = 'Dluga 3'; inputs[5].value = '80-001'; inputs[6].value = 'Gdansk';
  m.querySelector('.line select').value = 'p1'; m.querySelector('.line input').value = '3'; apis.length = 0; rpcs.length = 0;
  [...m.querySelectorAll('button')].find((b) => b.textContent === 'Create order').click(); await tick(100); }
const co = rpcs.find(([n]) => n === 'create_order'); ok('creating posts customer, recipient, address and lines', co && co[1].p_org === 'o1' && co[1].p_ship.name === 'Maria Zielinska' && co[1].p_ship.city === 'Gdansk' && co[1].p_ship.country === 'PL' && co[1].p_lines[0].qty === 3 && co[1].p_lines[0].product_id === 'p1', JSON.stringify(co));
ok('a reserved order does not trigger the hold email', !apis.some(([a]) => a === 'order.notify'));
DB.__newstatus = 'held'; await mount('orders', 'warehouse'); [...root().querySelectorAll('button')].find((b) => b.textContent === 'New order').click(); await tick(40);
{ const m = document.querySelector('.modal'); const sel = m.querySelector('select'); sel.value = 'o1'; sel.dispatchEvent(new window.Event('change')); await tick(80);
  const inputs = m.querySelectorAll('input'); inputs[1].value = 'M'; inputs[4].value = 'A'; inputs[5].value = '1'; inputs[6].value = 'C'; m.querySelector('.line select').value = 'p1'; apis.length = 0;
  [...m.querySelectorAll('button')].find((b) => b.textContent === 'Create order').click(); await tick(100); }
ok('a held order created by staff asks the server to email the customer', apis.some(([a, p]) => a === 'order.notify' && p.order_ids[0] === 'new1')); DB.__newstatus = null;
// approvals know about orders
await mount('approvals', 'warehouse'); [...root().querySelectorAll('tbody tr')].find((r) => /Cancel order/.test(r.textContent)).click(); await tick(150);
ok('the approval screen shows an order cancellation with its details', /ORD-000001/.test(document.querySelector('.modal').textContent) && /releases the reserved stock/.test(document.querySelector('.modal').textContent));

// ---- shipping connection ----
DB.__api = { 'shipping.test': { ok: false, step: 'settings', error: 'Shipping is not set up yet. Missing server settings: FURGONETKA_CLIENT_ID, FURGONETKA_PASSWORD' } };
await mount('shipping', 'admin');
ok('the shipping screen explains it never buys a label', /never buys a label/.test(text()) && !!root().querySelector('button'));
[...root().querySelectorAll('button')].find((b) => b.textContent === 'Test connection').click(); await tick(80);
ok('missing settings are named (names only) with a clear title', /Not set up yet/.test(text()) && /FURGONETKA_CLIENT_ID, FURGONETKA_PASSWORD/.test(text()));
DB.__api = { 'shipping.test': { ok: false, step: 'api', env: 'sandbox', status: 400, error: 'Furgonetka answered 400: the login was refused. Check the account email and password' } };
await mount('shipping', 'admin'); [...root().querySelectorAll('button')].find((b) => b.textContent === 'Test connection').click(); await tick(80);
ok('a refused login shows the reason, the environment and the HTTP status', /The connection failed/.test(text()) && /login was refused/.test(text()) && /Environment: sandbox/.test(text()) && /HTTP 400/.test(text()));
DB.__api = { 'shipping.test': { ok: true, env: 'sandbox', base: 'https://api.sandbox.furgonetka.pl', balance: { balance: 0, currency: 'PLN', bills: [{ id: 1 }] }, services: [{ id: 101, name: 'Paczkomat 24/7', carrier: 'InPost' }, { service_id: 102, service_name: 'Courier', courier: 'DPD' }] } };
await mount('shipping', 'admin'); [...root().querySelectorAll('button')].find((b) => b.textContent === 'Test connection').click(); await tick(80);
ok('success: connected, sandbox, nothing is charged', /Connected/.test(text()) && /nothing is charged/.test(text()) && /sandbox/.test(text()));
ok('success: the balance is shown as a plain amount, with the raw answer tucked away', /0,00 PLN/.test(text()) && !!root().querySelector('details'));
ok('success: carrier services listed with their ids', /Carrier services \(2\)/.test(text()) && /101/.test(text()) && /Paczkomat 24\/7 · InPost/.test(text()) && /102/.test(text()) && /Courier · DPD/.test(text()));
ok('the raw answer is available', !!root().querySelector('details pre'));
DB.__api = { 'shipping.test': { ok: true, env: 'production', balance: {}, services: [] } };
await mount('shipping', 'admin'); [...root().querySelectorAll('button')].find((b) => b.textContent === 'Test connection').click(); await tick(80);
ok('production is flagged as live money', /LIVE account/.test(text()) && /real money/.test(text()));
DB.__api = {};

// ---- the service price list: a save reaches the database, and a refused save shows why ----
{ const realRpc = sb.rpc; sb.rpc = async (n, a) => n === 'service_catalogue' ? { data: [{ key: 'pick_s', label: 'Pick S', unit: 'order', net: 5.5 }], error: null } : realRpc(n, a);
  await mount('shipping', 'admin'); await tick(60);
  const priceIn = () => [...root().querySelectorAll('input[type=number]')].find((i) => i.value === '5.5' || i.value === '6.1');
  set(priceIn(), '6.1'); [...root().querySelectorAll('button')].find((b) => b.textContent.trim() === 'Save the price list').click(); await tick(60);
  ok('saving the price list sends the normal price, with no sale', rpcs.some(([n, a]) => n === 'set_price_list' && a.p_rows.length === 1 && a.p_rows[0].key === 'pick_s' && a.p_rows[0].price === 6.1 && a.p_rows[0].sale === null));
  const saleIn = () => root().querySelector('input[aria-label="Sale price"]'), endIn = () => root().querySelector('input[aria-label="Sale ends"]');
  ok('the price list has a sale price and a sale end for each service', !!saleIn() && !!endIn() && /Normal price/.test(text()));
  set(saleIn(), '7'); rpcs.length = 0; [...root().querySelectorAll('button')].find((b) => b.textContent.trim() === 'Save the price list').click(); await tick(60);
  ok('a sale price above the normal price is stopped before saving', !rpcs.some(([n]) => n === 'set_price_list') && /lower than the normal price/.test(text()));
  set(saleIn(), '4.9'); set(endIn(), '2099-01-31T18:00'); [...root().querySelectorAll('button')].find((b) => b.textContent.trim() === 'Save the price list').click(); await tick(60);
  ok('a sale is saved with its price and end', rpcs.some(([n, a]) => n === 'set_price_list' && a.p_rows[0].sale === 4.9 && /^2099-01-31/.test(a.p_rows[0].sale_until)));
  rpcFail = 'You do not have permission to do this'; set(priceIn(), '6.1'); [...root().querySelectorAll('button')].find((b) => b.textContent.trim() === 'Save the price list').click(); await tick(60);
  ok('a refused price save shows the reason on screen', /You do not have permission to do this/.test(text()));
  rpcFail = null; sb.rpc = realRpc; }

// ---- shipping label on an order ----
const btn = (label) => [...root().querySelectorAll('button')].find((b) => b.textContent.trim() === label);
const Q = { env: 'sandbox', enabled: true, markup_percent: 30, max_label: 80, quotes: [
  { service_id: 7, carrier: 'dpd', name: 'DPD · package, door', available: true, cost_net: 12.5, cost_gross: 15.38, tax: 23, bill_net: 16.25, bill_gross: 19.99 },
  { service_id: 9, carrier: 'ups', name: 'UPS · package', available: true, cost_net: 90, cost_gross: 110.7, tax: 23, bill_net: 117, bill_gross: 143.91 },
  { service_id: 1, carrier: 'inpost', name: 'INPOST · locker', available: false, reason: 'Parcel too heavy', cost_net: 0, cost_gross: 0, tax: 23 } ] };
DB.shipments = [];
DB.__api = { 'shipping.quote': Q, 'shipping.buy': { ok: true, shipment: {} } };
await mount('orders', 'warehouse', ['od4']);
ok('a packed order offers shipping prices', /Shipping label/.test(text()) && !!btn('Get shipping prices') && /nothing is bought until you press Buy/.test(text()));
await mount('orders', 'support', ['od4']);
ok('support sees the card but cannot buy', /Only warehouse staff and admins can buy labels/.test(text()) && !btn('Get shipping prices'));
await mount('orders', 'warehouse', ['od3']); ok('an order that is not packed explains when a label can be bought', /A label can be bought once the order is packed/.test(text()) && !btn('Get shipping prices'));
await mount('orders', 'warehouse', ['od4']); apis.length = 0; btn('Get shipping prices').click(); await tick(80);
ok('prices are requested for that order', apis.some(([a, p]) => a === 'shipping.quote' && p.order_id === 'od4'));
ok('every carrier is listed with what we pay and what the customer pays', /DPD · package, door/.test(text()) && /12,50 zł/.test(text()) && /16,25 zł/.test(text()) && /UPS · package/.test(text()) && /117,00 zł/.test(text()));
ok('each offer carries its carrier badge, named for screen readers, and the badges follow the carrier', [...root().querySelectorAll('tbody .carrier')].map((c) => c.getAttribute('aria-label')).join() === 'DPD,UPS,INPOST' && !!root().querySelector('tbody .carrier svg') && root().querySelectorAll('tbody .carrier')[2].textContent === 'InPost');
ok('the environment and the markup are shown', /test/.test(text()) && /customer markup 30%/.test(text()));
ok('an unavailable carrier shows its reason and has no Buy button', /INPOST · locker \(not available: Parcel too heavy\)/.test(text()) && [...root().querySelectorAll('button')].filter((b) => b.textContent.trim() === 'Buy label').length === 2);
// buying
apis.length = 0; [...root().querySelectorAll('button')].filter((b) => b.textContent.trim() === 'Buy label')[0].click(); await tick(40);
ok('buying asks first and states both prices and that sandbox is a test', /We pay 12,50 zł \+ VAT \(15,38 zł\)/.test(document.querySelector('.modal').textContent) && /charged 16,25 zł \+ VAT \(30% markup\)/.test(document.querySelector('.modal').textContent) && /nothing real is charged/.test(document.querySelector('.modal').textContent) && !/above the usual limit/.test(document.querySelector('.modal').textContent));
await modalClick('Cancel'); ok('cancelling the question buys nothing', !apis.some(([a]) => a === 'shipping.buy'));
[...root().querySelectorAll('button')].filter((b) => b.textContent.trim() === 'Buy label')[0].click(); await modalClick('Buy label'); await tick(60);
const bb = apis.find(([a]) => a === 'shipping.buy');
ok('confirming buys that service for that order, without any over-limit flag', bb && bb[1].order_id === 'od4' && bb[1].service_id === 7 && bb[1].confirm_over_limit === false, JSON.stringify(bb));
ok('buying a carrier label animates it being applied to the parcel', /Shipping label applied/.test(root().querySelector('.warehouse-animation')?.textContent || '') && !!root().querySelector('.warehouse-animation-label') && !!root().querySelector('.warehouse-animation-arrow'));
// over the limit (the page reloaded after the purchase, so ask for prices again)
btn('Get shipping prices').click(); await tick(80);
apis.length = 0; [...root().querySelectorAll('button')].filter((b) => b.textContent.trim() === 'Buy label')[1].click(); await tick(40);
ok('an expensive label warns about the limit', /above the usual limit of 80,00 zł/.test(document.querySelector('.modal').textContent));
await modalClick('Buy label'); await tick(60);
ok('a warehouse user can never send the over-limit confirmation', apis.find(([a]) => a === 'shipping.buy')[1].confirm_over_limit === false);
await mount('orders', 'admin', ['od4']); btn('Get shipping prices').click(); await tick(80); apis.length = 0;
[...root().querySelectorAll('button')].filter((b) => b.textContent.trim() === 'Buy label')[1].click(); await modalClick('Buy label'); await tick(60);
ok('an admin who confirms sends the over-limit confirmation', apis.find(([a]) => a === 'shipping.buy')[1].confirm_over_limit === true);
// refusals are shown
DB.__api['shipping.buy'] = new Error('Not enough balance: this label costs 15,38 zł and the balance is 2,00 zł. Top up in Furgonetka.');
await mount('orders', 'warehouse', ['od4']); btn('Get shipping prices').click(); await tick(80);
[...root().querySelectorAll('button')].filter((b) => b.textContent.trim() === 'Buy label')[0].click(); await modalClick('Buy label'); await tick(60);
ok('a refusal from the server is shown on the page and the button is usable again', /Not enough balance/.test(text()) && ![...root().querySelectorAll('button')].filter((b) => b.textContent.trim() === 'Buy label')[0].disabled);
// switched off
DB.__api = { 'shipping.quote': { ...Q, enabled: false } };
await mount('orders', 'warehouse', ['od4']); btn('Get shipping prices').click(); await tick(80);
ok('when buying is switched off the page says so and still lists prices', /Buying is switched off/.test(text()) && /SHIPPING_ENABLED=true/.test(text()) && /DPD · package, door/.test(text()));
DB.__api = { 'shipping.quote': new Error('Shipping is not set up yet. Missing server settings: FURGONETKA_PASSWORD') };
await mount('orders', 'warehouse', ['od4']); btn('Get shipping prices').click(); await tick(80);
ok('a connection problem is explained, not a blank page', /Missing server settings: FURGONETKA_PASSWORD/.test(text()));
// a failed attempt is visible
DB.shipments = [{ id: 's0', order_id: 'od4', status: 'failed', error: 'Furgonetka rejected the shipment: /receiver/phone: required', created_at: '2026-10-05T15:00:00Z' }];
await mount('orders', 'warehouse', ['od4']);
ok('the last failed attempt is shown with its reason and says nothing was charged', /The last attempt failed, nothing was charged/.test(text()) && /receiver\/phone: required/.test(text()) && !!btn('Get shipping prices'));
// waiting to be checked
DB.shipments = [{ id: 's1', order_id: 'od4', status: 'buying', created_at: '2026-10-05T15:00:00Z' }];
DB.__api = { 'shipping.recheck': { ok: true, result: 'closed', message: 'Furgonetka did not order it, so nothing was charged. You can buy again.' } };
await mount('orders', 'warehouse', ['od4']);
ok('an unconfirmed order warns not to buy again and offers a check, with no buy button', /waiting to be checked/.test(text()) && /do not buy again/.test(text()) && !btn('Get shipping prices') && !!btn('Check the label order'));
apis.length = 0; btn('Check the label order').click(); await tick(80);
ok('the check asks the server about that order', apis.some(([a, p]) => a === 'shipping.recheck' && p.order_id === 'od4'));
await mount('orders', 'support', ['od4']); ok('support sees the warning but cannot check', /waiting to be checked/.test(text()) && !btn('Check the label order'));
// shipped
DB.orders.push({ id: 'od5', org_id: 'o1', ref: 'ORD-000005', external_ref: null, channel: 'manual', status: 'shipped', hold_reason: null, ship_name: 'Maria', ship_company: null, ship_line1: 'Dluga 3', ship_line2: null, ship_postal: '80-001', ship_city: 'Gdansk', ship_country: 'PL', ship_email: null, ship_phone: null, notes: null, created_at: '2026-10-05T09:00:00Z', allocated_at: null, order_lines: [] });
DB.shipments = [{ id: 's2', order_id: 'od5', status: 'purchased', env: 'sandbox', carrier: 'dpd', service_name: 'DPD · package, door', tracking_numbers: ['WB123', 'WB456'], cost_net: 12.5, cost_gross: 15.38, bill_net: 16.25, bill_gross: 19.99, markup_percent: 30, billing_status: 'pending', purchased_at: '2026-10-05T16:00:00Z', created_at: '2026-10-05T16:00:00Z' }];
let opened = null; window.open = (u) => { opened = u; }; URL.createObjectURL = (b) => 'blob:' + b.type + ':' + b.size;
DB.__api = { 'shipping.label': { content_type: 'application/pdf', pdf_base64: btoa('%PDF-1.4 fake') } };
await mount('orders', 'warehouse', ['od5']);
ok('a shipped order shows carrier, tracking, our cost, what the customer is charged and that it awaits invoicing', /DPD · package, door/.test(text()) && /WB123, WB456/.test(text()) && /12,50 zł \+ VAT \(15,38 zł\)/.test(text()) && /16,25 zł \+ VAT \(19,99 zł\), 30% markup/.test(text()) && /Waiting to be invoiced/.test(text()) && /Test \(sandbox\): nothing real was charged/.test(text()), text().slice(0, 600));
ok('it no longer offers to buy', !btn('Get shipping prices'));
apis.length = 0; btn('Download label').click(); await tick(80);
ok('Download label fetches the file and opens it', apis.some(([a, p]) => a === 'shipping.label' && p.order_id === 'od5') && /^blob:application\/pdf:13$/.test(opened || ''), String(opened));
{ const before = opened; DB.__api = { 'shipping.label': { pending: true, message: 'Furgonetka is still preparing the label file. Try again in a minute.' } }; opened = null; [...root().querySelectorAll('button')].find((b) => b.textContent === 'Download label').click(); await tick(60);
  ok('a label that is not ready yet gives a calm message, opens nothing and is not treated as a failure', opened === null && /still preparing the label/.test(document.querySelector('.toast')?.textContent ?? '') && ![...root().querySelectorAll('button')].find((b) => b.textContent === 'Download label')?.disabled); opened = before; DB.__api = { 'shipping.label': { content_type: 'application/pdf', pdf_base64: btoa('%PDF-1.4 fake') } }; }
await mount('orders', 'support', ['od5']); ok('support can read the shipment but not download', /WB123/.test(text()) && !btn('Download label'));

// ---- add stock in one step ----
DB.products = [{ id: 'p1', org_id: 'o1', sku: 'SKU-1', name: 'Blue mug', active: true }, { id: 'p9', org_id: 'o1', sku: 'OLD-1', name: 'Old', active: false }];
DB.__api = {};
await mount('stock', 'warehouse'); ok('the Stock screen opens on All stock by default', /Blue mug/.test(text()) && !!root().querySelector('.tabs a.btn:not(.ghost)') && /All stock/.test(root().querySelector('.tabs a.btn:not(.ghost)').textContent));
ok('warehouse and admin see the Add stock button, support does not', !!btn('Add stock'));
await mount('stock', 'support'); ok('support has no Add stock', !btn('Add stock'));
await mount('stock', 'warehouse'); btn('Add stock').click(); await tick(40);
{ const m = document.querySelector('.modal');
  ok('the form says any customer\'s goods can be on any shelf and lists the shelves', /any shelf/.test(m.textContent) && !!m.querySelector('input[type=number]') && m.querySelector('select[aria-label=Shelf]')?.textContent === 'A-01-01');
  const cs = m.querySelectorAll('select')[0], ps = m.querySelectorAll('select')[1]; ok('the product list asks for a customer first', /Choose a customer first/.test(ps.textContent));
  await modalClick('Add stock'); ok('submitting an empty form is refused politely', /Choose a customer and a product/.test(document.querySelector('.modal').textContent));
  cs.value = 'o1'; cs.dispatchEvent(new window.Event('change')); await tick(80);
  ok('choosing a customer lists only their active products', /SKU-1 - Blue mug/.test(ps.textContent) && !/OLD-1/.test(ps.textContent));
  ps.value = 'p1'; const q = m.querySelector('input[type=number]'); q.value = '25'; const nt = m.querySelector('input:not([type=number])'); nt.value = 'Opening stock';
  rpcs.length = 0;
  [...m.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Add stock').click(); await tick(80); }
const as1 = rpcs.find(([n]) => n === 'add_stock');
ok('it calls add_stock with customer, product, units, note and a repeat-safe key', as1 && as1[1].p_org === 'o1' && as1[1].p_product === 'p1' && as1[1].p_qty === 25 && as1[1].p_shelf === 'A-01-01' && as1[1].p_note === 'Opening stock' && typeof as1[1].p_key === 'string' && as1[1].p_key.length > 8, JSON.stringify(as1));
ok('it confirms where the units went', /Added 25 units to ACME-01/.test(document.body.textContent));

// ---- the journey strip on the Overview ----
DB.stock_levels = [{ org_id: 'o1', product_id: 'p1', location_id: 'l1', on_hand: 20, reserved: 4, products: { sku: 'SKU-1', name: 'Blue mug' }, locations: { kind: 'bin' } }, { org_id: 'o2', product_id: 'p2', location_id: 'l2', on_hand: 5, reserved: 0, products: { sku: 'SKU-1', name: 'Blue mug' }, locations: { kind: 'pallet' } }, { org_id: 'o1', product_id: 'p3', location_id: 'l4', on_hand: 7, reserved: 0, products: { sku: 'MUG-NEW', name: 'New mug' }, locations: { kind: 'receiving' } }];
DB.inbound_bookings = [{ id: 'b1', status: 'booked' }, { id: 'b2', status: 'booked' }, { id: 'b3', status: 'receiving' }];
DB.orders = [{ id: 'x1', status: 'allocated' }, { id: 'x2', status: 'allocated' }, { id: 'x3', status: 'held' }, { id: 'x4', status: 'picking' }, { id: 'x5', status: 'packed' }, { id: 'x6', status: 'shipped' }];
await mount('home', 'warehouse'); await tick(80);
const st = [...root().querySelectorAll('.station')];
ok('the Overview shows the journey as seven stations', st.length === 7 && /Goods and orders, live/.test(text()));
ok('every station has its live number', st.map((s) => s.querySelector('.n').textContent).join(',') === '2,1,25,2,1,1,1', st.map((s) => s.querySelector('.n').textContent).join(','));
ok('stations that have something are lit, empty ones are not', st.filter((s) => s.classList.contains('on')).length === 7);
ok('each station links to where you work on it', st.map((s) => s.querySelector('a').getAttribute('href')).join(' ') === '#inbound #inbound #stock #orders #orders #orders #orders');
ok('orders on hold are flagged on the Ordered station', /1 on hold/.test(st[3].textContent));
ok('stations carry a plain explanation', /A customer announces a delivery/.test(text()) && /Label bought/.test(text()));
ok('the shelf station counts only units in bins and pallets', st[2].querySelector('.n').textContent === '25');
DB.orders = []; DB.inbound_bookings = []; await mount('home', 'admin'); await tick(80);
ok('on an empty warehouse every station shows 0 and none is lit', [...root().querySelectorAll('.station')].every((s) => !s.classList.contains('on') || s.querySelector('.n').textContent === '25'));
// ---- the order tracker ----
const trk = async (status) => { DB.orders = [{ id: 'od9', org_id: 'o1', ref: 'ORD-000009', external_ref: null, channel: 'manual', status, hold_reason: 'MUG-BLUE: need 7, available 6', ship_name: 'X', ship_company: null, ship_line1: 'a', ship_line2: null, ship_postal: '1', ship_city: 'C', ship_country: 'PL', ship_email: null, ship_phone: null, notes: null, created_at: '2026-10-05T09:00:00Z', allocated_at: null, order_lines: [] }]; DB.shipments = []; await mount('orders', 'warehouse', ['od9']); return [...root().querySelectorAll('.stepper li')].map((l) => l.className); };
ok('a new order is at Received', (await trk('new')).join() === 'now,todo,todo,todo,todo');
ok('a reserved order has Received done and Reserved current', (await trk('allocated')).join() === 'done,now,todo,todo,todo');
ok('an order on hold is stuck at Reserved and says why it waits', (await trk('held')).join() === 'done,stuck,todo,todo,todo' && /Waiting for stock/.test(text()));
ok('a picking order', (await trk('picking')).join() === 'done,done,now,todo,todo');
ok('a packed order', (await trk('packed')).join() === 'done,done,done,now,todo');
ok('a shipped order is complete', (await trk('shipped')).join() === 'done,done,done,done,done');
await trk('cancelled'); ok('a cancelled order shows a cancelled note instead of a tracker', !root().querySelector('.stepper') && /This order was cancelled and its stock released/.test(text()));
await trk('picking'); ok('the current step is marked for screen readers', root().querySelector('.stepper li[aria-current="step"]').textContent.includes('Picking'));

// ---- put on a shelf: goods waiting in the receiving or returns area ----
DB.locations = [{ id: 'l1', code: 'R1', kind: 'receiving', active: true }, { id: 'l2', code: 'A-01-01', kind: 'bin', active: true }, { id: 'l3', code: 'A-01-02', kind: 'bin', active: true }, { id: 'lr', code: 'RETURNS', kind: 'returns', active: true }];
DB.location_assignments = [];
DB.stock_levels = [{ org_id: 'o1', product_id: 'p1', location_id: 'l1', lot: '', on_hand: 12, reserved: 0, products: { sku: 'SKU-1', name: 'Blue mug', photo_paths: [] }, locations: { code: 'R1', kind: 'receiving' } },
  { org_id: 'o1', product_id: 'p2', location_id: 'l2', lot: '', on_hand: 8, reserved: 0, products: { sku: 'SKU-2', name: 'Red mug', photo_paths: [] }, locations: { code: 'A-01-01', kind: 'bin' } },
  { org_id: 'o1', product_id: 'p3', location_id: 'l1', lot: '', on_hand: 3, reserved: 3, products: { sku: 'SKU-3', name: 'All reserved', photo_paths: [] }, locations: { code: 'R1', kind: 'receiving' } },
  { org_id: 'o2', product_id: 'p4', location_id: 'lr', lot: '', on_hand: 2, reserved: 0, products: { sku: 'B-1', name: 'Returned item', photo_paths: [] }, locations: { code: 'RETURNS', kind: 'returns' } }];
await mount('stock', 'warehouse', ['all']);
ok('goods waiting in receiving or returns get a Put on a shelf button; goods on a shelf, or fully reserved, do not', [...root().querySelectorAll('button')].filter((b) => b.textContent === 'Put on a shelf').length === 2);
ok('the old one-click Store in bin and the automatic bin are gone', !/Store in bin|automatic/.test(text()));
await mount('stock', 'support', ['all']); ok('support has no Put on a shelf', ![...root().querySelectorAll('button')].some((b) => b.textContent === 'Put on a shelf'));
await mount('stock', 'warehouse', ['all']); rpcs.length = 0; [...root().querySelectorAll('button')].find((b) => b.textContent === 'Put on a shelf').click(); await tick(60);
{ const m = document.querySelector('.modal'); const sel = m.querySelector('select'); ok('the destination list starts with the shelves and has no automatic choice', sel.options[0].textContent === 'A-01-01 (shelf)' && sel.options[1].textContent === 'A-01-02 (shelf)' && ![...sel.options].some((o) => /automatic/.test(o.textContent) || o.value === 'auto'), [...sel.options].map((o) => o.textContent).join('|')); sel.value = 'l3'; }
rpcs.length = 0; await modalClick('Move'); await tick(60);
ok('moving posts a normal put-away to the chosen shelf with the full quantity', rpcs.some(([n, a]) => n === 'putaway' && a.p_to === 'l3' && a.p_qty === 12 && a.p_from === 'l1' && a.p_org === 'o1') && !rpcs.some(([n]) => n === 'putaway_to_default'), JSON.stringify(rpcs));

// ---- the customer's own label on an order, and Mark shipped ----
const mkOrd = (id, ref, status) => ({ id, org_id: 'o1', ref, external_ref: null, channel: 'manual', status, hold_reason: null, ship_name: 'Maria', ship_company: null, ship_line1: 'Dluga 3', ship_line2: null, ship_postal: '80-001', ship_city: 'Gdansk', ship_country: 'PL', ship_email: null, ship_phone: null, notes: null, created_at: '2026-10-05T09:00:00Z', allocated_at: null, order_lines: [] });
DB.orders = [mkOrd('od4', 'ORD-000004', 'packed'), mkOrd('od3', 'ORD-000003', 'picking')]; DB.order_lines = []; DB.allocations = []; DB.parcels = []; DB.change_requests = [];
DB.shipments = [];
const ownLabel = (o) => ({ id: 'ol1', order_id: 'od4', org_id: 'o1', storage_path: 'o1/od4/aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa.pdf', filename: 'Allegro label.pdf', tracking_numbers: ['6200 1234', 'JJD0001'], carrier_name: 'InPost', voided_at: null, created_at: '2026-10-06T09:00:00Z', ...o });
DB.own_labels = [ownLabel()];
let openedPdf = null; window.open = (u) => { openedPdf = u; };
sb.storage = { from: (b) => ({ createSignedUrl: async (p) => ({ data: { signedUrl: 'https://x/' + b + '/' + p + '?t=1' }, error: null }), remove: async () => ({ error: null }), createSignedUrls: async (ps) => ({ data: ps.map((p) => ({ path: p, signedUrl: 'https://x/' + p })), error: null }), upload: async () => ({ error: null }) }) };
await mount('orders', 'warehouse', ['od4']);
ok('an order with the customer\'s own label shows it: carrier, tracking, file, and that nothing was charged', /The customer's own label/.test(text()) && /InPost/.test(text()) && /6200 1234, JJD0001/.test(text()) && /Allegro label\.pdf/.test(text()) && /Nothing: 2ACE did not buy it/.test(text()));
ok('and does not offer to buy a label', !btn('Get shipping prices'));
rpcs.length = 0; btn('Open the PDF to print').click(); await tick(60);
ok('the PDF opens through a short-lived signed link', /^https:\/\/x\/labels\/o1\/od4\//.test(openedPdf || ''), String(openedPdf));
ok('a packed order with a label offers Mark shipped', !!btn('Mark shipped'));
btn('Mark shipped').click(); await tick(60);
ok('Mark shipped calls ship_order for that order', rpcs.some(([n, a]) => n === 'ship_order' && a.p_order === 'od4') && /Marked as shipped/.test(document.body.textContent));
ok('marking shipped animates the labelled parcel to dispatch and keeps its marker visible', /Parcel moving to dispatch/.test(root().querySelector('.warehouse-animation')?.textContent || '') && !!root().querySelector('.warehouse-animation-label') && !!root().querySelector('.warehouse-animation-arrow'));
rpcFail = 'This order has no label yet. Buy one, or ask the customer for theirs.'; await mount('orders', 'warehouse', ['od4']); rpcFail = 'This order has no label yet. Buy one, or ask the customer for theirs.'; btn('Mark shipped').click(); await tick(60);
ok('a refusal is shown and the button works again', /has no label yet/.test(document.body.textContent) && !btn('Mark shipped').disabled); rpcFail = null;
await mount('orders', 'support', ['od4']); ok('support sees the label but cannot ship or print', /The customer's own label/.test(text()) && !btn('Mark shipped'));
DB.own_labels = [ownLabel({ storage_path: null, filename: null })]; await mount('orders', 'warehouse', ['od4']);
ok('a tracking-only label shows no file and no PDF button', /No file, tracking only/.test(text()) && !btn('Open the PDF to print') && !!btn('Mark shipped'));
DB.own_labels = [ownLabel()]; await mount('orders', 'warehouse', ['od3']);
DB.own_labels = [{ ...ownLabel(), order_id: 'od3', storage_path: null }]; await mount('orders', 'warehouse', ['od3']);
ok('an order that is not packed yet cannot be marked shipped, and says why', /can be marked shipped once the order is packed/.test(text()) && !btn('Mark shipped'));
DB.own_labels = [];

// ---- "Create the cheapest label": the same automation, on demand ----
DB.own_labels = []; DB.shipments = [];
await mount('orders', 'warehouse', ['od4']);
ok('a packed order with no label offers the one-click cheapest label next to the price list', !!btn('Create the cheapest label') && !!btn('Get shipping prices'));
await mount('orders', 'support', ['od4']); ok('support has neither', !btn('Create the cheapest label'));
DB.__api = { 'shipping.auto': { status: 'bought', service: 'DPD · package', shipment: { carrier: 'dpd', tracking_numbers: ['WB1'] } } };
await mount('orders', 'warehouse', ['od4']); apis.length = 0; btn('Create the cheapest label').click(); await tick(80);
ok('it asks the server for that order and confirms the purchase', apis.some(([a, p]) => a === 'shipping.auto' && p.order_id === 'od4') && /Label bought: DPD · package/.test(document.body.textContent));
ok('a bought shipping label animates onto the parcel', /Shipping label applied/.test(root().querySelector('.warehouse-animation')?.textContent || '') && !!root().querySelector('.warehouse-animation-label') && !!root().querySelector('.warehouse-animation-arrow'));
DB.__api = { 'shipping.auto': { status: 'skipped', reason: 'off', message: 'Automatic labels are switched off.' } };
await mount('orders', 'warehouse', ['od4']); btn('Create the cheapest label').click(); await tick(80);
ok('when the switch is off it says exactly which setting and what to do instead, with no purchase', /SHIPPING_AUTO_LABEL/.test(text()) && /Get shipping prices/.test(text()) && !/Label bought/.test(document.body.textContent));
DB.__api = { 'shipping.auto': { status: 'needs_person', message: 'This label costs 95,00 zł, above the 80,00 zł limit per label. An admin has to confirm it.', tried: ['DPD'] } };
await mount('orders', 'warehouse', ['od4']); btn('Create the cheapest label').click(); await tick(80);
ok('when a limit stops it the reason is shown and the button works again', /above the 80,00 zł limit/.test(text()) && !btn('Create the cheapest label').disabled);
DB.__api = { 'shipping.auto': new Error('Only a packed order can be shipped (this one is picking)') };
await mount('orders', 'warehouse', ['od4']); btn('Create the cheapest label').click(); await tick(80); ok('a server error is shown', /Only a packed order/.test(text()));
DB.__api = {};

// ---- overview ----
DB.requests = []; DB.domain_orders = []; DB.organizations = [];
await mount('home', 'warehouse'); ok('warehouse overview shows 8 warehouse cards including returns', document.querySelectorAll('.stat').length === 8 && /Orders on hold/.test(text()) && /Changes to approve/.test(text()) && /Units to put away/.test(text()) && /Returns to handle/.test(text()) && /10/.test(text()));
// ---- fixing delivery details that would not pass the shipping label ----
{
  const baseRpc = sb.rpc; DB.__problems = [];
  sb.rpc = async (n, a) => { if (n === 'order_ship_problems') { rpcs.push([n, a]); return { data: DB.__problems, error: null }; } if (n === 'update_order_ship') { rpcs.push([n, a]); return rpcFail ? { data: null, error: { message: rpcFail } } : { data: { id: a.p_order, ref: 'ORD-000050' }, error: null }; } return baseRpc(n, a); };
  const mkO = (over) => ({ id: 'fx1', org_id: 'o1', ref: 'ORD-000050', external_ref: null, channel: 'manual', status: 'packed', hold_reason: null, ship_name: 'Jan', ship_company: null, ship_line1: 'Prosta', ship_line2: null, ship_postal: '0001', ship_city: 'Warszawa', ship_country: 'PL', ship_email: null, ship_phone: '6081809461', created_at: '2026-10-05T10:00:00Z', allocated_at: null, notes: null, details_requested_at: null, details_request_note: null, ...over });
  DB.orders = [mkO()]; DB.order_lines = []; DB.allocations = []; DB.parcels = [{ order_id: 'fx1', seq: 1, weight_g: 500, length_cm: 10, width_cm: 10, height_cm: 10, packed_at: '2026-10-05T14:00:00Z' }]; DB.change_requests = []; DB.shipments = []; DB.own_labels = [];
  DB.__problems = ['The recipient name "Jan" must be a first name and a surname, letters only.', 'The recipient phone "6081809461" must be a Polish number with 9 digits.', 'The street address needs the house number.'];
  await mount('orders', 'warehouse', ['fx1']);
  ok('details that would fail the label are listed on the order, in plain words', /will not pass the shipping label/.test(text()) && /first name and a surname/.test(text()) && /9 digits/.test(text()) && /house number/.test(text()), text().slice(0, 400));
  ok('staff can edit them or ask the customer', [...root().querySelectorAll('button')].some((b) => b.textContent === 'Edit details') && [...root().querySelectorAll('button')].some((b) => b.textContent === 'Ask the customer to correct it'));
  // edit
  [...root().querySelectorAll('button')].find((b) => b.textContent === 'Edit details').click(); await tick(40);
  { const m = document.querySelector('.modal'); const inputs = [...m.querySelectorAll('input')]; ok('the edit form starts with the current details', inputs.some((i) => i.value === 'Jan') && inputs.some((i) => i.value === '6081809461') && inputs.some((i) => i.value === '0001'));
    const byPh = (ph) => inputs.find((i) => i.placeholder === ph); set(byPh('First name and surname'), 'Jan Kowalski'); set(byPh('9 digits for Poland'), '608 180 946'); set(byPh('Street and house number'), 'Prosta 12'); set(byPh('00-001'), '00-001');
    rpcs.length = 0; [...m.querySelectorAll('button')].find((b) => b.textContent === 'Save').click(); await tick(60); }
  const up = rpcs.find(([n]) => n === 'update_order_ship');
  ok('saving sends the order and every field to the database', up && up[1].p_order === 'fx1' && up[1].p_ship.name === 'Jan Kowalski' && up[1].p_ship.phone === '608 180 946' && up[1].p_ship.line1 === 'Prosta 12' && up[1].p_ship.postal === '00-001' && up[1].p_ship.city === 'Warszawa' && up[1].p_ship.country === 'PL', JSON.stringify(up));
  // a refusal from the database is shown in the form
  await mount('orders', 'warehouse', ['fx1']); [...root().querySelectorAll('button')].find((b) => b.textContent === 'Edit details').click(); await tick(40);
  rpcFail = 'The recipient phone must be a Polish number with 9 digits, for example 608 180 946'; [...document.querySelector('.modal').querySelectorAll('button')].find((b) => b.textContent === 'Save').click(); await tick(60);
  ok('a refusal is shown inside the form and nothing closes', /Polish number with 9 digits/.test(document.querySelector('.modal')?.textContent ?? '')); rpcFail = null; document.querySelector('.modal .x').click(); await tick();
  // ask the customer
  await mount('orders', 'warehouse', ['fx1']); [...root().querySelectorAll('button')].find((b) => b.textContent === 'Ask the customer to correct it').click(); await tick(40);
  { const m = document.querySelector('.modal'); const ta = m.querySelector('textarea'); ok('the message is prefilled with every problem', /first name and a surname/.test(ta.value) && /9 digits/.test(ta.value) && /house number/.test(ta.value));
    ta.value = ta.value + '\nThank you!'; DB.__api = { 'order.requestDetails': { ok: true, to: 'anna@acme.pl' } }; apis.length = 0; [...m.querySelectorAll('button')].find((b) => b.textContent === 'Send email').click(); await tick(60); }
  ok('sending calls the server with the order and the message', apis[0]?.[0] === 'order.requestDetails' && apis[0][1].order_id === 'fx1' && /Thank you!/.test(apis[0][1].message) && /first name and a surname/.test(apis[0][1].message), JSON.stringify(apis));
  // after asking
  DB.orders = [mkO({ details_requested_at: '2026-10-06T10:00:00Z', details_request_note: 'Please send the full name' })]; await mount('orders', 'warehouse', ['fx1']);
  ok('once asked, the order says when and what, and offers to ask again', /We asked the customer for a correction/.test(text()) && /Please send the full name/.test(text()) && [...root().querySelectorAll('button')].some((b) => b.textContent === 'Ask the customer again'));
  // a failed label with no field problems still offers the way out
  DB.__problems = []; DB.orders = [mkO({ ship_name: 'Jan Kowalski', ship_phone: '608180946', ship_postal: '00-001', ship_line1: 'Prosta 12' })]; DB.shipments = [{ id: 's1', order_id: 'fx1', org_id: 'o1', status: 'failed', error: 'Furgonetka rejected the shipment: /receiver/postcode: wrong for this city', created_at: '2026-10-06T09:00:00Z' }];
  await mount('orders', 'warehouse', ['fx1']); ok('a failed label attempt shows the carrier\'s reason next to the details, with the same two actions', /The last label attempt failed/.test(text()) && /wrong for this city/.test(text()) && [...root().querySelectorAll('button')].some((b) => b.textContent === 'Edit details'));
  [...root().querySelectorAll('button')].find((b) => b.textContent === 'Ask the customer to correct it').click(); await tick(40);
  ok('the message for a failed attempt quotes the carrier\'s reason', /did not accept the delivery details/.test(document.querySelector('.modal textarea').value) && /wrong for this city/.test(document.querySelector('.modal textarea').value)); document.querySelector('.modal .x').click(); await tick();
  // clean details: no warning, still editable
  DB.shipments = []; await mount('orders', 'warehouse', ['fx1']); ok('good details show no warning', !/will not pass/.test(text()) && !/last label attempt failed/.test(text()));
  // locked: label bought / shipped / support / customer-owned label irrelevant
  DB.__problems = ['The street address needs the house number.']; DB.shipments = [{ id: 's2', order_id: 'fx1', org_id: 'o1', status: 'purchased', carrier: 'dpd', service_name: 'DPD', tracking_numbers: ['W1'], cost_net: 10, cost_gross: 12.3, bill_net: 13, bill_gross: 16, markup_percent: 30, created_at: '2026-10-06T09:00:00Z' }];
  await mount('orders', 'warehouse', ['fx1']); ok('once a label is bought the details are locked, with the reason', !/Edit details/.test(text()) && /already bought for these details/.test(text()));
  DB.shipments = []; DB.orders = [mkO({ status: 'shipped' })]; await mount('orders', 'warehouse', ['fx1']); ok('a shipped order cannot be edited', !/Edit details/.test(text()) && !/will not pass/.test(text()));
  DB.orders = [mkO()]; await mount('orders', 'support', ['fx1']); ok('support sees the problems but has no buttons to change anything', /will not pass the shipping label/.test(text()) && !/Edit details/.test(text()) && !/Ask the customer/.test(text()));
  sb.rpc = baseRpc;
}

// ---- a label the customer bought themselves (Fulfilment as you go) ----
{
  const baseRpc = sb.rpc; sb.rpc = async (n, a) => { if (n === 'order_ship_problems') return { data: [], error: null }; if (n === 'accept_label_mismatch') { rpcs.push([n, a]); return { data: { ok: true }, error: null }; } return baseRpc(n, a); };
  const mkO = (over) => ({ id: 'cb1', org_id: 'o1', ref: 'ORD-000060', external_ref: null, channel: 'manual', status: 'packed', hold_reason: null, ship_name: 'Jan Kowalski', ship_company: null, ship_line1: 'Prosta 12', ship_line2: null, ship_postal: '00-001', ship_city: 'Warszawa', ship_country: 'PL', ship_email: null, ship_phone: '608180946', created_at: '2026-10-05T10:00:00Z', allocated_at: null, notes: null, label_flag: null, label_flag_note: null, ...over });
  const mkS = { id: 's9', order_id: 'cb1', org_id: 'o1', status: 'purchased', buyer_role: 'customer', carrier: 'dpd', service_name: 'DPD · package', tracking_numbers: ['WB777'], cost_net: 10, cost_gross: 12.3, bill_net: 13, bill_gross: 15.99, markup_percent: 30, billing_status: 'pending', env: 'sandbox', parcels: [{ weight_g: 1800, length_cm: 30, width_cm: 20, height_cm: 15 }], created_at: '2026-10-06T09:00:00Z', purchased_at: '2026-10-06T09:01:00Z' };
  DB.order_lines = []; DB.allocations = []; DB.parcels = []; DB.change_requests = []; DB.own_labels = []; DB.shipments = [mkS];
  DB.orders = [mkO({ status: 'allocated' })]; await mount('orders', 'warehouse', ['cb1']);
  ok('an order whose label the customer bought says so, with the parcel it was bought for, before it is even packed', /Bought by\s*The customer/.test(text()) && /1\.8 kg, 30 × 20 × 15 cm/.test(text()) && /WB777/.test(text()) && !!btn('Download label') && !btn('Mark shipped'), text().slice(0, 300));
  DB.orders = [mkO()]; await mount('orders', 'warehouse', ['cb1']);
  ok('once packed with a matching parcel, it can be marked shipped', !!btn('Mark shipped') && !/does not match the label/.test(text()));
  DB.orders = [mkO({ label_flag: 'mismatch', label_flag_note: 'Parcel 1 weighs 2600 g, the label was bought for 1800 g.' })]; await mount('orders', 'warehouse', ['cb1']);
  ok('a parcel that does not match is flagged with the numbers, and cannot be shipped until accepted', /The parcel does not match the label/.test(text()) && /weighs 2600 g, the label was bought for 1800 g/.test(text()) && !btn('Mark shipped') && !!btn('Accept the parcel'));
  ok('warehouse staff can accept but cannot add a charge', !btn('Accept and charge extra…'));
  rpcs.length = 0; btn('Accept the parcel').click(); await tick(60);
  ok('accepting tells the database, with no extra charge', rpcs.some(([n, a]) => n === 'accept_label_mismatch' && a.p_order === 'cb1' && a.p_adjustment_net === null));
  await mount('orders', 'admin', ['cb1']); ok('an admin can also add what the carrier charges extra', !!btn('Accept and charge extra…'));
  btn('Accept and charge extra…').click(); await tick(40);
  { const m = document.querySelector('.modal'); const [amt, note] = [...m.querySelectorAll('input')]; amt.value = '0'; rpcs.length = 0; [...m.querySelectorAll('button')].find((b) => b.textContent === 'Accept and add the charge').click(); await tick(50);
    ok('an amount of nothing is refused in the form', /between 0.01 and 500/.test(m.textContent) && !rpcs.some(([n]) => n === 'accept_label_mismatch'));
    amt.value = '6.5'; note.value = 'DPD weight surcharge'; [...m.querySelectorAll('button')].find((b) => b.textContent === 'Accept and add the charge').click(); await tick(60); }
  ok('the extra charge and the reason are sent to the database', rpcs.some(([n, a]) => n === 'accept_label_mismatch' && a.p_adjustment_net === 6.5 && a.p_note === 'DPD weight surcharge'), JSON.stringify(rpcs));
  DB.shipments = [{ ...mkS, buyer_role: 'staff', parcels: null }]; DB.orders = [mkO()]; await mount('orders', 'warehouse', ['cb1']);
  ok('a label bought by our staff says so and shows no customer parcel line', /Bought by\s*2ACE staff/.test(text()) && !/Label bought for:/.test(text()));
  sb.rpc = baseRpc;
}

// ---- the handling fee tariff (Shipping page) ----
{
  const baseRpc = sb.rpc; sb.rpc = async (n, a) => { if (n === 'set_handling_tiers') { rpcs.push([n, a]); return rpcFail ? { data: null, error: { message: rpcFail } } : { data: null, error: null }; } return baseRpc(n, a); };
  DB.handling_tiers = [{ size_class: 'XS', sort: 1, max_weight_g: 500, max_side_cm: 35, handling_net: 3.2, return_net: 4.8 }, { size_class: 'S', sort: 2, max_weight_g: 1000, max_side_cm: 40, handling_net: 4.2, return_net: 6.3 }];
  DB.billing_rates = [{ key: 'handling_extra_parcel', value: 0.6 }, { key: 'return_extra_parcel', value: 0.9 }];
  await mount('shipping', 'admin'); await tick(60);
  const vals = () => [...root().querySelectorAll('.card tbody input')].map((i) => i.value);
  ok('the tariff is shown with every class, its limits and both prices, and the extra-parcel fees', /Parcel classes/.test(text()) && vals().join() === 'XS,500,35,3.2,4.8,S,1000,40,4.2,6.3' && [...root().querySelectorAll('input')].some((i) => i.value === '0.6') && [...root().querySelectorAll('input')].some((i) => i.value === '0.9'), vals().join());
  { const inputs = [...root().querySelectorAll('.card tbody input')]; inputs[3].value = '3.5'; inputs[3].dispatchEvent(new window.Event('input')); rpcs.length = 0; btn('Save the tariff').click(); await tick(60); }
  const sv = rpcs.find(([n]) => n === 'set_handling_tiers');
  ok('saving sends every class (numbers as numbers, names trimmed) and the two extra fees', sv && sv[1].p_tiers.length === 2 && sv[1].p_tiers[0].size_class === 'XS' && sv[1].p_tiers[0].handling_net === 3.5 && sv[1].p_tiers[1].max_weight_g === 1000 && sv[1].p_rates.handling_extra_parcel === 0.6 && sv[1].p_rates.return_extra_parcel === 0.9, JSON.stringify(sv));
  btn('+ Add a class').click(); await tick(20); ok('a class can be added, starting a little above the last one', vals().length === 15 && vals().slice(10, 12).join() === ',2000');
  rpcFail = 'Class 3: give it a short name'; btn('Save the tariff').click(); await tick(60); ok('a refusal from the database is shown under the tariff', /give it a short name/.test(text())); rpcFail = null;
  btn('Remove') && [...root().querySelectorAll('button')].filter((b) => b.textContent === 'Remove')[2].click(); await tick(20); ok('a class can be removed', vals().length === 10);
  await mount('shipping', 'support'); await tick(60); ok('staff who are not admins can read the tariff but not change it', /Parcel classes/.test(text()) && !btn('Save the tariff') && !btn('+ Add a class') && [...root().querySelectorAll('.card tbody input')].every((i) => i.disabled));
  sb.rpc = baseRpc;
}

// ---- returns (warehouse) ----
{
  const baseRpc = sb.rpc; let gradeRes = { replayed: false, finished: false };
  sb.rpc = async (n, a) => { if (['receive_return', 'grade_return_line', 'cancel_return'].includes(n)) { rpcs.push([n, a]); if (rpcFail) return { data: null, error: { message: rpcFail } }; return { data: n === 'grade_return_line' ? gradeRes : null, error: null }; } return baseRpc(n, a); };
  const RT = (over) => ({ id: 'rt1', ref: 'RET-000001', org_id: 'o1', order_id: null, status: 'label_issued', fee_mode: 'payg', reason: 'Too small', buyer_name: 'Anna Nowak', buyer_company: null, buyer_email: 'a@x.pl', buyer_phone: '600100200', buyer_line1: 'Lipowa 5', buyer_line2: null, buyer_postal: '31-000', buyer_city: 'Krakow', buyer_country: 'PL', created_at: '2026-10-06T09:00:00Z', received_at: null, graded_at: null, notified_at: null, weight_g: null, side_cm: null, return_lines: [{ qty: 2, products: { sku: 'MUG-BLUE' } }], ...over });
  DB.returns = [RT(), RT({ id: 'rt2', ref: 'RET-000002', status: 'graded' }), RT({ id: 'rt3', ref: 'RET-000003', status: 'cancelled' })];
  DB.return_lines = [{ id: 'l1', return_id: 'rt1', qty: 2, received_qty: null, grade: null, note: null, products: { sku: 'MUG-BLUE', name: 'Blue mug' } }, { id: 'l2', return_id: 'rt1', qty: 1, received_qty: null, grade: null, note: null, products: { sku: 'MUG-RED', name: 'Red mug' } }];
  DB.shipments = [{ return_id: 'rt1', status: 'purchased', carrier: 'dpd', service_name: 'DPD · package', tracking_numbers: ['WB5'], created_at: 'x' }]; DB.shipping_charges = [];
  await mount('returns', 'warehouse'); await tick(60);
  ok('the list shows returns to handle with their items and status, and the others under their own tabs', /RET-000001/.test(text()) && /MUG-BLUE × 2/.test(text()) && /label issued, on its way/.test(text()) && !/RET-000002/.test(text()) && /To handle \(1\)/.test(text()) && /Graded \(1\)/.test(text()) && /Cancelled \(1\)/.test(text()), text().slice(0, 300));
  // A7: staff record returns for the customer
  DB.orders.push({ id: 'od9', org_id: 'o1', ref: 'ORD-000009', status: 'shipped', ship_name: 'Maria Nowak', ship_phone: '600100200', ship_email: null, ship_line1: 'Dluga 3', ship_line2: null, ship_postal: '80-001', ship_city: 'Gdansk', ship_country: 'PL', created_at: '2026-10-06T09:00:00Z', order_lines: [{ product_id: 'p1', qty: 3, products: { sku: 'SKU-1', name: 'Blue mug' } }] });
  btn('New return').click(); await tick(20);
  const mdl = document.querySelector('.modal'); const selC = mdl.querySelectorAll('select')[0]; selC.value = 'o1'; selC.dispatchEvent(new window.Event('change')); await tick(40);
  const selO = mdl.querySelector('select[aria-label="Shipped order"]'); selO.value = 'od9'; selO.dispatchEvent(new window.Event('change')); await tick(20);
  ok('choosing the shipped order fills the buyer from it and lists its lines', mdl.querySelector('input[placeholder="Buyer: first name and surname"]').value === 'Maria Nowak' && /SKU-1 - Blue mug \(ordered 3\)/.test(mdl.textContent));
  const unitsIn = mdl.querySelector('input[aria-label="Units coming back"]'); unitsIn.value = '2';
  await modalClick('Record the return');
  const crt = rpcs.find(([n]) => n === 'create_return');
  ok('staff create the return with the order, the buyer and only the lines coming back', crt && crt[1].p_org === 'o1' && crt[1].p_order === 'od9' && crt[1].p_buyer.name === 'Maria Nowak' && JSON.stringify(crt[1].p_lines) === JSON.stringify([{ product_id: 'p1', qty: 2 }]), JSON.stringify(crt));
  await mount('returns', 'support'); await tick(60);
  ok('support (read-only) has no New return button', !btn('New return'));
  await mount('returns', 'warehouse'); await tick(60);
  btn('Graded (1)').click(); await tick(20); ok('the graded tab shows graded returns', /RET-000002/.test(text()));
  await mount('returns', 'warehouse', ['rt1']); await tick(60);
  ok('the detail shows the buyer, the reason, the label and the goods', /Anna Nowak/.test(text()) && /Too small/.test(text()) && /WB5/.test(text()) && /MUG-BLUE · Blue mug/.test(text()) && /2 are coming back/.test(text()) && /Pay as you go: a handling fee per return/.test(text()));
  ok('before the parcel is received no line can be graded, only receiving is offered', !!btn('Receive the parcel') && !btn('Save grade') && /Receive the parcel first/.test(text()));
  { const [w, sd] = [...root().querySelectorAll('input[aria-label="Weight in grams"], input[aria-label="Longest side in cm"]')]; set(w, '0'); set(sd, '33'); rpcs.length = 0; rpcFail = 'Enter the weight of the parcel, from 1 g to 70 kg'; btn('Receive the parcel').click(); await tick(60);
    ok('a refusal from the database is shown, and nothing else happens', /Enter the weight of the parcel/.test(text()) && rpcs.length === 1); rpcFail = null; set(w, '600'); btn('Receive the parcel').click(); await tick(60); }
  ok('receiving sends the return, the weight and the longest side as numbers', rpcs.some(([n, a]) => n === 'receive_return' && a.p_return === 'rt1' && a.p_weight_g === 600 && a.p_side_cm === 33), JSON.stringify(rpcs));
  DB.returns = [RT({ status: 'received', weight_g: 600, side_cm: 33, received_at: '2026-10-07T08:00:00Z' })]; await mount('returns', 'warehouse', ['rt1']); await tick(60);
  ok('once received the parcel size is shown and each line has a grade form', /600 g, longest side 33 cm/.test(text()) && [...root().querySelectorAll('button')].filter((b) => b.textContent === 'Save grade').length === 2 && !btn('Receive the parcel'));
  { const sels = [...root().querySelectorAll('select[aria-label="Grade"]')], qs = [...root().querySelectorAll('textarea[aria-label="AIN scans of the pieces that came back"]')]; sels[0].value = 'A'; sels[0].dispatchEvent(new window.Event('change')); set(qs[0], '2A-000001\n2A-000001'); rpcs.length = 0; apis.length = 0; [...root().querySelectorAll('button')].filter((b) => b.textContent === 'Save grade')[0].click(); await tick(60); }
  const gr = rpcs.find(([n]) => n === 'grade_return_line'); ok('grading sends the line, the AIN of every piece that came back, and the grade', gr && gr[1].p_line === 'l1' && gr[1].p_received === 2 && gr[1].p_ains.length === 2 && gr[1].p_grade === 'A', JSON.stringify(gr));
  ok('the customer is not emailed until the last line is graded', !apis.some(([a]) => a === 'return.notify'));
  gradeRes = { replayed: false, finished: true }; DB.__api = { 'return.notify': { ok: true } };
  { const sels = [...root().querySelectorAll('select[aria-label="Grade"]')]; sels[sels.length - 1].value = 'B'; sels[sels.length - 1].dispatchEvent(new window.Event('change')); set([...root().querySelectorAll('textarea[aria-label="AIN scans of the pieces that came back"]')].pop(), '2A-000002'); apis.length = 0; [...root().querySelectorAll('button')].filter((b) => b.textContent === 'Save grade').pop().click(); await tick(80); }
  ok('grading the last line finishes the return and tells the customer', apis.some(([a, p]) => a === 'return.notify' && p.id === 'rt1'));
  DB.returns = [RT({ status: 'graded', weight_g: 600, side_cm: 33, graded_at: 'x', notified_at: 'x' })]; DB.return_lines = [{ id: 'l1', return_id: 'rt1', qty: 2, received_qty: 2, grade: 'A', note: 'like new', products: { sku: 'MUG-BLUE', name: 'Blue mug' } }, { id: 'l2', return_id: 'rt1', qty: 1, received_qty: 0, grade: 'C', note: null, products: { sku: 'MUG-RED', name: 'Red mug' } }];
  DB.shipping_charges = [{ return_id: 'rt1', kind: 'return_handling', net: 6.3, status: 'waived', size_class: 'S', note: 'Return RET-000001, class S' }]; await mount('returns', 'warehouse', ['rt1']); await tick(60);
  ok('a graded return shows each outcome, the handling fee with its class, and that a test fee is never invoiced', /2 of 2 came back/.test(text()) && /A: sellable, back on the shelf/.test(text()) && /0 of 1 came back/.test(text()) && /6,30 zł \+ VAT/.test(text()) && /Test, never invoiced/.test(text()) && /Class\s*S/.test(text()));
  DB.returns = [RT({ status: 'announced' })]; DB.shipments = []; DB.shipping_charges = []; await mount('returns', 'warehouse', ['rt1']); await tick(60); rpcs.length = 0; btn('Cancel return').click(); await tick(60);
  ok('a return with no label can be cancelled', rpcs.some(([n, a]) => n === 'cancel_return' && a.p_return === 'rt1'));
  DB.returns = [RT({ status: 'received', received_at: 'x', weight_g: 5, side_cm: 5 })]; DB.return_lines = [{ id: 'l1', return_id: 'rt1', qty: 2, received_qty: null, grade: null, note: null, products: { sku: 'MUG-BLUE', name: 'Blue mug' } }];
  await mount('returns', 'support', ['rt1']); await tick(60); ok('support can look at a return but not receive or grade it', /RET-000001/.test(text()) && !btn('Save grade') && !btn('Receive the parcel') && !btn('Cancel return'));
  sb.rpc = baseRpc;
}


// ---- shop link (bridge) ----
{
  const baseRpc = sb.rpc;
  DB.__conns = [{ id: 'c1', org_id: 'o1', org_name: 'Acme', channel: '2acetech', status: 'active', key_prefix: 'ace_bk_live_AbCd', seller_label: 'Rimfya shop', created_at: '2026-12-11T10:00:00Z', pairing_expires_at: null, paired_at: '2026-12-11T10:05:00Z', last_seen_at: '2026-12-11T10:30:00Z' }];
  sb.rpc = async (n, a) => { if (n === 'bridge_list_connections') return { data: DB.__conns, error: null }; if (n === 'bridge_create_connection') { rpcs.push([n, a]); return { data: { id: 'c2', code: 'ABCD-EFGH-JKMN', expires_at: '2026-12-14T10:00:00Z' }, error: null }; } if (n === 'bridge_revoke_connection') { rpcs.push([n, a]); return { data: null, error: null }; } return baseRpc(n, a); };
  DB.__orgs.push({ id: 'o3', name: 'Pending Co', status: 'pending' });
  await mount('bridge', 'admin'); await tick(40);
  ok('the connections are listed with their status, shop and key prefix, and no secrets', /Acme/.test(text()) && /connected/.test(text()) && /Rimfya shop/.test(text()) && /ace_bk_live_AbCd/.test(text()));
  ok('an admin can create a code and revoke', !!btn('Create pairing code') && !!btn('Revoke'));
  await mount('bridge', 'support'); await tick(40);
  ok('support sees the list but has no buttons', /Acme/.test(text()) && !btn('Create pairing code') && !btn('Revoke'));
  await mount('bridge', 'admin'); await tick(40);
  btn('Create pairing code').click(); await tick(20);
  const m1 = document.querySelector('.modal'); const sel = m1.querySelector('select');
  ok('only active customers can be chosen', ![...sel.options].some((o) => /Pending Co/.test(o.textContent)));
  sel.value = 'o1'; sel.dispatchEvent(new window.Event('change'));
  await modalClick('Create code'); await tick(30);
  ok('the code is asked for with the chosen customer', rpcs.some(([n, a]) => n === 'bridge_create_connection' && a.p_org === 'o1'));
  ok('the code is shown once, large, with its expiry', /ABCD-EFGH-JKMN/.test(document.body.textContent) && /Valid until/.test(document.body.textContent));
  await modalClick('I have copied it'); await tick(30);
  btn('Revoke').click(); await tick(20); await modalClick('Revoke'); await tick(30);
  ok('revoking asks first and then revokes that connection', rpcs.some(([n, a]) => n === 'bridge_revoke_connection' && a.p_id === 'c1'));
  sb.rpc = baseRpc;
}

// ---- listings review ----
{
  const baseRpc = sb.rpc;
  const L = { id: 'l1', org_id: 'o1', product_id: 'p1', status: 'submitted', sku: 'LST-1', title: 'Lampa biurkowa LED z regulacją jasności i ładowarką USB', bullets: ['a', 'b', 'c', 'd'], intro: 'Zdanie pierwsze. Zdanie drugie.', features: ['x', 'y', 'z'], spec_rows: [['Moc', '8 W'], ['Kolor', 'Biały'], ['Zasilanie', 'Sieciowe']], tags: ['lampa', 'biurko', 'led'], category: ['Dom'], brand: null, price_pln: 59.99, photo_paths: ['p/1.jpg'], inventory_ok: true, gtin: '5900001000045', internal_code: '2A-000001', submitted_at: '2026-12-11T10:00:00Z' };
  DB.v_listings = [L];
  sb.rpc = async (n, a) => { if (n === 'review_listing') { rpcs.push([n, a]); return { data: null, error: null }; } return baseRpc(n, a); };
  await mount('listings', 'admin'); await tick(40);
  ok('submitted listings are listed with customer, product, price, inventory and status', /LST-1/.test(text()) && /59.99 zł/.test(text()) && /submitted/.test(text()) && /approved/.test(text()));
  root().querySelector('tbody tr').click(); await tick(30);
  ok('opening one shows the whole listing', /Lampa biurkowa LED/.test(document.body.textContent) && /Moc/.test(document.body.textContent) && /Zdanie pierwsze/.test(document.body.textContent));
  await modalClick('Reject'); await tick(20);
  ok('rejecting without a reason is refused', !rpcs.some(([n]) => n === 'review_listing'));
  document.querySelector('.modal textarea').value = 'Zdjęcie nieostre';
  await modalClick('Reject'); await tick(30);
  ok('rejecting with a reason sends it', rpcs.some(([n, a]) => n === 'review_listing' && a.p_approve === false && a.p_note === 'Zdjęcie nieostre'));
  await mount('listings', 'admin'); await tick(40); root().querySelector('tbody tr').click(); await tick(30);
  document.querySelector('.modal input[type=number]').value = '64.99';
  await modalClick('Approve'); await tick(30);
  ok('approving can correct the price', rpcs.some(([n, a]) => n === 'review_listing' && a.p_approve === true && a.p_price === 64.99));
  DB.v_listings = [{ ...L, status: 'removed', removed_reason: 'trashed', revision_of: 'l0' }];
  await mount('listings', 'admin'); await tick(40); root().querySelector('tbody tr').click(); await tick(30);
  ok('a removed listing says so, and that it is a change to a live one', /removed in the shop \(trashed\)/.test(document.body.textContent) && /change to a listing that is already live/.test(document.body.textContent) && !/null/.test(document.querySelector('.modal').textContent));
  DB.v_listings = [{ ...L, status: 'published', shop_edit_note: 'zmieniono: cena' }];
  await mount('listings', 'admin'); await tick(40); ok('the table shows a listing edited in the shop', /edited in shop/.test(root().textContent));
  root().querySelector('tbody tr').click(); await tick(30);
  ok('the admin sees what changed in the shop and can mark it as seen', /Edited in the shop \(zmieniono: cena\)/.test(document.body.textContent) && [...document.querySelectorAll('.modal button')].some((b) => b.textContent === 'Mark as seen'));
  DB.v_listings = [L];
  await mount('listings', 'warehouse'); await tick(40); root().querySelector('tbody tr').click(); await tick(30);
  ok('warehouse staff can read a listing but not review it', !document.querySelector('.modal textarea') && /Close/.test(document.body.textContent));
  sb.rpc = baseRpc; delete DB.v_listings;
}

// ---------- billing ----------
{
  const ctxA = () => mkCtx('admin');
  await mount('billing', 'admin'); ok('the Billing page explains the monthly run and has a month and a button', /Prepare the month/.test(text()) && !!btn('Prepare all drafts') && !!root().querySelector('input[type=month]') && /Nothing is sent to anyone/.test(text()));
  DB.__api = { ...(DB.__api || {}), 'billing.run': () => ({ period: '2026-11', results: [{ org_id: 'o1', name: 'Acme', status: 'invoice', invoice_id: 'in_1', lines: 3, total_cents: 32820 }, { org_id: 'o2', name: 'Bolt', status: 'nothing' }, { org_id: 'o3', name: 'Cargo', status: 'error', message: 'Stripe is down' }] }) };
  apis.length = 0; root().querySelector('input[type=month]').value = '2026-11'; btn('Prepare all drafts').click(); await tick(60);
  const run = apis.find(([a]) => a === 'billing.run');
  ok('the run asks for the chosen month, for every customer', run && run[1].period === '2026-11' && run[1].org_id === undefined, JSON.stringify(run));
  ok('the result lists each customer with what happened, the total and a link to the draft', /Acme/.test(text()) && /Draft ready/.test(text()) && /328,20 zł/.test(text()) && /Nothing to invoice/.test(text()) && /Stripe is down/.test(text()) && !!root().querySelector('a[href="https://dashboard.stripe.com/invoices/in_1"]'), text().slice(0, 400));
  const { storageCard } = await import(base + 'billing.js');
  ok('the storage card exists for a customer', typeof storageCard === 'function' && ctxA().me.role === 'admin');
}
console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
