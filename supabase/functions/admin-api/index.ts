import { corsHeaders, json } from '../_shared/cors.ts';
import { SITE, TEAM_INBOX } from '../_shared/env.ts';
import { isUuid } from '../_shared/validate.ts';
import { withMonitoring, captureException } from '../_shared/monitor.ts';
import { admin, staffCaller, audit, userClient, type StaffCtx, type StaffRole } from '../_shared/auth.ts';
import { sendEmail, layout, esc } from '../_shared/email.ts';
import Stripe from 'npm:stripe';
import { STAFF_GUIDE, OWNER_GUIDE } from '../_shared/helpContent.ts';
import { notifyHeld } from '../_shared/orderNotice.ts';
import { Furgonetka, FurgonetkaError, OrderPending, configFromEnv, fieldErrors, type TokenStore } from '../_shared/furgonetka.ts';
import { loadAppt, mailCustomer, mailHosts } from '../_shared/bookingOps.ts';
import { isLang, isValidTz, validateWindows } from '../_shared/booking.ts';
import { buyLabel, ShipError } from '../_shared/shipBuy.ts';
import { calculateStorage, settingsFromRow, cleanCartons } from '../_shared/storagePricing.ts';
import { runBilling, validPeriod, type RunDeps } from '../_shared/billingRun.ts';
import { autoLabel } from '../_shared/autoLabel.ts';
import { allegroLabel, baseClient, type AllegroLabel, type BaseCall } from '../_shared/base.ts';
import { buildPackage, parseQuotes, markupFor, customerNet, customerGross, spendCheck, settingNum, carriersFrom, warsawDayStart, extractTracking, DEFAULT_MARKUP_PERCENT, DEFAULT_MAX_LABEL_PLN, DEFAULT_DAILY_CAP_PLN, type OrderShip, type ParcelRow } from '../_shared/shipping.ts';

const stripe = new Stripe(Deno.env.get('STRIPE_SECRET_KEY')!);

// One endpoint for every staff action. Reads happen in the browser under RLS; everything that CHANGES data goes through here:
// role-checked, validated, and written to the audit log before we answer.
const ORG_STATUS = ['pending', 'active', 'past_due', 'canceled'];
const REQ_STATUS = ['new', 'open', 'waiting', 'resolved'];
const PRIORITY = ['low', 'normal', 'high'];
const ROLES: StaffRole[] = ['admin', 'support', 'warehouse'];
const text = (v: unknown, max = 4000) => String(v ?? '').trim().slice(0, max);
// The one cached Furgonetka login lives in a table only the server can read.
const tokenStore: TokenStore = {
  async get(key) { const { data } = await admin.from('shipping_tokens').select('access_token, refresh_token, expires_at').eq('key', key).maybeSingle(); return data ? { access_token: data.access_token as string, refresh_token: data.refresh_token as string | null, expires_at: Number(data.expires_at) } : null; },
  async set(key, t) { const { error } = await admin.from('shipping_tokens').upsert({ key, access_token: t.access_token, refresh_token: t.refresh_token ?? null, expires_at: t.expires_at, updated_at: new Date().toISOString() }); if (error) console.error('token cache', error.message); },
};
class Bad extends Error { constructor(m: string, public status = 400) { super(m); } }
// Base.com: the token is a Supabase secret the owner sets; it never reaches the browser.
function baseCall(): BaseCall {
  const t = Deno.env.get('BASE_API_TOKEN');
  if (!t) throw new Bad('BASE_API_TOKEN is not set in the Supabase secrets');
  const call = baseClient(t);
  return async (m, p) => { try { return await call(m, p); } catch (e) { throw new Bad((e as Error).message, 502); } };
}

// Who to email about an organization: its owner.
async function ownerOf(orgId: string) {
  const { data: m } = await admin.from('members').select('user_id').eq('org_id', orgId).eq('role', 'owner').limit(1).maybeSingle();
  if (!m) return null;
  const { data: p } = await admin.from('profiles').select('full_name, email').eq('user_id', m.user_id).maybeSingle();
  return p ? { name: p.full_name as string | null, email: p.email as string | null } : null;
}

// ---------- shipping helpers ----------
const env = (k: string) => Deno.env.get(k);
function shippingApi(): Furgonetka {
  try { return new Furgonetka(configFromEnv(env), tokenStore); } catch (e) { throw new Bad((e as Error).message); }
}
// Turns a Furgonetka failure into a message staff can act on (field errors included, never secrets).
function shippingFail(e: unknown): never {
  if (e instanceof Bad) throw e;
  if (e instanceof FurgonetkaError) {
    const detail = fieldErrors(e.payload);
    throw new Bad(`${e.message}${detail.length ? ' (' + detail.slice(0, 4).join('; ') + ')' : ''}`, 502);
  }
  throw new Bad((e as Error).message || 'Shipping failed', 502);
}
const ORDER_COLS = 'id, org_id, ref, status, ship_name, ship_company, ship_line1, ship_line2, ship_postal, ship_city, ship_country, ship_email, ship_phone';
async function packedOrder(id: unknown) {
  if (!isUuid(id)) throw new Bad('Invalid order');
  const [{ data: o }, { data: pc }] = await Promise.all([admin.from('orders').select(ORDER_COLS).eq('id', id).maybeSingle(), admin.from('parcels').select('weight_g, length_cm, width_cm, height_cm').eq('order_id', id).order('seq')]);
  if (!o) throw new Bad('Order not found', 404);
  if (o.status === 'shipped') throw new Bad('This order has already shipped');
  if (o.status !== 'packed') throw new Bad(`Only a packed order can be shipped (this one is ${o.status})`);
  if (!pc?.length) throw new Bad('This order has no parcels recorded');
  return { order: o as OrderShip & { id: string; org_id: string; status: string }, parcels: pc as ParcelRow[] };
}
// A customer's own markup if the admin set one, else the default.
async function orgMarkup(orgId: string): Promise<number> {
  const { data } = await admin.from('org_shipping_settings').select('markup_percent').eq('org_id', orgId).maybeSingle();
  return markupFor(data?.markup_percent as number | null | undefined, env);
}
async function spentToday(e: string): Promise<number> {
  const { data } = await admin.from('shipments').select('cost_gross').eq('env', e).in('status', ['buying', 'purchased']).gte('created_at', warsawDayStart(new Date()).toISOString());
  return (data ?? []).reduce((t, r) => t + Number(r.cost_gross), 0);
}
async function shippingAlert(subject: string, lines: string) {
  try { await sendEmail({ to: TEAM_INBOX, subject, html: layout(subject, lines) }); } catch (e) { console.error('shipping alert email failed', (e as Error).message); }
}
const b64 = (bytes: Uint8Array) => { let s = ''; for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000)); return btoa(s); };
// Records a paid label: retried once, because after the money is spent a transient database error must not lose the record.
async function finishShipment(s: StaffCtx, shipmentId: string, packageId: string, tracking: string[]) {
  const db = userClient(s.token);
  let last = '';
  for (let i = 0; i < 2; i++) {
    const { data, error } = await db.rpc('finish_shipment', { p_id: shipmentId, p_package_id: packageId, p_tracking: tracking });
    if (!error) return data as { carrier: string; tracking_numbers: string[]; cost_gross: number; bill_net: number; bill_gross: number; order_id: string; org_id: string };
    last = error.message;
  }
  throw new Bad(last);
}

