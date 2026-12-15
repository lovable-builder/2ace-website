// The seller money statement files (assets/money/statement.js): CSV, Excel and PDF hold the same numbers as the statement,
// Polish letters survive, dates are Polish days, and the vendored PDF library and fonts are the pinned files.
import { ROOT } from '../lib/root.mjs';
import fs from 'node:fs'; import crypto from 'node:crypto'; import os from 'node:os'; import path from 'node:path';
import { execFileSync } from 'node:child_process'; import { createRequire } from 'node:module'; import { pathToFileURL } from 'node:url';
let pass = 0, fail = 0; const ok = (n, c, x = '') => { c ? pass++ : fail++; console.log((c ? 'PASS ' : 'FAIL ') + n + (c || !x ? '' : ' -> ' + x)); };

const M = await import(pathToFileURL(ROOT + '/assets/money/statement.js').href);

// ---------- pinned files ----------
const PINS = {
  'assets/vendor/pdf-lib.1.17.1.esm.min.js': 'sha512-jsI+xRsbNTE1JzVM4spkdGVi+FuNfbl+ClKKcuwRA5zpC6vJ8JocfxtM4A8cBwKXUDuDBdvLUIyg4ZHnQvVkzw==',   // dist/pdf-lib.esm.min.js of pdf-lib@1.17.1
  'assets/vendor/fontkit.1.1.1.umd.min.js': 'sha512-nN5LMjOUxjpCutlx3vCE453XaDaDYhjwM+0uYxHMo7wVW9SLhLi6kspqdcuWGrLYHkENUwtkiNeSlVflBQAQGQ==',   // dist/fontkit.umd.min.js of @pdf-lib/fontkit@1.1.1
  'assets/fonts/NotoSans-Regular.ttf': 'sha512-8H806pZO0oZobNy5EaFki41lQiKMHTHec9EZvXQzye9LMKLuNwuiKnN/bAo3RF6Ikp7e90rKGtB/I/MmmaNftw==',          // 400Regular of @expo-google-fonts/noto-sans@0.4.2 (OFL)
  'assets/fonts/NotoSans-Bold.ttf': 'sha512-G8DVG4zC0MJPxGfZOmaPo/IR3WF/E0y1ZH+yfqtwQg9l74wXZMSIhLqtgdia8oiBCHYDgIM4xlEGoF0o4b/wNA==',             // 700Bold of the same package
};
for (const [f, sha] of Object.entries(PINS)) {
  const sum = 'sha512-' + crypto.createHash('sha512').update(fs.readFileSync(ROOT + '/' + f)).digest('base64');
  ok(`${f} matches its pinned sha512`, sum === sha, sum);
}
ok('the font licence is kept next to the fonts', fs.readFileSync(ROOT + '/assets/fonts/NotoSans-OFL.txt', 'utf8').includes('SIL Open Font License'));

// ---------- a statement as seller_statement returns it ----------
const st = {
  org: { id: 'x', name: 'Łódzka Ceramika sp. z o.o.', vat_id: 'PL1234567890', address_line: 'Żeromskiego 5', postal_code: '90-001', city: 'Łódź', country: 'PL' },
  from: '2026-11-01', to: '2026-11-30', currency: 'PLN', generated_at: '2026-12-01T08:00:00Z', closed: false, lines_total: 5, lines_truncated: false,
  totals: { orders_shipped: 1, units_sold: 3, sales_net: 81.28, sales_vat: 18.7, sales_gross: 99.98, unpriced_lines: 1, unpriced_units: 1, refunds: 1, refunds_net: 40.64, refunds_vat: 9.35,
    refunds_gross: 49.99, fees_net: 18.7, fees_vat: 4.31, fees_gross: 23.01, fees_waiting_net: 14.5, fees_by_kind: { label: 14.5, handling: 4.2 }, test_fees_net: 5 },
  lines: [
    { at: '2026-11-15T10:00:00Z', type: 'fee', ref: 'WC-1', order_ref: 'ORD-000001', sku: null, name: null, qty: 1, net: 14.5, vat: 3.34, gross: 17.84, tax_percent: 23, kind: 'label', status: 'pending' },
    { at: '2026-11-15T10:00:00Z', type: 'fee', ref: 'WC-1', order_ref: 'ORD-000001', sku: null, name: null, qty: 1, net: 4.2, vat: 0.97, gross: 5.17, tax_percent: 23, kind: 'handling', status: 'invoiced' },
    { at: '2026-11-16T10:00:00Z', type: 'fee_test', ref: '2026-11', order_ref: null, sku: null, name: 'Etykiety, "specjalne"', qty: 1, net: 5, vat: 1.15, gross: 6.15, tax_percent: 23, kind: 'service', status: 'test' },
    { at: '2026-11-30T22:30:00Z', type: 'sale', ref: 'WC-1', order_ref: 'ORD-000001', sku: 'MUG-1', name: 'Kubek żółty', qty: 2, net: 81.28, vat: 18.7, gross: 99.98, tax_percent: 23, kind: 'marketplace', status: 'shipped' },
    { at: '2026-11-30T22:30:00Z', type: 'sale_unpriced', ref: 'WC-1', order_ref: 'ORD-000001', sku: 'CUP-1', name: 'Filiżanka', qty: 1, net: null, vat: null, gross: null, tax_percent: null, kind: 'marketplace', status: 'shipped' },
  ],
};

ok('money is written the Polish way', M.zl(1234.5) === '1 234,50 zł' && M.zl(-49.99) === '-49,99 zł' && M.zl(null) === '' && M.zl(0) === '0,00 zł');
ok('days are Polish calendar days', M.day('2026-11-30T22:30:00Z') === '2026-11-30' && M.day('2026-11-30T23:30:00Z') === '2026-12-01' && M.day('2026-06-30T22:30:00Z') === '2026-07-01');

