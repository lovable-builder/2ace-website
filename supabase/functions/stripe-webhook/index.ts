import Stripe from 'npm:stripe';
import { withMonitoring } from '../_shared/monitor.ts';
import { createClient } from 'npm:@supabase/supabase-js@2';
import { sendEmail, layout, esc } from '../_shared/email.ts';
import { onInvoiceCreated, onInvoiceEvent, type UsageDeps } from '../_shared/usageBilling.ts';

const stripe = new Stripe(Deno.env.get('STRIPE_SECRET_KEY')!);
const secret = Deno.env.get('STRIPE_WEBHOOK_SECRET')!;
const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);

// Usage charges (labels, handling fees, returns) join the customer's monthly invoice. Off until USAGE_BILLING_ENABLED=true.
const usage: UsageDeps = {
  enabled: Deno.env.get('USAGE_BILLING_ENABLED') === 'true',
  orgByCustomer: async (cus) => { const { data } = await db.from('organizations').select('id').eq('stripe_customer_id', cus).maybeSingle(); return (data?.id as string) ?? null; },
  prepare: async (org, inv) => { const { data, error } = await db.rpc('usage_prepare_invoice', { p_org: org, p_invoice: inv }); if (error) throw new Error(error.message); return data as never; },
  createItem: async (p) => { await stripe.invoiceItems.create({ customer: p.customer, invoice: p.invoice, amount: p.amount, currency: p.currency, description: p.description, metadata: p.metadata, tax_behavior: 'exclusive' }, { idempotencyKey: p.idempotencyKey }); },
  event: async (inv, ev) => { const { data, error } = await db.rpc('usage_invoice_event', { p_invoice: inv, p_event: ev }); if (error) throw new Error(error.message); return Number(data ?? 0); },
  alert: async (subject, html) => { try { await sendEmail({ to: Deno.env.get('LEAD_NOTIFY_TO') ?? 'hello@2ace.pl', subject, html: layout(subject, html) }); } catch (_e) { /* the log has it */ } },
};

Deno.serve(withMonitoring('stripe-webhook', async (req) => {
  const sig = req.headers.get('stripe-signature');
  if (!sig) return new Response('missing signature', { status: 400 });
  const body = await req.text();
  let event: Stripe.Event;
  try {
    event = await stripe.webhooks.constructEventAsync(body, sig, secret);
  } catch (e) {
    console.error('bad signature', (e as Error).message);
    return new Response('bad signature', { status: 400 });
  }

  // Idempotency: skip events we've already handled.
  const { error: dup } = await db.from('webhook_events').insert({ id: event.id, type: event.type });
  if (dup) return new Response('duplicate', { status: 200 });

  try {
    switch (event.type) {
      case 'invoice.created': { const inv = event.data.object as Stripe.Invoice; await onInvoiceCreated(usage, { id: inv.id as string, customer: typeof inv.customer === 'string' ? inv.customer : inv.customer?.id ?? null, status: inv.status, billing_reason: inv.billing_reason }); break; }
      case 'invoice.finalized':
      case 'invoice.voided': await onInvoiceEvent(usage, event.type, (event.data.object as Stripe.Invoice).id as string); break;
      case 'invoice.paid':
      case 'invoice.payment_failed': {
        const inv = event.data.object as Stripe.Invoice;
        if (event.type === 'invoice.paid') await onInvoiceEvent(usage, 'invoice.paid', inv.id as string);
        if (inv.customer_email) {
          const paid = event.type === 'invoice.paid';
          const money = ((paid ? inv.amount_paid : inv.amount_due) / 100).toFixed(2) + ' ' + inv.currency.toUpperCase();
          const link = inv.hosted_invoice_url ? `<p><a href="${esc(inv.hosted_invoice_url)}" style="color:#A8701A">View invoice${inv.invoice_pdf ? '' : ''}</a>${inv.invoice_pdf ? ` &middot; <a href="${esc(inv.invoice_pdf)}" style="color:#A8701A">Download PDF</a>` : ''}</p>` : '';
          await sendEmail({
            to: inv.customer_email,
            subject: paid ? `Payment received: ${money}` : 'Payment failed: action needed',
            html: layout(paid ? 'Payment received' : 'We could not take your payment',
              paid ? `<p>Thank you. We received <b>${esc(money)}</b>${inv.number ? ` for invoice ${esc(inv.number)}` : ''}.</p>${link}`
                   : `<p>Your payment of <b>${esc(money)}</b> did not go through. Please pay it from the invoice link or contact us.</p>${link}`),
          });
        }
        break;
      }
    }
  } catch (e) {
    console.error('handler failed', event.type, e);
    await db.from('webhook_events').delete().eq('id', event.id); // let Stripe retry
    return new Response('handler error', { status: 500 });
  }
  return new Response('ok', { status: 200 });
}));