// Buys one label for a packed order through the tested purchase flow. Throws ShipError (or Bad when the order is not ready).
async function buyService(s: StaffCtx, orderId: unknown, serviceId: number, confirmOverLimit: boolean) {
  const { order, parcels } = await packedOrder(orderId);
  const api = shippingApi(), db = userClient(s.token), pct = await orgMarkup(order.org_id);
  return await buyLabel({
      env: api.env, api,
      settings: { enabled: env('SHIPPING_ENABLED') === 'true', maxLabel: settingNum(env, 'SHIPPING_MAX_LABEL_PLN', DEFAULT_MAX_LABEL_PLN, 0), dailyCap: settingNum(env, 'SHIPPING_DAILY_CAP_PLN', DEFAULT_DAILY_CAP_PLN, 0), markupPct: pct },
      spentToday: () => spentToday(api.env),
      begin: async (a) => {
        const { data, error } = await db.rpc('begin_shipment', { p_order: order.id, p_env: api.env, p_service_id: a.serviceId, p_carrier: a.quote.carrier, p_service_name: a.quote.name, p_cost_net: a.quote.cost_net, p_cost_gross: a.quote.cost_gross, p_tax: a.quote.tax, p_markup: a.markupPct });
        if (error) throw new Error(error.message);
        return data as { id: string; order_uuid: string };
      },
      fail: async (id, m) => { const { error } = await db.rpc('fail_shipment', { p_id: id, p_error: m }); if (error) throw new Error(error.message); },
      savePackageId: async (id, pkg) => { await admin.from('shipments').update({ provider_package_id: pkg }).eq('id', id); },
      finish: (id, pkg, tr) => finishShipment(s, id, pkg, tr),
      alert: shippingAlert,
      audit: (action, id, payload) => audit(s, action, 'shipments', id, order.org_id, null, payload),
    }, { order, parcels, serviceId, role: s.role, confirmOverLimit });
}

