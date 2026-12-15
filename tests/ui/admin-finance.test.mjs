// The staff Finance screen: every seller for a month, one seller's statement, closing and reopening a month.
import { ROOT } from '../lib/root.mjs';
import { JSDOM } from 'jsdom';
const dom = new JSDOM('<!DOCTYPE html><body><div id="root"></div></body>', { url: 'https://2ace.pl/admin#finance' });
Object.defineProperty(globalThis, 'navigator', { value: dom.window.navigator, configurable: true });
Object.assign(globalThis, { window: dom.window, document: dom.window.document, Node: dom.window.Node, location: dom.window.location });
const blobs = [];
globalThis.URL.createObjectURL = (b) => { blobs.push(b); return 'blob:x'; }; globalThis.URL.revokeObjectURL = () => {};
dom.window.HTMLAnchorElement.prototype.click = function () {};
globalThis.Blob = dom.window.Blob ?? globalThis.Blob;
const fin = await import('file://' + ROOT + '/assets/admin/finance.js');
let pass = 0, fail = 0; const ok = (n, c, x = '') => { c ? pass++ : fail++; console.log((c ? 'PASS ' : 'FAIL ') + n + (c || !x ? '' : '  -> ' + x)); };
const tick = (ms = 25) => new Promise((r) => setTimeout(r, ms));
const root = () => document.getElementById('root'); const text = () => root().textContent.replace(/\s+/g, ' ');
const btn = (label) => [...document.querySelectorAll('button')].find((b) => b.textContent.trim() === label);
const modalClick = async (label, fill) => { await tick(); const ms = document.querySelectorAll('.modal'); const m = ms[ms.length - 1]; if (!m) return false; if (fill) fill(m); [...m.querySelectorAll('button')].find((b) => b.textContent.trim() === label).click(); await tick(); return true; };

const T = (o = {}) => ({ orders_shipped: 2, units_sold: 3, sales_net: 81.29, sales_vat: 18.69, sales_gross: 99.98, unpriced_lines: 0, unpriced_units: 0, refunds: 1, refunds_net: 40.64, refunds_vat: 9.35, refunds_gross: 49.99, fees_net: 18.7, fees_vat: 4.31, fees_gross: 23.01, fees_waiting_net: 18.7, fees_by_kind: { label: 14.5, handling: 4.2 }, test_fees_net: 0, ...o });
const rpcs = []; const answers = {};
const sb = { rpc: async (n, a) => { rpcs.push([n, a]); const r = answers[n]; return { data: typeof r === 'function' ? r(a) : r ?? null, error: null }; } };
const ctx = (role) => ({ sb, me: { id: 'u1', role, email: role + '@2ace.pl' }, staff: [], session: {}, api: async () => ({}) });
const mount = async (role, parts) => { document.body.innerHTML = '<div id="root"></div>'; rpcs.length = 0; await fin.render(ctx(role), root(), parts); await tick(); };

answers.finance_overview = (a) => ({ from: a.p_from, to: a.p_to, role: 'admin', sellers: [
  { org_id: 'o1', name: 'Acme', status: 'active', totals: T(), labels: { labels: 2, cost_net: 20, bill_net: 29 }, closed: false },
  { org_id: 'o2', name: 'Beta', status: 'active', totals: T({ sales_gross: 0.01, unpriced_lines: 2 }), labels: null, closed: true }] });

// support: reads, no margin, no closing
await mount('support', ['2026-11']);
ok('the month is the one in the link', rpcs[0][0] === 'finance_overview' && rpcs[0][1].p_from === '2026-11-01' && rpcs[0][1].p_to === '2026-11-30', JSON.stringify(rpcs[0]));
ok('every seller is listed with sold, refunded and fees', /Acme/.test(text()) && /Beta/.test(text()) && /99,98 zł/.test(text()) && /49,99 zł/.test(text()), text().slice(0, 400));
ok('totals add every seller', /Sold \(incl\. VAT\)99,99 zł/.test(text()), text());
ok('sold lines without a price are pointed out', /Sold lines without a price2/.test(text()));
ok('support sees no label margin and cannot close a month', !/margin|billed − cost/i.test(text()) && !btn('Close November 2026 for every seller'));
ok('no payout or amount owed anywhere', !/owed|payout to/i.test(text()));

