import { useLang, type T } from '../../i18n';
import { useAccount } from '../../state/account';
import { useWarehouse, type WhData } from '../../state/warehouse';
import { Icon } from '../../lib/icons';
import { dateLong, num } from '../../lib/format';
import { useEffect, useState } from 'react';
import { rpc } from '../../lib/api';
import { zl } from '../../../../assets/money/statement.js';
import type { Statement } from '../../../../assets/money/statement.js';
import { thisMonth, monthRange } from './Money';

// The journey of the customer's goods, from what is already loaded. Nothing is a number until it has loaded.
export type Journey = { booked: number; arriving: number; shelf: number; ordered: number; held: number; picking: number; packed: number; shipped: number; returns: number };
export function journeyOf(w: Pick<WhData, 'loaded' | 'err' | 'book' | 'inv' | 'orders' | 'returns'>, now = Date.now()): Journey | null {
  if (!w.loaded || w.err) return null;
  const n = <X extends { status: string }>(arr: X[], st: string) => arr.filter((x) => x.status === st).length;
  const weekAgo = now - 7 * 864e5;
  return {
    booked: n(w.book, 'booked'), arriving: n(w.book, 'receiving'), shelf: w.inv.reduce((t, p) => t + (Number(p.available) || 0), 0),
    ordered: n(w.orders, 'allocated'), held: n(w.orders, 'held'), picking: n(w.orders, 'picking'), packed: n(w.orders, 'packed'),
    shipped: w.orders.filter((o) => o.status === 'shipped' && o.shipped_at && new Date(o.shipped_at).getTime() >= weekAgo).length,
    returns: (w.returns || []).filter((r) => r.status !== 'cancelled' && r.status !== 'graded').length,
  };
}
// i18n
const STEPS: { k: keyof Journey; title: string; hint: string; tab: string }[] = [
  { k: 'booked', title: 'Booked', hint: 'You announced a delivery', tab: 'inbound' },
  { k: 'arriving', title: 'Arriving', hint: 'We are scanning it in', tab: 'inbound' },
  { k: 'shelf', title: 'On your shelf', hint: 'Units ready to sell', tab: 'inventory' },
  { k: 'ordered', title: 'Ordered', hint: 'Stock reserved for your orders', tab: 'orders' },
  { k: 'picking', title: 'Picking', hint: 'Being collected from the shelves', tab: 'orders' },
  { k: 'packed', title: 'Packed', hint: 'Boxed, waiting for the courier', tab: 'orders' },
  { k: 'shipped', title: 'Shipped', hint: 'On its way (last 7 days)', tab: 'orders' },
  { k: 'returns', title: 'Returns', hint: 'On their way or being checked', tab: 'returns' },
];

export function journeyNote(j: Journey | null, w: Pick<WhData, 'inv' | 'book'>, t: T) {
  if (!j) return '';
  if (!w.inv.length) return t('Start by adding your products, then book your first delivery. Your goods appear on this journey as they move.');
  if (!w.book.length && !j.shelf) return t('Book your first inbound delivery to start the journey.');
  if (j.held > 0) return j.held === 1 ? t('1 order is on hold because some stock is missing. It reserves itself when your next delivery arrives.') : t('{n} orders are on hold because some stock is missing. They reserve themselves when your next delivery arrives.', { n: j.held });
  return '';
}

