import { el, clear, table, pill, modal, toast, fmtDate } from './ui.js';
import { rpc, loadOrgs, orgSelect, guarded } from './wms.js';

// The link between a customer and the 2acetech.pl shop. Admin only (with the second factor). The pairing code is shown once.
const KIND = { pending: 'warn', active: 'ok', expired: 'muted', revoked: 'muted' };
const LABEL = { pending: 'waiting for the shop to pair', active: 'connected', expired: 'code expired', revoked: 'revoked' };

export async function render(ctx, root) {
  clear(root).append(el('h1', { text: 'Shop link' }), el('p', { class: 'muted', text: 'Loading…' }));
  const orgs = await loadOrgs(ctx);
  const { data, error } = await ctx.sb.rpc('bridge_list_connections');
  if (error) return clear(root).append(el('h1', { text: 'Shop link' }), el('p', { class: 'err', text: error.message }));
  const isAdmin = ctx.me.role === 'admin';

  const create = () => modal('Create a pairing code', (body, done) => {
    const o = orgSelect(orgs.filter((x) => x.status === 'active'), '', 'Choose a customer'), err = el('p', { class: 'err' });
    const go = el('button', { class: 'btn', text: 'Create code', onclick: () => guarded(go, err, async () => {
      if (!o.value) throw new Error('Choose a customer');
      done(await rpc(ctx, 'bridge_create_connection', { p_org: o.value })); }) });
    body.append(el('p', { class: 'muted', text: 'The customer must be active. The code is valid for 72 hours and works once. The shop enters it in the Seller Hub.' }), o, err,
      el('div', { class: 'row end' }, el('button', { class: 'btn ghost', onclick: () => done(null), text: 'Cancel' }), go));
  }).then((r) => { if (r) showCode(r); });

  const showCode = (r) => modal('Pairing code', (body, done) => {
    body.append(el('p', { text: 'Give this code to the shop. It is shown only now and cannot be looked up later.' }), el('p', { class: 'mono', style: 'font-size:28px;letter-spacing:2px;font-weight:700', text: r.code }),
      el('p', { class: 'muted', text: 'Valid until ' + fmtDate(r.expires_at) + '.' }), el('div', { class: 'row end' }, el('button', { class: 'btn', onclick: () => done(true), text: 'I have copied it' })));
  }).then(() => render(ctx, root));

  const revoke = async (c) => {
    const ok = await modal('Revoke the link?', (body, done) => body.append(el('p', { text: `${c.org_name} will be disconnected from the shop at once. The shop's key stops working.` }),
      el('div', { class: 'row end' }, el('button', { class: 'btn ghost', onclick: () => done(false), text: 'Keep it' }), el('button', { class: 'btn', onclick: () => done(true), text: 'Revoke' }))));
    if (!ok) return;
    try { await rpc(ctx, 'bridge_revoke_connection', { p_id: c.id }); toast('Revoked'); render(ctx, root); } catch (e) { toast(e.message, true); }
  };

  clear(root).append(el('div', { class: 'row between' }, el('h1', { text: 'Shop link' }), isAdmin && el('button', { class: 'btn', text: 'Create pairing code', onclick: create })),
    el('p', { class: 'muted', text: 'Connects a customer to the 2acetech.pl Seller Hub so the shop can see its stock and send its orders to the warehouse.' }),
    table([
      { label: 'Customer', render: (c) => el('strong', { text: c.org_name }) }, { label: 'Shop', render: (c) => c.seller_label || (c.status === 'active' ? '-' : '') },
      { label: 'Status', render: (c) => pill(LABEL[c.status] || c.status, KIND[c.status]) }, { label: 'Code valid until', render: (c) => (c.pairing_expires_at ? fmtDate(c.pairing_expires_at) : '-') },
      { label: 'Last seen', render: (c) => (c.last_seen_at ? fmtDate(c.last_seen_at) : '-') }, { label: 'Key', render: (c) => (c.key_prefix ? el('span', { class: 'mono', text: c.key_prefix + '…' }) : '-') },
      { label: '', render: (c) => (isAdmin && ['pending', 'active'].includes(c.status) ? el('button', { class: 'btn ghost tiny', text: 'Revoke', onclick: () => revoke(c) }) : '') },
    ], data || []));
}
