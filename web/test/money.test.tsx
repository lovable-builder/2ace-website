import { describe, expect, it, vi } from 'vitest';
import { screen, within } from '@testing-library/react';
import { baseRoutes, callsTo, mockFetch, ORG, renderApp, signIn, text, until, type Handler } from './harness';
import { lastMonths, monthRange, thisMonth } from '../src/pages/dash/Money';

const TOTALS = { orders_shipped: 2, units_sold: 3, sales_net: 81.29, sales_vat: 18.69, sales_gross: 99.98, unpriced_lines: 1, unpriced_units: 1, refunds: 1, refunds_net: 40.64, refunds_vat: 9.35, refunds_gross: 49.99, fees_net: 18.7, fees_vat: 4.31, fees_gross: 23.01, fees_waiting_net: 18.7, fees_by_kind: { label: 14.5, handling: 4.2 }, test_fees_net: 0 };
const LINES = [
  { at: '2026-11-03T10:00:00Z', type: 'sale', ref: 'O-0001', order_ref: 'O-0001', sku: 'MUG-BLUE', name: 'Blue mug', qty: 2, net: 81.29, vat: 18.69, gross: 99.98, tax_percent: 23, kind: null, status: 'shipped' },
  { at: '2026-11-04T10:00:00Z', type: 'sale_unpriced', ref: 'O-0002', order_ref: 'O-0002', sku: 'MUG-RED', name: 'Red mug', qty: 1, net: null, vat: null, gross: null, tax_percent: null, kind: null, status: 'shipped' },
  { at: '2026-11-05T10:00:00Z', type: 'refund', ref: 'RF-9', order_ref: 'O-0001', sku: 'MUG-BLUE', name: 'Blue mug', qty: 1, net: -40.64, vat: -9.35, gross: -49.99, tax_percent: 23, kind: null, status: null },
  { at: '2026-11-03T11:00:00Z', type: 'fee', ref: 'O-0001', order_ref: 'O-0001', sku: null, name: null, qty: null, net: 14.5, vat: 3.34, gross: 17.84, tax_percent: 23, kind: 'label', status: 'pending' },
];
const ST = (o: object = {}) => ({ org: { name: 'Acme sp. z o.o.' }, from: '2026-11-01', to: '2026-11-30', totals: TOTALS, lines: LINES, lines_total: 4, lines_truncated: false, closed: false, ...o });
const args = (m: string) => { const r = monthRange(m); return { p_org: 'o1', p_from: r.from, p_to: r.to }; };
const MONTHS = lastMonths(12).reverse().map((m, i) => ({ month: m, sales_gross: i * 100, refunds_gross: 0, fees_gross: i * 10, orders_shipped: i }));

function app(extra: Record<string, Handler> = {}, role = 'owner') {
  signIn();
  return { calls: mockFetch({
    ...baseRoutes({ org: { ...ORG, role } }),
    'POST /rest/v1/rpc/seller_statement': (c) => ST({ from: c.body.p_from, to: c.body.p_to }),
    'POST /rest/v1/rpc/seller_money_months': () => MONTHS,
    'POST /functions/v1/my-invoices': () => ({ invoices: [{ id: 'in_1', number: '2ACE-0007', created: 1764547200, status: 'paid', total: 2301, hosted_invoice_url: 'https://invoice.stripe.com/x', invoice_pdf: null }] }),
    ...extra,
  }), ...renderApp('/dashboard/money') };
}