// admin: margin and close the month for every seller
await mount('admin', ['2026-11']);
ok('admin sees the label margin', /Labels: billed − cost \(net\)9,00 zł on 2 labels/.test(text()) && /Label margin/.test(text()), text());
answers.close_money_month = () => ({ month: '2026-11', closed: 1 });
btn('Close November 2026 for every seller').click();
ok('closing asks first and says what locks', await modalClick('Close the month'));
await tick();
const close = rpcs.find((r) => r[0] === 'close_money_month');
ok('the whole month is closed for every seller', close && close[1].p_month === '2026-11-01' && close[1].p_org === null, JSON.stringify(close));

// a running month cannot be closed
await mount('admin', [new Date().toISOString().slice(0, 7)]);
ok('a month that has not ended has no Close button', ![...document.querySelectorAll('button')].some((b) => /^Close /.test(b.textContent)), text().slice(0, 300));

// clicking a seller opens their statement
await mount('admin', ['2026-11']);
document.querySelector('tbody tr').click();
ok('a row opens that seller for the same month', location.hash === '#finance/2026-11/o1', location.hash);

const LINES = [{ at: '2026-11-03T10:00:00Z', type: 'sale', ref: 'O-1', order_ref: 'O-1', sku: 'MUG', name: 'Mug', qty: 2, net: 81.29, vat: 18.69, gross: 99.98, tax_percent: 23, kind: null, status: 'shipped' },
  { at: '2026-11-04T10:00:00Z', type: 'fee', ref: 'O-1', order_ref: 'O-1', sku: null, name: null, qty: null, net: 14.5, vat: 3.34, gross: 17.84, tax_percent: 23, kind: 'label', status: 'paid' }];
answers.seller_statement = (a) => ({ org: { id: 'o1', name: 'Acme' }, from: a.p_from, to: a.p_to, totals: T(), lines: LINES, lines_total: 2, closed: true, closed_at: '2026-12-01T08:00:00Z', changed_since_close: true, live_totals: T({ fees_net: 4.2 }) });
await mount('admin', ['2026-11', 'o1']);
ok('the statement is read for that seller and month', rpcs[0][0] === 'seller_statement' && rpcs[0][1].p_org === 'o1' && rpcs[0][1].p_from === '2026-11-01');
ok('summary, fees by type and every line are shown', /Sales after refunds/.test(text()) && /Shipping label14,50 zł/.test(text()) && /O-1/.test(text()), text().slice(0, 500));
ok('a closed month says so, and warns when something changed since', /closed/.test(text()) && /has changed since it was closed/.test(text()));
answers.reopen_money_month = null;
btn('Reopen this month').click();
ok('reopening asks for a reason', await modalClick('Continue', (m) => { m.querySelector('textarea').value = 'Voided label O-1 belongs here'; }));
await tick();
const re = rpcs.find((r) => r[0] === 'reopen_money_month');
ok('the reason is sent with the reopen', re && re[1].p_reason === 'Voided label O-1 belongs here' && re[1].p_month === '2026-11-01', JSON.stringify(re));

btn('CSV').click(); await tick();
const csv = blobs.length ? await blobs[0].text() : '';
ok('the CSV download is the same statement file the seller gets', /Date,Type,Reference/.test(csv) && /Shipping label,O-1/.test(csv), csv.slice(0, 200));

await mount('support', ['2026-11', 'o1']);
ok('support can read a statement but not reopen or close', /Sales after refunds/.test(text()) && !btn('Reopen this month') && !btn('Close this month'));

console.log(`\n${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
