// The demo: the real dashboard, filled with made-up sample data, for visitors who want to see it before signing up.
// It starts at /app/demo and lasts for this browser tab (sessionStorage). While it is on, api.ts and account.tsx answer from
// this file: nothing is read from or written to the database, and every action that would change something says so instead.
// Every name, address and amount here is invented. Dates are relative to today, so the demo always looks current.
import type { Booking, InvRow, Order, Return } from '../state/warehouse';
import type { Row as ListingRow } from './listing';
import type { Statement, MoneyLine, MoneyTotals } from '../../../assets/money/statement.js';

const KEY = 'ace_demo';
export function isDemo(): boolean {
  try { return sessionStorage.getItem(KEY) === '1'; } catch { return false; }
}
export function startDemo() { try { sessionStorage.setItem(KEY, '1'); } catch { /* storage blocked: the demo cannot start */ } }
export function endDemo() { try { sessionStorage.removeItem(KEY); } catch { /* ignore */ } }

// i18n
export const DEMO_READONLY = 'This is a demo with sample data. Nothing is saved. Create an account to do this for real.';

export const DEMO_SESSION = { access_token: 'demo', user: { id: 'demo', email: 'demo@2ace.pl' } };
export const DEMO_ORG = { orgId: 'demo-org', role: 'owner', orgName: 'Sample Seller Co.', userName: 'Sample Seller', orgCountry: 'CN', orgVat: '', activated: true };

// ---------- the sample data ----------
const DAY = 864e5;
const ago = (days: number, hour = 10) => { const d = new Date(Date.now() - days * DAY); d.setHours(hour, 15 + (days * 7) % 40, 0, 0); return d.toISOString(); };
const dateAgo = (days: number) => ago(days).slice(0, 10);
// A fixed random sequence, so the demo shows the same numbers on every visit.
let seed = 7;
const rnd = () => { seed = (seed * 16807) % 2147483647; return (seed - 1) / 2147483646; };
const pick = <X,>(a: X[]) => a[Math.floor(rnd() * a.length)];

type P = { id: string; sku: string; name: string; ain: string; gtin: string; price: number; on_hand: number; unplaced: number; quarantined: number; incoming: number; color: string; active: boolean };
const PRODUCTS: P[] = [
  { id: 'p1', sku: 'BB-CUT-01', name: 'Bamboo cutting board, large', ain: '2A-900101', gtin: '5901234500011', price: 69.99, on_hand: 184, unplaced: 0, quarantined: 2, incoming: 0, color: '#C9A46A', active: true },
  { id: 'p2', sku: 'SS-BOT-750', name: 'Stainless steel water bottle 750 ml', ain: '2A-900102', gtin: '5901234500028', price: 89.0, on_hand: 236, unplaced: 24, quarantined: 0, incoming: 300, color: '#7C8B96', active: true },
  { id: 'p3', sku: 'CT-TOTE-NAT', name: 'Cotton tote bag, natural', ain: '2A-900103', gtin: '5901234500035', price: 34.9, on_hand: 412, unplaced: 0, quarantined: 0, incoming: 0, color: '#E8DCC4', active: true },
  { id: 'p4', sku: 'CM-MUG-2', name: 'Ceramic mug set, 2 pieces', ain: '2A-900104', gtin: '5901234500042', price: 59.0, on_hand: 3, unplaced: 0, quarantined: 4, incoming: 120, color: '#2F5D62', active: true },
  { id: 'p5', sku: 'YM-6-GRN', name: 'Yoga mat 6 mm, green', ain: '2A-900105', gtin: '5901234500059', price: 119.0, on_hand: 97, unplaced: 0, quarantined: 0, incoming: 0, color: '#5E8C4A', active: true },
  { id: 'p6', sku: 'LN-TAB-140', name: 'Linen tablecloth 140 × 220 cm', ain: '2A-900106', gtin: '5901234500066', price: 149.0, on_hand: 0, unplaced: 0, quarantined: 0, incoming: 80, color: '#B9B2A6', active: true },
];
const prod = (id: string) => PRODUCTS.find((p) => p.id === id)!;
const line = (id: string) => ({ product_id: id, products: { sku: prod(id).sku, name: prod(id).name } });
const photoPath = (p: P) => 'demo/' + p.id + '.svg';

