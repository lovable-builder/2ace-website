// A seller's money statement as rows, and as CSV, Excel (.xlsx) and PDF files. One module for the customer app (/app, bundled)
// and the staff admin (loaded as it is), so every screen and every file shows the same numbers. The numbers come from the
// database function seller_statement; nothing here adds anything up except what the statement already holds.
// Text is English; pass t() to translate. Money is written the Polish way (1 234,56 zł) in every language, as on the site.
// No library is needed for CSV and Excel. The PDF uses pdf-lib and fontkit (assets/vendor, loaded only when a PDF is made)
// and Noto Sans (assets/fonts) so Polish letters print correctly.

// Every English text used below, so translations can be checked.
export const LABELS = [
  'Statement', 'Statement, not an invoice. Amounts in PLN.', 'Period', 'Prepared', 'VAT ID', 'Page {n} of {m}', 'Summary', 'Lines',
  'Sales', 'Refunds', 'Sales after refunds', '2ACE fees', 'Net', 'VAT', 'Gross', 'Orders shipped', 'Units sold',
  'Lines without a recorded price', 'Not charged (test period)', 'Fees by type', 'Waiting for the next invoice',
  'Date', 'Type', 'Reference', 'Order', 'SKU', 'Description', 'Qty', 'VAT %', 'Status',
  'Sale', 'Sale (price not recorded)', 'Refund', 'Shipping label', 'Shipping adjustment', 'Pick and pack', 'Return handling',
  'Return label', 'Credit', 'Service', 'Storage', 'Shipped', 'On an invoice', 'Paid', 'Not charged',
  'This month is closed. These numbers will not change.', 'The list is cut at the first 5000 lines. Choose a shorter period to see all of them.',
];
export const KIND = { label: 'Shipping label', adjustment: 'Shipping adjustment', handling: 'Pick and pack', return_handling: 'Return handling', return_label: 'Return label', credit: 'Credit', service: 'Service', storage: 'Storage' };
const TYPE = { sale: 'Sale', sale_unpriced: 'Sale (price not recorded)', refund: 'Refund' };
const STATUS = { shipped: 'Shipped', pending: 'Waiting for the next invoice', queued: 'On an invoice', invoiced: 'On an invoice', paid: 'Paid', test: 'Not charged' };

const id = (s) => s;
const fill = (s, v) => s.replace(/\{(\w+)\}/g, (m, k) => (v && v[k] !== undefined ? String(v[k]) : m));
const n2 = (v) => (v === null || v === undefined || v === '' ? null : Math.round(Number(v) * 100) / 100);
// 1 234,56 zł (a non-breaking space between thousands).
export const zl = (v, unit = true) => {
  const x = n2(v);
  if (x === null) return '';
  const [i, d] = Math.abs(x).toFixed(2).split('.');
  return (x < 0 ? '-' : '') + i.replace(/\B(?=(\d{3})+(?!\d))/g, ' ') + ',' + d + (unit ? ' zł' : '');
};
// The calendar day in Poland, 2026-11-30, whatever the computer's own time zone.
export const day = (iso) => {
  if (!iso) return '';
  const p = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Warsaw', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date(iso));
  const g = (k) => p.find((x) => x.type === k)?.value || '';
  return g('year') + '-' + g('month') + '-' + g('day');
};

export function typeLabel(l, t = id) { return t(l.type === 'fee' || l.type === 'fee_test' ? KIND[l.kind] || l.kind : TYPE[l.type] || l.type); }
export function statusLabel(l, t = id) { return l.status ? t(STATUS[l.status] || l.status) : ''; }