const actions: Record<string, { roles?: StaffRole[]; run: (s: StaffCtx, b: Record<string, unknown>) => Promise<unknown> }> = {
  me: { run: async (s) => ({ id: s.user.id, role: s.role, email: s.user.email }) },

  // ---------- Base.com / Allegro (decision D25) ----------
  // Admin: reads the catalogs, price groups, stock keys, couriers and order statuses from Base, so the settings are picked, never typed.
  'base.lookup': { roles: ['admin'], run: async (s) => {
    const call = baseCall();
    const inv = ((await call('getInventories', {})).inventories ?? []) as Record<string, unknown>[];
    const [pg, wh, cour, st] = await Promise.all([
      call('getInventoryPriceGroups', {}), call('getInventoryWarehouses', {}), call('getCouriersList', {}), call('getOrderStatusList', {})]);
    let accounts: Record<string, unknown>[] = [];
    const { data: cfg } = await admin.from('base_settings').select('courier_code').eq('id', true).maybeSingle();
    if (cfg?.courier_code) { try { accounts = ((await call('getCourierAccounts', { courier_code: cfg.courier_code })).accounts ?? []) as Record<string, unknown>[]; } catch { /* not every courier has accounts */ } }
    await audit(s, 'base.lookup', 'base_settings', 'base', null, null, { inventories: inv.length });
    return { inventories: inv, price_groups: pg.price_groups ?? [], warehouses: wh.warehouses ?? [], couriers: cour.couriers ?? [], statuses: st.statuses ?? [], courier_accounts: accounts };
  } },

  // Warehouse: the Allegro label for a packed Allegro order. Repeat-safe: Base keeps the shipment, so a second press fetches the same label.
  // An Allegro order with goods of two sellers is two warehouse orders: the same label goes on both, and they are packed as one parcel.
  'base.label': { roles: ['admin', 'warehouse'], run: async (s, b) => {
    if (!isUuid(b.order_id)) throw new Bad('Invalid order');
    const { data: o } = await admin.from('orders').select('id, org_id, ref, status, sales_channel, base_order_id').eq('id', b.order_id).maybeSingle();
    if (!o) throw new Bad('Order not found', 404);
    if (o.sales_channel !== 'allegro' || !o.base_order_id) throw new Bad('This is not an Allegro order');
    if (['shipped', 'cancelled'].includes(o.status)) throw new Bad(`This order is ${o.status}`);
    const { data: cfg } = await admin.from('base_settings').select('courier_code, courier_account_id').eq('id', true).maybeSingle();
    const { data: parts } = await admin.from('orders').select('id, org_id, ref, status').eq('base_order_id', o.base_order_id).not('status', 'in', '(shipped,cancelled)');
    const ids = (parts ?? []).map((p) => p.id as string);
    const { data: pc } = await admin.from('parcels').select('weight_g').in('order_id', ids);
    const kg = (pc ?? []).reduce((t, p) => t + Number(p.weight_g ?? 0), 0) / 1000 || 1;
    let lbl: AllegroLabel;
    try { lbl = await allegroLabel(baseCall(), Number(o.base_order_id), { courier_code: cfg?.courier_code ?? null, courier_account_id: cfg?.courier_account_id ?? null }, kg); }
    catch (e) { throw new Bad((e as Error).message, 502); }
    for (const p of parts ?? []) {
      const path = `${p.org_id}/${p.id}/${crypto.randomUUID()}.pdf`;
      const up = await admin.storage.from('labels').upload(path, lbl.bytes, { contentType: 'application/pdf' });
      if (up.error) throw new Bad('The label could not be stored: ' + up.error.message, 500);
      const { data, error } = await admin.rpc('attach_base_label', { p_order: p.id, p_path: path, p_tracking: lbl.tracking, p_courier: lbl.courier, p_package_id: lbl.package_id, p_actor: s.user.id, p_role: s.role });
      if (error) { await admin.storage.from('labels').remove([path]); throw new Bad(error.message); }
      const old = (data as { replaced_path?: string | null } | null)?.replaced_path;
      if (old && old !== path) await admin.storage.from('labels').remove([old]);
    }
    return { ok: true, tracking: lbl.tracking, courier: lbl.courier, orders: (parts ?? []).map((p) => p.ref) };
  } },

  // Admin or support: an Allegro order that was held (unknown AIN, price not approved...) is tried again after the cause is fixed,
  // or closed when it is handled by hand. Nothing is imported half: the import either makes the whole order or holds it again.
  'base.issue': { roles: ['admin', 'support'], run: async (s, b) => {
    const id = Number(b.base_order_id);
    if (!Number.isInteger(id) || id <= 0) throw new Bad('Invalid order');
    const { data: it } = await admin.from('base_order_issues').select('payload, resolved_at').eq('base_order_id', id).maybeSingle();
    if (!it) throw new Bad('Not found', 404);
    if (b.op === 'close') {
      await admin.from('base_order_issues').update({ resolved_at: new Date().toISOString() }).eq('base_order_id', id);
      await audit(s, 'base.issue_closed', 'base_order_issues', String(id), null, null, { reason: text(b.reason, 300) });
      return { ok: true, closed: true };
    }
    const { data, error } = await admin.rpc('base_import_order', { p: it.payload });
    if (error) throw new Bad(error.message);
    await audit(s, 'base.issue_retry', 'base_order_issues', String(id), null, null, data as Record<string, unknown>);
    return data;
  } },

  // ---------- shipping connection (Furgonetka) ----------
  // Admin only. Logs in, reads the balance and the carrier services. Free: nothing is bought. Always answers with ok true/false so the screen can explain.
  'shipping.test': { roles: ['admin'], run: async (s) => {
    let api: Furgonetka;
    try { api = new Furgonetka(configFromEnv((k) => Deno.env.get(k)), tokenStore); }
    catch (e) { return { ok: false, step: 'settings', error: (e as Error).message }; }
    try {
      const balance = await api.balance();
      const raw = await api.services();
      const list = Array.isArray(raw) ? raw : (raw as { services?: unknown[]; data?: unknown[] })?.services ?? (raw as { data?: unknown[] })?.data ?? raw;
      await audit(s, 'shipping.test', 'shipping', null, null, null, { ok: true, env: api.env });
      return { ok: true, env: api.env, base: api.base, balance, services: Array.isArray(list) ? list.slice(0, 80) : list };
    } catch (e) {
      await audit(s, 'shipping.test', 'shipping', null, null, null, { ok: false, env: api.env });
      return { ok: false, env: api.env, step: 'api', status: e instanceof FurgonetkaError ? e.status : null, error: (e as Error).message };
    }
  } },

  // ---------- per-customer shipping settings (admin only; the database function re-checks the role and audits) ----------
  'org.setShipping': { roles: ['admin'], run: async (s, b) => {
    if (!isUuid(b.org_id)) throw new Bad('Invalid customer');
    const patch = (b.patch ?? {}) as Record<string, unknown>;
    const { error } = await userClient(s.token).rpc('set_org_shipping', { p_org: b.org_id, p_patch: patch });
    if (error) throw new Bad(error.message);
    return { ok: true };
  } },

  // ---------- booked calls (Appointments) ----------
  // Settings per meeting language: opening hours, time zone, who is notified, the default meeting link. Admin only.
  'booking.saveSettings': { roles: ['admin'], run: async (s, b) => {
    if (!isLang(b.lang)) throw new Bad('Unknown language');
    const tz = text(b.tz, 60); if (!isValidTz(tz)) throw new Bad('Unknown time zone. Use a name like Europe/Warsaw or Asia/Shanghai.');
    let windows; try { windows = validateWindows(b.windows ?? []); } catch (e) { throw new Bad((e as Error).message); }
    const emails = (Array.isArray(b.host_emails) ? b.host_emails : []).map((x) => text(x, 200).toLowerCase()).filter(Boolean);
    if (emails.some((x) => !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(x)) || emails.length > 6) throw new Bad('Check the email addresses (up to 6)');
    const link = text(b.default_link, 500) || null; if (link && !/^https:\/\/[^\s]{4,}$/.test(link)) throw new Bad('The meeting link must start with https://');
    const num = (v: unknown, lo: number, hi: number, name: string) => { const n = Number(v); if (!Number.isInteger(n) || n < lo || n > hi) throw new Bad(`${name} must be a whole number from ${lo} to ${hi}`); return n; };
    const row = { enabled: b.enabled === true, tz, host_emails: emails, windows, slot_minutes: num(b.slot_minutes, 15, 120, 'Call length'), buffer_minutes: num(b.buffer_minutes, 0, 120, 'Break between calls'),
      notice_hours: num(b.notice_hours, 0, 720, 'Minimum notice'), horizon_days: num(b.horizon_days, 1, 120, 'How far ahead'), default_link: link, updated_at: new Date().toISOString(), updated_by: s.user.id };
    if (row.enabled && (!windows.length || !emails.length)) throw new Bad('To switch a language on, add at least one opening time and one email address that gets the booking.');
    const { data: before } = await admin.from('booking_settings').select('*').eq('lang', b.lang).maybeSingle();
    const { error } = await admin.from('booking_settings').update(row).eq('lang', b.lang);
    if (error) throw new Bad(error.message);
    await audit(s, 'booking.settings', 'booking_settings', String(b.lang), null, before, row);
    return { ok: true };
  } },
  // Set, change or remove the meeting link of one booking, and optionally email it to the customer right away.
  'appt.setLink': { roles: ['admin', 'support'], run: async (s, b) => {
    if (!isUuid(b.id)) throw new Bad('Invalid booking');
    const a = await loadAppt({ id: b.id }); if (!a) throw new Bad('Booking not found', 404);
    if (a.status !== 'confirmed') throw new Bad('Only a confirmed booking can have its link changed');
    const link = text(b.link, 500) || null; if (link && !/^https:\/\/[^\s]{4,}$/.test(link)) throw new Bad('The meeting link must start with https://');
    if (b.send === true && !link) throw new Bad('Add the link first, then send it');
    const { error } = await admin.from('appointments').update({ meeting_link: link }).eq('id', a.id); if (error) throw new Bad(error.message);
    await audit(s, 'appointment.link', 'appointments', a.id, null, { link: a.meeting_link }, { link, sent: b.send === true });
    let emailed = false;
    if (b.send === true) { emailed = await mailCustomer('link', { ...a, meeting_link: link }); if (emailed) await admin.from('appointments').update({ link_sent_at: new Date().toISOString() }).eq('id', a.id); else throw new Bad('The link was saved, but the email could not be sent. Check the email settings, then try again.', 502); }
    return { ok: true, emailed };
  } },
  'appt.resend': { roles: ['admin', 'support'], run: async (s, b) => {
    if (!isUuid(b.id)) throw new Bad('Invalid booking');
    const a = await loadAppt({ id: b.id }); if (!a) throw new Bad('Booking not found', 404);
    if (a.status !== 'confirmed') throw new Bad('Only a confirmed booking can be resent');
    if (!(await mailCustomer('confirmed', a))) throw new Bad('The email could not be sent. Check the email settings.', 502);
    await admin.from('appointments').update({ confirmation_sent_at: new Date().toISOString() }).eq('id', a.id);
    await audit(s, 'appointment.resend', 'appointments', a.id, null, null, null);
    return { ok: true };
  } },
  'appt.cancel': { roles: ['admin', 'support'], run: async (s, b) => {
    if (!isUuid(b.id)) throw new Bad('Invalid booking');
    const a = await loadAppt({ id: b.id }); if (!a) throw new Bad('Booking not found', 404);
    const reason = text(b.reason, 500);
    const { error } = await admin.rpc('booking_cancel', { p_token: a.manage_token, p_by: 'staff', p_reason: reason }); if (error) throw new Bad(error.message);
    await audit(s, 'appointment.cancel', 'appointments', a.id, null, { status: a.status }, { status: 'cancelled' }, reason || null);
    const n = await loadAppt({ id: a.id }); if (n) { await mailCustomer('cancelled', n); await mailHosts('cancelled', n); }
    return { ok: true };
  } },
  'appt.status': { roles: ['admin', 'support'], run: async (s, b) => {
    if (!isUuid(b.id)) throw new Bad('Invalid booking');
    if (!['completed', 'no_show'].includes(String(b.status))) throw new Bad('Choose completed or no show');
    const a = await loadAppt({ id: b.id }); if (!a) throw new Bad('Booking not found', 404);
    if (a.status !== 'confirmed') throw new Bad('Only a confirmed booking can be closed');
    if (Date.parse(a.starts_at) > Date.now()) throw new Bad('This meeting has not started yet. Cancel it instead.');
    const { error } = await admin.from('appointments').update({ status: b.status }).eq('id', a.id); if (error) throw new Bad(error.message);
    await audit(s, 'appointment.' + b.status, 'appointments', a.id, null, { status: a.status }, { status: b.status });
    return { ok: true };
  } },
  'appt.notes': { roles: ['admin', 'support'], run: async (s, b) => {
    if (!isUuid(b.id)) throw new Bad('Invalid booking');
    const notes = text(b.notes, 4000) || null;
    const { error } = await admin.from('appointments').update({ staff_notes: notes }).eq('id', b.id); if (error) throw new Bad(error.message);
    await audit(s, 'appointment.notes', 'appointments', String(b.id), null, null, { length: notes?.length ?? 0 });
    return { ok: true };
  } },

  // ---------- ask the customer to correct an order ----------
  // Emails the owner of the customer account what is wrong with the delivery details, so the label can be made. Nothing is charged.
  'order.requestDetails': { roles: ['admin', 'warehouse'], run: async (s, b) => {
    if (!isUuid(b.order_id)) throw new Bad('Invalid order');
    const message = text(b.message, 1500); if (message.length < 5) throw new Bad('Say what needs to be corrected');
    const { data: o } = await admin.from('orders').select(ORDER_COLS).eq('id', b.order_id).maybeSingle();
    if (!o) throw new Bad('Order not found', 404);
    if (['shipped', 'cancelled'].includes(o.status)) throw new Bad('This order is ' + o.status);
    const owner = await ownerOf(o.org_id as string);
    if (!owner?.email) throw new Bad('This customer has no owner email on file. Write to them from the Requests screen instead.');
    const rows: [string, string][] = [['Name', o.ship_name], ['Company', o.ship_company ?? ''], ['Address', [o.ship_line1, o.ship_line2].filter(Boolean).join(', ')], ['Postal code and city', `${o.ship_postal} ${o.ship_city}`], ['Country', o.ship_country], ['Phone', o.ship_phone ?? ''], ['Email', o.ship_email ?? '']].filter(([, v]) => v) as [string, string][];
    const table = `<table style="border-collapse:collapse;margin:8px 0 14px">${rows.map(([k, v]) => `<tr><td style="padding:4px 14px 4px 0;color:#666">${esc(k)}</td><td style="padding:4px 0"><b>${esc(String(v))}</b></td></tr>`).join('')}</table>`;
    const html = layout(`Please correct the details of order ${o.ref}`, `<p>Hello${owner.name ? ' ' + esc(owner.name.split(/\s+/)[0]) : ''},</p>
<p>We cannot create the shipping label for order <b>${esc(String(o.ref))}</b> yet, because the delivery details need a correction:</p>
<p style="white-space:pre-wrap;background:#F5F4F1;border-left:4px solid #E39A2B;padding:10px 14px">${esc(message)}</p>
<p>The details we have now:</p>${table}
<p><b>What to do:</b> reply to this email with the corrected details. We will update the order and create the label. Your goods stay reserved, and nothing is charged for this.</p>
<p style="font-size:14px">You can follow the order under <a href="${SITE}/app/dashboard/orders" style="color:#A8701A">Orders</a> in your account.</p>`);
    const sent = await sendEmail({ to: owner.email, replyTo: TEAM_INBOX, subject: `Action needed: order ${o.ref} needs a correction`, html });
    if (!sent) throw new Bad('The email could not be sent. Check the email settings (RESEND_API_KEY), then try again.', 502);
    const { error } = await userClient(s.token).rpc('mark_details_requested', { p_order: b.order_id, p_note: message });
    if (error) throw new Bad(error.message);
    return { ok: true, to: owner.email };
  } },

  // ---------- returns ----------
  // Tells the customer's owner how a return was graded (once). Sent when the last line has been graded.
  'return.notify': { roles: ['admin', 'warehouse'], run: async (s, b) => {
    if (!isUuid(b.id)) throw new Bad('Invalid return');
    const { data: r } = await admin.from('returns').select('id, ref, org_id, status, notified_at, fee_mode').eq('id', b.id).maybeSingle();
    if (!r) throw new Bad('Return not found', 404);
    if (r.status !== 'graded') throw new Bad('This return has not been fully graded yet');
    if (r.notified_at) return { ok: true, already: true };
    const owner = await ownerOf(r.org_id as string);
    if (!owner?.email) throw new Bad('This customer has no owner email on file');
    const { data: lines } = await admin.from('return_lines').select('qty, received_qty, grade, note, products(sku, name)').eq('return_id', b.id).order('id');
    const outcome = (g: string | null, n: number) => n === 0 ? 'Nothing came back' : g === 'A' ? 'Back on your shelf, available again' : 'Set aside in quarantine (damaged, not sellable). Ask us if you want it sent back or disposed of';
    const rows = (lines ?? []).map((l) => { const p = (l.products ?? {}) as { sku?: string; name?: string }; return `<tr><td style="padding:5px 12px 5px 0"><b>${esc(String(p.sku ?? ''))}</b> ${esc(String(p.name ?? ''))}</td><td style="padding:5px 12px 5px 0">${l.received_qty} of ${l.qty}</td><td style="padding:5px 0">${esc(outcome(l.grade as string | null, Number(l.received_qty ?? 0)))}${l.note ? ` <span style="color:#666">(${esc(String(l.note))})</span>` : ''}</td></tr>`; }).join('');
    const html = layout(`Your return ${r.ref} is done`, `<p>Hello${owner.name ? ' ' + esc(owner.name.split(/\s+/)[0]) : ''},</p><p>We received and inspected return <b>${esc(String(r.ref))}</b>. Here is what happened:</p><table style="border-collapse:collapse;margin:8px 0 14px">${rows}</table>${r.fee_mode === 'payg' ? '<p style="font-size:14px;color:#555">The handling fee for this return is added to your monthly invoice.</p>' : ''}<p style="font-size:14px">You can see it under <a href="${SITE}/app/dashboard/orders" style="color:#A8701A">Returns</a> in your account.</p>`);
    if (!(await sendEmail({ to: owner.email, replyTo: TEAM_INBOX, subject: `Your return ${r.ref} is done`, html }))) throw new Bad('The email could not be sent. Check the email settings.', 502);
    await admin.from('returns').update({ notified_at: new Date().toISOString() }).eq('id', b.id);
    await audit(s, 'return.notify', 'returns', String(b.id), r.org_id as string, null, { to: owner.email });
    return { ok: true };
  } },

  // ---------- shipping labels ----------
  // Prices for a packed order from the main carriers. Free: nothing is created or charged. The customer price includes our markup.
  'shipping.quote': { roles: ['admin', 'warehouse'], run: async (_s, b) => {
    const { order, parcels } = await packedOrder(b.order_id);
    const api = shippingApi(), pct = await orgMarkup(order.org_id);
    try {
      const raw = await api.quote(buildPackage(order, parcels), { carriers: carriersFrom(env) });
      const quotes = parseQuotes(raw).map((q) => (q.available ? { ...q, bill_net: customerNet(q.cost_net, pct), bill_gross: customerGross(q.cost_net, pct, q.tax) } : q));
      return { env: api.env, enabled: env('SHIPPING_ENABLED') === 'true', markup_percent: pct, max_label: settingNum(env, 'SHIPPING_MAX_LABEL_PLN', DEFAULT_MAX_LABEL_PLN, 0), quotes };
    } catch (e) { return shippingFail(e); }
  } },

  // Buys one label. The only step that spends money, and every guard runs here on the server:
  //   kill switch -> fresh price for exactly this service -> balance -> per-label limit (admin confirmation) -> daily cap -> a 'buying' row is written FIRST.
  // Furgonetka's own dry run comes before anything is created. Ordering is the charge; it is repeat-safe through the shipment's order_uuid.
  'shipping.buy': { roles: ['admin', 'warehouse'], run: async (s, b) => {
    const serviceId = Number(b.service_id);
    if (!Number.isInteger(serviceId) || serviceId <= 0) throw new Bad('Choose a carrier service');
    try { return await buyService(s, b.order_id, serviceId, b.confirm_over_limit === true); }
    catch (e) { if (e instanceof ShipError) throw new Bad(e.message, e.status); throw e; }
  } },

  // Automatic label for a packed order: the cheapest carrier that takes it, within the same limits. Needs SHIPPING_AUTO_LABEL=true.
  // Called by the scan page right after packing, and by a button on the order. It never overrides a limit.
  'shipping.auto': { roles: ['admin', 'warehouse'], run: async (s, b) => {
    const { order, parcels } = await packedOrder(b.order_id);
    const api = shippingApi();
    const result = await autoLabel({
      enabled: env('SHIPPING_AUTO_LABEL') === 'true',
      hasOwnLabel: async () => !!(await admin.from('own_labels').select('id').eq('order_id', order.id).is('voided_at', null).maybeSingle()).data,
      hasActiveShipment: async () => !!(await admin.from('shipments').select('id').eq('order_id', order.id).in('status', ['buying', 'purchased']).limit(1).maybeSingle()).data,
      candidates: async () => { try { return parseQuotes(await api.quote(buildPackage(order, parcels), { carriers: carriersFrom(env) })); } catch (e) { return shippingFail(e); } },
      buy: (serviceId) => buyService(s, order.id, serviceId, false),
    });
    await audit(s, 'shipping.auto', 'orders', order.id, order.org_id, null, { order: order.ref, status: result.status, ...('reason' in result ? { reason: result.reason } : {}), ...('tried' in result ? { tried: result.tried } : {}) });
    return result;
  } },

  // Asks Furgonetka what happened to an order whose answer never arrived (or whose record failed), and finishes or closes it.
  'shipping.recheck': { roles: ['admin', 'warehouse'], run: async (s, b) => {
    if (!isUuid(b.order_id)) throw new Bad('Invalid order');
    const { data: sh } = await admin.from('shipments').select('id, status, order_uuid, provider_package_id').eq('order_id', b.order_id).eq('status', 'buying').maybeSingle();
    if (!sh) throw new Bad('There is no label order waiting to be checked for this order');
    if (!sh.provider_package_id) { await userClient(s.token).rpc('fail_shipment', { p_id: sh.id, p_error: 'Closed after a failure before the shipment was created' }); return { ok: true, result: 'closed', message: 'Nothing had been created at Furgonetka, so the attempt was closed. You can buy again.' }; }
    const api = shippingApi();
    try {
      const v = await api.waitForOrder(sh.order_uuid, { tries: 4, delayMs: 1500 });
      if (v.orderedIds.includes(sh.provider_package_id)) {
        let tracking: string[] = []; try { tracking = extractTracking(await api.fetchPackage(sh.provider_package_id)); } catch (_e) { /* later */ }
        const done = await finishShipment(s, sh.id, sh.provider_package_id, tracking);
        await audit(s, 'shipping.recheck', 'shipments', sh.id, done.org_id, null, { result: 'purchased' });
        return { ok: true, result: 'purchased', message: 'The label had been bought. It is recorded now and the order is shipped.' };
      }
      await userClient(s.token).rpc('fail_shipment', { p_id: sh.id, p_error: 'Furgonetka did not order it' + (v.errors.length ? ': ' + v.errors.join('; ') : '') });
      await audit(s, 'shipping.recheck', 'shipments', sh.id, null, null, { result: 'not_ordered' });
      return { ok: true, result: 'closed', message: 'Furgonetka did not order it, so nothing was charged. You can buy again.' };
    } catch (e) {
      if (e instanceof OrderPending) return { ok: true, result: 'pending', message: 'Furgonetka still has not decided. Try again in a few minutes.' };
      return shippingFail(e);
    }
  } },

  // The label file (PDF) for a shipped order, for printing.
  'shipping.label': { roles: ['admin', 'warehouse'], run: async (s, b) => {
    if (!isUuid(b.order_id)) throw new Bad('Invalid order');
    const { data: sh } = await admin.from('shipments').select('id, org_id, provider_package_id').eq('order_id', b.order_id).eq('status', 'purchased').maybeSingle();
    if (!sh?.provider_package_id) throw new Bad('No label has been bought for this order', 404);
    const api = shippingApi();
    try {
      let file = null;
      // Furgonetka makes the PDF a little after the order (HTTP 204 until then, sometimes more than a minute). Wait up to about 25 seconds.
      for (let i = 0; i < 10 && !file; i++) { file = await api.label(sh.provider_package_id); if (!file) await new Promise((r) => setTimeout(r, 2500)); }
      // Not an error: nothing is wrong, the file is just not there yet. The screen says to try again in a minute.
      if (!file) return { pending: true, message: 'Furgonetka is still preparing the label file. Nothing is wrong and nothing more is charged. Try Download label again in a minute.' };
      await audit(s, 'shipping.label', 'shipments', sh.id, sh.org_id, null, { package: sh.provider_package_id });
      return { content_type: file.contentType, pdf_base64: b64(file.bytes) };
    } catch (e) { return shippingFail(e); }
  } },

  // ---------- orders ----------
  // After staff create an order that came out on hold, tell the customer once (the claim flag prevents duplicates).
  'order.notify': { roles: ['admin', 'warehouse'], run: async (_s, b) => {
    const ids = Array.isArray(b.order_ids) ? (b.order_ids as unknown[]).filter(isUuid) : [];
    if (!ids.length) throw new Bad('No orders given');
    return { notified: await notifyHeld(ids) };
  } },

  // ---------- help: the staff manual lives here, not in a public file, so only signed-in staff can read it ----------
  'help.get': { run: async (s, b) => {
    if (text(b.guide, 10) === 'owner') {
      if (s.role !== 'admin') throw new Bad('Only admins can read the setup guide', 403);
      return { html: OWNER_GUIDE };
    }
    return { html: STAFF_GUIDE };
  } },

  // ---------- staff management (admin) ----------
  // ---------- adding customers (customers are created here, there is no self-service sign-up) ----------
  // Invites the person by email. The sign-up trigger builds their profile, company and owner membership; this then makes the company active.
  'customer.create': { roles: ['admin'], run: async (s, b) => {
    const email = text(b.email, 200).toLowerCase(), company = text(b.company, 200), name = text(b.full_name, 200), country = text(b.country, 8).toUpperCase() || 'PL';
    const vat = text(b.vat_id, 40), phone = text(b.phone, 40);
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new Bad('Enter a valid email');
    if (company.length < 2) throw new Bad('Enter the company name');
    if (name.length < 2) throw new Bad('Enter the contact person\'s name');
    if (!/^[A-Z]{2}$/.test(country)) throw new Bad('Enter the country as two letters, for example PL');
    const { data, error } = await admin.auth.admin.inviteUserByEmail(email, { redirectTo: SITE + '/login?next=' + encodeURIComponent('/app/dashboard'), data: { company, full_name: name, country, vat_id: vat, phone } });
    if (error || !data.user) throw new Bad(/already|registered|exists/i.test(error?.message ?? '') ? 'This email already has an account.' : 'Could not send the invitation: ' + (error?.message ?? 'unknown'), /already|registered|exists/i.test(error?.message ?? '') ? 409 : 502);
    const { data: m } = await admin.from('members').select('org_id').eq('user_id', data.user.id).maybeSingle();
    if (!m) throw new Error('the invited person has no company');
    const { error: e2 } = await admin.rpc('admin_activate_customer', { p_org: m.org_id });
    if (e2) throw new Error(e2.message);
    await audit(s, 'customer.create', 'organizations', m.org_id, m.org_id, null, { email, company, country });
    return { ok: true, org_id: m.org_id };
  } },
  'staff.list': { roles: ['admin'], run: async () => {
    const { data: rows } = await admin.from('staff_users').select('user_id, role, active, created_at').order('created_at');
    const out = [];
    for (const r of rows ?? []) { const { data } = await admin.auth.admin.getUserById(r.user_id); out.push({ ...r, email: data?.user?.email ?? null }); }
    return { staff: out };
  } },
  'staff.directory': { roles: ['admin', 'support'], run: async () => {
    const { data: rows } = await admin.from('staff_users').select('user_id, role, active');
    const out = [];
    for (const r of rows ?? []) { const { data } = await admin.auth.admin.getUserById(r.user_id); out.push({ user_id: r.user_id, role: r.role, active: r.active, email: data?.user?.email ?? null }); }
    return { staff: out };
  } },
  'staff.invite': { roles: ['admin'], run: async (s, b) => {
    const email = text(b.email, 200).toLowerCase(), role = text(b.role, 20) as StaffRole;
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new Bad('Enter a valid email');
    if (!ROLES.includes(role)) throw new Bad('Choose a role');
    const { data: list } = await admin.auth.admin.listUsers({ page: 1, perPage: 1000 });
    let uid = list?.users.find((u) => u.email?.toLowerCase() === email)?.id ?? null;
    let invited = false;
    if (!uid) {
      const { data, error } = await admin.auth.admin.inviteUserByEmail(email, { redirectTo: SITE + '/admin' });
      if (error || !data.user) throw new Bad('Could not send the invitation: ' + (error?.message ?? 'unknown'), 502);
      uid = data.user.id; invited = true;
    }
    const { data: prev } = await admin.from('staff_users').select('role, active').eq('user_id', uid).maybeSingle();
    const { error } = await admin.from('staff_users').upsert({ user_id: uid, role, active: true, created_by: s.user.id });
    if (error) throw new Error(error.message);
    await audit(s, prev ? 'staff.change_role' : 'staff.add', 'staff_users', uid, null, prev ?? null, { email, role, active: true });
    return { ok: true, invited };
  } },
  'staff.update': { roles: ['admin'], run: async (s, b) => {
    const uid = b.user_id; if (!isUuid(uid)) throw new Bad('Invalid user');
    const { data: cur } = await admin.from('staff_users').select('role, active').eq('user_id', uid).maybeSingle();
    if (!cur) throw new Bad('Not a staff member', 404);
    const patch: Record<string, unknown> = {};
    if (b.role !== undefined) { if (!ROLES.includes(b.role as StaffRole)) throw new Bad('Invalid role'); patch.role = b.role; }
    if (b.active !== undefined) patch.active = !!b.active;
    if (uid === s.user.id && Object.keys(patch).length) throw new Bad('You cannot change your own access. Ask another admin.');
    const wouldLoseAdmin = cur.role === 'admin' && cur.active && (patch.role && patch.role !== 'admin' || patch.active === false);
    if (wouldLoseAdmin) {
      const { count } = await admin.from('staff_users').select('user_id', { count: 'exact', head: true }).eq('role', 'admin').eq('active', true);
      if ((count ?? 0) <= 1) throw new Bad('There must always be at least one active admin');
    }
    const { error } = await admin.from('staff_users').update(patch).eq('user_id', uid);
    if (error) throw new Error(error.message);
    await audit(s, 'staff.update', 'staff_users', uid, null, cur, { ...cur, ...patch });
    return { ok: true };
  } },

  // ---------- customers ----------
  'org.setStatus': { roles: ['admin'], run: async (s, b) => {
    const orgId = b.org_id, status = text(b.status, 20), reason = text(b.reason, 500);
    if (!isUuid(orgId)) throw new Bad('Invalid organization');
    if (!ORG_STATUS.includes(status)) throw new Bad('Invalid status');
    if (reason.length < 3) throw new Bad('Give a reason for the change');
    const { data: cur } = await admin.from('organizations').select('status').eq('id', orgId).maybeSingle();
    if (!cur) throw new Bad('Organization not found', 404);
    const { error } = await admin.from('organizations').update({ status }).eq('id', orgId);
    if (error) throw new Error(error.message);
    await audit(s, 'org.set_status', 'organizations', orgId, orgId, { status: cur.status }, { status }, reason);
    return { ok: true };
  } },
  // ---------- storage reservations and the monthly invoice run ----------
  // The calculator's own model prices the cartons, on the server, from the same settings the public estimate uses.
  'storage.quote': { roles: ['admin'], run: async (_s, b) => {
    let lines; try { lines = cleanCartons(b.lines); } catch (e) { throw new Bad((e as Error).message); }
    const { data: st } = await admin.from('storage_settings').select('*').eq('id', true).single();
    if (!st) throw new Bad('Storage settings are missing', 503);
    const r = calculateStorage(lines, settingsFromRow(st));
    return { cartons: lines.reduce((a, l) => a + l.quantity, 0), shelfBays: r.shelfBays, chargeableVolume: r.chargeableVolume, listMonthly: r.monthlyNet, floorMonthly: r.floorMonthly, minimumMonthly: Number(st.minimum_monthly) };
  } },
  // Saves what was agreed with the customer after the written quote. The price is the calculator's unless an admin agrees another; never below the
  // hard floor unless the admin says so on purpose. A new reservation ends the previous one the day before it starts.
  'storage.reserve': { roles: ['admin'], run: async (s, b) => {
    if (!isUuid(b.org_id)) throw new Bad('Invalid customer');
    let lines; try { lines = cleanCartons(b.lines); } catch (e) { throw new Bad((e as Error).message); }
    const starts = text(b.starts_on, 10); if (!/^\d{4}-\d{2}-\d{2}$/.test(starts) || Number.isNaN(Date.parse(starts))) throw new Bad('Choose the day storage starts');
    const days = Math.abs(Date.parse(starts) - Date.now()) / 86400000; if (days > 400) throw new Bad('That start date is too far away');
    const { data: st } = await admin.from('storage_settings').select('*').eq('id', true).single();
    if (!st) throw new Bad('Storage settings are missing', 503);
    const r = calculateStorage(lines, settingsFromRow(st));
    const agreed = b.agreed_monthly === undefined || b.agreed_monthly === null || b.agreed_monthly === '' ? r.monthlyNet : Number(b.agreed_monthly);
    if (!Number.isFinite(agreed) || agreed < 0 || agreed > 1000000) throw new Bad('Enter the agreed monthly price in zloty');
    if (agreed < r.floorMonthly && b.allow_below_floor !== true) throw new Bad(`${agreed} zł is below the lowest price that still pays for this space (${r.floorMonthly} zł). Choose a higher price, or confirm that you want it anyway.`);
    const { data: id, error } = await admin.rpc('admin_set_storage_reservation', { p_org: b.org_id, p_lines: lines, p_cartons: lines.reduce((a, l) => a + l.quantity, 0), p_bays: r.shelfBays, p_m3: r.chargeableVolume, p_list: r.monthlyNet, p_monthly: agreed, p_starts: starts, p_note: text(b.note, 500), p_by: s.user.id });
    if (error) throw new Bad(error.message);
    await audit(s, 'storage.reserve', 'organizations', b.org_id, b.org_id, null, { reservation: id, cartons: lines.reduce((a, l) => a + l.quantity, 0), bays: r.shelfBays, m3: r.chargeableVolume, list: r.monthlyNet, agreed, starts, below_floor: agreed < r.floorMonthly });
    return { ok: true, id, monthly_net: agreed, list_monthly: r.monthlyNet, shelf_bays: r.shelfBays, chargeable_m3: r.chargeableVolume };
  } },
  'storage.end': { roles: ['admin'], run: async (s, b) => {
    if (!isUuid(b.org_id)) throw new Bad('Invalid customer');
    const on = text(b.ends_on, 10) || null; if (on && !/^\d{4}-\d{2}-\d{2}$/.test(on)) throw new Bad('Choose the last day of storage');
    const { error } = await admin.rpc('admin_end_storage_reservation', { p_org: b.org_id, p_on: on });
    if (error) throw new Bad(error.message);
    await audit(s, 'storage.end', 'organizations', b.org_id, b.org_id, null, { ends_on: on });
    return { ok: true };
  } },
  // One DRAFT Stripe invoice per customer for a month: the storage charge plus everything waiting. Nothing is sent: a person reviews and sends each draft in Stripe.
  'billing.run': { roles: ['admin'], run: async (s, b) => {
    const period = text(b.period, 7); if (!validPeriod(period)) throw new Bad('Choose a month like 2026-12');
    const only = b.org_id === undefined || b.org_id === null || b.org_id === '' ? undefined : String(b.org_id); if (only && !isUuid(only)) throw new Bad('Invalid customer');
    const AUTO_TAX = Deno.env.get('STRIPE_AUTOMATIC_TAX') === 'true';
    const deps: RunDeps = {
      orgs: async (o) => { let q = admin.from('organizations').select('id, name, stripe_customer_id').eq('status', 'active'); if (o) q = q.eq('id', o); const { data } = await q.order('name'); return (data ?? []) as never; },
      writeStorage: async (org, p) => { const { data, error } = await admin.rpc('wms_write_storage_charge', { p_org: org, p_period: p }); if (error) throw new Error(error.message); return data as never; },
      hasWork: async (org) => {
        const { count } = await admin.from('shipping_charges').select('id', { count: 'exact', head: true }).eq('org_id', org).or('and(status.eq.pending,env.eq.production),status.eq.queued');
        return (count ?? 0) > 0;
      },
      itemCount: async (inv) => (await stripe.invoices.retrieve(inv)).lines.data.length,
      ensureCustomer: async (org) => {
        if (org.stripe_customer_id) return org.stripe_customer_id;
        const owner = await ownerOf(org.id);
        const c = await stripe.customers.create({ name: org.name, email: owner?.email ?? undefined, metadata: { org_id: org.id } });
        await admin.from('organizations').update({ stripe_customer_id: c.id }).eq('id', org.id);
        return c.id;
      },
      // Reuse this month's open draft if there is one (so running twice never makes two); otherwise make one. (No Stripe idempotency key: it would hand back a draft that was deleted since.)
      createInvoice: async (p) => {
        const drafts = await stripe.invoices.list({ customer: p.customer, status: 'draft', limit: 20 });
        const have = drafts.data.find((d) => d.metadata?.period === p.period && d.metadata?.org_id === p.orgId);
        if (have) return { id: have.id! };
        const i = await stripe.invoices.create({ customer: p.customer, collection_method: 'send_invoice', days_until_due: 14, auto_advance: false, currency: 'pln', description: p.description, pending_invoice_items_behavior: 'exclude', metadata: { org_id: p.orgId, period: p.period }, ...(AUTO_TAX ? { automatic_tax: { enabled: true } } : {}) });
        return { id: i.id! };
      },
      prepare: async (org, inv) => { const { data, error } = await admin.rpc('usage_prepare_invoice', { p_org: org, p_invoice: inv }); if (error) throw new Error(error.message); return data as never; },
      createItem: async (p) => { await stripe.invoiceItems.create({ customer: p.customer, invoice: p.invoice, amount: p.amount, currency: p.currency, description: p.description, metadata: p.metadata, tax_behavior: 'exclusive' }, { idempotencyKey: p.idempotencyKey }); },
      deleteDraft: async (inv) => { await stripe.invoices.del(inv); },
    };
    const out = await runBilling(deps, period, only);
    await audit(s, 'billing.run', 'organizations', only ?? null, only ?? null, null, { period, invoices: out.results.filter((r) => r.status === 'invoice').length, errors: out.results.filter((r) => r.status === 'error').length });
    return out;
  } },
  // Stripe invoices for a customer (read-only, audited). Resend = email the hosted invoice link through Resend.
  'org.invoices': { roles: ['admin', 'support'], run: async (s, b) => {
    const orgId = b.org_id; if (!isUuid(orgId)) throw new Bad('Invalid organization');
    const { data: o } = await admin.from('organizations').select('stripe_customer_id').eq('id', orgId).maybeSingle();
    if (!o) throw new Bad('Organization not found', 404);
    if (!o.stripe_customer_id) return { invoices: [], customer: null };
    let list;
    try { list = await stripe.invoices.list({ customer: o.stripe_customer_id, limit: 24 }); }
    catch (e) { console.error(e); throw new Bad('Could not reach Stripe', 502); }
    await audit(s, 'org.invoices_view', 'organizations', orgId, orgId, null, null);
    // Invoices of the old monthly plans (Stripe subscriptions) are not shown: they stay in Stripe as accounting records.
    const isPlanInvoice = (i: Stripe.Invoice) => !!((i as unknown as { subscription?: unknown }).subscription ?? (i as unknown as { parent?: { subscription_details?: unknown } }).parent?.subscription_details);
    return { customer: o.stripe_customer_id, invoices: list.data.filter((i) => !isPlanInvoice(i)).map((i) => ({
      id: i.id, number: i.number, created: i.created, status: i.status, currency: i.currency, total: i.total, amount_due: i.amount_due,
      hosted_invoice_url: i.hosted_invoice_url, invoice_pdf: i.invoice_pdf })) };
  } },
  // Delete a DRAFT invoice made by the billing run. Only drafts can go (a sent invoice is voided in Stripe, never deleted). Its charges go back to waiting.
  'invoice.deleteDraft': { roles: ['admin'], run: async (s, b) => {
    const orgId = b.org_id, invId = text(b.invoice_id, 100);
    if (!isUuid(orgId) || !/^in_[A-Za-z0-9]+$/.test(invId)) throw new Bad('Invalid invoice');
    const { data: o } = await admin.from('organizations').select('stripe_customer_id').eq('id', orgId).maybeSingle();
    if (!o?.stripe_customer_id) throw new Bad('Customer has no billing account', 404);
    let inv; try { inv = await stripe.invoices.retrieve(invId); } catch { throw new Bad('Invoice not found', 404); }
    if (inv.customer !== o.stripe_customer_id) throw new Bad('Invoice does not belong to this customer', 403);
    if (inv.status !== 'draft') throw new Bad('Only a draft can be deleted. A sent invoice has to be voided in Stripe.');
    try { await stripe.invoices.del(invId); } catch (e) { throw new Bad('Stripe could not delete it: ' + (e as Error).message, 502); }
    const { data: back, error } = await admin.rpc('usage_invoice_event', { p_invoice: invId, p_event: 'voided' });
    if (error) throw new Error(error.message);
    await audit(s, 'invoice.delete_draft', 'organizations', orgId, orgId, null, { invoice: invId, charges_released: back });
    return { ok: true, released: back };
  } },
  'invoice.resend': { roles: ['admin', 'support'], run: async (s, b) => {
    const orgId = b.org_id, invId = text(b.invoice_id, 100);
    if (!isUuid(orgId) || !/^in_[A-Za-z0-9]+$/.test(invId)) throw new Bad('Invalid invoice');
    const { data: o } = await admin.from('organizations').select('stripe_customer_id').eq('id', orgId).maybeSingle();
    if (!o?.stripe_customer_id) throw new Bad('Customer has no billing account', 404);
    let inv;
    try { inv = await stripe.invoices.retrieve(invId); } catch { throw new Bad('Invoice not found', 404); }
    if (inv.customer !== o.stripe_customer_id) throw new Bad('Invoice does not belong to this customer', 403);   // never trust an id alone
    if (!inv.hosted_invoice_url) throw new Bad('This invoice has no online link');
    const owner = await ownerOf(orgId);
    if (!owner?.email) throw new Bad('No owner email on file');
    const ok = await sendEmail({ to: owner.email, subject: `Invoice ${inv.number ?? ''} from 2ACE`.trim(),
      html: layout('Your invoice', `<p>Here is your invoice${inv.number ? ' <b>' + esc(inv.number) + '</b>' : ''}.</p><p><a href="${esc(inv.hosted_invoice_url)}" style="display:inline-block;background:#FF6A1A;color:#fff;padding:12px 20px;border-radius:999px;text-decoration:none;font-weight:700">View invoice</a></p>`) });
    if (!ok) throw new Bad('Email could not be sent', 502);
    await audit(s, 'invoice.resend', 'organizations', orgId, orgId, null, { invoice: invId, to: owner.email });
    return { ok: true, to: owner.email };
  } },
  'viewas.start': { roles: ['admin', 'support'], run: async (s, b) => {
    const orgId = b.org_id, reason = text(b.reason, 500);
    if (!isUuid(orgId)) throw new Bad('Invalid organization');
    if (reason.length < 3) throw new Bad('Say why you are opening this customer, for the audit log');
    await audit(s, 'impersonate_view', 'organizations', orgId, orgId, null, null, reason);
    return { ok: true };
  } },

  // ---------- receiving: announce differences once ----------
  // Called after "close receiving". Claims the not-yet-announced discrepancies of a delivery (so a retry never emails twice), then emails the
  // customer's owner and our team inbox, with 7-day links to any photos of damaged goods.
  'discrepancy.notify': { roles: ['admin', 'warehouse'], run: async (s, b) => {
    const id = b.booking_id; if (!isUuid(id)) throw new Bad('Invalid delivery');
    const { data: bk } = await admin.from('inbound_bookings').select('id, org_id, ref').eq('id', id).maybeSingle();
    if (!bk) throw new Bad('Delivery not found', 404);
    const { data: claimed } = await admin.from('discrepancies').update({ notified_at: new Date().toISOString() }).eq('booking_id', id).is('notified_at', null)
      .select('id, kind, expected_qty, received_qty, product_id, products(sku, name)');
    if (!claimed?.length) return { notified: 0 };
    const { data: rl } = await admin.from('receipt_lines').select('product_id, photo_paths').eq('booking_id', id);
    const paths = (rl ?? []).flatMap((r) => (r.photo_paths as string[] | null) ?? []);
    const urlFor = new Map<string, string>();
    if (paths.length) { const { data: signed } = await admin.storage.from('receiving').createSignedUrls(paths, 60 * 60 * 24 * 7); for (const x of signed ?? []) if (x.signedUrl && x.path) urlFor.set(x.path, x.signedUrl); }
    const photosOf = (pid: string) => (rl ?? []).filter((r) => r.product_id === pid).flatMap((r) => (r.photo_paths as string[] | null) ?? []).map((p) => urlFor.get(p)).filter(Boolean) as string[];
    const WHY: Record<string, string> = { short: 'fewer arrived than booked', over: 'more arrived than booked', damaged: 'arrived damaged', unexpected: 'was not on the booking' };
    type D = { kind: string; expected_qty: number; received_qty: number; product_id: string; products: { sku: string; name: string } | { sku: string; name: string }[] | null };
    const item = (d: D) => {
      const pr = Array.isArray(d.products) ? d.products[0] : d.products;
      const counts = d.kind === 'short' || d.kind === 'over' ? ` (booked ${d.expected_qty}, received ${d.received_qty})` : d.received_qty ? ` (${d.received_qty} units)` : '';
      const ph = d.kind === 'damaged' ? photosOf(d.product_id) : [];
      return `<li><b>${esc(pr?.sku ?? '')}</b> ${esc(pr?.name ?? '')}: ${WHY[d.kind] ?? esc(d.kind)}${counts}${ph.length ? '<br>' + ph.map((u, i) => `<a href="${esc(u)}">Photo ${i + 1}</a>`).join(' · ') : ''}</li>`;
    };
    const list = `<ul>${(claimed as D[]).map(item).join('')}</ul>`;
    const owner = await ownerOf(bk.org_id);
    if (owner?.email) await sendEmail({ to: owner.email, subject: `Delivery ${bk.ref}: we found differences`,
      html: layout('We found differences in your delivery', `<p>We received delivery <b>${esc(bk.ref)}</b> and found the following:</p>${list}<p>We will contact you about what to do next. You can also see this in your dashboard under Inbound.</p>`) });
    await sendEmail({ to: TEAM_INBOX, subject: `Discrepancies on ${bk.ref} (${claimed.length})`,
      html: layout('Discrepancies opened', `<p>Delivery <b>${esc(bk.ref)}</b> was closed with differences:</p>${list}<p><a href="${SITE}/admin#discrepancies">Open the discrepancies list</a></p>`) });
    await audit(s, 'discrepancy.notify', 'inbound_bookings', id, bk.org_id, null, { count: claimed.length });
    return { notified: claimed.length };
  } },

  // ---------- customer change requests ----------
  // The decision runs as the signed-in staff member (their JWT), so the database function sees who decided and applies the change atomically.
  'change.decide': { roles: ['admin', 'warehouse'], run: async (s, b) => {
    const id = b.id; if (!isUuid(id)) throw new Bad('Invalid request');
    const approve = b.approve === true, note = text(b.note, 500);
    const { data, error } = await userClient(s.token).rpc('decide_change', { p_id: id, p_approve: approve, p_note: note || null });
    if (error) throw new Bad(error.message);
    const c = data as { org_id: string; summary: string; status: string; decision_note: string | null };
    const owner = await ownerOf(c.org_id);
    if (owner?.email) {
      await sendEmail({ to: owner.email, subject: `${approve ? 'Approved' : 'Declined'}: ${c.summary}`,
        html: layout(approve ? 'Your change was approved' : 'Your change was declined',
          `<p><b>${esc(c.summary)}</b></p><p>${approve ? 'We have applied it. You can see the result in your dashboard.' : 'Nothing was changed.'}</p>${c.decision_note ? `<p style="white-space:pre-wrap">${esc(c.decision_note)}</p>` : ''}`) });
    }
    return { ok: true, status: c.status };
  } },

  // ---------- requests inbox ----------
  'request.update': { roles: ['admin', 'support'], run: async (s, b) => {
    const id = b.request_id; if (!isUuid(id)) throw new Bad('Invalid request');
    const { data: cur } = await admin.from('requests').select('status, priority, assignee, org_id').eq('id', id).maybeSingle();
    if (!cur) throw new Bad('Request not found', 404);
    const patch: Record<string, unknown> = { updated_at: new Date().toISOString() };
    if (b.status !== undefined) { if (!REQ_STATUS.includes(text(b.status, 20))) throw new Bad('Invalid status'); patch.status = b.status; }
    if (b.priority !== undefined) { if (!PRIORITY.includes(text(b.priority, 20))) throw new Bad('Invalid priority'); patch.priority = b.priority; }
    if (b.assignee !== undefined) {
      if (b.assignee !== null && !isUuid(b.assignee)) throw new Bad('Invalid assignee');
      if (b.assignee) { const { data: st } = await admin.from('staff_users').select('active').eq('user_id', b.assignee).maybeSingle(); if (!st?.active) throw new Bad('That person is not active staff'); }
      patch.assignee = b.assignee;
    }
    const { error } = await admin.from('requests').update(patch).eq('id', id);
    if (error) throw new Error(error.message);
    await audit(s, 'request.update', 'requests', id, cur.org_id, cur, patch);
    if (b.assignee && b.assignee !== cur.assignee && b.assignee !== s.user.id) {   // tell the new owner (not yourself)
      const { data: who } = await admin.auth.admin.getUserById(b.assignee as string);
      const { data: rq } = await admin.from('requests').select('subject, requester_name').eq('id', id).maybeSingle();
      if (who?.user?.email) await sendEmail({ to: who.user.email, subject: `Assigned to you: ${rq?.subject ?? 'request'}`,
        html: layout('A request was assigned to you', `<p><b>${esc(rq?.subject ?? '')}</b>${rq?.requester_name ? ' from ' + esc(rq.requester_name) : ''}.</p><p><a href="${SITE}/admin#requests/${id}">Open it in the admin panel</a></p>`) });
    }
    return { ok: true };
  } },
  'request.message': { roles: ['admin', 'support'], run: async (s, b) => {
    const id = b.request_id; if (!isUuid(id)) throw new Bad('Invalid request');
    const kind = text(b.kind, 10), body = text(b.body);
    if (!['reply', 'note', 'incoming'].includes(kind)) throw new Bad('Invalid message type');
    if (body.length < 2) throw new Bad('Write a message first');
    const { data: r } = await admin.from('requests').select('id, org_id, subject, requester_name, requester_email, status').eq('id', id).maybeSingle();
    if (!r) throw new Bad('Request not found', 404);
    const direction = kind === 'reply' ? 'out' : kind === 'note' ? 'note' : 'in';
    if (kind === 'reply' && !r.requester_email) throw new Bad('This request has no email address to reply to');
    const { error } = await admin.from('request_messages').insert({ request_id: id, direction, author_id: s.user.id, body });
    if (error) throw new Error(error.message);
    const patch: Record<string, unknown> = { last_message_at: new Date().toISOString(), updated_at: new Date().toISOString() };
    if (kind === 'reply') patch.status = 'waiting';
    if (kind === 'incoming' && r.status !== 'new') patch.status = 'open';
    await admin.from('requests').update(patch).eq('id', id);
    await audit(s, 'request.' + kind, 'requests', id, r.org_id, null, { length: body.length });
    if (kind === 'reply') {
      const emailed = await sendEmail({
        to: r.requester_email!, replyTo: TEAM_INBOX, subject: `Re: ${r.subject}`,
        html: layout(r.subject, `<p style="white-space:pre-wrap">${esc(body)}</p><p style="font-size:13px;color:#666;margin-top:20px">Reply to this email to continue the conversation.</p>`),
      });
      return { ok: true, emailed };
    }
    return { ok: true };
  } },
};

Deno.serve(withMonitoring('admin-api', async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders(req) });
  if (req.method !== 'POST') return json(req, { error: 'method' }, 405);
  let b: Record<string, unknown>;
  try { b = await req.json(); } catch { return json(req, { error: 'bad json' }, 400); }
  const act = actions[String(b.action ?? '')];
  if (!act) return json(req, { error: 'unknown action' }, 400);
  const s = await staffCaller(req, act.roles);
  if ('error' in s) return json(req, { error: s.error }, s.status);
  try { return json(req, await act.run(s, b)); }
  catch (e) {
    if (e instanceof Bad) return json(req, { error: e.message }, e.status);
    await captureException(e, { fn: 'admin-api', action: String(b.action ?? '') });
    return json(req, { error: 'Something went wrong. Nothing was changed if you see this twice, tell the developer.' }, 500);
  }
}));