describe('money tab', () => {
  it('month helpers use Polish calendar months', () => {
    expect(monthRange('2026-02')).toEqual({ from: '2026-02-01', to: '2026-02-28' });
    expect(monthRange('2028-02')).toEqual({ from: '2028-02-01', to: '2028-02-29' });
    expect(lastMonths(3, '2026-01')).toEqual(['2026-01', '2025-12', '2025-11']);
    expect(thisMonth()).toMatch(/^\d{4}-\d{2}$/);
  });

  it('shows this month: tiles, summary, fees by type, every line, invoices, and never an amount owed or our costs', async () => {
    const { calls } = app();
    await until(() => expect(text()).toContain('Sales after refunds'));
    const st = callsTo(calls, 'POST /rest/v1/rpc/seller_statement');
    expect(st[0].body).toEqual(args(thisMonth()));
    expect(text()).toContain('Sold99,98 zł3 units, incl. VAT');
    expect(text()).toContain('Refunded49,99 zł1 refunds, incl. VAT');
    expect(text()).toContain('2ACE fees23,01 zł18,70 zł + 4,31 zł VAT');
    expect(text()).toContain('Sold lines without a recorded price: 1.');
    expect(text()).toContain('Shipping label14,50 zł + VAT');
    expect(text()).toContain('not recorded');
    expect(text()).toContain('2ACE-0007');
    expect(text()).toContain('23,01 zł');
    expect(text().toLowerCase()).not.toMatch(/owed|payout|markup|margin|cost price/);
  });

  it('filters the lines and switches period', async () => {
    const { calls, user } = app();
    await until(() => expect(text()).toContain('Every line'));
    const rows = () => document.querySelectorAll('.card:has(.chip) tbody tr').length;
    expect(rows()).toBe(4);
    await user.click(screen.getByRole('button', { name: 'Refunds' }));
    expect(rows()).toBe(1);
    await user.click(screen.getByRole('button', { name: 'Fees' }));
    expect(rows()).toBe(1);
    const prev = lastMonths(2)[1];
    await user.selectOptions(screen.getByRole('combobox', { name: 'Period' }), prev);
    await until(() => expect(callsTo(calls, 'POST /rest/v1/rpc/seller_statement').at(-1)!.body).toEqual(args(prev)));
  });

  it('a month in the chart opens that month; the chart has a table view', async () => {
    const { calls, user } = app();
    await until(() => expect(text()).toContain('Last 12 months'));
    const m = MONTHS[3];
    await user.click(screen.getAllByRole('button', { name: new RegExp('sold ' + (300).toFixed(2).replace('.', ',')) })[0]);
    await until(() => expect(callsTo(calls, 'POST /rest/v1/rpc/seller_statement').at(-1)!.body).toEqual(args(m.month)));
    const table = document.querySelector('details table') as HTMLElement;
    expect(within(table).getAllByRole('row')).toHaveLength(13);
  });

  it('a closed month says so', async () => {
    app({ 'POST /rest/v1/rpc/seller_statement': () => ST({ closed: true }) });
    await until(() => expect(text()).toContain('This month is closed. These numbers will not change.'));
  });

  it('downloads the CSV and Excel files made from the same statement', async () => {
    const blobs: Blob[] = [];
    Object.assign(URL, { createObjectURL: vi.fn((b: Blob) => { blobs.push(b); return 'blob:x'; }), revokeObjectURL: vi.fn() });
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    const { user } = app();
    await until(() => expect(screen.getByRole('button', { name: 'CSV' })).toBeEnabled());
    await user.click(screen.getByRole('button', { name: 'CSV' }));
    const csv = await blobs[0].text();
    expect(csv).toContain('Date,Type,Reference,Order,SKU,Description,Qty,Net,VAT %,VAT,Gross,Status');
    expect(csv).toContain('Refund,RF-9,O-0001,MUG-BLUE,Blue mug,1,-40.64,23.00,-9.35,-49.99,');
    await user.click(screen.getByRole('button', { name: 'Excel' }));
    const x = new Uint8Array(await blobs[1].arrayBuffer());
    expect([x[0], x[1]]).toEqual([0x50, 0x4b]);   // a zip, as every .xlsx is
    expect(click).toHaveBeenCalledTimes(2);
  });

  it('people without the owner or finance role are told who can see money, and nothing is loaded', async () => {
    const { calls } = app({}, 'operations');
    await until(() => expect(text()).toContain('For the account owner and finance'));
    expect(callsTo(calls, 'POST /rest/v1/rpc/seller_statement')).toHaveLength(0);
    expect(callsTo(calls, 'POST /functions/v1/my-invoices')).toHaveLength(0);
  });

  it('the overview shows this month for the owner and opens the Money tab', async () => {
    signIn();
    mockFetch({ ...baseRoutes(), 'POST /rest/v1/rpc/seller_statement': (c) => ST({ from: c.body.p_from, to: c.body.p_to }) });
    const { user } = renderApp('/dashboard');
    await until(() => expect(text()).toContain('This month'));
    // Same totals as the Money tab: units and złoty, and why some units have no amount.
    expect(text()).toContain('Sold3 units · 99,98 zł');
    expect(text()).toContain('1 units were sold without a recorded price, so they are not in the amount.');
    expect(text()).toContain('49,99 zł');
    await user.click(screen.getByRole('button', { name: 'Open Money' }));
    await until(() => expect(screen.getByRole('heading', { level: 1, name: 'Money' })).toBeInTheDocument());
  });
});
