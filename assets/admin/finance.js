import { el, clear, table, fmtDate, kv, confirmBox, askReason, toast, loading, pill } from './ui.js';
import { guarded, rpc } from './wms.js';
import { money } from './billing.js';
import * as S from '../money/statement.js';

// Finance: every seller's sales, refunds and 2ACE fees for a month, from the same database functions and the same statement
// files (Excel, CSV, PDF) the seller sees in their app. Admin and support can read it; only an admin sees our label margin and
// can close or reopen a month. A closed month keeps its numbers: a late refund or a voided charge shows up as "changed since
// it was closed" here, and belongs in the next open month.
// Routes: #finance/2026-11 (all sellers) and #finance/2026-11/<org id> (one seller).

const thisMonth = () => S.day(new Date().toISOString()).slice(0, 7);
const lastMonths = (n) => { const [y, m] = thisMonth().split('-').map(Number); return Array.from({ length: n }, (_, i) => new Date(Date.UTC(y, m - 1 - i, 1)).toISOString().slice(0, 7)); };
const range = (ym) => { const [y, m] = ym.split('-').map(Number); return { from: ym + '-01', to: ym + '-' + String(new Date(Date.UTC(y, m, 0)).getUTCDate()).padStart(2, '0') }; };
const monthName = (ym) => new Date(ym + '-01T12:00:00Z').toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' });

export async function render(ctx, root, parts = []) {
  const month = /^\d{4}-\d{2}$/.test(parts[0] || '') ? parts[0] : thisMonth();
  if (parts[1]) return seller(ctx, root, month, parts[1]);
  return overview(ctx, root, month);
}

function monthPicker(month, to) {
  const sel = el('select', { 'aria-label': 'Month' }, lastMonths(24).map((m) => el('option', { value: m, text: monthName(m), ...(m === month ? { selected: true } : {}) })));
  sel.addEventListener('change', () => { location.hash = to(sel.value); });
  return sel;
}

async function overview(ctx, root, month) {
  const isAdmin = ctx.me.role === 'admin', r = range(month), ended = month < thisMonth();
  clear(root).append(el('h1', { text: 'Finance' }), loading());
  let data;
  try { data = await rpc(ctx, 'finance_overview', { p_from: r.from, p_to: r.to }); }
  catch (e) { return clear(root).append(el('h1', { text: 'Finance' }), el('p', { class: 'err', text: 'Could not load: ' + e.message })); }
  const rows = data.sellers || [];
  const sum = (k) => rows.reduce((t, s) => t + Number(s.totals[k] || 0), 0);
  const lab = rows.reduce((t, s) => (s.labels ? { n: t.n + Number(s.labels.labels), cost: t.cost + Number(s.labels.cost_net), bill: t.bill + Number(s.labels.bill_net) } : t), { n: 0, cost: 0, bill: 0 });
  const open = rows.filter((s) => !s.closed).length;

  const closeAll = el('button', { class: 'btn', text: 'Close ' + monthName(month) + ' for every seller' });
  closeAll.onclick = async () => {
    if (!(await confirmBox('Close ' + monthName(month) + '?', 'Each seller\'s statement for ' + monthName(month) + ' is saved as it is now and will not change any more. A refund or correction that arrives later counts in the month it arrives. An admin can reopen a month with a reason.', 'Close the month'))) return;
    await guarded(closeAll, null, async () => {
      const out = await rpc(ctx, 'close_money_month', { p_month: r.from, p_org: null });
      toast(out.closed + ' statement' + (out.closed === 1 ? '' : 's') + ' closed'); render(ctx, root, [month]);
    }).catch((e) => toast(e.message, true));
  };

  clear(root).append(
    el('h1', { text: 'Finance' }),
    el('p', { class: 'muted', text: 'Sales count on the day the order ships; refunds on the day the shop records them; fees on the day they are charged. Amounts are PLN, from the shop\'s own prices. Payouts to sellers are not part of this: how sellers are paid is not decided yet.' }),
    el('div', { class: 'row' }, monthPicker(month, (m) => 'finance/' + m), el('span', { class: 'sp' }), isAdmin && ended && open > 0 && closeAll),
    kv([
      ['Sold (incl. VAT)', money(sum('sales_gross'))], ['Refunded (incl. VAT)', money(sum('refunds_gross'))],
      ['2ACE fees (net)', money(sum('fees_net'))], ['Waiting for the next invoice (net)', money(sum('fees_waiting_net'))],
      ['Orders shipped', String(sum('orders_shipped'))],
      sum('unpriced_lines') > 0 && ['Sold lines without a price', el('span', { class: 'err', text: String(sum('unpriced_lines')) + ' (orders without a shop price: not in the sales amount)' })],
      isAdmin && ['Labels: billed − cost (net)', lab.n ? money(lab.bill - lab.cost) + ' on ' + lab.n + ' labels (' + money(lab.bill) + ' billed, ' + money(lab.cost) + ' cost)' : 'No labels bought'],
      ['Month', ended ? (open ? open + ' of ' + rows.length + ' statements open' : 'Closed for every seller') : 'Still running: it can be closed once it has ended'],
    ]),
    table([
      { label: 'Seller', render: (s) => el('span', {}, el('strong', { text: s.name }), s.status !== 'active' ? el('small', { class: 'muted', text: '  ' + s.status }) : null) },
      { label: 'Sold', render: (s) => money(s.totals.sales_gross) },
      { label: 'Refunded', render: (s) => money(s.totals.refunds_gross) },
      { label: 'Fees (net)', render: (s) => money(s.totals.fees_net) },
      { label: 'Waiting (net)', render: (s) => money(s.totals.fees_waiting_net) },
      { label: 'No price', render: (s) => (Number(s.totals.unpriced_lines) ? el('span', { class: 'err', text: String(s.totals.unpriced_lines) }) : '0') },
      isAdmin && { label: 'Label margin', render: (s) => (s.labels && Number(s.labels.labels) ? money(Number(s.labels.bill_net) - Number(s.labels.cost_net)) : '-') },
      { label: 'Month', render: (s) => (s.closed ? pill('closed', 'ok') : pill('open')) },
    ].filter(Boolean), rows, (s) => { location.hash = 'finance/' + month + '/' + s.org_id; }),
  );
}

