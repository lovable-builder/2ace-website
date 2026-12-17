import { el, clear, table, pill, modal, toast, fmtDate, loading, failure, field, kv, confirmBox } from './ui.js';
import { rpc, guarded } from './wms.js';
import { sellForYou } from '../pricing/payout.js';

// "We sell for you" (decision D25): sellers whose products 2ACE sells on its own channels (Allegro through Base.com).
// Four parts: the Base.com connection, which sellers are on the plan, the price of each product, and Allegro orders that were held.
// Reads happen here under RLS. Changes go through database functions that check the role (settings, plan, prices) or through admin-api (Base calls).
const TERMS = { proposed: ['waiting for approval', 'warn'], approved: ['selling', 'ok'], stopped: ['stopped', 'muted'] };
const zl2 = (n) => (n == null ? '-' : Number(n).toFixed(2).replace('.', ',') + ' zł');
const num = (v) => { const n = Number(String(v ?? '').replace(',', '.').trim()); return Number.isFinite(n) ? n : NaN; };

export async function render(ctx, root) {
  clear(root).append(el('h1', { text: 'Sell for you' }), loading());
  const isAdmin = ctx.me.role === 'admin', canIssues = isAdmin || ctx.me.role === 'support';
  const [cfg, orgs, terms, issues] = await Promise.all([
    ctx.sb.from('base_settings').select('*').eq('id', true).maybeSingle(),
    ctx.sb.from('organizations').select('id, name, status, service_plan').order('name'),
    ctx.sb.from('sell_terms').select('product_id, org_id, rate_pct, min_gross, shop_gross, tax_percent, status, updated_at, products(sku, name, internal_code)').order('updated_at', { ascending: false }),
    ctx.sb.from('base_order_issues').select('base_order_id, external_order_id, problem, first_seen_at, last_seen_at').is('resolved_at', null).order('first_seen_at'),
  ]);
  const err = [orgs, terms, issues].find((r) => r.error);
  if (err) return clear(root).append(el('h1', { text: 'Sell for you' }), failure(err.error));
  const orgList = orgs.data || [], orgName = (id) => (orgList.find((o) => o.id === id) || {}).name || '-';
  const again = () => render(ctx, root);

  // ---------- 1. the Base.com connection ----------
  const s = cfg.data;
  const conn = el('section', { class: 'card' }, el('h2', { text: 'Base.com connection' }));
  if (!s) conn.append(el('p', { class: 'muted', text: 'Only admins and support see the connection.' }));
  else {
    const state = !s.enabled ? pill('off', 'muted') : s.last_error ? pill('problem', 'bad') : pill('on', 'ok');
    conn.append(kv([
      ['Status', state], ['Last run', fmtDate(s.last_run_at)], ['Last good run', fmtDate(s.last_ok_at)],
      s.last_error && ['Last problem', el('span', { class: 'err', text: s.last_error })],
      ['Catalog', s.inventory_id ?? '-'], ['Price group', s.price_group_id ?? '-'], ['Stock key', s.warehouse_key ?? '-'],
      ['Allegro courier', s.courier_code ?? '-'], ['"Sent" status', s.sent_status_id ?? '-'],
    ]));
    if (isAdmin) conn.append(el('div', { class: 'row' },
      el('button', { class: 'btn', text: 'Settings', onclick: () => settings(ctx, s).then((r) => { if (r) again(); }) }),
      el('button', { class: 'btn ghost', text: s.enabled ? 'Switch off' : 'Switch on', onclick: async () => {
        try { await rpc(ctx, 'admin_set_base_settings', { p: { enabled: !s.enabled } }); toast(s.enabled ? 'Switched off' : 'Switched on'); again(); } catch (x) { toast(x.message, true); } } })));
    conn.append(el('p', { class: 'muted', text: 'Every 5 minutes: stock and prices of approved products go to Base (SKU = AIN), paid Allegro orders come in as warehouse orders, and shipped orders get the "sent" status.' }));
  }

  // ---------- 2. sellers on the plan ----------
  const onPlan = orgList.filter((o) => o.service_plan === 'sell_for_you');
  const plan = el('section', { class: 'card' }, el('div', { class: 'row between' }, el('h2', { text: 'Sellers on "We sell for you"' }),
    isAdmin && el('button', { class: 'btn ghost', text: 'Change a seller\'s plan', onclick: () => changePlan(ctx, orgList).then((r) => { if (r) again(); }) })),
  onPlan.length ? el('p', {}, onPlan.map((o) => o.name).join(', ')) : el('p', { class: 'muted', text: 'No seller yet. Switch a customer to "We sell for you" before their products can be priced.' }));

  // ---------- 3. prices ----------
  const rows = (terms.data || []).slice().sort((a, b) => (a.status === 'proposed' ? 0 : 1) - (b.status === 'proposed' ? 0 : 1));
  const prices = el('section', { class: 'card' }, el('h2', { text: 'Prices' }),
    el('p', { class: 'muted', text: 'The seller sets a minimum price per product. We set the shop price (never below it) and the rate: 25%, or 30% for categories where the Allegro fee is above 12%. Only approved products are sent to Base.' }),
    table([
      { label: 'Seller', render: (t) => orgName(t.org_id) },
      { label: 'Product', render: (t) => el('span', {}, el('strong', { text: t.products?.name || '-' }), el('br'), el('span', { class: 'mono muted', text: (t.products?.internal_code || '') + ' · ' + (t.products?.sku || '') })) },
      { label: 'Seller minimum', render: (t) => zl2(t.min_gross) },
      { label: 'Shop price', render: (t) => zl2(t.shop_gross) },
      { label: 'Rate', render: (t) => t.rate_pct + '%' },
      { label: 'Status', render: (t) => pill(...(TERMS[t.status] || [t.status, ''])) },
      { label: '', render: (t) => isAdmin && el('div', { class: 'row' },
        el('button', { class: 'btn tiny', text: t.status === 'approved' ? 'Change' : 'Approve', onclick: () => approve(ctx, t).then((r) => { if (r) again(); }) }),
        t.status === 'approved' && el('button', { class: 'btn tiny ghost', text: 'Stop', onclick: async () => {
          if (!(await confirmBox('Stop selling?', `${t.products?.name}: its stock in Base goes to 0, so the Allegro offer ends. The seller keeps the goods in the warehouse.`, 'Stop selling'))) return;
          try { await rpc(ctx, 'admin_set_sell_terms', { p_product: t.product_id, p_rate: Number(t.rate_pct), p_min_gross: Number(t.min_gross), p_shop_gross: t.shop_gross == null ? null : Number(t.shop_gross), p_status: 'stopped', p_tax: Number(t.tax_percent) }); toast('Stopped'); again(); }
          catch (x) { toast(x.message, true); } } })) },
    ], rows));

  // ---------- 4. held Allegro orders ----------
  const held = el('section', { class: 'card' }, el('h2', { text: 'Held Allegro orders' }),
    el('p', { class: 'muted', text: 'An Allegro order is held when one of its products cannot be sold (unknown AIN, price not approved, not enough data). Nothing of it is in the warehouse yet. Fix the cause, then try again; or close it if you handle it by hand.' }),
    table([
      { label: 'Allegro order', render: (i) => el('span', { class: 'mono', text: i.external_order_id || String(i.base_order_id) }) },
      { label: 'Problem', render: (i) => el('span', { class: 'err', text: i.problem }) },
      { label: 'First seen', render: (i) => fmtDate(i.first_seen_at) },
      { label: '', render: (i) => canIssues && el('div', { class: 'row' },
        el('button', { class: 'btn tiny', text: 'Try again', onclick: async () => {
          try { const r = await ctx.api('base.issue', { base_order_id: i.base_order_id, op: 'retry' }); toast(r?.problem ? 'Still held: ' + r.problem : 'Imported', !!r?.problem); again(); } catch (x) { toast(x.message, true); } } }),
        el('button', { class: 'btn tiny ghost', text: 'Close', onclick: async () => {
          if (!(await confirmBox('Close this order?', 'It will not be imported. Only close it if you handle the order by hand in Base and Allegro.', 'Close it'))) return;
          try { await ctx.api('base.issue', { base_order_id: i.base_order_id, op: 'close' }); toast('Closed'); again(); } catch (x) { toast(x.message, true); } } })) },
    ], issues.data || []));

  clear(root).append(el('h1', { text: 'Sell for you' }),
    el('p', { class: 'muted', text: 'Sellers without their own Allegro account: we sell their products on our channels and pay them out monthly.' }),
    conn, plan, prices, held);
}

