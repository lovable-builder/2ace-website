import { el, clear, table, pill, modal, toast, kv, fmtDate, field, loading, failure } from './ui.js';
import { rpc, canAct, loadOrgs, orgName, orgSelect, guarded, ainScans } from './wms.js';

// Returns: goods coming back to the warehouse. The customer announces a return and issues the label; here the parcel is received (weight and longest side
// decide the handling class), each line is inspected and graded (A goes back on the customer's shelf, B and C are set aside in quarantine), and the customer is told.
const KIND = { announced: 'warn', label_issued: 'warn', received: 'warn', graded: 'ok', cancelled: 'muted' };
const LABEL = { announced: 'announced', label_issued: 'label issued, on its way', received: 'received, to inspect', graded: 'graded', cancelled: 'cancelled' };
const GRADE = { A: 'A: sellable, back on the shelf', B: 'B: damaged, set aside', C: 'C: not sellable, set aside' };


// Staff record a return for a customer (the customer only watches): pick the shipped order, set how many of each line come back, and confirm the buyer's address.
function newReturn(ctx, orgs, after) {
  return modal('New return for a customer', (body, done) => {
    const o = orgSelect(orgs, '', 'Choose a customer'), ord = el('select', { 'aria-label': 'Shipped order' }, el('option', { value: '', text: 'Choose a customer first' })), err = el('p', { class: 'err' });
    const f = { name: el('input', { placeholder: 'Buyer: first name and surname' }), phone: el('input', { placeholder: 'Phone' }), email: el('input', { type: 'email', placeholder: 'Email (optional)' }), line1: el('input', { placeholder: 'Street and number' }),
      postal: el('input', { placeholder: 'Postal code' }), city: el('input', { placeholder: 'City' }), country: el('input', { maxlength: '2', value: 'PL', style: 'width:60px' }), reason: el('input', { placeholder: 'Reason (optional)' }) };
    const lines = el('div'); let orders = [];
    o.addEventListener('change', async () => {
      clear(lines); clear(ord);
      orders = o.value ? (await ctx.sb.from('orders').select('id, ref, ship_name, ship_phone, ship_email, ship_line1, ship_line2, ship_postal, ship_city, ship_country, order_lines(product_id, qty, products(sku, name))').eq('org_id', o.value).eq('status', 'shipped').order('created_at', { ascending: false }).limit(100)).data || [] : [];
      ord.append(el('option', { value: '', text: o.value ? (orders.length ? 'Choose a shipped order' : 'No shipped orders yet') : 'Choose a customer first' }), ...orders.map((x) => el('option', { value: x.id, text: x.ref + ' · ' + x.ship_name + ', ' + x.ship_city })));
    });
    ord.addEventListener('change', () => {
      clear(lines); const x = orders.find((y) => y.id === ord.value); if (!x) return;
      f.name.value = x.ship_name || ''; f.phone.value = x.ship_phone || ''; f.email.value = x.ship_email || ''; f.line1.value = [x.ship_line1, x.ship_line2].filter(Boolean).join(' '); f.postal.value = x.ship_postal || ''; f.city.value = x.ship_city || ''; f.country.value = x.ship_country || 'PL';
      (x.order_lines || []).forEach((l) => lines.append(el('div', { class: 'row line', 'data-pid': l.product_id }, el('span', { text: `${l.products.sku} - ${l.products.name} (ordered ${l.qty})` }), el('input', { type: 'number', min: '0', value: '0', 'aria-label': 'Units coming back', style: 'width:90px' }))));
    });
    const go = el('button', { class: 'btn', text: 'Record the return', onclick: () => guarded(go, err, async () => {
      if (!o.value) throw new Error('Choose a customer'); if (!ord.value) throw new Error('Choose the order the goods come from');
      const ls = [...lines.querySelectorAll('.line')].map((r) => ({ product_id: r.dataset.pid, qty: Number(r.querySelector('input').value) })).filter((l) => l.qty > 0);
      if (!ls.length) throw new Error('Enter how many of each product are coming back');
      const r = await rpc(ctx, 'create_return', { p_org: o.value, p_order: ord.value, p_buyer: { name: f.name.value, phone: f.phone.value, email: f.email.value, line1: f.line1.value, postal: f.postal.value, city: f.city.value, country: f.country.value }, p_reason: f.reason.value || null, p_lines: ls });
      done(r); }) });
    body.append(field('Customer', o), field('Order', ord), lines, el('div', { class: 'row' }, field('Buyer', f.name), field('Phone', f.phone), field('Email', f.email)), field('Street and number', f.line1),
      el('div', { class: 'row' }, field('Postal code', f.postal), field('City', f.city), field('Country', f.country)), field('Reason', f.reason), err, el('div', { class: 'row end' }, el('button', { class: 'btn ghost', onclick: () => done(null), text: 'Cancel' }), go));
  }).then((r) => { if (r) { toast(`${r.ref} recorded. The customer sees it under Returns.`); after(); } });
}

