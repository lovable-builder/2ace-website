import { useEffect, useState } from 'react';
import { fill, useLang, type T } from '../../i18n';
import { useAccount } from '../../state/account';
import { errText, fn, rpc } from '../../lib/api';
import { LOCALE, dateShort, type Lang } from '../../lib/format';
import { ErrLine } from '../../ui';
import * as S from '../../../../assets/money/statement.js';
import type { MoneyLine, Statement } from '../../../../assets/money/statement.js';

// The seller's money: what sold on the shop (when it shipped), what was refunded, and what 2ACE charged. Every number comes from
// the database function seller_statement, and the Excel, CSV and PDF files are made from the same answer, so they always agree.
// There is no "amount owed to you" line: how sellers are paid is not decided yet (decision D5).

export type Month = { month: string; sales_gross: number; refunds_gross: number; fees_gross: number; orders_shipped: number };
type Invoice = { id: string; number: string | null; created: number; status: string; total: number; hosted_invoice_url: string | null; invoice_pdf: string | null };

// i18n
const FILTERS = [['all', 'All'], ['sale', 'Sales'], ['refund', 'Refunds'], ['fee', 'Fees']] as const;
// i18n
const INVOICE_STATUS: Record<string, string> = { open: 'To pay', paid: 'Paid', void: 'Cancelled', uncollectible: 'Not collected' };
const SHOWN = 200;

// Today's month in Poland, 2026-12.
export const thisMonth = () => S.day(new Date().toISOString()).slice(0, 7);
export const monthRange = (ym: string) => {
  const [y, m] = ym.split('-').map(Number);
  return { from: ym + '-01', to: ym + '-' + String(new Date(Date.UTC(y, m, 0)).getUTCDate()).padStart(2, '0') };
};
export const lastMonths = (n: number, from = thisMonth()) => {
  const [y, m] = from.split('-').map(Number);
  return Array.from({ length: n }, (_, i) => { const d = new Date(Date.UTC(y, m - 1 - i, 1)); return d.toISOString().slice(0, 7); });
};
const monthName = (ym: string, lang: Lang, short = false) =>
  new Date(ym + '-01T12:00:00Z').toLocaleDateString(LOCALE[lang], short ? { month: 'short', timeZone: 'UTC' } : { month: 'long', year: 'numeric', timeZone: 'UTC' });
const matches = (l: MoneyLine, f: string) => f === 'all' || (f === 'sale' ? l.type === 'sale' || l.type === 'sale_unpriced' : f === 'fee' ? l.type === 'fee' || l.type === 'fee_test' : l.type === f);