// [label, net, vat, gross] rows for the summary, in the order every file shows them. No "amount owed" line: payouts are not decided.
export function summary(st, t = id) {
  const s = st.totals || {};
  const after = (k) => n2(Number(s['sales_' + k] || 0) - Number(s['refunds_' + k] || 0));
  const rows = [
    { label: t('Sales'), net: n2(s.sales_net), vat: n2(s.sales_vat), gross: n2(s.sales_gross) },
    { label: t('Refunds'), net: n2(-s.refunds_net || 0), vat: n2(-s.refunds_vat || 0), gross: n2(-s.refunds_gross || 0) },
    { label: t('Sales after refunds'), net: after('net'), vat: after('vat'), gross: after('gross'), strong: true },
    { label: t('2ACE fees'), net: n2(s.fees_net), vat: n2(s.fees_vat), gross: n2(s.fees_gross), strong: true },
  ];
  const facts = [
    [t('Orders shipped'), String(s.orders_shipped ?? 0)],
    [t('Units sold'), String(Number(s.units_sold ?? 0))],
    [t('Lines without a recorded price'), String(s.unpriced_lines ?? 0)],
    [t('Waiting for the next invoice'), zl(s.fees_waiting_net) + ' + ' + t('VAT')],
    [t('Not charged (test period)'), zl(s.test_fees_net)],
  ];
  const kinds = Object.entries(s.fees_by_kind || {}).sort((a, b) => Number(b[1]) - Number(a[1])).map(([k, v]) => [t(KIND[k] || k), n2(v)]);
  return { rows, facts, kinds };
}

export const LINE_HEAD = ['Date', 'Type', 'Reference', 'Order', 'SKU', 'Description', 'Qty', 'Net', 'VAT %', 'VAT', 'Gross', 'Status'];
export function lineRows(st, t = id) {
  return (st.lines || []).map((l) => [day(l.at), typeLabel(l, t), l.ref || '', l.order_ref && l.order_ref !== l.ref ? l.order_ref : '', l.sku || '', l.name || '',
    l.qty === null || l.qty === undefined ? null : Number(l.qty), n2(l.net), n2(l.tax_percent), n2(l.vat), n2(l.gross), statusLabel(l, t)]);
}

export function fileName(st, ext) {
  const who = String(st.org?.name || 'seller').replace(/ł/g, 'l').replace(/Ł/g, 'L').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^\w-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'seller';
  return `2ACE-statement-${who}-${st.from}_${st.to}.${ext}`;
}