export async function render(ctx, root, params) {
  if (params && params[0]) return detail(ctx, root, params[0]);
  clear(root).append(el('h1', { text: 'Returns' }), loading());
  const orgs = await loadOrgs(ctx);
  let tab = 'todo'; const holder = el('div'), tabs = el('div', { class: 'row' });
  const { data, error } = await ctx.sb.from('returns').select('*, return_lines(qty, products(sku))').order('created_at', { ascending: false }).limit(300);
  if (error) return clear(root).append(el('h1', { text: 'Returns' }), failure(error));
  const all = data || [];
  const sets = { todo: (r) => ['announced', 'label_issued', 'received'].includes(r.status), done: (r) => r.status === 'graded', cancelled: (r) => r.status === 'cancelled' };
  const show = () => {
    clear(tabs).append(...[['todo', 'To handle'], ['done', 'Graded'], ['cancelled', 'Cancelled']].map(([k, l]) => el('button', { class: 'btn tiny ' + (tab === k ? '' : 'ghost'), text: l + ' (' + all.filter(sets[k]).length + ')', onclick: () => { tab = k; show(); } })));
    const rows = all.filter(sets[tab]);
    clear(holder).append(table([
      { label: 'Return', render: (r) => el('strong', { text: r.ref }) }, { label: 'Customer', render: (r) => orgName(orgs, r.org_id) }, { label: 'Buyer', render: (r) => r.buyer_name + ', ' + r.buyer_city },
      { label: 'Items', render: (r) => (r.return_lines || []).map((l) => l.products.sku + ' × ' + l.qty).join(', ') }, { label: 'Status', render: (r) => pill(LABEL[r.status] || r.status, KIND[r.status]) }, { label: 'Announced', render: (r) => fmtDate(r.created_at) },
    ], rows, (r) => ctx.go('returns/' + r.id)));
    if (!rows.length) holder.append(el('p', { class: 'muted', text: tab === 'todo' ? 'No returns waiting. When a customer announces one it appears here.' : 'Nothing here.' }));
  };
  clear(root).append(el('div', { class: 'row between' }, el('h1', { text: 'Returns' }), canAct(ctx) && el('button', { class: 'btn', text: 'New return', onclick: () => newReturn(ctx, orgs, () => render(ctx, root)) })), el('p', { class: 'muted', text: 'Parcels coming back for our customers. Receive each one when it arrives, then inspect and grade every line. The customer is emailed the outcome.' }), tabs, holder); show();
}