const sm = M.summary(st);
ok('the summary has sales, refunds, sales after refunds and fees, and no payout line',
  sm.rows.map((r) => r.label).join('|') === 'Sales|Refunds|Sales after refunds|2ACE fees' && !JSON.stringify(sm).match(/owe|payout|wypłat/i));
ok('sales after refunds is sales minus refunds, per column', sm.rows[2].gross === 49.99 && sm.rows[2].net === 40.64 && sm.rows[2].vat === 9.35 && sm.rows[1].gross === -49.99);
ok('fees by type are listed largest first', sm.kinds[0][0] === 'Shipping label' && sm.kinds[0][1] === 14.5);
ok('translation is applied to every label', M.summary(st, (s) => '[' + s + ']').rows[0].label === '[Sales]');
ok('every label used is listed for translation', ['Sale', 'Pick and pack', 'Not charged (test period)', 'Page {n} of {m}', 'Sales after refunds'].every((x) => M.LABELS.includes(x)));
ok('file names are safe and carry the period', M.fileName(st, 'pdf') === '2ACE-statement-Lodzka-Ceramika-sp-z-o-o-2026-11-01_2026-11-30.pdf', M.fileName(st, 'pdf'));

// ---------- CSV ----------
const csv = M.toCsv(st);
const rows = csv.replace(/^﻿/, '').trim().split('\r\n');
ok('CSV starts with a BOM and has a header plus one row per line', csv.startsWith('﻿') && rows.length === 6 && rows[0].startsWith('Date,Type,Reference'));
ok('CSV keeps Polish letters and quotes awkward text', csv.includes('Kubek żółty') && csv.includes('"Etykiety, ""specjalne"""'));
ok('CSV money has two decimals with a dot, and an unpriced line has empty amounts',
  rows.some((r) => r.includes(',99.98,')) && rows.some((r) => r.includes('Sale (price not recorded)') && r.endsWith(',,,,,Shipped')), rows.join('\n'));

// ---------- Excel ----------
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'money-'));
const xlsx = M.toXlsx(st);
fs.writeFileSync(dir + '/s.xlsx', xlsx);
let zipOk = false; try { zipOk = /No errors detected/.test(execFileSync('unzip', ['-t', dir + '/s.xlsx']).toString()); } catch (e) { zipOk = false; }
ok('the .xlsx file is a valid zip', zipOk);
const part = (p) => execFileSync('unzip', ['-p', dir + '/s.xlsx', p.replace(/[[\]]/g, '\\$&')]).toString('utf8');
const sheet1 = part('xl/worksheets/sheet1.xml'), sheet2 = part('xl/worksheets/sheet2.xml');
ok('Excel has the parts a workbook needs', ['[Content_Types].xml', '_rels/.rels', 'xl/workbook.xml', 'xl/_rels/workbook.xml.rels', 'xl/styles.xml'].every((p) => part(p).startsWith('<?xml')));
ok('Excel amounts are real numbers with the money format', sheet1.includes('<v>99.98</v>') && sheet1.includes('<v>49.99</v>') && sheet1.includes('<v>23.01</v>') && /s="[23]"><v>99\.98/.test(sheet1));
ok('Excel lines sheet has every line, Polish letters intact', (sheet2.match(/<row /g) || []).length === 6 && sheet2.includes('Kubek żółty') && sheet2.includes('<v>-0</v>') === false);
ok('Excel escapes text', sheet2.includes('Etykiety, &quot;specjalne&quot;') && part('xl/workbook.xml').includes('name="Summary"'));

// ---------- PDF ----------
const require = createRequire(import.meta.url);
const PDFLib = await import(pathToFileURL(ROOT + '/assets/vendor/pdf-lib.1.17.1.esm.min.js').href);
const fontkit = require(ROOT + '/assets/vendor/fontkit.1.1.1.umd.min.js');
const deps = { PDFLib, fontkit, regular: fs.readFileSync(ROOT + '/assets/fonts/NotoSans-Regular.ttf'), bold: fs.readFileSync(ROOT + '/assets/fonts/NotoSans-Bold.ttf') };
let pdf, err = '';
try { pdf = await M.toPdf(st, (s) => (s === 'Statement' ? 'Zestawienie (zażółć gęślą jaźń)' : s), deps); } catch (e) { err = String(e); }
ok('a PDF is made with Polish letters in it', pdf && Buffer.from(pdf.slice(0, 5)).toString() === '%PDF-', err);
const back = pdf ? await PDFLib.PDFDocument.load(pdf) : null;
ok('the PDF opens again and has one page for a short statement', back?.getPageCount() === 1);
ok('the PDF embeds the whole fonts (subsetting in pdf-lib 1.17.1 drops letters) and stays under 1.5 MB', pdf && pdf.length > 500000 && pdf.length < 1500000, pdf && String(pdf.length));
ok('the PDF title names the seller and the period', back?.getTitle()?.includes('Łódzka Ceramika') && back.getTitle().includes('2026-11-01'));
const many = { ...st, closed: true, lines: Array.from({ length: 180 }, (_, i) => ({ ...st.lines[3], ref: 'WC-' + (1000 + i) })) };
const big = await PDFLib.PDFDocument.load(await M.toPdf(many, undefined, deps));
ok('a long statement continues on more pages', big.getPageCount() >= 3, String(big.getPageCount()));

fs.rmSync(dir, { recursive: true, force: true });
console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
