import { afterEach, describe, expect, it, vi } from 'vitest';
import { endDemo, startDemo, isDemo, DEMO_READONLY } from '../src/lib/demo';
import { callFn, rest, rpc, signUrls, upload } from '../src/lib/api';
import { currentSession } from '../src/lib/session';
import type { InvRow, Order } from '../src/state/warehouse';
import type { Statement } from '../../assets/money/statement.js';

// The demo (/app/demo) must never reach the server: it reads sample data and refuses every change.
describe('demo mode', () => {
  afterEach(() => { endDemo(); vi.restoreAllMocks(); });

  it('is off unless started, and ends', () => {
    expect(isDemo()).toBe(false);
    startDemo(); expect(isDemo()).toBe(true);
    endDemo(); expect(isDemo()).toBe(false);
  });

  it('reads sample data without any request, and refuses every change', async () => {
    const net = vi.spyOn(globalThis, 'fetch');
    startDemo();
    expect(currentSession()?.user.id).toBe('demo');
    const inv = await rest<InvRow[]>('v_inventory_by_product?select=sku&order=sku');
    expect(inv.length).toBeGreaterThan(3);
    const orders = await rest<Order[]>('orders?select=id&order=created_at.desc');
    expect(orders.some((o) => o.status === 'held')).toBe(true);
    const photos = await signUrls('products', inv.flatMap((p) => p.photo_paths || []));
    expect(Object.values(photos)[0]).toMatch(/^data:image\/svg\+xml/);

    await expect(rpc('create_product', { p_sku: 'X' })).rejects.toThrow(DEMO_READONLY);
    await expect(upload('products', 'a/b.jpg', new Blob(['x']), 'image/jpeg')).rejects.toThrow(DEMO_READONLY);
    const r = await callFn('request-help', { topic: 'x' });
    expect(r.ok).toBe(false);
    expect(r.data.error).toBe(DEMO_READONLY);
    expect(net).not.toHaveBeenCalled();
  });

  it('money adds up from the sample orders', async () => {
    startDemo();
    const today = new Date().toISOString().slice(0, 10);
    const st = await rpc<Statement>('seller_statement', { p_org: 'demo-org', p_from: '2000-01-01', p_to: today });
    const sales = st.lines.filter((l) => l.type === 'sale').reduce((t, l) => t + (l.gross || 0), 0);
    expect(st.totals.sales_gross).toBeCloseTo(sales, 2);
    expect(st.totals.orders_shipped).toBeGreaterThan(20);
  });
});
