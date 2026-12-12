import { storageCard, chargesCard, deleteDraft } from './billing.js';
import { el, clear, table, statusPill, fmtDate, fmtDay, zl, field, kv, askReason, modal, toast } from './ui.js';

const REASONS = ['Support request', 'Billing check', 'Domain order', 'Onboarding help', 'Data correction', 'Other'];
// Storage is sold as pallet places and shelf space (m³).
const storageText = (c) => {
  const p = Number(c.pallets || 0), m = Number(c.shelfM3 || 0);
  if (!p && !m) return 'no storage';
  return [p ? `${p} pallet${p === 1 ? '' : 's'}` : '', m ? `${String(m).replace(/\.0$/, '')} m³ shelves` : ''].filter(Boolean).join(' + ');
};
const planSummary = (c) => { if (!c) return '-'; if (c.service === 'managed') return 'Managed service' + (c.note ? ': ' + c.note : '') + (c.pkgs && c.pkgs.imp ? ' + import' : ''); const on = [ c.pkgs && c.pkgs.imp && 'import', c.storeOn && 'storefront'].filter(Boolean); return storageText(c) + (on.length ? ' + ' + on.join(', ') : ''); };

export async function render(ctx, root, params) {
  if (params && params[0]) return detail(ctx, root, params[0]);
  clear(root).append(el('h1', { text: 'Customers' }), el('p', { class: 'muted', text: 'Loading…' }));
  const { data, error } = await ctx.sb.rpc('admin_customers');
  if (error) return clear(root).append(el('h1', { text: 'Customers' }), el('p', { class: 'err', text: 'Could not load: ' + error.message }));
  const q = el('input', { type: 'search', placeholder: 'Search company, owner, email or domain', class: 'grow' });
  const st = el('select', {}, el('option', { value: '', text: 'All statuses' }), ['active', 'pending', 'past_due', 'canceled'].map((s) => el('option', { value: s, text: s })));
  const holder = el('div');
  const draw = () => {
    const t = q.value.trim().toLowerCase();
    const rows = data.filter((r) => (!st.value || r.status === st.value) && (!t || [r.name, r.owner_name, r.owner_email, r.domain].some((x) => (x || '').toLowerCase().includes(t))));
    clear(holder).append(table([
      { label: 'Company', render: (r) => el('strong', { text: r.name }) },
      { label: 'Owner', render: (r) => el('div', {}, el('div', { text: r.owner_name || '-' }), el('small', { class: 'muted', text: r.owner_email || '' })) },
      { label: 'Country', key: 'country' },
      { label: 'Service', render: (r) => (r.monthly_pln ? zl(r.monthly_pln) + ' / mo' : r.plan_status === 'active' ? 'Managed service' : '-') },
      { label: 'Status', render: (r) => statusPill(r.status) },
      { label: 'Domain', render: (r) => r.domain || '-' },
      { label: 'Open requests', render: (r) => (Number(r.open_requests) ? el('b', { text: String(r.open_requests) }) : '0') },
      { label: 'Joined', render: (r) => fmtDay(r.created_at) },
    ], rows, (r) => ctx.go('customers/' + r.org_id)));
    holder.dataset.count = String(rows.length);
  };
  q.addEventListener('input', draw); st.addEventListener('change', draw); draw();
  const add = ctx.me.role === 'admin' && el('button', { class: 'btn', text: 'Add customer', onclick: () => addCustomer(ctx) });
  clear(root).append(el('div', { class: 'row between' }, el('h1', { text: 'Customers' }), add), el('div', { class: 'row' }, q, st), holder);
}

// Customers are created here (there is no self-service sign-up): the person gets an invitation email and chooses their own password.
function addCustomer(ctx) {
  return modal('Add a customer', (body, done) => {
    const company = el('input', { placeholder: 'Company name' }), name = el('input', { placeholder: 'Contact person (first name and surname)' }), email = el('input', { type: 'email', placeholder: 'Their email' });
    const country = el('input', { value: 'PL', maxlength: '2', style: 'width:5em' }), vat = el('input', { placeholder: 'Tax / VAT number (optional)' }), phone = el('input', { placeholder: 'Phone (optional)' });
    const note = el('textarea', { rows: '3', maxlength: '500', placeholder: 'What we agreed, in a few words. The customer sees it on their overview. No prices.' }), err = el('p', { class: 'err' });
    const go = el('button', { class: 'btn', text: 'Create and send invitation', onclick: async () => {
      go.disabled = true; err.textContent = '';
      try { const r = await ctx.api('customer.create', { company: company.value, full_name: name.value, email: email.value, country: country.value, vat_id: vat.value, phone: phone.value, note: note.value }); toast('Invitation sent to ' + email.value.trim()); ctx.session['opened:' + r.org_id] = true; done(r); ctx.go('customers/' + r.org_id); }
      catch (e) { err.textContent = e.message; go.disabled = false; }
    } });
    body.append(el('p', { class: 'muted', text: 'The person receives an email, chooses a password and lands in the dashboard. Their company is active at once: they can add products, book deliveries and ship. Fulfilment and returns are charged per use.' }),
      field('Company', company), field('Contact person', name), field('Email', email), field('Country (two letters)', country), field('Tax / VAT number', vat), field('Phone', phone), field('Service note', note), err,
      el('div', { class: 'row end' }, el('button', { class: 'btn ghost', onclick: () => done(null), text: 'Cancel' }), go));
  });
}