export function Money() {
  const { t, lang } = useLang();
  const a = useAccount();
  const allowed = a.role === 'owner' || a.role === 'finance';
  const [period, setPeriod] = useState(thisMonth());
  const [custom, setCustom] = useState(() => monthRange(thisMonth()));
  const [st, setSt] = useState<Statement | null>(null);
  const [months, setMonths] = useState<Month[] | null>(null);
  const [invoices, setInvoices] = useState<Invoice[] | null>(null);
  const [filter, setFilter] = useState('all');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState('');
  const range = period === 'custom' ? custom : monthRange(period);

  useEffect(() => {
    if (!allowed || !a.orgId) return;
    rpc<Month[]>('seller_money_months', { p_org: a.orgId, p_months: 12 }).then(setMonths).catch(() => setMonths([]));
    fn<{ invoices: Invoice[] }>('my-invoices', {}).then((r) => setInvoices(r.invoices || [])).catch(() => setInvoices([]));
  }, [allowed, a.orgId]);

  useEffect(() => {
    if (!allowed || !a.orgId || !range.from || !range.to || range.from > range.to) return;
    let live = true;
    setSt(null); setErr('');
    rpc<Statement>('seller_statement', { p_org: a.orgId, p_from: range.from, p_to: range.to })
      .then((s) => { if (live) setSt(s); }).catch((e) => { if (live) setErr(errText(e)); });
    return () => { live = false; };
  }, [allowed, a.orgId, range.from, range.to]);

  if (!a.loaded) return <p className="small">{t('Loading…')}</p>;
  if (!allowed) return (
    <div className="stack narrow">
      <h1 className="h1">{t('Money')}</h1>
      <div className="card stack-sm">
        <span className="h3">{t('For the account owner and finance')}</span>
        <p className="sub">{t('Sales, refunds, fees and invoices are shown only to the account owner and people with the finance role. Ask the account owner if you need them.')}</p>
      </div>
    </div>
  );

  const save = async (kind: 'xlsx' | 'csv' | 'pdf') => {
    if (!st) return;
    setBusy(kind); setErr('');
    try {
      // The PDF font has no Arabic letters (and pdf-lib cannot join them), so an Arabic reader gets the PDF in English.
      const data = kind === 'csv' ? S.toCsv(st, t) : kind === 'xlsx' ? S.toXlsx(st, t) : await S.toPdf(st, lang === 'ar' ? fill : t);
      S.download(data as BlobPart, S.fileName(st, kind), S.MIME[kind]);
    } catch (e) { setErr(t('The file could not be made. Please try again.') + ' ' + errText(e)); }
    setBusy('');
  };

  const tot = st?.totals;
  const sm = st ? S.summary(st, t) : null;
  const lines = (st?.lines || []).filter((l) => matches(l, filter));

  return (
    <div className="stack">
      <h1 className="h1">{t('Money')}</h1>
      <p className="small">{t('What sold on the shop, what was refunded and what 2ACE charged you. A sale counts on the day its order ships. Amounts are in PLN.')}</p>

      <div className="row" style={{ gap: 10, alignItems: 'flex-end' }}>
        <label className="field">{t('Period')}
          <select className="input" value={period} onChange={(e) => setPeriod(e.target.value)}>
            {lastMonths(12).map((m) => <option key={m} value={m}>{monthName(m, lang)}</option>)}
            <option value="custom">{t('Choose dates')}</option>
          </select>
        </label>
        {period === 'custom' ? (
          <>
            <label className="field">{t('From')}<input className="input" type="date" value={custom.from} max={custom.to} onChange={(e) => setCustom({ ...custom, from: e.target.value })} /></label>
            <label className="field">{t('To')}<input className="input" type="date" value={custom.to} min={custom.from} onChange={(e) => setCustom({ ...custom, to: e.target.value })} /></label>
          </>
        ) : null}
        <span className="row" style={{ gap: 8, marginInlineStart: 'auto' }}>
          <button className="btn ghost small" disabled={!st || !!busy} onClick={() => save('xlsx')}>{busy === 'xlsx' ? t('Preparing…') : t('Excel')}</button>
          <button className="btn ghost small" disabled={!st || !!busy} onClick={() => save('csv')}>{busy === 'csv' ? t('Preparing…') : t('CSV')}</button>
          <button className="btn ghost small" disabled={!st || !!busy} onClick={() => save('pdf')}>{busy === 'pdf' ? t('Preparing…') : t('PDF statement')}</button>
        </span>
      </div>
      <ErrLine text={err} />
      {!st && !err ? <p className="small">{t('Loading…')}</p> : null}
      {st?.closed ? <div className="okbox">{t('This month is closed. These numbers will not change.')}</div> : null}

      {tot ? (
        <div className="grid-4 tiles">
          <Tile label={t('Sold')} value={S.zl(tot.sales_gross)} sub={t('{n} units, incl. VAT', { n: Number(tot.units_sold) })} />
          <Tile label={t('Refunded')} value={S.zl(tot.refunds_gross)} sub={t('{n} refunds, incl. VAT', { n: Number(tot.refunds) })} />
          <Tile label={t('2ACE fees')} value={S.zl(tot.fees_gross)} sub={t('{net} + {vat} VAT', { net: S.zl(tot.fees_net), vat: S.zl(tot.fees_vat) })} />
          <Tile label={t('Orders shipped')} value={String(tot.orders_shipped)} sub={monthLabel(st!, lang, t)} />
        </div>
      ) : null}
      {tot && Number(tot.unpriced_lines) > 0 ? (
        <div className="warnbox">{t('Sold lines without a recorded price: {n}. These are orders sent before prices were shared, or added by hand. They count as units sold, not in the sales amount.', { n: Number(tot.unpriced_lines) })}</div>
      ) : null}

      {months && months.length ? <MonthsChart months={months} lang={lang} t={t} selected={period} onPick={setPeriod} /> : null}

      {sm ? (
        <div className="with-aside" style={{ gap: 20 }}>
          <div className="card stack-sm" style={{ flex: '1 1 380px' }}>
            <span className="h3">{t('Summary')}</span>
            <table className="table compact">
              <thead><tr><th /><th className="num">{t('Net')}</th><th className="num">{t('VAT')}</th><th className="num">{t('Gross')}</th></tr></thead>
              <tbody>{sm.rows.map((r) => (
                <tr key={r.label} className={r.strong ? 'strong' : ''}><td>{r.label}</td><td className="num" data-label={t('Net')}>{S.zl(r.net)}</td><td className="num" data-label={t('VAT')}>{S.zl(r.vat)}</td><td className="num" data-label={t('Gross')}>{S.zl(r.gross)}</td></tr>
              ))}</tbody>
            </table>
            {sm.facts.slice(2).map(([k, v]) => <div className="kv" key={k}><span>{k}</span><span>{v}</span></div>)}
          </div>
          <div className="card stack-sm" style={{ flex: '1 1 260px' }}>
            <span className="h3">{t('Fees by type')}</span>
            {sm.kinds.length ? sm.kinds.map(([k, v]) => <div className="kv" key={k}><span>{k}</span><span>{t('{price} + VAT', { price: S.zl(v) })}</span></div>)
              : <p className="small">{t('No fees in this period.')}</p>}
          </div>
        </div>
      ) : null}

      {st ? (
        <div className="card stack-sm">
          <div className="spread">
            <span className="h3">{t('Every line')}</span>
            <span className="row" style={{ gap: 6 }}>
              {FILTERS.map(([k, label]) => <button key={k} className={'chip' + (filter === k ? ' on' : '')} aria-pressed={filter === k} onClick={() => setFilter(k)}>{t(label)}</button>)}
            </span>
          </div>
          {!lines.length ? <p className="small">{t('Nothing in this period.')}</p> : (
            <table className="table compact">
              <thead><tr><th>{t('Date')}</th><th>{t('Type')}</th><th>{t('Reference')}</th><th>{t('SKU')}</th><th className="num">{t('Qty')}</th><th className="num">{t('Gross')}</th><th>{t('Status')}</th></tr></thead>
              <tbody>{lines.slice(0, SHOWN).map((l, i) => (
                <tr key={i}>
                  <td data-label={t('Date')}>{S.day(l.at)}</td>
                  <td data-label={t('Type')}>{S.typeLabel(l, t)}{(l.type === 'fee' || l.type === 'fee_test') && l.name ? <span className="small"> · {l.name}</span> : null}</td>
                  <td data-label={t('Reference')}>{l.ref}{l.order_ref && l.order_ref !== l.ref ? <span className="small"> · {l.order_ref}</span> : null}</td>
                  <td data-label={t('SKU')}>{l.sku}</td>
                  <td className="num" data-label={t('Qty')}>{l.qty ?? ''}</td>
                  <td className="num" data-label={t('Gross')}>{l.type === 'sale_unpriced' ? <span className="small">{t('not recorded')}</span> : S.zl(l.gross)}</td>
                  <td data-label={t('Status')}>{S.statusLabel(l, t)}</td>
                </tr>
              ))}</tbody>
            </table>
          )}
          {lines.length > SHOWN || st.lines_truncated ? <p className="small">{t('The first {n} lines are shown here. Download the Excel or CSV file to see all of them.', { n: SHOWN })}</p> : null}
        </div>
      ) : null}

      <div className="card stack-sm">
        <span className="h3">{t('Invoices from 2ACE')}</span>
        {invoices === null ? <p className="small">{t('Loading…')}</p> : !invoices.length ? <p className="small">{t('No invoices yet. Fees are invoiced once a month.')}</p>
          : invoices.map((v) => (
            <div className="kv" key={v.id}>
              <span>{v.number || v.id} · {dateShort(new Date(v.created * 1000), lang)} · {t(INVOICE_STATUS[v.status] ?? v.status)}</span>
              <span className="row" style={{ gap: 10 }}>
                <strong>{S.zl(v.total / 100)}</strong>
                {v.hosted_invoice_url ? <a className="linkbtn" href={v.hosted_invoice_url} target="_blank" rel="noopener">{t('Open')}</a> : null}
                {v.invoice_pdf ? <a className="linkbtn" href={v.invoice_pdf} target="_blank" rel="noopener">{t('PDF')}</a> : null}
              </span>
            </div>
          ))}
      </div>
    </div>
  );
}

