import { describe, expect, it } from 'vitest';
import { eanModules, gtinSvg } from '../src/lib/ean';
import { labelsHtml, unitLabelsHtml } from '../src/lib/labels';

describe('GTIN barcodes (EAN)', () => {
  it('draws EAN-13 with the parity set by the first digit', () => {
    expect(eanModules('5901234123457')).toBe('101' + '0001011' + '0100111' + '0110011' + '0010011' + '0111101' + '0011101' + '01010'
      + '1100110' + '1101100' + '1000010' + '1011100' + '1001110' + '1000100' + '101');
  });
  it('draws EAN-8', () => {
    expect(eanModules('96385074')).toBe('101' + '0001011' + '0101111' + '0111101' + '0110111' + '01010' + '1001110' + '1110010' + '1000100' + '1011100' + '101');
  });
  it('reads a 12-digit UPC-A as EAN-13 with a leading zero, and is 95 modules long', () => {
    expect(eanModules('036000291452')).toBe(eanModules('0036000291452'));
    expect(eanModules('0036000291452')).toHaveLength(95);
  });
  it('falls back to Code 128 for a 14-digit GTIN, and refuses letters as EAN', () => {
    expect(eanModules('15901234123454')).toBeNull();
    expect(eanModules('ABC')).toBeNull();
    expect(gtinSvg('15901234123454')).toContain('<svg');
  });
});

describe('box label', () => {
  it('has three barcodes: the box, the 2ACE product code and the GTIN', () => {
    const h = labelsHtml([{ code: 'IN-000012-01', box: 1, of: 2, units: 100, sku: 'MUG', name: 'Mug', internal: '2A-000014', gtin: '5901234123457' }],
      { box: 'Box', units: 'Units', title: 'x', product: '2ACE product code', gtin: 'GTIN' });
    expect(h.match(/<svg/g)).toHaveLength(3);
    expect(h).toContain('Box 1 / 2 · Units: 100');
    expect(h).toContain('aria-label="2A-000014"');
    expect(h).toContain('aria-label="GTIN 5901234123457"');
  });
  it('leaves out a barcode it has no data for', () => {
    const h = labelsHtml([{ code: 'IN-1-01', box: 1, of: 1, units: 5, sku: 'S', name: 'N', internal: '2A-000001', gtin: null }], { box: 'Box', units: 'Units', title: 'x' });
    expect(h.match(/<svg/g)).toHaveLength(2);
  });
});

describe('piece label', () => {
  it('carries the 2ACE product code as a barcode and the GTIN as text', () => {
    const h = unitLabelsHtml({ code: '2A-000014', sku: 'MUG', name: 'Mug', gtin: '5901234123457' }, 1, 'x');
    expect(h.match(/<svg/g)).toHaveLength(1);
    expect(h).toContain('GTIN 5901234123457');
  });
});