async function seller(ctx, root, month, orgId) {
  const isAdmin = ctx.me.role === 'admin', r = range(month), ended = month < thisMonth();
  clear(root).append(el('h1', { text: 'Finance' }), loading());
  let st;
  try { st = await rpc(ctx, 'seller_statement', { p_org: orgId, p_from: r.from, p_to: r.to }); }
  catch (e) { return clear(root).append(el('h1', { text: 'Finance' }), el('p', { class: 'err', text: 'Could not load: ' + e.message })); }
  const sm = S.summary(st), err = el('p', { class: 'err' });

  const file = (kind, label) => {
    const b = el('button', { class: 'btn ghost tiny', text: label });
    b.onclick = () => guarded(b, err, async () => {
      const data = kind === 'csv' ? S.toCsv(st) : kind === 'xlsx' ? S.toXlsx(st) : await S.toPdf(st);
      S.download(data, S.fileName(st, kind), S.MIME[kind]);
    });
    return b;
  };
  const closeBtn = el('button', { class: 'btn tiny', text: 'Close this month' });
  closeBtn.onclick = async () => {
    if (!(await confirmBox('Close ' + monthName(month) + ' for ' + st.org.name + '?', 'The statement is saved as it is now and will not change any more. Later refunds or corrections count in the month they arrive.', 'Close the month'))) return;
    guarded(closeBtn, err, async () => { await rpc(ctx, 'close_money_month', { p_month: r.from, p_org: orgId }); toast('Month closed'); seller(ctx, root, month, orgId); });
  };
  const reopenBtn = el('button', { class: 'btn ghost tiny', text: 'Reopen this month' });
  reopenBtn.onclick = async () => {
    const reason = await askReason('Why reopen ' + monthName(month) + ' for ' + st.org.name + '?');
    if (!reason) return;
    guarded(reopenBtn, err, async () => { await rpc(ctx, 'reopen_money_month', { p_org: orgId, p_month: r.from, p_reason: reason }); toast('Month reopened'); seller(ctx, root, month, orgId); });
  };

  const lines = st.lines || [];
  clear(root).append(
    el('p', {}, el('a', { href: '#finance/' + month, text: '← All sellers' })),
    el('h1', { text: st.org.name }),
    el('div', { class: 'row' }, monthPicker(month, (m) => 'finance/' + m + '/' + orgId), el('span', { class: 'sp' }), file('xlsx', 'Excel'), file('csv', 'CSV'), file('pdf', 'PDF statement')),
    err,
    st.closed ? el('p', {}, pill('closed', 'ok'), ' ', el('span', { class: 'muted', text: 'Closed ' + fmtDate(st.closed_at) + '. These are the numbers as they were closed.' })) : null,
    st.changed_since_close ? el('p', { class: 'err', text: 'Something recorded for this month has changed since it was closed (for example a charge was voided). The seller still sees the closed numbers; put any correction in the next open month, or reopen this one with a reason.' }) : null,
    isAdmin ? el('div', { class: 'row' }, !st.closed && ended && closeBtn, st.closed && reopenBtn) : null,
    el('section', { class: 'card' }, el('h2', { text: 'Summary' }), table([
      { label: '', render: (x) => (x.strong ? el('strong', { text: x.label }) : x.label) },
      { label: 'Net', render: (x) => S.zl(x.net) }, { label: 'VAT', render: (x) => S.zl(x.vat) }, { label: 'Gross', render: (x) => S.zl(x.gross) },
    ], sm.rows), kv(sm.facts)),
    el('section', { class: 'card' }, el('h2', { text: 'Fees by type (net)' }), sm.kinds.length ? kv(sm.kinds.map(([k, v]) => [k, S.zl(v)])) : el('p', { class: 'muted', text: 'No fees in this month.' })),
    el('section', { class: 'card' }, el('h2', { text: 'Every line (' + (st.lines_total ?? lines.length) + ')' }), table([
      { label: 'Date', render: (l) => S.day(l.at) }, { label: 'Type', render: (l) => S.typeLabel(l) + ((l.type === 'fee' || l.type === 'fee_test') && l.name ? ' · ' + l.name : '') },
      { label: 'Reference', render: (l) => (l.ref || '') + (l.order_ref && l.order_ref !== l.ref ? ' · ' + l.order_ref : '') }, { label: 'SKU', render: (l) => l.sku || '' },
      { label: 'Qty', render: (l) => (l.qty == null ? '' : String(l.qty)) }, { label: 'Gross', render: (l) => (l.type === 'sale_unpriced' ? 'not recorded' : S.zl(l.gross)) },
      { label: 'Status', render: (l) => S.statusLabel(l) },
    ], lines.slice(0, 300)), lines.length > 300 || st.lines_truncated ? el('p', { class: 'muted', text: 'The first 300 lines are shown. The Excel and CSV files have all of them' + (st.lines_truncated ? ' up to 5000; choose a shorter period for more.' : '.') }) : null),
  );
}

