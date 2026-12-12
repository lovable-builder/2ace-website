import { describe, expect, it } from 'vitest';
import { labelsHtml, unitLabelsHtml } from '../src/lib/labels';

describe('box label', () => {
  it('has two barcodes, the box and the 2ACE product code; the GTIN is text only', () => {
    const h = labelsHtml([{ code: 'IN-000012-01', box: 1, of: 2, units: 100, sku: 'MUG', name: 'Mug', internal: '2A-000014', gtin: '5901234123457' }],
      { box: 'Box', units: 'Units', title: 'x', product: '2ACE product code', gtin: 'GTIN' });
    expect(h.match(/<svg/g)).toHaveLength(2);
    expect(h).toContain('Box 1 / 2 · Units: 100');
    expect(h).toContain('aria-label="2A-000014"');
    expect(h).not.toContain('aria-label="GTIN');
    expect(h).toContain('GTIN 5901234123457');
  });
  it('leaves out the product barcode when there is no code', () => {
    const h = labelsHtml([{ code: 'IN-1-01', box: 1, of: 1, units: 5, sku: 'S', name: 'N', internal: '', gtin: null }], { box: 'Box', units: 'Units', title: 'x' });
    expect(h.match(/<svg/g)).toHaveLength(1);
  });
});

describe('piece label', () => {
  it('carries the 2ACE product code as a barcode and the GTIN as text', () => {
    const h = unitLabelsHtml({ code: '2A-000014', sku: 'MUG', name: 'Mug', gtin: '5901234123457' }, 1, 'x');
    expect(h.match(/<svg/g)).toHaveLength(1);
    expect(h).toContain('GTIN 5901234123457');
  });
});
