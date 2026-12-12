import { periodLabel, previousPeriod, runBilling, validPeriod, type RunDeps, type BillingOrg } from './billingRun.ts';
import type { Line } from './usageBilling.ts';

let fails = 0;
const eq = (a: unknown, b: unknown, m: string) => { const x = JSON.stringify(a), y = JSON.stringify(b); if (x !== y) { fails++; console.error('FAIL', m, '\n  got ', x, '\n  want', y); } };
const L = (kind: string, count: number, net_cents: number, note: string | null = null): Line => ({ kind, note, count, net_cents });
const O = (id: string, over: Partial<BillingOrg> = {}): BillingOrg => ({ id, name: 'Org ' + id, stripe_customer_id: 'cus_' + id, ...over });

function rig(o: { orgs?: BillingOrg[]; lines?: Line[]; total?: number; work?: boolean; items?: number; fail?: string } = {}) {
  const log: string[] = []; const items: { amount: number; description: string; key: string }[] = [];
  const d: RunDeps = {
    orgs: async (only) => (o.orgs ?? [O('a')]).filter((x) => !only || x.id === only),
    writeStorage: async (id, p) => { log.push(`storage ${id} ${p}`); return { created: true }; },
    hasWork: async () => o.work ?? true,
    itemCount: async () => o.items ?? 0,
    ensureCustomer: async (org) => { if (o.fail === 'customer') throw new Error('Stripe is down'); log.push('customer ' + org.id); return org.stripe_customer_id ?? 'cus_new'; },
    createInvoice: async (p) => { log.push(`invoice ${p.orgId} ${p.idempotencyKey} | ${p.description}`); return { id: 'in_' + p.orgId }; },
    prepare: async (_o, inv) => { log.push('prepare ' + inv); const lines = o.lines ?? [L('storage', 1, 30000, 'Storage, November 2026 (2 shelf bays, 3.4 m³, 30 of 30 days)'), L('service', 12, 720, 'Relabelling or kitting'), L('handling', 5, 2100)]; return { lines, total_cents: o.total ?? lines.reduce((a, l) => a + l.net_cents, 0) }; },
    createItem: async (p) => { items.push({ amount: p.amount, description: p.description, key: p.idempotencyKey }); },
    deleteDraft: async (id) => { log.push('delete ' + id); },
  };
  return { d, log, items };
}

eq(validPeriod('2026-11') && validPeriod('2027-01') && !validPeriod('2026-13') && !validPeriod('2026-1') && !validPeriod(202611), true, 'period shape');
eq(periodLabel('2026-11'), 'November 2026', 'label');
eq(previousPeriod(new Date('2026-12-01T09:00:00Z')), '2026-11', 'on 1 Dec the run bills November');
eq(previousPeriod(new Date('2027-01-01T09:00:00Z')), '2026-12', 'across the year end');
eq(previousPeriod(new Date('2026-12-31T23:30:00Z')), '2026-12', 'near midnight UTC on 31 Dec it is already January in Warsaw');

{ const r = rig(); const out = await runBilling(r.d, '2026-11');
  eq(out.results.map((x) => [x.status, x.invoice_id, x.lines, x.total_cents]), [['invoice', 'in_a', 3, 32820]], 'one invoice with its lines and total');
  eq(r.log, ['storage a 2026-11', 'customer a', 'invoice a bill-a-2026-11 | 2ACE: storage and services, November 2026', 'prepare in_a'], 'the order of steps: storage charge first, then the invoice');
  eq(r.items.map((i) => [i.amount, i.description]), [[30000, 'Storage, November 2026 (2 shelf bays, 3.4 m³, 30 of 30 days)'], [720, 'Relabelling or kitting × 12'], [2100, 'Pick and pack (5 orders)']], 'readable lines'); }
{ const r = rig({ work: false }); const out = await runBilling(r.d, '2026-11'); eq([out.results[0].status, r.log.includes('customer a'), r.log.some((x) => x.startsWith('invoice'))], ['nothing', false, false], 'nothing to bill: no Stripe customer, no invoice'); }
{ const r = rig({ lines: [L('label', 0, 0)] }); const out = await runBilling(r.d, '2026-11'); eq([out.results[0].status, r.log.includes('delete in_a'), r.items.length], ['nothing', true, 0], 'only zero lines: the empty draft is removed'); }
{ const r = rig({ lines: [L('storage', 1, 1000, 'S'), L('credit', 1, -5000, 'Credit')], total: -4000 }); const out = await runBilling(r.d, '2026-11'); eq([out.results[0].status, r.items.length], ['needs_person', 0], 'credits above charges: a person decides, nothing is added'); }
{ const r = rig({ items: 3 }); const out = await runBilling(r.d, '2026-11'); eq([out.results[0].status, r.items.length, /already prepared/.test(out.results[0].message ?? '')], ['invoice', 0, true], 'a second run never adds the lines twice'); }
{ const r = rig({ fail: 'customer' }); const out = await runBilling(r.d, '2026-11'); eq([out.results[0].status, out.results[0].message], ['error', 'Stripe is down'], 'a failure is reported for that customer'); }
{ const r = rig({ orgs: [O('a'), O('b', { stripe_customer_id: null }), O('c')] }); const out = await runBilling(r.d, '2026-11'); eq(out.results.map((x) => x.status), ['invoice', 'invoice', 'invoice'], 'every customer gets its own invoice'); eq(r.log.filter((x) => x.startsWith('customer')), ['customer a', 'customer b', 'customer c'], 'customers are ensured one by one'); }
{ const r = rig({ orgs: [O('a'), O('b')] }); const out = await runBilling(r.d, '2026-11', 'b'); eq(out.results.map((x) => x.org_id), ['b'], 'one customer on request'); }
{ let threw = ''; try { await runBilling(rig().d, '2026-13'); } catch (e) { threw = (e as Error).message; } eq(/like 2026-12/.test(threw), true, 'a bad month is refused'); }
{ const r = rig(); const a = await runBilling(r.d, '2026-11'); const keys1 = r.items.map((i) => i.key); const r2 = rig(); await runBilling(r2.d, '2026-11'); eq(keys1, r2.items.map((i) => i.key), 'the line keys are stable, so Stripe also refuses a repeat'); eq(new Set(keys1).size, keys1.length, 'and every line has its own key'); void a; }

if (fails) { console.error(`${fails} failed`); Deno.exit(1); }
console.log('billingRun: all passed');
Deno.test('billingRun', () => { if (fails) throw new Error(`${fails} failed`); });