// ---------- CSV: comma separated, dot decimals, UTF-8 with a BOM so Excel reads Polish letters ----------
export function toCsv(st, t = id) {
  const q = (v) => (v === null || v === undefined ? '' : typeof v === 'number' ? String(v) : /[",\n\r]/.test(String(v)) ? '"' + String(v).replace(/"/g, '""') + '"' : String(v));
  const out = [LINE_HEAD.map((h) => q(t(h))).join(',')];
  for (const r of lineRows(st, t)) out.push(r.map((v, i) => (i >= 7 && i <= 10 && v !== null ? Number(v).toFixed(2) : q(v))).join(','));
  return '﻿' + out.join('\r\n') + '\r\n';
}

// ---------- Excel (.xlsx): a zip of XML parts, written by hand, with real number cells ----------
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '');
const colName = (i) => { let s = ''; for (i += 1; i > 0; i = Math.floor((i - 1) / 26)) s = String.fromCharCode(65 + ((i - 1) % 26)) + s; return s; };
// style 0 normal, 1 bold, 2 money, 3 bold money
function sheetXml(rows, widths, freeze = false) {
  // A row with nothing in it is left out (its number stays free): some readers stop at an empty <row>.
  const body = rows.map((r, ri) => (r.cells.every((v) => v === null || v === undefined || v === '') ? '' : '<row r="' + (ri + 1) + '">' + r.cells.map((v, ci) => {
    const ref = colName(ci) + (ri + 1);
    // Column A is always written, even empty: Quick Look stops drawing the sheet at a row that starts later.
    if (v === null || v === undefined || v === '') return ci === 0 ? `<c r="${ref}" s="${r.bold ? 1 : 0}" t="inlineStr"><is><t></t></is></c>` : '';
    const money = r.money && r.money.includes(ci);
    const s = (r.bold ? 1 : 0) + (money ? 2 : 0);
    return typeof v === 'number' ? `<c r="${ref}" s="${s}"><v>${v}</v></c>` : `<c r="${ref}" s="${s}" t="inlineStr"><is><t xml:space="preserve">${esc(v)}</t></is></c>`;
  }).join('') + '</row>')).join('');
  const cols = '<cols>' + widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join('') + '</cols>';
  return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
    + (freeze ? '<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>' : '')
    + cols + '<sheetData>' + body + '</sheetData></worksheet>';
}

export function toXlsx(st, t = id) {
  const sm = summary(st, t);
  const sum = [
    { cells: [t('Statement') + ': ' + (st.org?.name || ''), '', '', ''], bold: true },
    { cells: [t('Period'), st.from + ' – ' + st.to] },
    { cells: [t('Statement, not an invoice. Amounts in PLN.')] },
    { cells: [] },
    { cells: ['', t('Net'), t('VAT'), t('Gross')], bold: true },
    ...sm.rows.map((r) => ({ cells: [r.label, r.net, r.vat, r.gross], money: [1, 2, 3], bold: !!r.strong })),
    { cells: [] },
    ...sm.facts.map(([k, v]) => ({ cells: [k, v] })),
    { cells: [] },
    { cells: [t('Fees by type'), t('Net')], bold: true },
    ...sm.kinds.map(([k, v]) => ({ cells: [k, v], money: [1] })),
  ];
  const lines = [{ cells: LINE_HEAD.map((h) => t(h)), bold: true }, ...lineRows(st, t).map((r) => ({ cells: r, money: [7, 9, 10] }))];
  const files = {
    '[Content_Types].xml': '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/worksheets/sheet2.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>',
    '_rels/.rels': '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>',
    'xl/workbook.xml': '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>'
      + `<sheet name="${esc(t('Summary').slice(0, 31))}" sheetId="1" r:id="rId1"/><sheet name="${esc(t('Lines').slice(0, 31))}" sheetId="2" r:id="rId2"/></sheets></workbook>`,
    'xl/_rels/workbook.xml.rels': '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/><Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>',
    'xl/styles.xml': '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><numFmts count="1"><numFmt numFmtId="164" formatCode="#,##0.00"/></numFmts><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border/></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="4"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/><xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/><xf numFmtId="164" fontId="1" fillId="0" borderId="0" xfId="0" applyNumberFormat="1" applyFont="1"/></cellXfs></styleSheet>',
    'xl/worksheets/sheet1.xml': sheetXml(sum, [34, 16, 14, 16]),
    'xl/worksheets/sheet2.xml': sheetXml(lines, [12, 22, 18, 14, 14, 32, 7, 12, 8, 11, 12, 22], true),
  };
  return zip(files);
}

// A zip with stored (uncompressed) entries: enough for .xlsx and readable by Excel, Numbers, LibreOffice and Google Sheets.
const CRC = (() => { const tb = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; tb[n] = c >>> 0; } return tb; })();
const crc32 = (b) => { let c = 0xffffffff; for (let i = 0; i < b.length; i++) c = CRC[(c ^ b[i]) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
export function zip(files) {
  const enc = new TextEncoder(), parts = [], central = [];
  let offset = 0;
  const d = new Date(), dosTime = (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1), dosDate = ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
  for (const [name, text] of Object.entries(files)) {
    const nm = enc.encode(name), data = typeof text === 'string' ? enc.encode(text) : text, crc = crc32(data);
    const h = new DataView(new ArrayBuffer(30));
    h.setUint32(0, 0x04034b50, true); h.setUint16(4, 20, true); h.setUint16(6, 0x0800, true); h.setUint16(8, 0, true); h.setUint16(10, dosTime, true); h.setUint16(12, dosDate, true);
    h.setUint32(14, crc, true); h.setUint32(18, data.length, true); h.setUint32(22, data.length, true); h.setUint16(26, nm.length, true); h.setUint16(28, 0, true);
    const c = new DataView(new ArrayBuffer(46));
    c.setUint32(0, 0x02014b50, true); c.setUint16(4, 20, true); c.setUint16(6, 20, true); c.setUint16(8, 0x0800, true); c.setUint16(10, 0, true); c.setUint16(12, dosTime, true); c.setUint16(14, dosDate, true);
    c.setUint32(16, crc, true); c.setUint32(20, data.length, true); c.setUint32(24, data.length, true); c.setUint16(28, nm.length, true); c.setUint32(42, offset, true);
    parts.push(new Uint8Array(h.buffer), nm, data); central.push(new Uint8Array(c.buffer), nm);
    offset += 30 + nm.length + data.length;
  }
  const size = central.reduce((s, p) => s + p.length, 0), e = new DataView(new ArrayBuffer(22)), count = Object.keys(files).length;
  e.setUint32(0, 0x06054b50, true); e.setUint16(8, count, true); e.setUint16(10, count, true); e.setUint32(12, size, true); e.setUint32(16, offset, true);
  const all = [...parts, ...central, new Uint8Array(e.buffer)], out = new Uint8Array(all.reduce((s, p) => s + p.length, 0));
  let at = 0; for (const p of all) { out.set(p, at); at += p.length; }
  return out;
}

// ---------- PDF (A4), with the company header, the summary, fees by type and every line ----------
// deps (for tests): { PDFLib, fontkit, regular, bold } where regular and bold are the font bytes.
export async function toPdf(st, t = id, deps = {}) {
  // Paths held in variables, so the app's bundler leaves them alone: the browser loads them from the site only when a PDF is made.
  const PDF_LIB = '/assets/vendor/pdf-lib.1.17.1.esm.min.js', FONTKIT = '/assets/vendor/fontkit.1.1.1.umd.min.js';
  const PDFLib = deps.PDFLib || (await import(/* @vite-ignore */ PDF_LIB));
  if (!deps.fontkit && !globalThis.fontkit) await import(/* @vite-ignore */ FONTKIT);
  const fontkit = deps.fontkit || globalThis.fontkit;
  const fetchBytes = async (u) => { const r = await fetch(u); if (!r.ok) throw new Error('Could not load ' + u); return new Uint8Array(await r.arrayBuffer()); };
  const [regBytes, boldBytes] = await Promise.all([deps.regular || fetchBytes('/assets/fonts/NotoSans-Regular.ttf'), deps.bold || fetchBytes('/assets/fonts/NotoSans-Bold.ttf')]);
  const { PDFDocument, rgb } = PDFLib;
  const doc = await PDFDocument.create();
  doc.registerFontkit(fontkit);
  // Whole fonts: pdf-lib 1.17.1 subsetting drops letters from Noto Sans (a known bug), and the file stays a few hundred kB.
  const reg = await doc.embedFont(regBytes), bold = await doc.embedFont(boldBytes);
  doc.setTitle(t('Statement') + ' ' + (st.org?.name || '') + ' ' + st.from + ' – ' + st.to); doc.setAuthor('2ACE sp. z o.o.'); doc.setCreator('2ace.pl');
  const W = 595.28, H = 841.89, M = 40, ink = rgb(0.043, 0.047, 0.055), grey = rgb(0.42, 0.42, 0.44), line = rgb(0.86, 0.86, 0.84);
  const pages = []; let page, y;
  const newPage = () => { page = doc.addPage([W, H]); pages.push(page); y = H - M; };
  const text = (s, x, size = 9, f = reg, color = ink) => page.drawText(String(s ?? ''), { x, y, size, font: f, color });
  const right = (s, xr, size = 9, f = reg) => { const v = String(s ?? ''); page.drawText(v, { x: xr - f.widthOfTextAtSize(v, size), y, size, font: f, color: ink }); };
  const fit = (s, w, size = 8, f = reg) => { let v = String(s ?? ''); if (f.widthOfTextAtSize(v, size) <= w) return v; while (v && f.widthOfTextAtSize(v + '…', size) > w) v = v.slice(0, -1); return v + '…'; };
  const rule = () => page.drawLine({ start: { x: M, y: y - 4 }, end: { x: W - M, y: y - 4 }, thickness: 0.6, color: line });
  const need = (h) => { if (y - h < M + 24) { newPage(); return true; } return false; };

  newPage();
  text('2ACE', M, 20, bold); right(t('Statement'), W - M, 16, bold); y -= 26;
  text(st.org?.name || '', M, 11, bold); right(t('Period') + ': ' + st.from + ' – ' + st.to, W - M, 9); y -= 14;
  const addr = [st.org?.address_line, [st.org?.postal_code, st.org?.city].filter(Boolean).join(' '), st.org?.country].filter(Boolean).join(', ');
  if (addr) text(addr, M, 9, reg, grey);
  right(t('Prepared') + ': ' + day(st.generated_at || new Date().toISOString()), W - M, 9); y -= 13;
  if (st.org?.vat_id) { text(t('VAT ID') + ': ' + st.org.vat_id, M, 9, reg, grey); y -= 13; }
  text(t('Statement, not an invoice. Amounts in PLN.'), M, 9, reg, grey); y -= 13;
  if (st.closed) { text(t('This month is closed. These numbers will not change.'), M, 9, reg, grey); y -= 13; }
  y -= 12;

  const sm = summary(st, t), cN = W - M - 190, cV = W - M - 95, cG = W - M;
  text(t('Summary'), M, 12, bold); y -= 18;
  text('', M); right(t('Net'), cN, 8, bold); right(t('VAT'), cV, 8, bold); right(t('Gross'), cG, 8, bold); rule(); y -= 16;
  for (const r of sm.rows) { const f = r.strong ? bold : reg; text(r.label, M, 10, f); right(zl(r.net), cN, 10, f); right(zl(r.vat), cV, 10, f); right(zl(r.gross), cG, 10, f); rule(); y -= 16; }
  y -= 6;
  for (const [k, v] of sm.facts) { text(k, M, 9, reg, grey); right(v, cG, 9); y -= 13; }
  if (sm.kinds.length) {
    y -= 10; text(t('Fees by type'), M, 11, bold); right(t('Net'), cG, 8, bold); rule(); y -= 15;
    for (const [k, v] of sm.kinds) { text(k, M, 9); right(zl(v), cG, 9); y -= 13; }
  }

  // The lines, as many pages as needed, with the column heads repeated.
  const cols = [[M, 50, 'Date'], [M + 52, 78, 'Type'], [M + 132, 70, 'Reference'], [M + 204, 46, 'SKU'], [M + 252, 96, 'Description'], [W - M - 150, 0, 'Qty', 'r'], [W - M - 100, 0, 'Net', 'r'], [W - M - 50, 0, 'VAT', 'r'], [W - M, 0, 'Gross', 'r']];
  const head = () => { for (const [x, , h, a] of cols) (a ? right(t(h), x, 7.5, bold) : text(t(h), x, 7.5, bold)); rule(); y -= 13; };
  y -= 16; need(80); text(t('Lines'), M, 12, bold); y -= 18; head();
  for (const r of lineRows(st, t)) {
    if (need(12)) head();
    const v = [r[0], r[1], r[2], r[4], r[5], r[6] === null ? '' : String(r[6]), zl(r[7], false), zl(r[9], false), zl(r[10], false)];
    cols.forEach(([x, w, , a], i) => (a ? right(v[i], x, 7.5) : text(fit(v[i], w, 7.5), x, 7.5)));
    y -= 11;
  }
  if (st.lines_truncated) { y -= 6; need(12); text(t('The list is cut at the first 5000 lines. Choose a shorter period to see all of them.'), M, 8, reg, grey); }

  pages.forEach((p, i) => {
    const s = fill(t('Page {n} of {m}'), { n: i + 1, m: pages.length }), foot = '2ACE sp. z o.o. · 2ace.pl';
    p.drawText(foot, { x: M, y: 22, size: 7.5, font: reg, color: grey });
    p.drawText(s, { x: W - M - reg.widthOfTextAtSize(s, 7.5), y: 22, size: 7.5, font: reg, color: grey });
  });
  return doc.save();
}

// Hands a made file to the browser as a download.
export function download(data, name, type) {
  const url = URL.createObjectURL(new Blob([data], { type }));
  const a = document.createElement('a');
  a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}
export const MIME = { csv: 'text/csv;charset=utf-8', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', pdf: 'application/pdf' };