// The connection settings. "Read from Base" fills the lists from the Base account, so no number has to be typed or guessed.
function settings(ctx, s) {
  return modal('Base.com settings', (body, done) => {
    const err = el('p', { class: 'err' });
    const mk = (key, value) => { const i = el('input', { value: value ?? '' }); i.dataset.key = key; return i; };
    const f = { inventory_id: mk('inventory_id', s.inventory_id), price_group_id: mk('price_group_id', s.price_group_id), warehouse_key: mk('warehouse_key', s.warehouse_key),
      courier_code: mk('courier_code', s.courier_code), courier_account_id: mk('courier_account_id', s.courier_account_id), sent_status_id: mk('sent_status_id', s.sent_status_id) };
    // Turns a text box into a list of what Base has; the box keeps its key, so saving works the same either way.
    const toSelect = (key, items, val, label) => {
      const sel = el('select', {}, el('option', { value: '', text: '-' }), items.map((x) => el('option', { value: String(val(x)), text: label(x), ...(String(val(x)) === String(f[key].value) ? { selected: true } : {}) })));
      sel.dataset.key = key; f[key].replaceWith(sel); f[key] = sel;
    };
    const read = el('button', { class: 'btn ghost', text: 'Read from Base', onclick: () => guarded(read, err, async () => {
      const r = await ctx.api('base.lookup', {});
      toSelect('inventory_id', r.inventories || [], (x) => x.inventory_id, (x) => `${x.name} (${x.inventory_id})`);
      toSelect('price_group_id', r.price_groups || [], (x) => x.price_group_id, (x) => `${x.name} ${x.currency || ''} (${x.price_group_id})`);
      toSelect('warehouse_key', r.warehouses || [], (x) => `${x.warehouse_type}_${x.warehouse_id}`, (x) => `${x.name} (${x.warehouse_type}_${x.warehouse_id})`);
      toSelect('courier_code', r.couriers || [], (x) => x.code, (x) => `${x.name} (${x.code})`);
      if ((r.courier_accounts || []).length) toSelect('courier_account_id', r.courier_accounts, (x) => x.id, (x) => `${x.name} (${x.id})`);
      toSelect('sent_status_id', r.statuses || [], (x) => x.id, (x) => `${x.name} (${x.id})`);
      toast('Lists read from Base');
    }) });
    const save = el('button', { class: 'btn', text: 'Save', onclick: () => guarded(save, err, async () => {
      const p = Object.fromEntries(Object.entries(f).map(([k, i]) => [k, String(i.value).trim()]));
      done(await rpc(ctx, 'admin_set_base_settings', { p }));
    }) });
    body.append(el('p', { class: 'muted', text: 'Press "Read from Base" to pick from your Base account. It needs the BASE_API_TOKEN secret in Supabase.' }), read,
      field('Catalog', f.inventory_id), field('Price group (gross PLN, read by the Allegro offers)', f.price_group_id), field('Stock key', f.warehouse_key),
      field('Courier for Allegro labels (optional)', f.courier_code), field('Courier account (optional)', f.courier_account_id), field('Order status meaning "sent"', f.sent_status_id),
      err, el('div', { class: 'row end' }, el('button', { class: 'btn ghost', text: 'Cancel', onclick: () => done(null) }), save));
  });
}

