import { describe, expect, it } from 'vitest';
import { CODE128_PATTERNS, code128Svg, code128Values } from '../src/lib/barcode';
import { labelsHtml } from '../src/lib/labels';

describe('Code 128 box labels', () => {
  it('every pattern is a valid symbol: 6 bars and spaces adding up to 11 modules (the stop is 13)', () => {
    expect(CODE128_PATTERNS).toHaveLength(107);
    CODE128_PATTERNS.forEach((p, i) => expect([...p].reduce((s, c) => s + +c, 0)).toBe(i === 106 ? 13 : 11));
  });
  it('check digit: the published "PJJ123C" example is 54 in set A (start 103); set B starts at 104, so 55', () => {
    expect(code128Values('PJJ123C').slice(-2)).toEqual([55, 106]);   // check symbol, then stop
  });
  it('draws the code and refuses characters it cannot encode', () => {
    expect(code128Svg('IN-000012-01')).toMatch(/^<svg .*<rect x=/);
    expect(() => code128Values('żółw')).toThrow();
  });
  it('the label page holds one section per box with its code, number and units', () => {
    const html = labelsHtml([{ code: 'IN-000012-01', box: 1, of: 2, units: 6, sku: 'MUG', name: 'Mug <b>', internal: '2A-000001', gtin: '5901234123457' }], { box: 'Box', units: 'Units', title: 'Labels' });
    expect(html).toContain('IN-000012-01'); expect(html).toContain('Box 1 / 2'); expect(html).toContain('Units: 6'); expect(html).toContain('Mug &lt;b&gt;');
  });
});
