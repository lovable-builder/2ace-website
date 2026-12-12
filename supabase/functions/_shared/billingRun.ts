// The monthly billing run for customers that 2ACE manages (no subscription): one DRAFT Stripe invoice per customer for a month, holding the storage charge and
// every service, pick and pack, return and label charge that is waiting. The database decides what is owed (wms_write_storage_charge, usage_prepare_invoice: both
// safe to repeat); this writes it to Stripe. A person reviews each draft in Stripe and sends it. Dependencies are passed in, so every branch is tested without Stripe.
import { describe, type Line } from './usageBilling.ts';

export type BillingOrg = { id: string; name: string; stripe_customer_id: string | null };
export interface RunDeps {
  orgs(only?: string): Promise<BillingOrg[]>;                                                // active customers (one, when asked for one)
  writeStorage(orgId: string, period: string): Promise<{ created: boolean; reason?: string }>;
  hasWork(orgId: string): Promise<boolean>;                                                  // live charges waiting (pending) or queued on a draft that is not finalized yet
  itemCount(invoiceId: string): Promise<number>;                                             // lines already on the draft (a second run must never add them twice)
  ensureCustomer(org: BillingOrg): Promise<string>;
  createInvoice(p: { customer: string; orgId: string; period: string; description: string; idempotencyKey: string }): Promise<{ id: string }>;
  prepare(orgId: string, invoiceId: string): Promise<{ lines: Line[]; total_cents: number }>;
  createItem(p: { customer: string; invoice: string; amount: number; currency: 'pln'; description: string; metadata: Record<string, string>; idempotencyKey: string }): Promise<void>;
  deleteDraft(invoiceId: string): Promise<void>;
}
export type OrgResult = { org_id: string; name: string; status: 'invoice' | 'nothing' | 'needs_person' | 'error'; invoice_id?: string; lines?: number; total_cents?: number; message?: string };

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
export const periodLabel = (p: string) => `${MONTHS[Number(p.slice(5, 7)) - 1]} ${p.slice(0, 4)}`;
export const validPeriod = (p: unknown): p is string => typeof p === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(p);
// The last full month, in Warsaw time: what the run on the 1st bills.
export function previousPeriod(now = new Date()): string {
  const w = new Date(now.toLocaleString('en-US', { timeZone: 'Europe/Warsaw' }));
  const y = w.getMonth() === 0 ? w.getFullYear() - 1 : w.getFullYear(), m = w.getMonth() === 0 ? 12 : w.getMonth();
  return `${y}-${String(m).padStart(2, '0')}`;
}

export async function runBilling(d: RunDeps, period: string, only?: string): Promise<{ period: string; results: OrgResult[] }> {
  if (!validPeriod(period)) throw new Error('Choose a month like 2026-12');
  const results: OrgResult[] = [];
  for (const org of await d.orgs(only)) {
    try {
      await d.writeStorage(org.id, period);
      if (!(await d.hasWork(org.id))) { results.push({ org_id: org.id, name: org.name, status: 'nothing' }); continue; }
      const customer = await d.ensureCustomer(org);
      const inv = await d.createInvoice({ customer, orgId: org.id, period, description: `2ACE: storage and services, ${periodLabel(period)}`, idempotencyKey: `bill-${org.id}-${period}` });
      const r = await d.prepare(org.id, inv.id);
      const lines = r.lines.filter((l) => l.net_cents !== 0);
      if (!lines.length) { await d.deleteDraft(inv.id); results.push({ org_id: org.id, name: org.name, status: 'nothing' }); continue; }
      if (r.total_cents <= 0) { results.push({ org_id: org.id, name: org.name, status: 'needs_person', invoice_id: inv.id, total_cents: r.total_cents, message: 'Credits add up to more than the charges. Check the draft in Stripe.' }); continue; }
      if ((await d.itemCount(inv.id)) > 0) { results.push({ org_id: org.id, name: org.name, status: 'invoice', invoice_id: inv.id, lines: lines.length, total_cents: r.total_cents, message: 'This month was already prepared. Nothing was added again.' }); continue; }
      let i = 0;
      for (const l of lines) {
        await d.createItem({ customer, invoice: inv.id, amount: l.net_cents, currency: 'pln', description: describe(l), metadata: { org_id: org.id, kind: l.kind, period }, idempotencyKey: `bill-${inv.id}-${i++}-${l.kind}-${l.net_cents}` });
      }
      results.push({ org_id: org.id, name: org.name, status: 'invoice', invoice_id: inv.id, lines: lines.length, total_cents: r.total_cents });
    } catch (e) {
      results.push({ org_id: org.id, name: org.name, status: 'error', message: (e as Error).message });
    }
  }
  return { period, results };
}
