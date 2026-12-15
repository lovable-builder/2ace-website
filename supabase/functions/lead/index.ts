import { createClient } from 'npm:@supabase/supabase-js@2';
import { withMonitoring, captureException } from '../_shared/monitor.ts';
import { corsHeaders, json } from '../_shared/cors.ts';
import { sendEmail, layout, esc } from '../_shared/email.ts';
import { makeLimiter } from '../_shared/rateLimit.ts';

// Each lead sends two emails (one to the sender's address), so cap it: 10 a minute per client address.
const limited = makeLimiter(10);

const NOTIFY = Deno.env.get('LEAD_NOTIFY_TO') ?? 'hello@2ace.pl';

// The pricing request form (/quote). Only these answers are kept, each cut to a safe length; anything else sent is ignored.
const TEXT_FIELDS: Record<string, [string, number]> = {
  company: ['Company', 200], website: ['Website', 200], country: ['Company country', 100], phone: ['Phone', 50], role: ['Role', 100],
  shipFrom: ['Shipping from', 200], sellOn: ['Sells on', 300], products: ['Products', 1000], market: ['Sells to', 300],
  orders: ['Orders per month', 50], skus: ['Number of products (SKUs)', 50], units: ['Units to store', 50],
  size: ['Typical parcel size', 50], inbound: ['Goods arrive by', 100], start: ['Wants to start', 50],
  pallets: ['Pallets to store', 50], currentSetup: ['Current setup', 100],
  storageCalculation: ['Storage calculator', 4000],
};
const LIST_FIELDS: Record<string, string> = { services: 'Services needed', handling: 'Special handling', addOns: 'Storage add-ons' };
const clean = (v: unknown, max: number) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
function parseDetails(raw: unknown): Record<string, string | string[]> {
  const src = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const out: Record<string, string | string[]> = {};
  for (const [k, [, max]] of Object.entries(TEXT_FIELDS)) { const v = clean(src[k], max); if (v) out[k] = v; }
  for (const k of Object.keys(LIST_FIELDS)) {
    const a = Array.isArray(src[k]) ? (src[k] as unknown[]).map((x) => clean(x, 60)).filter(Boolean).slice(0, 12) : [];
    if (a.length) out[k] = a;
  }
  return out;
}
const labelOf = (k: string) => TEXT_FIELDS[k]?.[0] ?? LIST_FIELDS[k] ?? k;
// The calculator sends its result as JSON; staff read it as plain lines.
function calcLines(raw: string): string[] {
  try {
    const c = JSON.parse(raw) as Record<string, any>;
    const out: string[] = [];
    for (const l of Array.isArray(c.lines) ? c.lines : []) {
      const q = Number(l.quantity) || 0;
      out.push(`${q} carton${q === 1 ? '' : 's'} on shelves, ${l.length} x ${l.width} x ${l.height} cm`);
    }
    const sp = [c.shelfBays != null && `${c.shelfBays} shelf bays`, c.chargeableVolumeM3 != null && `${c.chargeableVolumeM3} m³ chargeable`].filter(Boolean);
    if (sp.length) out.push('Space: ' + sp.join(', '));
    const e = c.estimatedPrice;
    if (e && Number.isFinite(e.rangeLow) && Number.isFinite(e.rangeHigh)) out.push(`Estimated price: ${e.rangeLow}-${e.rangeHigh} PLN/month, net of VAT`);
    if (c.planningRequired) out.push('Needs capacity planning (above the self-service estimate)');
    return out.length ? out : [raw];
  } catch { return [raw]; }
}
const valueLines = (k: string, v: string | string[]): string[] => k === 'storageCalculation' && typeof v === 'string' ? calcLines(v) : [Array.isArray(v) ? v.join(', ') : v];
const asText = (d: Record<string, string | string[]>) => Object.entries(d).map(([k, v]) => {
  const l = valueLines(k, v);
  return l.length > 1 ? `${labelOf(k)}:\n${l.map((x) => '  ' + x).join('\n')}` : `${labelOf(k)}: ${l[0]}`;
}).join('\n');
const asRows = (d: Record<string, string | string[]>) => Object.entries(d).map(([k, v]) =>
  `<tr><td style="padding:4px 14px 4px 0;color:#666;vertical-align:top">${esc(labelOf(k))}</td><td style="padding:4px 0">${valueLines(k, v).map(esc).join('<br>')}</td></tr>`).join('');

Deno.serve(withMonitoring('lead', async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders(req) });
  if (req.method !== 'POST') return json(req, { error: 'method' }, 405);
  if (limited(req)) return json(req, { error: 'Too many requests. Please wait a minute.' }, 429);

  let b: Record<string, unknown>;
  try { b = await req.json(); } catch { return json(req, { error: 'bad json' }, 400); }

  if (b.website) return json(req, { ok: true }); // honeypot: bots fill hidden fields
  const name = String(b.name ?? '').trim().slice(0, 200);
  const email = String(b.email ?? '').trim().slice(0, 200);
  const message = String(b.message ?? '').trim().slice(0, 4000);
  const details = parseDetails(b.details);
  if (!name || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return json(req, { error: 'invalid' }, 400);

  const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);
  const { data: lead, error } = await db.from('leads').insert({ name, email, message, details }).select('id').single();
  if (error) { await captureException(error, { fn: 'lead' }); return json(req, { error: 'server' }, 500); }
  // Also open an inbox request for staff (best effort: the lead is already saved).
  const { data: rq } = await db.from('requests').insert({ lead_id: lead.id, requester_name: name, requester_email: email, subject: Object.keys(details).length ? 'Pricing request' + (details.company ? ': ' + details.company : '') : 'Message from the website', source: 'website' }).select('id').single();
  const body = [message, Object.keys(details).length ? '---\n' + asText(details) : ''].filter(Boolean).join('\n\n');
  if (rq && body) await db.from('request_messages').insert({ request_id: rq.id, direction: 'in', body });
  // Email is best effort: a mail failure must not lose the lead (it is already saved).
  await Promise.all([
    sendEmail({ to: NOTIFY, replyTo: email, subject: `New ${Object.keys(details).length ? 'pricing request' : 'lead'}: ${name}${details.company ? ' (' + details.company + ')' : ''}`, html: layout('New lead from 2ace.pl', `<p><b>${esc(name)}</b> (${esc(email)})</p>${Object.keys(details).length ? `<table style="border-collapse:collapse;font-size:14px">${asRows(details)}</table>` : ''}<p style="white-space:pre-wrap">${esc(message || '(no message)')}</p>`) }),
    sendEmail({ to: email, subject: 'We got your message', html: layout(`Thanks, ${name.split(' ')[0]}`, `<p>We received your message. A person from our team replies within one working day.</p>${message ? `<p style="color:#666666;font-size:13px;margin:18px 0 4px">What you sent us</p><p style="white-space:pre-wrap;margin:0;padding:12px 14px;background:#F5F4F1;border-radius:3px">${esc(message)}</p>` : ''}`) }),
  ]);
  return json(req, { ok: true });
}));
