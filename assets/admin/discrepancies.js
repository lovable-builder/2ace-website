import { el, clear, table, pill, modal, toast, fmtDate, field } from './ui.js';
import { rpc, canAct, loadOrgs, orgName, orgSelect, guarded } from './wms.js';

const WHY = { short: 'Fewer arrived than booked', over: 'More arrived than booked', damaged: 'Arrived damaged', unexpected: 'Not on the booking' };

export async function render(ctx, root) {
  clear(root).append(el('h1', { text: 'Discrepancies' }), el('p', { class: 'muted', text: 'Loading…' }));
  const orgs = await loadOrgs(ctx);
  const st = el('select', {}, el('option', { value: 'open', text: 'Open' }), el('option', { value: 'resolved', text: 'Resolved' }), el('option', { value: '', text: 'All' }));
  const holder = el('div');
  let asked = {};   // discrepancy id -> pending approval
  const load = async () => {
    asked = Object.fromEntries(((await ctx.sb.from('customer_approvals').select('id, ref_id, status').eq('ref_type', 'discrepancy').eq('status', 'pending')).data || []).map((a) => [a.ref_id, a]));
    let q = ctx.sb.from('discrepancies').select('*, products(sku, name), inbound_bookings(ref)').order('created_at', { ascending: false }).limit(200);
    if (st.value) q = q.eq('status', st.value);
    const { data, error } = await q; if (error) return clear(holder).append(el('p', { class: 'err', text: error.message }));
    clear(holder).append(table([
      { label: 'Delivery', render: (d) => el('a', { href: '#inbound/' + d.booking_id, text: d.inbound_bookings.ref }) }, { label: 'Customer', render: (d) => orgName(orgs, d.org_id) },
      { label: 'Product', render: (d) => `${d.products.sku} - ${d.products.name}` }, { label: 'Issue', render: (d) => el('div', {}, pill(d.kind, d.status === 'open' ? 'warn' : 'muted'), el('small', { class: 'muted', text: ' ' + WHY[d.kind] })) },
      { label: 'Booked / got', render: (d) => `${d.expected_qty} / ${d.received_qty}` }, { label: 'Found', render: (d) => fmtDate(d.created_at) },
      { label: 'Decision', render: (d) => (d.status === 'resolved' ? d.resolution : asked[d.id] ? pill('Waiting for the customer', 'warn') : canAct(ctx) ? el('div', { class: 'row' }, el('button', { class: 'btn tiny', text: 'Ask customer', onclick: () => askCustomer(d) }), el('button', { class: 'btn ghost tiny', text: 'Resolve', onclick: () => resolve(d) })) : '-') },
    ], data));
  };
  const resolve = (d) => modal('Resolve: ' + WHY[d.kind], (body, done) => {
    const t = el('textarea', { rows: '3', placeholder: 'What was decided? e.g. "Customer informed, accepts short delivery"' }), err = el('p', { class: 'err' });
    const go = el('button', { class: 'btn', text: 'Mark resolved', onclick: () => guarded(go, err, async () => { await rpc(ctx, 'resolve_discrepancy', { p_id: d.id, p_resolution: t.value }); done(true); }) });
    body.append(t, err, el('div', { class: 'row end' }, el('button', { class: 'btn ghost', onclick: () => done(null), text: 'Cancel' }), go));
  }).then((ok) => { if (ok) { toast('Resolved'); load(); } });
  // The customer decides in four situations; 2ACE raises the case and then acts on the answer.
  const KINDS = { delivery_difference: 'Delivery differs from the notice', damaged_goods: 'Goods arrived damaged', return_grade: 'Return in grade B or C', write_off: 'Write-off' };
  const approvalDialog = (title, pre) => modal(title, (body, done) => {
    const o = pre.org ? el('input', { value: orgName(orgs, pre.org), disabled: true }) : orgSelect(orgs, '', 'Choose a customer');
    const kind = el('select', { 'aria-label': 'Kind' }, Object.entries(KINDS).map(([k, v]) => el('option', { value: k, text: v, ...(k === pre.kind ? { selected: true } : {}) })));
    const summary = el('textarea', { rows: '2', placeholder: 'What happened', value: pre.summary || '' }), proposal = el('textarea', { rows: '2', placeholder: 'What 2ACE proposes, e.g. "Accept the short delivery"' }), err = el('p', { class: 'err' });
    const go = el('button', { class: 'btn', text: 'Ask the customer', onclick: () => guarded(go, err, async () => {
      if (!o.value && !pre.org) throw new Error('Choose a customer');
      await rpc(ctx, 'request_customer_approval', { p_org: pre.org || o.value, p_kind: kind.value, p_summary: summary.value, p_proposal: proposal.value, p_product: pre.product || null, p_qty: pre.qty ?? null, p_ref_type: pre.refType || null, p_ref_id: pre.refId || null }); done(true); }) });
    body.append(field('Customer', o), field('Kind', kind), field('What happened', summary), field('Proposal', proposal), err, el('div', { class: 'row end' }, el('button', { class: 'btn ghost', onclick: () => done(null), text: 'Cancel' }), go));
  }).then((ok) => { if (ok) { toast('Sent to the customer for approval'); load(); } });
  const askCustomer = (d) => approvalDialog('Ask the customer to approve', { org: d.org_id, kind: d.kind === 'damaged' ? 'damaged_goods' : 'delivery_difference', summary: `${d.inbound_bookings.ref}: ${WHY[d.kind]} (${d.products.sku}, booked ${d.expected_qty}, got ${d.received_qty})`, product: d.product_id, qty: d.received_qty, refType: 'discrepancy', refId: d.id });
  st.addEventListener('change', load);
  clear(root).append(el('h1', { text: 'Discrepancies' }), el('div', { class: 'row' }, st, canAct(ctx) && el('button', { class: 'btn ghost', text: 'New approval request', onclick: () => approvalDialog('Ask a customer to approve', {}) })), holder); load();
}
