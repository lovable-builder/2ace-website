import { useLang } from '../../i18n';
import { useWarehouse, type Return } from '../../state/warehouse';
import { dayMonth, money } from '../../lib/format';
import { ErrLine, Note } from '../../ui';

// i18n
const STATUS: Record<string, [string, string]> = {
  announced: ['Recorded by 2ACE, waiting for the parcel', 'text-warn'], label_issued: ['Label issued, on its way to us', 'text-warn'],
  received: ['Received, being inspected', 'text-warn'], graded: ['Done', 'text-ok'], cancelled: ['Cancelled', 'text-muted'],
};
// i18n
const KIND: Record<string, string> = { label: 'Shipping label', adjustment: 'Shipping adjustment', handling: 'Handling fee', return_handling: 'Return handling fee', return_label: 'Return label', credit: 'Credit' };
// i18n
const CHARGE_STATUS: Record<string, string> = { pending: 'On your next invoice', queued: 'On your invoice', invoiced: 'On your invoice', paid: 'Paid', test: 'Test, not billed', void: 'Cancelled' };

// Read-only: buyers send goods back to our warehouse, and 2ACE creates, receives, inspects and restocks every return. The customer follows them here.
export function Returns() {
  const { t, lang } = useLang();
  const w = useWarehouse();
  const grade = (l: NonNullable<Return['return_lines']>[number]) => l.received_qty == null ? '' : Number(l.received_qty) === 0 ? t('nothing came back')
    : l.grade === 'A' ? t('{n} back on your shelf', { n: Number(l.received_qty) }) : t('{n} set aside (damaged, not sellable)', { n: Number(l.received_qty) }) + (l.note ? ': ' + l.note : '');

  return (
    <div className="stack narrow">
      <h1 className="h1">{t('Returns')}</h1>
      <p className="small">{t('2ACE receives, inspects and restocks your returns. You can follow every return here. Anything that needs your decision shows up for your approval.')}</p>
      <Note text={w.note} onClear={() => w.setNote('')} />
      <ErrLine text={w.err} />
      {!w.returns.length && w.loaded ? (
        <div className="card stack-sm">
          <span className="h3">{t('No returns yet')}</span>
          <p className="sub">{t('When a buyer sends something back, 2ACE records it and it appears here until it is inspected and back on your shelf.')}</p>
        </div>
      ) : null}
      {w.returns.length ? (
        <div className="list">
          {w.returns.map((r) => {
            const st = STATUS[r.status] ?? [r.status, ''];
            return (
              <div className="item" key={r.id}>
                <div className="head"><strong>{r.ref}</strong><span className={'status ' + st[1]}>{t(st[0])}</span></div>
                <span className="meta">{r.buyer_name}, {r.buyer_city} · {dayMonth(r.created_at, lang)}</span>
                <span>{(r.return_lines || []).map((l) => l.products.sku + ' × ' + l.qty).join(', ')}</span>
                {r.status === 'graded' ? <span>{(r.return_lines || []).map((l) => l.products.sku + ': ' + grade(l)).join('. ') + '.' + (r.fee_mode === 'payg' ? ' ' + t('A handling fee for this return is on your next invoice.') : '')}</span> : null}
              </div>
            );
          })}
        </div>
      ) : null}
      {w.charges.length ? (
        <div className="card stack-sm">
          <span className="h3">{t('Usage charges on your account')}</span>
          <p className="small">{t('Shipping labels, handling fees and return fees are added to your monthly invoice. Amounts exclude VAT.')}</p>
          {w.charges.slice(0, 30).map((c, i) => (
            <div className="kv" key={i} style={{ fontFamily: 'var(--sans)' }}>
              <span>{dayMonth(c.at, lang)} · {t(KIND[c.kind] ?? c.kind)}{c.size_class && c.size_class !== 'oversize' ? ' ' + t('(class {c})', { c: c.size_class }) : ''}{c.note ? ': ' + c.note : ''}{c.order_ref || c.return_ref ? ' · ' + (c.order_ref || c.return_ref) : ''}</span>
              <span><strong>{t('{price} + VAT', { price: money(c.net) })}</strong> · {t(CHARGE_STATUS[c.status] ?? c.status)}</span>
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}