function changePlan(ctx, orgs) {
  return modal('Change a seller\'s plan', (body, done) => {
    const err = el('p', { class: 'err' });
    const o = el('select', {}, el('option', { value: '', text: 'Choose a customer' }), orgs.filter((x) => x.status !== 'canceled').map((x) => el('option', { value: x.id, text: `${x.name} (${x.service_plan === 'sell_for_you' ? 'We sell for you' : 'Warehouse only'})` })));
    const p = el('select', {}, el('option', { value: 'sell_for_you', text: 'We sell for you' }), el('option', { value: 'fulfillment', text: 'Warehouse only' }));
    const go = el('button', { class: 'btn', text: 'Save', onclick: () => guarded(go, err, async () => {
      if (!o.value) throw new Error('Choose a customer');
      await rpc(ctx, 'admin_set_service_plan', { p_org: o.value, p_plan: p.value }); toast('Plan changed'); done(true);
    }) });
    body.append(el('p', { class: 'muted', text: 'Switch a seller only after the contract is signed. Switching back to warehouse only stops new sales; approved prices stay but are not sent.' }),
      field('Customer', o), field('Plan', p), err, el('div', { class: 'row end' }, el('button', { class: 'btn ghost', text: 'Cancel', onclick: () => done(null) }), go));
  });
}

