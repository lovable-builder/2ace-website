import { describe, expect, it } from 'vitest';
import { unitLabelsHtml } from '../src/lib/labels';

describe('2ACE unit labels', () => {
  const l = { code: '2A-000123', sku: 'MUG-BLUE', name: 'Blue mug' };
  it('prints one section per copy, 50 x 25 mm, with the code as text and barcode', () => {
    const h = unitLabelsHtml(l, 3, 'Labels');
    expect(h.match(/<section>/g)).toHaveLength(3);
    expect(h).toContain('size:50mm 25mm');
    expect(h).toContain('2A-000123');
    expect(h).toContain('<svg');
    expect(h).toContain('MUG-BLUE');
  });
  it('keeps the number of labels between 1 and 500', () => {
    expect(unitLabelsHtml(l, 0, 'x').match(/<section>/g)).toHaveLength(1);
    expect(unitLabelsHtml(l, 9999, 'x').match(/<section>/g)).toHaveLength(500);
    expect(unitLabelsHtml(l, NaN, 'x').match(/<section>/g)).toHaveLength(1);
  });
  it('never turns product text into markup', () => {
    const h = unitLabelsHtml({ code: '2A-000001', sku: '<b>X</b>', name: '<img src=x onerror=alert(1)>' }, 1, '<script>');
    expect(h).not.toContain('<img');
    expect(h).not.toContain('<b>X');
    expect(h).toContain('&lt;img');
  });
  it('shortens a very long name so the label stays tidy', () => {
    expect(unitLabelsHtml({ ...l, name: 'A'.repeat(80) }, 1, 'x')).toContain('…');
  });
});