async function detail(ctx, root, orgId) {
  clear(root).append(el('p', { class: 'muted', text: 'Loading…' }));
  // Opening a customer is audited with a reason (once per customer per browser session).
  const key = 'opened:' + orgId;
  if (!ctx.session[key]) {
    const reason = await askReason('Why are you opening this customer?', REASONS);
    if (!reason) return ctx.go('customers');
    try { await ctx.api('viewas.start', { org_id: orgId, reason }); ctx.session[key] = true; } catch (e) { toast(e.message, true); return ctx.go('customers'); }
  }
  const sb = ctx.sb;
  const [org, mem, plans, subs, agr, doms, reqs] = await Promise.all([
    sb.from('organizations').select('*').eq('id', orgId).maybeSingle(),
    sb.from('members').select('user_id, role').eq('org_id', orgId),
    sb.from('plans').select('*').eq('org_id', orgId).order('created_at', { ascending: false }),
    sb.from('subscriptions').select('*').eq('org_id', orgId).order('updated_at', { ascending: false }),
    sb.from('agreements').select('*').eq('org_id', orgId).order('signed_at', { ascending: false }),
    sb.from('domain_orders').select('*').eq('org_id', orgId).order('created_at', { ascending: false }),
    sb.from('requests').select('id, subject, status, last_message_at').eq('org_id', orgId).order('last_message_at', { ascending: false }),
  ]);
  const o = org.data; if (!o) return clear(root).append(el('p', { class: 'err', text: 'Customer not found.' }), el('button', { class: 'btn ghost', onclick: () => ctx.go('customers'), text: 'Back' }));
  const ids = (mem.data || []).map((m) => m.user_id);
  const profs = ids.length ? (await sb.from('profiles').select('user_id, full_name, email, phone').in('user_id', ids)).data || [] : [];
  const pmap = Object.fromEntries(profs.map((p) => [p.user_id, p]));
  const changeStatus = () => modal('Change customer status', (body, done) => {
    const sel = el('select', {}, ['pending', 'active', 'past_due', 'canceled'].map((s) => el('option', { value: s, text: s, ...(s === o.status ? { selected: true } : {}) })));
    const why = el('textarea', { rows: '3', placeholder: 'Reason (required, kept in the audit log)' }); const err = el('p', { class: 'err' });
    body.append(el('p', { class: 'muted', text: 'This only changes the label in our system. It does not touch Stripe.' }), field('New status', sel), field('Reason', why), err,
      el('div', { class: 'row end' }, el('button', { class: 'btn ghost', onclick: () => done(null), text: 'Cancel' }), el('button', { class: 'btn', text: 'Save', onclick: async () => {
        try { await ctx.api('org.setStatus', { org_id: orgId, status: sel.value, reason: why.value }); done(true); } catch (e) { err.textContent = e.message; } } })));
  }).then((ok) => { if (ok) { toast('Status updated'); detail(ctx, root, orgId); } });

  clear(root).append(
    el('div', { class: 'row between' }, el('div', {}, el('button', { class: 'btn ghost tiny', onclick: () => ctx.go('customers'), text: '← Customers' }), el('h1', { text: o.name })),
      el('div', { class: 'row' }, statusPill(o.status), ctx.me.role === 'admin' && el('button', { class: 'btn ghost', onclick: changeStatus, text: 'Change status' }))),
    el('div', { class: 'cols' },
      el('section', { class: 'card' }, el('h2', { text: 'Company' }), kv([
        ['Country', o.country], ['Tax / VAT ID', o.vat_id], ['Address', [o.address_line, [o.postal_code, o.city].filter(Boolean).join(' ')].filter(Boolean).join(', ')],
        ['Voivodeship', o.region], ['Phone', o.phone], ['Stripe customer', o.stripe_customer_id], ['Joined', fmtDate(o.created_at)]])),
      el('section', { class: 'card' }, el('h2', { text: 'People' }), table([
        { label: 'Name', render: (m) => (pmap[m.user_id] || {}).full_name || '-' }, { label: 'Email', render: (m) => (pmap[m.user_id] || {}).email || '-' }, { label: 'Role', key: 'role' }], mem.data || []))),
    storageCard(ctx, orgId), chargesCard(ctx, orgId),
    el('section', { class: 'card' }, el('h2', { text: 'Subscription' }), table([
      { label: 'Stripe id', key: 'stripe_subscription_id' }, { label: 'Status', render: (s) => statusPill(s.status) }, { label: 'Renews / ends', render: (s) => fmtDay(s.current_period_end) }], subs.data || [])),
    invoicesCard(ctx, orgId),
    el('section', { class: 'card' }, el('h2', { text: 'Signed agreements' }), table([
      { label: 'Signed by', key: 'signer_name' }, { label: 'Version', key: 'version' }, { label: 'IP', key: 'ip' }, { label: 'When', render: (a) => fmtDate(a.signed_at) }], agr.data || [])),
    el('section', { class: 'card' }, el('h2', { text: 'Domain orders' }), table([
      { label: 'Domain', key: 'domain' }, { label: 'Status', render: (d) => statusPill(d.status) }, { label: 'Notes', render: (d) => d.notes || '-' }, { label: 'Ordered', render: (d) => fmtDate(d.created_at) }], doms.data || [], () => ctx.go('domains'))),
    el('section', { class: 'card' }, el('h2', { text: 'Requests' }), table([
      { label: 'Subject', key: 'subject' }, { label: 'Status', render: (r) => statusPill(r.status) }, { label: 'Last activity', render: (r) => fmtDate(r.last_message_at) }], reqs.data || [], (r) => ctx.go('requests/' + r.id))));
}