async function detail(ctx, root, id) {
  clear(root).append(loading());
  const orgs = await loadOrgs(ctx);
  const [rt, ln, sh, ch] = await Promise.all([
    ctx.sb.from('returns').select('*').eq('id', id).maybeSingle(),
    ctx.sb.from('return_lines').select('id, qty, received_qty, grade, note, ain, products(sku, name, internal_code)').eq('return_id', id).order('id'),
    ctx.sb.from('shipments').select('status, carrier, service_name, tracking_numbers').eq('return_id', id).order('created_at', { ascending: false }),
    ctx.sb.from('shipping_charges').select('kind, net, status, size_class, note').eq('return_id', id),
  ]);
  const r = rt.data; if (!r) return clear(root).append(el('p', { class: 'err', text: 'Return not found.' }), el('button', { class: 'btn ghost', onclick: () => ctx.go('returns'), text: 'Back' }));
  const act = canAct(ctx), reload = () => detail(ctx, root, id), lines = ln.data || [], label = (sh.data || []).find((s) => s.status === 'purchased');
  const fee = (ch.data || []).find((c) => c.kind === 'return_handling');
  // receive
  const receiveBox = () => {
    const w = el('input', { type: 'number', min: '1', max: '70000', placeholder: 'Weight in grams', 'aria-label': 'Weight in grams' }), sd = el('input', { type: 'number', min: '1', max: '300', step: 'any', placeholder: 'Longest side in cm', 'aria-label': 'Longest side in cm' }), err = el('p', { class: 'err' });
    const go = el('button', { class: 'btn', text: 'Receive the parcel', onclick: () => guarded(go, err, async () => { await rpc(ctx, 'receive_return', { p_return: id, p_weight_g: Number(w.value), p_side_cm: Number(sd.value) }); toast('Parcel received'); reload(); }) });
    return el('section', { class: 'card' }, el('h2', { text: 'The parcel has arrived' }), el('p', { class: 'muted', text: 'Weigh it and measure its longest side. This decides the handling fee class. Then inspect the goods line by line.' }), el('div', { class: 'row' }, field('Weight (g)', w), field('Longest side (cm)', sd)), err, el('div', { class: 'row' }, go));
  };
  // grade one line
  const gradeRow = (l) => {
    if (l.grade) return el('div', { class: 'row' }, pill(l.grade, l.grade === 'A' ? 'ok' : 'bad'), ` ${l.received_qty} of ${l.qty} came back. ${GRADE[l.grade] || ''}`, l.note && el('span', { class: 'muted', text: ' · ' + l.note }));
    if (r.status !== 'received' || !act) return el('span', { class: 'muted', text: r.status === 'received' ? '' : 'Receive the parcel first' });
    const q = ainScans('AIN scans of the pieces that came back'), g = el('select', { 'aria-label': 'Grade' }, el('option', { value: '', text: 'Grade' }), ...Object.entries(GRADE).map(([k, t]) => el('option', { value: k, text: t }))), nt = el('input', { placeholder: 'Note (optional)', 'aria-label': 'Note' }), err = el('p', { class: 'err' });
    const go = el('button', { class: 'btn tiny', text: 'Save grade', onclick: () => guarded(go, err, async () => {
      const ains = q.list();
      if (!ains.length && !confirm('Nothing scanned: book this line as nothing came back?')) return;
      const res = await rpc(ctx, 'grade_return_line', { p_line: l.id, p_received: ains.length, p_grade: g.value || null, p_note: nt.value, p_ains: ains });
      if (res && res.finished) { try { await ctx.api('return.notify', { id }); toast('Return finished and the customer was told'); } catch (e) { toast('Return finished. The email could not be sent: ' + e.message, true); } } else toast('Saved');
      reload(); }) });
    return el('div', {}, el('div', { class: 'row' }, field('Scan the AIN of every piece that came back', q.box), field('Grade', g), field('Note', nt), go), err);
  };
  const cancel = async () => { try { await rpc(ctx, 'cancel_return', { p_return: id }); toast('Cancelled'); reload(); } catch (e) { toast(e.message, true); } };
  clear(root).append(
    el('div', { class: 'row between' }, el('div', {}, el('button', { class: 'btn ghost tiny', onclick: () => ctx.go('returns'), text: '← Returns' }), el('h1', { text: r.ref + ' ' }), pill(LABEL[r.status] || r.status, KIND[r.status])),
      act && r.status === 'announced' && !label && el('button', { class: 'btn ghost', onclick: cancel, text: 'Cancel return' })),
    el('div', { class: 'cols' },
      el('section', { class: 'card' }, el('h2', { text: 'Return' }), kv([['Customer', orgName(orgs, r.org_id)], ['Reason', r.reason], ['Announced', fmtDate(r.created_at)], ['Received', r.received_at ? fmtDate(r.received_at) + ` (${r.weight_g} g, longest side ${r.side_cm} cm)` : null], ['Graded', r.graded_at ? fmtDate(r.graded_at) : null], ['Customer told', r.notified_at ? fmtDate(r.notified_at) : null], ['Fee', 'Pay as you go: a handling fee per return']])),
      el('section', { class: 'card' }, el('h2', { text: 'The buyer' }), kv([['Name', r.buyer_name], ['Company', r.buyer_company], ['Address', [r.buyer_line1, r.buyer_line2].filter(Boolean).join(', ')], ['Postal code and city', `${r.buyer_postal} ${r.buyer_city}`], ['Country', r.buyer_country], ['Phone', r.buyer_phone], ['Email', r.buyer_email]]))),
    el('section', { class: 'card' }, el('h2', { text: 'Return label' }), label ? kv([['Carrier', label.service_name || label.carrier], ['Tracking', (label.tracking_numbers || []).join(', ') || 'Not available yet']]) : el('p', { class: 'muted', text: 'No label was issued here. The goods may still arrive.' })),
    ['announced', 'label_issued'].includes(r.status) && act && receiveBox(),
    el('section', { class: 'card' }, el('h2', { text: 'Goods' }), ...lines.map((l) => el('div', { class: 'ex' }, el('b', { text: `${l.products.sku} · ${l.products.name}` }), el('p', { class: 'muted', text: `AIN ${l.ain || l.products.internal_code || '-'}. The customer says ${l.qty} are coming back.` }), gradeRow(l)))),
    fee && el('section', { class: 'card' }, el('h2', { text: 'Handling fee' }), kv([['Class', fee.size_class], ['Fee', Number(fee.net).toFixed(2).replace('.', ',') + ' zł + VAT'], ['Status', fee.status === 'waived' ? 'Test, never invoiced' : fee.status], ['Note', fee.note]])));
}