// A simple picture for each product: its colour and initials, made in the browser (no files to load).
function photo(p: P): string {
  const ini = p.sku.split('-')[0];
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="240" height="240" viewBox="0 0 240 240"><rect width="240" height="240" fill="#F5F4F1"/><rect x="40" y="40" width="160" height="160" rx="18" fill="${p.color}"/><text x="120" y="132" font-family="Arial,sans-serif" font-size="34" font-weight="700" fill="#fff" text-anchor="middle">${ini}</text><text x="120" y="222" font-family="Arial,sans-serif" font-size="13" fill="#8a8a8a" text-anchor="middle">SAMPLE</text></svg>`;
  return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
}

const BUYERS = [
  ['Anna Nowak', 'Kraków', '30-001'], ['Piotr Wiśniewski', 'Warszawa', '00-950'], ['Katarzyna Wójcik', 'Gdańsk', '80-001'], ['Tomasz Kamiński', 'Wrocław', '50-001'],
  ['Magdalena Lewandowska', 'Poznań', '60-001'], ['Michał Zieliński', 'Łódź', '90-001'], ['Agnieszka Szymańska', 'Lublin', '20-001'], ['Paweł Dąbrowski', 'Katowice', '40-001'],
  ['Joanna Kozłowska', 'Szczecin', '70-001'], ['Krzysztof Jankowski', 'Bydgoszcz', '85-001'], ['Ewa Mazur', 'Rzeszów', '35-001'], ['Marcin Kwiatkowski', 'Toruń', '87-100'],
];

function makeOrders(): Order[] {
  const out: Order[] = [];
  const special: Record<number, { status: string; hold?: string }> = {
    0: { status: 'allocated' }, 1: { status: 'allocated' }, 2: { status: 'picking' }, 3: { status: 'packed' },
    4: { status: 'held', hold: 'Not enough stock: CM-MUG-2 (2 needed, 1 available)' }, 5: { status: 'held', hold: 'Not enough stock: LN-TAB-140 (1 needed, 0 available)' },
  };
  for (let i = 0; i < 64; i++) {
    const days = i < 6 ? 0 : Math.floor((i - 5) * 1.3);   // the newest shipped yesterday, the oldest about 75 days ago
    const s = special[i]?.status ?? (i === 21 ? 'cancelled' : 'shipped');
    const b = BUYERS[i % BUYERS.length];
    const lines: (ReturnType<typeof line> & { qty: number })[] = [];
    const first = i === 4 ? 'p4' : i === 5 ? 'p6' : pick(['p1', 'p2', 'p3', 'p3', 'p5', 'p2', 'p4']);
    lines.push({ ...line(first), qty: i === 4 ? 2 : rnd() < 0.2 ? 2 : 1 });
    if (rnd() < 0.3) { const second = pick(['p1', 'p2', 'p3', 'p5'].filter((x) => x !== first)); lines.push({ ...line(second), qty: 1 }); }
    const n = 1048 - i;
    out.push({
      id: 'o' + n, ref: 'ORD-' + n, external_ref: (i % 3 === 0 ? 'ALLEGRO-' : 'WOO-') + (88310 - i * 7), status: s, label_source: s === 'shipped' || s === 'packed' ? 'bought' : null,
      hold_reason: special[i]?.hold ?? null, details_request_note: null,
      ship_name: b[0], ship_line1: 'ul. Przykładowa ' + (3 + (i * 5) % 90), ship_line2: null, ship_postal: b[2], ship_city: b[1], ship_country: 'PL',
      ship_phone: null, ship_email: null, created_at: ago(days + (s === 'shipped' ? 1 : 0), 9 + (i % 8)), shipped_at: s === 'shipped' ? ago(days, 16) : null, order_lines: lines,
    });
  }
  return out;
}

const BOOKINGS: Booking[] = [
  { id: 'b5', ref: 'IN-0105', status: 'draft', expected_date: dateAgo(-20), carrier: null, tracking: null, notes: 'Second batch of tablecloths', created_at: ago(1),
    inbound_lines: [{ ...line('p6'), expected_qty: 80 }], inbound_boxes: [] },
  { id: 'b4', ref: 'IN-0104', status: 'booked', expected_date: dateAgo(-6), carrier: 'DHL Freight', tracking: 'DHL-SAMPLE-7781', notes: 'Sea freight from Ningbo, cleared in Gdańsk', created_at: ago(24),
    inbound_lines: [{ ...line('p2'), expected_qty: 300 }, { ...line('p4'), expected_qty: 120 }], inbound_boxes: [{ code: 'BX-0104-01', units: 150, box_no: 1 }, { code: 'BX-0104-02', units: 150, box_no: 2 }, { code: 'BX-0104-03', units: 120, box_no: 3 }] },
  { id: 'b3', ref: 'IN-0103', status: 'received', expected_date: dateAgo(18), carrier: 'DPD', tracking: 'DPD-SAMPLE-5520', notes: null, created_at: ago(30),
    inbound_lines: [{ ...line('p5'), expected_qty: 120 }, { ...line('p4'), expected_qty: 60 }], inbound_boxes: [{ code: 'BX-0103-01', units: 120, box_no: 1 }, { code: 'BX-0103-02', units: 60, box_no: 2 }] },
  { id: 'b2', ref: 'IN-0102', status: 'received', expected_date: dateAgo(52), carrier: 'Raben', tracking: 'RAB-SAMPLE-3301', notes: null, created_at: ago(60),
    inbound_lines: [{ ...line('p1'), expected_qty: 250 }, { ...line('p3'), expected_qty: 500 }], inbound_boxes: [{ code: 'BX-0102-01', units: 250, box_no: 1 }, { code: 'BX-0102-02', units: 500, box_no: 2 }] },
  { id: 'b1', ref: 'IN-0101', status: 'received', expected_date: dateAgo(80), carrier: 'Raben', tracking: 'RAB-SAMPLE-1207', notes: 'First delivery', created_at: ago(88),
    inbound_lines: [{ ...line('p2'), expected_qty: 300 }], inbound_boxes: [{ code: 'BX-0101-01', units: 300, box_no: 1 }] },
];
const DISCREPANCIES = [
  { booking_id: 'b3', kind: 'damaged', expected_qty: 60, received_qty: 4, products: { sku: 'CM-MUG-2' } },
  { booking_id: 'b2', kind: 'short', expected_qty: 250, received_qty: 248, products: { sku: 'BB-CUT-01' } },
];

function makeReturns(orders: Order[]): Return[] {
  const shipped = orders.filter((o) => o.status === 'shipped');
  const r = (n: number, o: Order, status: string, days: number, reason: string, grade: string | null, received: number | null, note: string | null = null): Return => {
    const l = o.order_lines![0];
    return { id: 'r' + n, ref: 'RET-' + n, status, fee_mode: 'payg', reason, order_id: o.id, created_at: ago(days), buyer_name: o.ship_name, buyer_city: o.ship_city,
      return_lines: [{ qty: 1, received_qty: received, grade, note, ain: prod(l.product_id).ain, products: l.products }] };
  };
  return [
    r(214, shipped[1], 'label_issued', 1, 'Changed my mind', null, null),
    r(213, shipped[4], 'received', 3, 'Wrong colour', null, 1),
    r(212, shipped[9], 'graded', 9, 'Not as expected', 'A', 1),
    r(211, shipped[15], 'graded', 16, 'Arrived damaged', 'C', 1, 'Damaged in transit'),
    r(210, shipped[22], 'graded', 27, 'Changed my mind', 'A', 1),
  ];
}

function makeListings(): ListingRow[] {
  const base = (p: P, status: string, extra: Partial<ListingRow> = {}): ListingRow => ({
    id: 'l' + p.id, product_id: p.id, status, title: p.name, bullets: ['Sample listing text', 'Shown in the demo only'],
    intro: 'A sample product description, written for the demo.', features: ['Easy to clean', 'Made to last'], spec_rows: [['Material', 'Sample'], ['Origin', 'China']],
    tags: ['home', 'kitchen'], category: ['Home', 'Kitchen'], brand: 'Sample Brand', price_pln: p.price, photo_paths: [photoPath(p)], review_note: null, inventory_ok: p.on_hand > 0, ...extra,
  });
  return [
    base(prod('p1'), 'published'), base(prod('p2'), 'published'), base(prod('p3'), 'published'), base(prod('p5'), 'published'),
    base(prod('p4'), 'rejected', { review_note: 'Please add a photo of both mugs side by side and the capacity in ml.' }),
    base(prod('p6'), 'submitted'),
  ].map((l, i) => ({ ...l, updated_at: ago(i * 3) }) as ListingRow);
}

const APPROVALS = [
  { id: 'a2', kind: 'damaged_goods', qty: 4, summary: '4 mug sets arrived with broken handles (delivery IN-0103).', proposal: 'We keep them aside and photograph them for your carrier claim. Approve to write them off after the claim.', status: 'pending', decision_note: null, created_at: ago(2), products: { sku: 'CM-MUG-2', name: prod('p4').name } },
  { id: 'a1', kind: 'return_grade', qty: 1, summary: 'Return RET-211: damaged in transit, grade C.', proposal: 'Dispose of it; it cannot be sold again.', status: 'approved', decision_note: 'OK, dispose.', created_at: ago(15), products: null as { sku: string; name: string } | null },
];

// ---------- money: worked out from the sample orders, so every number agrees with the Orders tab ----------
const r2 = (x: number) => Math.round(x * 100) / 100;
function moneyLines(orders: Order[], returns: Return[]): MoneyLine[] {
  const L: MoneyLine[] = [];
  for (const o of orders) {
    if (o.status !== 'shipped' || !o.shipped_at) continue;
    for (const l of o.order_lines || []) {
      const p = prod(l.product_id), gross = r2(p.price * l.qty), net = r2(gross / 1.23);
      L.push({ at: o.shipped_at, type: 'sale', ref: o.ref, order_ref: o.ref, sku: p.sku, name: p.name, qty: l.qty, net, vat: r2(gross - net), gross, tax_percent: 23, kind: null, status: 'shipped' });
    }
    const fees: [string, number][] = [['handling', 4.5], ['label', 12.9]];
    for (const [kind, n] of fees) L.push({ at: o.shipped_at, type: 'fee', ref: o.ref, order_ref: o.ref, sku: null, name: null, qty: 1, net: n, vat: r2(n * 0.23), gross: r2(n * 1.23), tax_percent: 23, kind, status: new Date(o.shipped_at) < new Date(new Date().getFullYear(), new Date().getMonth(), 1) ? 'paid' : 'pending' });
  }
  for (const r of returns) {
    if (r.status !== 'graded') continue;
    const l = r.return_lines![0], p = PRODUCTS.find((x) => x.sku === l.products.sku)!, gross = p.price, net = r2(gross / 1.23);
    L.push({ at: r.created_at, type: 'refund', ref: r.ref, order_ref: orders.find((o) => o.id === r.order_id)?.ref ?? null, sku: p.sku, name: p.name, qty: 1, net, vat: r2(gross - net), gross, tax_percent: 23, kind: null, status: null });
    L.push({ at: r.created_at, type: 'fee', ref: r.ref, order_ref: null, sku: null, name: null, qty: 1, net: 6, vat: 1.38, gross: 7.38, tax_percent: 23, kind: 'return_handling', status: 'pending' });
  }
  return L.sort((a, b) => b.at.localeCompare(a.at));
}
function totals(lines: MoneyLine[]): MoneyTotals {
  const t: MoneyTotals = { orders_shipped: 0, units_sold: 0, sales_net: 0, sales_vat: 0, sales_gross: 0, unpriced_lines: 0, unpriced_units: 0, refunds: 0, refunds_net: 0, refunds_vat: 0, refunds_gross: 0,
    fees_net: 0, fees_vat: 0, fees_gross: 0, fees_waiting_net: 0, fees_by_kind: {}, test_fees_net: 0 };
  const orders = new Set<string>();
  for (const l of lines) {
    if (l.type === 'sale') { orders.add(l.order_ref || ''); t.units_sold += l.qty || 0; t.sales_net += l.net || 0; t.sales_vat += l.vat || 0; t.sales_gross += l.gross || 0; }
    if (l.type === 'refund') { t.refunds++; t.refunds_net += l.net || 0; t.refunds_vat += l.vat || 0; t.refunds_gross += l.gross || 0; }
    if (l.type === 'fee') {
      t.fees_net += l.net || 0; t.fees_vat += l.vat || 0; t.fees_gross += l.gross || 0;
      t.fees_by_kind[l.kind || 'service'] = r2((t.fees_by_kind[l.kind || 'service'] || 0) + (l.net || 0));
      if (l.status === 'pending') t.fees_waiting_net += l.net || 0;
    }
  }
  t.orders_shipped = orders.size;
  for (const k of ['sales_net', 'sales_vat', 'sales_gross', 'refunds_net', 'refunds_vat', 'refunds_gross', 'fees_net', 'fees_vat', 'fees_gross', 'fees_waiting_net'] as const) t[k] = r2(t[k]);
  return t;
}
const inRange = (iso: string, from: string, to: string) => { const d = iso.slice(0, 10); return d >= from && d <= to; };

let cache: ReturnType<typeof build> | null = null;
function build() {
  seed = 7;
  const orders = makeOrders();
  const returns = makeReturns(orders);
  const reserved: Record<string, number> = {};
  for (const o of orders) if (['allocated', 'picking', 'packed'].includes(o.status)) for (const l of o.order_lines || []) reserved[l.product_id] = (reserved[l.product_id] || 0) + l.qty;
  const inv: InvRow[] = PRODUCTS.map((p) => ({ product_id: p.id, sku: p.sku, name: p.name, active: p.active, on_hand: p.on_hand, available: Math.max(0, p.on_hand - (reserved[p.id] || 0) - p.unplaced),
    unplaced: p.unplaced, quarantined: p.quarantined, incoming: p.incoming, internal_code: p.ain, gtin: p.gtin, photo_paths: [photoPath(p)] }));
  return { orders, returns, inv, listings: makeListings(), money: moneyLines(orders, returns) };
}
const data = () => (cache ??= build());

// ---------- what api.ts asks ----------
const table = (path: string) => path.split('?')[0];

export function demoRest(path: string): unknown {
  const d = data(), t = table(path), counting = path.includes('select=id&');
  if (counting) {   // the red dots on the menu
    if (t === 'customer_approvals') return APPROVALS.filter((a) => a.status === 'pending');
    if (t === 'v_listings') return d.listings.filter((l) => l.status === 'rejected');
    if (t === 'inbound_bookings') return BOOKINGS.filter((b) => b.status === 'draft');
    if (t === 'orders') return d.orders.filter((o) => o.status === 'held');
    return [];
  }
  switch (t) {
    case 'v_inventory_by_product': return d.inv;
    case 'product_barcodes': return PRODUCTS.map((p) => ({ product_id: p.id, barcode: p.gtin }));
    case 'inbound_bookings': return BOOKINGS;
    case 'discrepancies': return DISCREPANCIES;
    case 'receipt_lines': return [];
    case 'change_requests': return [];
    case 'orders': return d.orders;
    case 'returns': return d.returns;
    case 'customer_approvals': {   // the declined-return approval names the product that return RET-211 actually holds
      const ret = d.returns.find((r) => r.ref === 'RET-211')?.return_lines?.[0]?.products ?? null;
      return APPROVALS.map((a) => (a.id === 'a1' ? { ...a, products: ret } : a));
    }
    case 'v_listings': return d.listings;
    default: return [];
  }
}

export function demoRpc(fn: string, args: Record<string, unknown>): unknown {
  const d = data();
  if (fn === 'seller_statement') {
    const from = String(args.p_from), to = String(args.p_to);
    const lines = d.money.filter((l) => inRange(l.at, from, to));
    const st: Statement = { org: { name: DEMO_ORG.orgName, country: 'CN' }, from, to, currency: 'PLN', generated_at: new Date().toISOString(), totals: totals(lines), lines, lines_total: lines.length };
    return st;
  }
  if (fn === 'seller_money_months') {
    const out = [];
    for (let i = Number(args.p_months || 12) - 1; i >= 0; i--) {
      const m = new Date(); m.setDate(1); m.setMonth(m.getMonth() - i);
      const ym = m.getFullYear() + '-' + String(m.getMonth() + 1).padStart(2, '0');
      const tt = totals(d.money.filter((l) => l.at.slice(0, 7) === ym));
      out.push({ month: ym, sales_gross: tt.sales_gross, refunds_gross: tt.refunds_gross, fees_gross: tt.fees_gross, orders_shipped: tt.orders_shipped });
    }
    return out;
  }
  return undefined;   // anything else would change something: the caller refuses
}

export function demoFn(name: string): unknown {
  if (name === 'my-invoices') {
    const inv = [];
    for (let i = 1; i <= 3; i++) {
      const m = new Date(); m.setDate(3); m.setMonth(m.getMonth() - i + 1);
      inv.push({ id: 'in' + i, number: 'SAMPLE-' + m.getFullYear() + '-' + String(m.getMonth() + 1).padStart(2, '0'), created: Math.floor(m.getTime() / 1000), status: 'paid', total: [61380, 54120, 47355][i - 1], hosted_invoice_url: null, invoice_pdf: null });
    }
    return { invoices: inv };
  }
  return undefined;
}

export function demoPhotoUrls(paths: string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const p of paths) { const pr = PRODUCTS.find((x) => photoPath(x) === p); if (pr) out[p] = photo(pr); }
  return out;
}