const monthLabel = (st: Statement, lang: Lang, t: T) => {
  const r = monthRange(st.from.slice(0, 7));
  return r.from === st.from && r.to === st.to ? monthName(st.from.slice(0, 7), lang) : t('{from} to {to}', { from: st.from, to: st.to });
};

function Tile({ label, value, sub }: { label: string; value: string; sub: string }) {
  return <div className="card tile"><span className="small">{label}</span><b className="big">{value}</b><span className="small">{sub}</span></div>;
}

// Sold against 2ACE fees for the last 12 months, both gross in złoty on one axis. Tap a month to open it.
const SALES = '#E39A2B', FEES = '#2F64B0';
export function MonthsChart({ months, lang, t, selected, onPick }: { months: Month[]; lang: Lang; t: T; selected: string; onPick: (m: string) => void }) {
  const W = 640, H = 200, L = 52, B = 24, top = 10, ph = H - B - top, gw = (W - L) / months.length, bw = Math.min(14, (gw - 10) / 2);
  const max = Math.max(1, ...months.map((m) => Math.max(Number(m.sales_gross), Number(m.fees_gross))));
  const step = niceStep(max / 3), ticks = [0, 1, 2, 3].map((i) => i * step), yMax = 3 * step;
  const y = (v: number) => top + ph - (v / yMax) * ph;
  const bar = (x: number, v: number, c: string) => {
    const h = Math.max(0, (v / yMax) * ph); if (h < 0.5) return null;
    const r = Math.min(4, h, bw / 2), y0 = top + ph;
    return <path d={`M${x},${y0}V${y0 - h + r}Q${x},${y0 - h} ${x + r},${y0 - h}H${x + bw - r}Q${x + bw},${y0 - h} ${x + bw},${y0 - h + r}V${y0}Z`} fill={c} />;
  };
  return (
    <div className="card stack-sm">
      <div className="spread">
        <span className="h3">{t('Last 12 months')}</span>
        <span className="row small" style={{ gap: 14 }}>
          <span className="row" style={{ gap: 6 }}><i className="swatch" style={{ background: SALES }} />{t('Sold')}</span>
          <span className="row" style={{ gap: 6 }}><i className="swatch" style={{ background: FEES }} />{t('2ACE fees')}</span>
        </span>
      </div>
      <svg className="mchart" viewBox={`0 0 ${W} ${H}`} role="img" aria-label={t('Sold and 2ACE fees for the last 12 months, incl. VAT')}>
        {ticks.map((v) => (
          <g key={v}><line x1={L} x2={W} y1={y(v)} y2={y(v)} className="grid" /><text x={L - 6} y={y(v) + 4} textAnchor="end" className="ax">{Math.round(v).toLocaleString('pl-PL')}</text></g>
        ))}
        {months.map((m, i) => {
          const x = L + i * gw, mid = x + gw / 2;
          return (
            <g key={m.month} className={'mg' + (m.month === selected ? ' on' : '')} onClick={() => onPick(m.month)} role="button" tabIndex={0}
              onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onPick(m.month); } }}
              aria-label={monthName(m.month, lang) + ': ' + t('sold {s}, 2ACE fees {f}', { s: S.zl(m.sales_gross), f: S.zl(m.fees_gross) })}>
              <title>{monthName(m.month, lang) + '\n' + t('Sold') + ': ' + S.zl(m.sales_gross) + '\n' + t('Refunded') + ': ' + S.zl(m.refunds_gross) + '\n' + t('2ACE fees') + ': ' + S.zl(m.fees_gross)}</title>
              <rect x={x} y={top} width={gw} height={ph + B} className="hit" />
              {bar(mid - bw - 1, Number(m.sales_gross), SALES)}
              {bar(mid + 1, Number(m.fees_gross), FEES)}
              <text x={mid} y={H - 6} textAnchor="middle" className="ax">{monthName(m.month, lang, true)}</text>
            </g>
          );
        })}
      </svg>
      <details>
        <summary className="small">{t('Show as a table')}</summary>
        <table className="table compact">
          <thead><tr><th>{t('Month')}</th><th className="num">{t('Sold')}</th><th className="num">{t('Refunded')}</th><th className="num">{t('2ACE fees')}</th><th className="num">{t('Orders shipped')}</th></tr></thead>
          <tbody>{[...months].reverse().map((m) => (
            <tr key={m.month}><td>{monthName(m.month, lang)}</td><td className="num" data-label={t('Sold')}>{S.zl(m.sales_gross)}</td><td className="num" data-label={t('Refunded')}>{S.zl(m.refunds_gross)}</td><td className="num" data-label={t('2ACE fees')}>{S.zl(m.fees_gross)}</td><td className="num" data-label={t('Orders shipped')}>{m.orders_shipped}</td></tr>
          ))}</tbody>
        </table>
      </details>
    </div>
  );
}
const niceStep = (v: number) => { const p = Math.pow(10, Math.floor(Math.log10(Math.max(v, 1)))); return [1, 2, 5, 10].map((k) => k * p).find((s) => s >= v) ?? 10 * p; };
