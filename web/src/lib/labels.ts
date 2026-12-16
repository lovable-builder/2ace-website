import { code128Svg } from './barcode';

export type BoxLabel = { code: string; box: number; of: number; units: number; sku: string; name: string; internal: string; gtin: string | null };
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c] as string));

// One label per outer box, 100 x 150 mm, in a window the user prints. `words` carries the translated captions.
// Two barcodes, both made by 2ACE: the BOX (which box of the delivery and how many pieces are in it) and the AIN, the 2ACE Item Number
// (exactly which product this is, the same code that is on every piece, like Amazon's FNSKU). The GTIN is the seller's own code: text only.
export function labelsHtml(labels: BoxLabel[], words: { box: string; units: string; title: string; product?: string; gtin?: string }): string {
  const W = { product: words.product ?? 'AIN (2ACE Item Number)', gtin: words.gtin ?? 'GTIN' };
  const page = labels.map((l) => `<section>
<div class="cap">${esc(words.box)} ${l.box} / ${l.of} · ${esc(words.units)}: ${l.units}</div>${code128Svg(l.code, { module: 2, height: 70 })}<div class="code">${esc(l.code)}</div>
${l.internal ? `<div class="cap">${esc(W.product)}</div>${code128Svg(l.internal, { module: 2, height: 50 })}<div class="code">${esc(l.internal)}</div>` : ''}
${l.gtin ? `<div class="small">${esc(W.gtin)} ${esc(l.gtin)}</div>` : ''}
<div class="sku">${esc(l.sku)}</div><div class="nm">${esc(l.name)}</div></section>`).join('');
  return `<!doctype html><html><head><meta charset="utf-8"><title>${esc(words.title)}</title><style>
@page{size:100mm 150mm;margin:4mm}body{margin:0;font-family:Arial,sans-serif}section{page-break-after:always;padding:2mm 4mm;text-align:center}
svg{max-width:100%;height:auto;display:block;margin:0 auto}.cap{font-size:15px;font-weight:700;margin-top:3mm;margin-bottom:1mm}.code{font:700 15px monospace;margin-top:.5mm}
.sku{font-size:16px;font-weight:700;margin-top:3mm}.nm{font-size:12px}.small{font-size:12px;margin-top:2mm}
</style></head><body>${page}<script>window.onload=function(){window.print()}</script></body></html>`;
}

export function printLabels(labels: BoxLabel[], words: { box: string; units: string; title: string; product?: string; gtin?: string }) {
  const w = window.open('', '_blank');
  if (!w) return false;
  w.document.open(); w.document.write(labelsHtml(labels, words)); w.document.close();
  return true;
}

// One sticker per item, 50 x 25 mm: the AIN (2ACE Item Number) as a barcode. The warehouse moves stock only by this code, never by the product's own barcode.
export function unitLabelsHtml(l: { code: string; sku: string; name: string; gtin?: string | null }, copies: number, title: string): string {
  const n = Math.max(1, Math.min(500, Math.floor(copies) || 1));
  const one = `<section>${code128Svg(l.code, { module: 1.5, height: 36 })}<div class="code">AIN ${esc(l.code)}</div><div class="nm">${l.gtin ? 'GTIN ' + esc(l.gtin) + ' · ' : ''}${esc(l.sku)} · ${esc(l.name.length > 34 ? l.name.slice(0, 33) + '…' : l.name)}</div></section>`;
  return `<!doctype html><html><head><meta charset="utf-8"><title>${esc(title)}</title><style>
@page{size:50mm 25mm;margin:0}body{margin:0;font-family:Arial,sans-serif}section{width:50mm;height:25mm;box-sizing:border-box;padding:1.5mm 2mm;text-align:center;page-break-after:always;overflow:hidden}
svg{max-width:100%;height:11mm}.code{font:700 11px monospace;margin-top:.5mm}.nm{font-size:8px;margin-top:.5mm;white-space:nowrap;overflow:hidden}
</style></head><body>${one.repeat(n)}<script>window.onload=function(){window.print()}</script></body></html>`;
}

export function printUnitLabels(l: { code: string; sku: string; name: string; gtin?: string | null }, copies: number, title: string) {
  const w = window.open('', '_blank');
  if (!w) return false;
  w.document.open(); w.document.write(unitLabelsHtml(l, copies, title)); w.document.close();
  return true;
}