// Approve or change one product's price. Shows what the seller keeps per unit, with the same rule as the pricing page.
function approve(ctx, t) {
  return modal('Price: ' + (t.products?.name || ''), (body, done) => {
    const err = el('p', { class: 'err' });
    const shop = el('input', { inputmode: 'decimal', value: t.shop_gross ?? t.min_gross });
    const rate = el('select', {}, [25, 30].map((r) => el('option', { value: String(r), text: r + '%' + (r === 30 ? ' (Allegro fee above 12%)' : ''), ...(Number(t.rate_pct) === r ? { selected: true } : {}) })));
    const tax = el('select', {}, [23, 8, 5, 0].map((r) => el('option', { value: String(r), text: r + '% VAT', ...(Number(t.tax_percent) === r ? { selected: true } : {}) })));
    const out = el('p', { class: 'muted' });
    const show = () => {
      const g = num(shop.value);
      if (!(g > 0)) { out.textContent = ''; return; }
      const r = sellForYou({ gross: g, parcel: 's', high: rate.value === '30', vatPct: Number(tax.value) });
      out.textContent = `At ${zl2(g)}: our share ${zl2(r.share)}, delivery from ${zl2(r.delivery)} per order, the seller keeps about ${zl2(r.stays)} per unit (one unit, small parcel).`
        + (g < Number(t.min_gross) ? ' This is below the seller\'s minimum.' : '');
    };
    [shop, rate, tax].forEach((i) => { i.addEventListener('input', show); i.addEventListener('change', show); });
    const go = el('button', { class: 'btn', text: 'Approve', onclick: () => guarded(go, err, async () => {
      const g = num(shop.value);
      if (!(g > 0)) throw new Error('Enter the shop price');
      if (g < Number(t.min_gross)) throw new Error('The shop price cannot be below the seller\'s minimum (' + zl2(t.min_gross) + ')');
      await rpc(ctx, 'admin_set_sell_terms', { p_product: t.product_id, p_rate: Number(rate.value), p_min_gross: Number(t.min_gross), p_shop_gross: g, p_status: 'approved', p_tax: Number(tax.value) });
      toast('Approved: it goes to Base on the next run'); done(true);
    }) });
    body.append(kv([['AIN', t.products?.internal_code], ['Seller SKU', t.products?.sku], ['Seller minimum', zl2(t.min_gross)]]),
      field('Shop price (gross, PLN)', shop), field('Rate', rate), field('VAT', tax), out, err,
      el('div', { class: 'row end' }, el('button', { class: 'btn ghost', text: 'Cancel', onclick: () => done(null) }), go));
    show();
  });
}
