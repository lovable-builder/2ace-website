import { el, clear, table, statusPill, fmtDay, field, kv, modal, toast, loading, failure } from './ui.js';
import { guarded, rpc } from './wms.js';

// Billing on the customer page, matched to the storage calculator:
//  * Storage reservation: the cartons agreed from the start, priced by the calculator model on the server, set by an admin after a written quote.
//  * Charges: what is waiting for the next invoice (storage, pick and pack, services, returns, labels), services staff add from the price list, and the monthly draft invoice.
// Deleting a draft invoice (only drafts can be deleted): its charges go back to waiting, so the next run can invoice them again.
export function deleteDraft(ctx, orgId, invoiceId, btn) {
  return modal('Delete this draft invoice?', (b, done) => {
    const err = el('p', { class: 'err' });
    const go = el('button', { class: 'btn', text: 'Delete the draft', onclick: () => guarded(go, err, async () => { await ctx.api('invoice.deleteDraft', { org_id: orgId, invoice_id: invoiceId }); done(true); }) });
    b.append(el('p', { text: 'The draft is deleted in Stripe and nothing is sent to the customer. The charges on it go back to waiting and will be on the next draft you prepare.' }), err,
      el('div', { class: 'row end' }, el('button', { class: 'btn ghost', text: 'Keep it', onclick: () => done(null) }), go));
  }).then((ok) => { if (ok) toast('Draft deleted'); return !!ok; });
}
export const money = (n) => Number(n || 0).toLocaleString('pl-PL', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' zł';
const KIND = { storage: 'Storage', handling: 'Pick and pack', service: 'Services', return_handling: 'Returns with inspection', label: 'Shipping labels', return_label: 'Return labels', adjustment: 'Shipping adjustments', credit: 'Credits' };
const prevMonth = () => { const d = new Date(); d.setDate(1); d.setMonth(d.getMonth() - 1); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0'); };
const today = () => new Date().toISOString().slice(0, 10);

export function storageCard(ctx, orgId) {
  const isAdmin = ctx.me.role === 'admin', body = el('div'), card = el('section', { class: 'card', id: 'storage-card' }, el('h2', { text: 'Storage reservation' }), body);
  const draw = async () => {
    clear(body).append(loading());
    const [res, use] = await Promise.all([
      ctx.sb.from('storage_reservations').select('*').eq('org_id', orgId).order('starts_on', { ascending: false }).limit(6),
      ctx.sb.rpc('storage_usage', { p_org: orgId }),
    ]);
    if (res.error) return clear(body).append(el('p', { class: 'err', text: res.error.message }));
    const cur = (res.data || []).find((r) => r.status === 'active'), u = use.data || {};
    clear(body);
    if (!cur) body.append(el('p', { class: 'muted', text: 'No storage is reserved for this customer yet. Agree the cartons in a written quote, then set them here. Until then no storage is charged.' }));
    else {
      const pct = Number(cur.chargeable_m3) > 0 ? Math.round((Number(u.used_m3 || 0) / Number(cur.chargeable_m3)) * 100) : 0;
      body.append(kv([
        ['Cartons agreed', String(cur.cartons) + ' in ' + (cur.lines || []).length + ' size' + ((cur.lines || []).length === 1 ? '' : 's')],
        ['Shelf bays', String(cur.shelf_bays)], ['Billed volume', Number(cur.chargeable_m3) + ' m³'],
        ['Calculator price', money(cur.list_monthly_net) + ' / month'],
        ['Agreed price', el('b', { text: money(cur.monthly_net) + ' / month' }), Number(cur.monthly_net) !== Number(cur.list_monthly_net) && el('small', { class: 'muted', text: '  (differs from the calculator)' })],
        ['Since', fmtDay(cur.starts_on)],
        ['Promotion', cur.free_until ? (new Date(cur.free_until) > new Date() ? 'Free storage until ' : 'Free storage ended ') + fmtDay(cur.free_until) + (cur.free_max_m3 ? ' (up to ' + Number(cur.free_max_m3) + ' m³; the rest is billed)' : '') : 'None'],
        ['Note', cur.note || '-'],
        ['In use now', el('span', { class: Number(u.over) ? 'err' : '', text: (u.used_m3 ?? 0) + ' m³ of ' + Number(cur.chargeable_m3) + ' m³ (' + pct + '%)' + (u.unknown_products ? ' · ' + u.unknown_products + ' product(s) without sizes not counted' : '') + (u.over ? ' · OVER the reserved space' : '') })]]));
      if (u.over) body.append(el('p', { class: 'err', text: 'This customer stores more than they reserved. Agree a bigger reservation with them; nothing extra is billed automatically.' }));
    }
    body.append(el('div', { class: 'row' },
      isAdmin && el('button', { class: 'btn ghost tiny', text: cur ? 'Change the reservation' : 'Set the reservation', onclick: () => edit(cur) }),
      isAdmin && cur && el('button', { class: 'btn ghost tiny', text: 'Free period', onclick: () => free(cur) }),
      isAdmin && cur && el('button', { class: 'btn ghost tiny', text: 'End it', onclick: () => end() })));
    if ((res.data || []).length > 1) body.append(el('details', {}, el('summary', { text: 'History (' + res.data.length + ')' }), table([
      { label: 'From', render: (r) => fmtDay(r.starts_on) }, { label: 'To', render: (r) => (r.ends_on ? fmtDay(r.ends_on) : 'open') }, { label: 'Cartons', key: 'cartons' },
      { label: 'Bays', key: 'shelf_bays' }, { label: 'Price', render: (r) => money(r.monthly_net) }, { label: 'Status', render: (r) => statusPill(r.status) }], res.data)));
  };
  // Give or take back free storage for this one customer (the storage promotion sets it by itself for new customers).
  const free = (cur) => modal('Free storage period', (b, done) => {
    const until = el('input', { type: 'date', value: cur.free_until || '' }), max = el('input', { type: 'number', min: '0', step: '0.5', placeholder: 'No limit', value: cur.free_max_m3 ? String(cur.free_max_m3) : '' }), err = el('p', { class: 'err' });
    const go = el('button', { class: 'btn', text: 'Save', onclick: () => guarded(go, err, async () => { await rpc(ctx, 'set_reservation_free', { p_org: orgId, p_until: until.value || null, p_max_m3: max.value === '' ? null : Number(max.value) }); done(true); }) });
    b.append(el('p', { class: 'muted', text: 'Storage is free before this day (the day itself is billed). Leave the day empty to take the free period away. With a volume, only the part above it is billed during the free period. Months already billed do not change.' }),
      field('Free until', until), field('Free up to (m³, optional)', max), err, el('div', { class: 'row end' }, el('button', { class: 'btn ghost', text: 'Cancel', onclick: () => done(null) }), go));
  }).then((ok) => { if (ok) { toast('Free period saved'); draw(); } });
  const end = () => modal('End the reservation', (b, done) => {
    const on = el('input', { type: 'date', value: today() }), err = el('p', { class: 'err' });
    const go = el('button', { class: 'btn', text: 'End it', onclick: () => guarded(go, err, async () => { await ctx.api('storage.end', { org_id: orgId, ends_on: on.value }); done(true); }) });
    b.append(el('p', { class: 'muted', text: 'Storage is charged up to and including this day. Choose it when the customer has taken their goods away.' }), field('Last day of storage', on), err, el('div', { class: 'row end' }, el('button', { class: 'btn ghost', text: 'Cancel', onclick: () => done(null) }), go));
  }).then((ok) => { if (ok) { toast('Reservation ended'); draw(); } });
  const edit = (cur) => modal('Reserve storage', (b, done) => {
    const rows = ((cur && cur.lines) || [{ length: 40, width: 30, height: 30, quantity: 10 }]).map((x) => ({ ...x }));
    const list = el('div'), out = el('div'), err = el('p', { class: 'err' });
    const agreed = el('input', { type: 'number', min: '0', step: '1', placeholder: 'Calculator price' }), starts = el('input', { type: 'date', value: today() }), note = el('input', { maxlength: '500', placeholder: 'For example: quote Q-12, agreed 6 Dec', value: (cur && cur.note) || '' });
    const below = el('input', { type: 'checkbox' }), belowRow = el('label', { class: 'field', hidden: true }, el('span', { text: 'I know this is below the lowest price that pays for the space, and I want it anyway' }), below);
    let priced = null;
    const num = (r, k, w) => { const i = el('input', { type: 'number', min: '1', step: k === 'quantity' ? '1' : 'any', value: String(r[k]), style: 'width:' + w, 'aria-label': k }); i.addEventListener('input', () => { r[k] = i.value; priced = null; out.textContent = ''; }); return i; };
    const drawRows = () => { clear(list); rows.forEach((r, i) => list.append(el('div', { class: 'row' }, num(r, 'length', '64px'), '×', num(r, 'width', '64px'), '×', num(r, 'height', '64px'), 'cm ·', num(r, 'quantity', '76px'), 'cartons',
      rows.length > 1 && el('button', { class: 'btn ghost tiny', text: 'Remove', onclick: () => { rows.splice(i, 1); priced = null; drawRows(); } })))); };
    drawRows();
    const price = el('button', { class: 'btn', text: 'Price these cartons', onclick: () => guarded(price, err, async () => {
      priced = await ctx.api('storage.quote', { lines: rows });
      agreed.value = String(priced.listMonthly);
      clear(out).append(el('div', { class: 'ex' }, el('b', { text: 'The calculator says' }), kv([['Cartons', String(priced.cartons)], ['Shelf bays', String(priced.shelfBays)], ['Billed volume', priced.chargeableVolume + ' m³'],
        ['Monthly price', money(priced.listMonthly)], ['Lowest price that pays for it', money(priced.floorMonthly)]])));
    }) });
    agreed.addEventListener('input', () => { belowRow.hidden = !(priced && Number(agreed.value) < priced.floorMonthly); });
    const save = el('button', { class: 'btn', text: 'Save the reservation', onclick: () => guarded(save, err, async () => {
      if (!priced) throw new Error('Press "Price these cartons" first, so you see what you are agreeing to.');
      await ctx.api('storage.reserve', { org_id: orgId, lines: rows, agreed_monthly: agreed.value === '' ? null : Number(agreed.value), starts_on: starts.value, note: note.value, allow_below_floor: below.checked });
      done(true);
    }) });
    b.append(el('p', { class: 'muted', text: 'Enter the cartons agreed with the customer (outer size in cm and how many). The price is worked out exactly like the storage calculator on the website, net of VAT. A new reservation ends the old one the day before it starts.' }),
      list, el('div', { class: 'row' }, el('button', { class: 'btn ghost tiny', text: '+ Another carton size', onclick: () => { rows.push({ length: 40, width: 30, height: 30, quantity: 1 }); priced = null; drawRows(); } }), price), out,
      field('Agreed price per month (zł net)', agreed), belowRow, field('Storage starts', starts), field('Note', note), err,
      el('div', { class: 'row end' }, el('button', { class: 'btn ghost', text: 'Cancel', onclick: () => done(null) }), save));
  }).then((ok) => { if (ok) { toast('Reservation saved'); draw(); } });
  draw();
  return card;
}

export function chargesCard(ctx, orgId) {
  const isAdmin = ctx.me.role === 'admin', body = el('div'), card = el('section', { class: 'card', id: 'charges-card' }, el('h2', { text: 'Charges and invoice' }), body);
  const draw = async () => {
    clear(body).append(loading());
    const { data, error } = await ctx.sb.from('shipping_charges').select('id, kind, net, status, env, service_key, qty, note, created_at, period').eq('org_id', orgId).in('status', ['pending', 'waived']).order('created_at', { ascending: false }).limit(200);
    if (error) return clear(body).append(failure(error));
    const live = (data || []).filter((c) => c.status === 'pending'), test = (data || []).filter((c) => c.status === 'waived');
    const sum = (a) => a.reduce((t, c) => t + Number(c.net), 0), by = {};
    live.forEach((c) => { const k = KIND[c.kind] || c.kind; (by[k] ||= { n: 0, net: 0 }); by[k].n += c.kind === 'service' ? Number(c.qty) : 1; by[k].net += Number(c.net); });
    clear(body);
    body.append(live.length ? el('div', {}, el('p', {}, el('b', { text: money(sum(live)) }), ' net waiting for the next invoice'), kv(Object.entries(by).map(([k, v]) => [k, v.n + ' · ' + money(v.net)])))
      : el('p', { class: 'muted', text: 'Nothing is waiting. Charges appear here as the warehouse works, once "Invoice this customer" is ticked above.' }));
    if (test.length) body.append(el('p', { class: 'muted small', text: test.length + ' test charge(s) recorded as waived (' + money(sum(test)) + '). They are never invoiced.' }));
    const svc = (data || []).filter((c) => c.kind === 'service');
    if (svc.length) body.append(el('details', {}, el('summary', { text: 'Services added by staff (' + svc.length + ')' }), table([
      { label: 'When', render: (c) => fmtDay(c.created_at) }, { label: 'Service', render: (c) => (c.service_key || '') + (c.note ? ' · ' + c.note : '') }, { label: 'Qty', render: (c) => String(Number(c.qty)) },
      { label: 'Net', render: (c) => money(c.net) }, { label: 'State', render: (c) => (c.status === 'waived' ? 'test' : 'waiting') },
      { label: '', render: (c) => el('button', { class: 'btn ghost tiny', text: 'Take back', onclick: async (e) => { e.target.disabled = true; try { await rpc(ctx, 'void_service_charge', { p_charge: c.id }); toast('Taken back'); draw(); } catch (x) { toast(x.message, true); e.target.disabled = false; } } }) }], svc)));
    if (isAdmin) {
      const { data: ss } = await ctx.sb.from('org_shipping_settings').select('usage_billing_live').eq('org_id', orgId).maybeSingle();
      const live = el('input', { type: 'checkbox', ...(ss && ss.usage_billing_live ? { checked: true } : {}), onchange: async (e) => { e.target.disabled = true; try { await ctx.api('org.setShipping', { org_id: orgId, patch: { usage_billing_live: e.target.checked } }); toast(e.target.checked ? 'This customer will be invoiced' : 'Test only: nothing will be invoiced'); draw(); } catch (x) { toast(x.message, true); e.target.checked = !e.target.checked; e.target.disabled = false; } } });
      body.append(el('label', { class: 'field' }, el('span', { text: 'Invoice this customer (off = every charge is recorded as a test and never invoiced)' }), live));
    }
    body.append(el('div', { class: 'row' }, el('button', { class: 'btn ghost tiny', text: 'Add a service', onclick: addService }),
      isAdmin && el('button', { class: 'btn tiny', text: 'Prepare the invoice draft', onclick: runInvoice })));
  };
  const addService = async () => {
    let cat = []; try { cat = await rpc(ctx, 'service_catalogue'); } catch (e) { return toast(e.message, true); }
    modal('Add a service', (b, done) => {
      const sel = el('select', {}, cat.map((c) => el('option', { value: c.key, text: c.label + ' · ' + money(c.net) + ' ' + c.unit }))), qty = el('input', { type: 'number', min: '0', step: 'any', value: '1' }), note = el('input', { maxlength: '200', placeholder: 'Optional, shown on our records' }), err = el('p', { class: 'err' });
      const go = el('button', { class: 'btn', text: 'Add the charge', onclick: () => guarded(go, err, async () => { await rpc(ctx, 'add_service_charge', { p_org: orgId, p_key: sel.value, p_qty: Number(qty.value), p_order: null, p_note: note.value }); done(true); }) });
      b.append(el('p', { class: 'muted', text: 'The price is copied from the price list now. It is added to the next invoice of this customer.' }), field('Service', sel), field('How many', qty), field('Note', note), err, el('div', { class: 'row end' }, el('button', { class: 'btn ghost', text: 'Cancel', onclick: () => done(null) }), go));
    }).then((ok) => { if (ok) { toast('Added'); draw(); } });
  };
  const runInvoice = () => modal('Prepare the invoice draft', (b, done) => {
    const period = el('input', { type: 'month', value: prevMonth() }), err = el('p', { class: 'err' }), out = el('div');
    const go = el('button', { class: 'btn', text: 'Prepare the draft', onclick: () => guarded(go, err, async () => {
      const r = await ctx.api('billing.run', { period: period.value, org_id: orgId }), x = r.results[0];
      clear(out).append(!x ? el('p', { text: 'This customer is not active, so nothing was prepared.' }) : x.status === 'invoice' ? el('div', { class: 'ex' }, el('b', { text: 'Draft ready: ' + money(x.total_cents / 100) + ' net, ' + x.lines + ' line(s)' }), el('p', { text: (x.message ? x.message + ' ' : '') + 'It is a draft: nothing was sent. Open it in Stripe, check it, and send it.' }), el('a', { href: 'https://dashboard.stripe.com/invoices/' + x.invoice_id, target: '_blank', rel: 'noopener', text: 'Open in Stripe' }))
        : x.status === 'nothing' ? el('p', { text: 'Nothing to invoice for this month.' }) : el('div', { class: 'err' }, x.message || x.status));
      draw();
    }) });
    b.append(el('p', { class: 'muted', text: 'Creates one DRAFT invoice in Stripe for the month: the storage reservation by day, plus every service, pick and pack, return and label waiting. Nothing is sent to the customer until you send it in Stripe. Running it again for the same month adds nothing twice.' }),
      field('Month', period), err, out, el('div', { class: 'row end' }, el('button', { class: 'btn ghost', text: 'Close', onclick: () => done(null) }), go));
  });
  draw();
  return card;
}

// All customers at once, from the Billing page: one draft per active customer.
export async function renderBillingPage(ctx, root) {
  const out = el('div'), err = el('p', { class: 'err' }), period = el('input', { type: 'month', value: prevMonth() });
  const go = el('button', { class: 'btn', text: 'Prepare all drafts', onclick: () => guarded(go, err, async () => {
    clear(out).append(el('p', { class: 'muted', text: 'Working…' }));
    const r = await ctx.api('billing.run', { period: period.value });
    clear(out).append(table([
      { label: 'Customer', key: 'name' },
      { label: 'Result', render: (x) => ({ invoice: 'Draft ready', nothing: 'Nothing to invoice', needs_person: 'Needs a person', error: 'Error' })[x.status] || x.status },
      { label: 'Net total', render: (x) => (x.total_cents == null ? '-' : money(x.total_cents / 100)) },
      { label: 'Lines', render: (x) => (x.lines == null ? '-' : String(x.lines)) },
      { label: '', render: (x) => (x.invoice_id ? el('div', { class: 'row' }, el('a', { href: 'https://dashboard.stripe.com/invoices/' + x.invoice_id, target: '_blank', rel: 'noopener', text: 'Edit and send in Stripe' }), el('button', { class: 'btn ghost tiny', text: 'Delete draft', onclick: (e) => { const b = e.target; deleteDraft(ctx, x.org_id, x.invoice_id).then((ok) => { if (ok) { b.disabled = true; b.textContent = 'Deleted'; } }); } })) : x.message || '') }], r.results));
  }) });
  clear(root).append(el('h1', { text: 'Billing' }),
    el('p', { class: 'muted', text: 'Once a month, prepare the invoices. This creates one DRAFT invoice in Stripe per active customer: their storage reservation (by day) plus every service, pick and pack, return and label waiting. Nothing is sent to anyone. Open each draft in Stripe, check it, and send it. Running it twice for the same month never adds anything twice.' }),
    el('section', { class: 'card' }, el('h2', { text: 'Prepare the month' }), el('div', { class: 'row' }, field('Month to invoice', period), go), err, out),
    el('p', { class: 'muted small', text: 'Only customers marked "Live" (open the customer, tick "Invoice this customer") have charges that can be invoiced. Others are recorded as test and skipped.' }));
}

export const render = renderBillingPage;