export function Overview({ customer, go }: { customer: string; go: (tab: string) => void }) {
  const { t, lang } = useLang();
  const a = useAccount();
  const w = useWarehouse();
  const now = new Date(), hr = now.getHours();
  const j = journeyOf(w);
  const note = journeyNote(j, w, t);
  const showJourney = a.activated || w.book.length > 0 || w.inv.length > 0;

  const steps: { title: string; sub: string; done: boolean; cta: string; to: () => void }[] = [
  ];
  steps.push({ title: t('Add your products'), sub: t('Add the products you will store with us.'), done: w.inv.length > 0, cta: t('Open'), to: () => go('products') });
  steps.push({ title: t('Book your first inbound delivery'), sub: t('Tell us what is arriving and when.'), done: w.book.length > 0, cta: t('Open'), to: () => go('inbound') });


  return (
    <div className="stack">
      <div className="spread">
        <div>
          <p className="eyebrow" style={{ marginBottom: 6 }}>{dateLong(now, lang)}</p>
          <h1 className="h1">{customer
            ? t(hr < 12 ? 'Good morning, {name}' : hr < 18 ? 'Good afternoon, {name}' : 'Good evening, {name}', { name: customer })
            : t(hr < 12 ? 'Good morning' : hr < 18 ? 'Good afternoon' : 'Good evening')}</h1>
        </div>
      </div>
      {a.activated ? (
        <div className="okbox spread">
          <span><strong>{t('Your service is live.')}</strong> {t('Work through the steps below to get your first delivery moving.')}</span>
        </div>
      ) : null}
      {showJourney ? (
        <div className="card">
          <span className="h3">{t('Where your goods are')}</span>
          <span className="small" style={{ display: 'block', marginTop: 4 }}>{t('The journey of your stock and orders, live. Tap a step to open it.')}</span>
          <div className="jy-lane">
            <div className="jy-track">
              {STEPS.map((s) => {
                const n = j ? j[s.k] : null;
                const badge = s.k === 'ordered' && j && j.held > 0 ? t('{n} on hold', { n: j.held }) : '';
                return (
                  <button key={s.k} className={'jy-st' + (n && n > 0 ? ' on' : '')} onClick={() => go(s.tab)}
                    aria-label={t(s.title) + ': ' + (n === null ? t('loading') : n) + '. ' + t(s.hint)}>
                    <span className="jy-ico"><Icon k={s.k} />{badge ? <em className="jy-badge">{badge}</em> : null}</span>
                    <b className="jy-n">{n === null ? '–' : num(n)}</b>
                    <span className="jy-t">{t(s.title)}</span>
                    <small>{t(s.hint)}</small>
                  </button>
                );
              })}
            </div>
          </div>
          {note ? <p className="small" style={{ marginTop: 14 }}>{note}</p> : null}
        </div>
      ) : null}
      <div className="with-aside" style={{ gap: 20 }}>
        <MonthCard go={go} />
        <div className="card checklist" style={{ flex: '1 1 420px' }}>
          <span className="h3">{t('Getting started')}</span>
          {steps.map((s, i) => (
            <div className={'step' + (s.done ? ' done' : '')} key={s.title}>
              <span className="dot">{s.done ? '✓' : i + 1}</span>
              <span className="what"><span>{s.title}</span><span>{s.sub}</span></span>
              {s.done ? null : <button className="btn ghost small" onClick={s.to}>{s.cta}</button>}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

// This month's money at a glance, for the account owner and finance. Same numbers as the Money tab (one database function).
// Sales sent before prices were shared count as units, not złoty, so the card shows units too and says why an amount is missing.
function MonthCard({ go }: { go: (tab: string) => void }) {
  const { t } = useLang();
  const a = useAccount();
  const allowed = a.role === 'owner' || a.role === 'finance';
  const [tot, setTot] = useState<Statement['totals'] | null>(null);
  useEffect(() => {
    if (!allowed || !a.orgId) return;
    const r = monthRange(thisMonth());
    rpc<Statement>('seller_statement', { p_org: a.orgId, p_from: r.from, p_to: r.to }).then((st) => setTot(st?.totals ?? null)).catch(() => setTot(null));
  }, [allowed, a.orgId]);
  if (!allowed || !tot) return null;
  const unpriced = Number(tot.unpriced_units) || 0;
  return (
    <div className="card stack-sm" style={{ flex: '1 1 260px' }}>
      <span className="h3">{t('This month')}</span>
      <div className="kv"><span>{t('Sold')}</span><strong>{t('{n} units', { n: Number(tot.units_sold) || 0 })} · {zl(tot.sales_gross)}</strong></div>
      {unpriced > 0 ? <span className="muted small">{t('{n} units were sold without a recorded price, so they are not in the amount.', { n: unpriced })}</span> : null}
      <div className="kv"><span>{t('Refunded')}</span><span>{zl(tot.refunds_gross)}</span></div>
      <div className="kv"><span>{t('2ACE fees')}</span><span>{zl(tot.fees_gross)}</span></div>
      <button className="btn ghost small" style={{ alignSelf: 'flex-start' }} onClick={() => go('money')}>{t('Open Money')}</button>
    </div>
  );
}
