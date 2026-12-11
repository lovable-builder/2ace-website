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
