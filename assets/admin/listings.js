import { el, clear, table, pill, modal, toast, fmtDate, field } from './ui.js';
import { rpc } from './wms.js';

// Shop listings written by sellers. Staff read them, correct the price if needed, and approve or reject with a reason.
const KIND = { submitted: 'warn', approved: 'ok', rejected: 'bad', published: 'ok', draft: 'muted', withdrawn: 'muted', removed: 'bad', superseded: 'muted' };

export async function render(ctx, root) {
  clear(root).append(el('h1', { text: 'Listings' }), el('p', { class: 'muted', text: 'Loading…' }));
  const { data, error } = await ctx.sb.from('v_listings').select('*').order('submitted_at', { ascending: false, nullsFirst: false }).limit(200);
  if (error) return clear(root).append(el('h1', { text: 'Listings' }), el('p', { class: 'err', text: error.message }));
  const orgs = {}; (await ctx.sb.from('organizations').select('id,name')).data?.forEach((o) => { orgs[o.id] = o.name; });
  const canReview = ['admin', 'support'].includes(ctx.me.role);

  const view = (l) => modal(`${l.sku}: ${l.title || '(no title)'}`, (body, done) => {
    const price = el('input', { type: 'number', step: '0.01', value: l.price_pln ?? '' });
    const note = el('textarea', { rows: 2, placeholder: 'Reason (needed to reject; the seller reads it)' });
    body.append(
      el('p', { class: 'muted', text: `${orgs[l.org_id] || ''} · GTIN ${l.gtin || '-'} · ${l.internal_code || ''} · inventory ${l.inventory_ok ? 'approved' : 'NOT approved yet'}` }),
      l.revision_of ? el('p', { class: 'muted', text: 'This is a change to a listing that is already live. The live version stays until you approve this one.' }) : '',
      l.status === 'removed' ? el('p', { class: 'err', text: 'The seller\'s product was removed in the shop (' + (l.removed_reason || '') + '). The seller has been told on their dashboard.' }) : '',
      l.shop_edit_note ? el('p', { class: 'err', text: 'Edited in the shop (' + l.shop_edit_note + '). Buyers now see the shop version, not the one approved here. The seller has been told.' }) : '',
      el('h3', { text: l.title }), el('ul', {}, (l.bullets || []).map((b) => el('li', { text: b }))), el('p', { text: l.intro }),
      el('p', { class: 'muted', text: 'Features: ' + (l.features || []).join(' · ') }),
      el('table', { class: 'tbl' }, (l.spec_rows || []).map((r) => el('tr', {}, el('td', { text: r[0] }), el('td', { text: r[1] })))),
      el('p', { class: 'muted', text: `Tags: ${(l.tags || []).join(', ')} · Category: ${(l.category || []).join(' > ')} · Brand: ${l.brand || '-'} · Photos: ${(l.photo_paths || []).length}` }),
      ...(l.status === 'submitted' && canReview ? [field('Price (PLN)', price), field('Note', note),
        el('div', { class: 'row end' }, el('button', { class: 'btn ghost', text: 'Reject', onclick: async () => {
          if (!note.value.trim()) return toast('Write the reason first', true);
          try { await rpc(ctx, 'review_listing', { p_listing: l.id, p_approve: false, p_note: note.value, p_price: null }); done(true); } catch (e) { toast(e.message, true); } } }),
        el('button', { class: 'btn', text: 'Approve', onclick: async () => {
          try { await rpc(ctx, 'review_listing', { p_listing: l.id, p_approve: true, p_note: note.value || null, p_price: price.value ? Number(price.value) : null }); done(true); } catch (e) { toast(e.message, true); } } }))] : [el('div', { class: 'row end' }, ...(l.shop_edit_note && canReview ? [el('button', { class: 'btn ghost', text: 'Mark as seen', onclick: async () => { try { await rpc(ctx, 'ack_shop_edit', { p_listing: l.id }); done(true); } catch (e) { toast(e.message, true); } } })] : []), el('button', { class: 'btn ghost', text: 'Close', onclick: () => done(false) }))]));
  }).then((changed) => { if (changed) { toast('Saved'); render(ctx, root); } });

  clear(root).append(el('h1', { text: 'Listings' }), el('p', { class: 'muted', text: 'Shop listings written by sellers. Approve one only if the Polish text is correct and makes no promises we cannot keep. It goes live on 2acetech.pl once the inventory is approved too.' }),
    table([
      { label: 'Customer', render: (l) => orgs[l.org_id] || '' }, { label: 'Product', render: (l) => el('strong', { text: l.sku }) }, { label: 'Title', render: (l) => l.title || '-' },
      { label: 'Price', render: (l) => (l.price_pln != null ? l.price_pln + ' zł' : '-') }, { label: 'Inventory', render: (l) => pill(l.inventory_ok ? 'approved' : 'waiting', l.inventory_ok ? 'ok' : 'warn') },
      { label: 'Status', render: (l) => pill(l.status + (l.shop_edit_note ? ' · edited in shop' : ''), l.shop_edit_note ? 'warn' : KIND[l.status]) }, { label: 'Submitted', render: (l) => fmtDate(l.submitted_at) },
    ], data || [], view));
}
