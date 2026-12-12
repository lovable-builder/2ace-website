import { code128Svg } from './barcode';

// The product's GTIN as the standard retail barcode: EAN-13 (13 digits, or 12-digit UPC-A with a leading 0) or EAN-8.
// A 14-digit GTIN has no EAN form; it is drawn as Code 128, which every scanner reads too.
const L = ['0001101', '0011001', '0010011', '0111101', '0100011', '0110001', '0101111', '0111011', '0110111', '0001011'];
const R = ['1110010', '1100110', '1101100', '1000010', '1011100', '1001110', '1010000', '1000100', '1001000', '1110100'];
const G = R.map((r) => r.split('').reverse().join(''));
const PARITY = ['LLLLLL', 'LLGLGG', 'LLGGLG', 'LLGGGL', 'LGLLGG', 'LGGLLG', 'LGGGLL', 'LGLGLG', 'LGLGGL', 'LGGLGL'];

// The 95 (EAN-13) or 67 (EAN-8) modules, as a string of 0 and 1. Null when the text is not 8, 12 or 13 digits.
export function eanModules(gtin: string): string | null {
  let d = gtin.replace(/\s/g, '');
  if (!/^\d+$/.test(d)) return null;
  if (d.length === 12) d = '0' + d;
  if (d.length === 13) {
    const par = PARITY[+d[0]];
    let left = '', right = '';
    for (let i = 1; i <= 6; i++) left += (par[i - 1] === 'L' ? L : G)[+d[i]];
    for (let i = 7; i <= 12; i++) right += R[+d[i]];
    return '101' + left + '01010' + right + '101';
  }
  if (d.length === 8) {
    let left = '', right = '';
    for (let i = 0; i < 4; i++) left += L[+d[i]];
    for (let i = 4; i < 8; i++) right += R[+d[i]];
    return '101' + left + '01010' + right + '101';
  }
  return null;
}

export function gtinSvg(gtin: string, opts: { module?: number; height?: number } = {}): string {
  const bits = eanModules(gtin);
  if (!bits) return code128Svg(gtin.replace(/\s/g, ''), opts);
  const m = opts.module ?? 2, h = opts.height ?? 60, quiet = 11 * m;
  let bars = '';
  for (let i = 0; i < bits.length; i++) if (bits[i] === '1') bars += `<rect x="${quiet + i * m}" y="0" width="${m}" height="${h}"/>`;
  const width = quiet * 2 + bits.length * m;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${h}" viewBox="0 0 ${width} ${h}" role="img" aria-label="GTIN ${gtin}"><rect width="${width}" height="${h}" fill="#fff"/><g fill="#000">${bars}</g></svg>`;
}