// Invoices come live from Stripe through admin-api (the browser has no Stripe access). Drafts (made by Billing) can be edited in Stripe or deleted here.
function invoicesCard(ctx, orgId) {
  const holder = el('div', {}, el('p', { class: 'muted', text: 'Loading from Stripe…' }));
  const card = el('section', { class: 'card' }, el('h2', { text: 'Invoices' }), holder);
  const money = (i) => (i.total / 100).toLocaleString('pl-PL', { style: 'currency', currency: (i.currency || 'pln').toUpperCase() });
  const load = () => ctx.api('org.invoices', { org_id: orgId }).then((r) => {
    if (!r.invoices.length) return clear(holder).append(el('p', { class: 'muted', text: 'No invoices yet.' }));
    clear(holder).append(table([
      { label: 'Number', render: (i) => (i.status === 'draft' ? 'Draft' : i.number || i.id) },
      { label: 'Date', render: (i) => fmtDay(new Date(i.created * 1000).toISOString()) },
      { label: 'Total', render: money },
      { label: 'Status', render: (i) => statusPill(i.status) },
      { label: '', render: (i) => (i.status === 'draft'
        ? el('div', { class: 'row' },
            el('a', { href: 'https://dashboard.stripe.com/invoices/' + i.id, target: '_blank', rel: 'noopener', text: 'Edit and send in Stripe' }),
            ctx.me.role === 'admin' && el('button', { class: 'btn ghost tiny', text: 'Delete draft', onclick: (e) => { e.stopPropagation(); deleteDraft(ctx, orgId, i.id, e.target).then((ok) => { if (ok) load(); }); } }))
        : el('div', { class: 'row' },
            i.hosted_invoice_url && el('a', { href: i.hosted_invoice_url, target: '_blank', rel: 'noopener', text: 'View' }),
            r.customer && el('a', { href: 'https://dashboard.stripe.com/invoices/' + i.id, target: '_blank', rel: 'noopener', text: 'Stripe' }),
            el('button', { class: 'btn ghost tiny', text: 'Email to owner', onclick: async (e) => {
              e.stopPropagation(); e.target.disabled = true;
              try { const x = await ctx.api('invoice.resend', { org_id: orgId, invoice_id: i.id }); toast('Sent to ' + x.to); } catch (err) { toast(err.message, true); }
              e.target.disabled = false; } }))) },
    ], r.invoices));
  }).catch((e) => { clear(holder).append(el('p', { class: 'err', text: 'Could not load invoices: ' + e.message })); });
  load();
  return card;
}
