import { code128Svg } from './barcode';

export type BoxLabel = { code: string; box: number; of: number; units: number; sku: string; name: string; internal: string; gtin: string | null };
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c] as string));

// One label per outer box, 100 x 150 mm, in a window the user prints. `words` carries the translated captions.
export function labelsHtml(labels: BoxLabel[], words: { box: string; units: string; title: string }): string {
  const page = labels.map((l) => `<section><div class="code">${esc(l.code)}</div>${code128Svg(l.code, { module: 2, height: 90 })}
<div class="big">${esc(words.box)} ${l.box} / ${l.of}</div><div class="big">${esc(words.units)}: ${l.units}</div>
<div class="sku">${esc(l.sku)}</div><div>${esc(l.name)}</div><div class="small">${esc(l.internal)}${l.gtin ? ' · GTIN ' + esc(l.gtin) : ''}</div></section>`).join('');
  return `<!doctype html><html><head><meta charset="utf-8"><title>${esc(words.title)}</title><style>
@page{size:100mm 150mm;margin:5mm}body{margin:0;font-family:Arial,sans-serif}section{page-break-after:always;padding:6mm;text-align:center}
svg{max-width:100%;height:auto}.code{font:700 22px monospace;margin-bottom:4mm}.big{font-size:20px;font-weight:700;margin-top:4mm}.sku{font-size:18px;margin-top:5mm}.small{font-size:12px;color:#333;margin-top:2mm}
</style></head><body>${page}<script>window.onload=function(){window.print()}</script></body></html>`;
}

export function printLabels(labels: BoxLabel[], words: { box: string; units: string; title: string }) {
  const w = window.open('', '_blank');
  if (!w) return false;
  w.document.open(); w.document.write(labelsHtml(labels, words)); w.document.close();
  return true;
}

// One sticker per item, 50 x 25 mm: the 2ACE code as a barcode. It tells the warehouse whose item this is, whatever the product's own barcode says.
export function unitLabelsHtml(l: { code: string; sku: string; name: string }, copies: number, title: string): string {
  const n = Math.max(1, Math.min(500, Math.floor(copies) || 1));
  const one = `<section>${code128Svg(l.code, { module: 1.5, height: 36 })}<div class="code">${esc(l.code)}</div><div class="nm">${esc(l.sku)} · ${esc(l.name.length > 34 ? l.name.slice(0, 33) + '…' : l.name)}</div></section>`;
  return `<!doctype html><html><head><meta charset="utf-8"><title>${esc(title)}</title><style>
@page{size:50mm 25mm;margin:0}body{margin:0;font-family:Arial,sans-serif}section{width:50mm;height:25mm;box-sizing:border-box;padding:1.5mm 2mm;text-align:center;page-break-after:always;overflow:hidden}
svg{max-width:100%;height:11mm}.code{font:700 11px monospace;margin-top:.5mm}.nm{font-size:8px;margin-top:.5mm;white-space:nowrap;overflow:hidden}
</style></head><body>${one.repeat(n)}<script>window.onload=function(){window.print()}</script></body></html>`;
}

export function printUnitLabels(l: { code: string; sku: string; name: string }, copies: number, title: string) {
  const w = window.open('', '_blank');
  if (!w) return false;
  w.document.open(); w.document.write(unitLabelsHtml(l, copies, title)); w.document.close();
  return true;
}
