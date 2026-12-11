import { useLang } from '../../i18n';
import { useWarehouse } from '../../state/warehouse';
import { dateShort } from '../../lib/format';
import { ErrLine, Note } from '../../ui';

// i18n
const STATUS: Record<string, string> = { new: 'Received', held: 'On hold, not enough stock', allocated: 'Reserved, waiting to be picked', picking: 'Being picked', packed: 'Packed', shipped: 'Shipped', cancelled: 'Cancelled' };

// Asks the server to email the customer about orders that went on hold (it emails each order once).

const OPEN = ['new', 'held', 'allocated', 'picking', 'packed'];

// Read-only: 2ACE creates and fulfils every order (from the admin, or automatically from a sales channel). The customer follows them here.
export function Orders() {
  const { t, lang } = useLang();
  const w = useWarehouse();

  return (
    <div className="stack narrow">
      <h1 className="h1">{t('Orders')}</h1>
      <p className="small">{t('2ACE creates and ships your orders. You can follow every order here. If something looks wrong, contact us.')}</p>
      <p className="small">{t('We reserve stock for an order only when all of it is on our shelves. If anything is short, the whole order waits on hold, nothing is reserved, and it is reserved automatically when the stock arrives.')}</p>
      <Note text={w.note} onClear={() => w.setNote('')} />
      {!w.loaded ? <p className="small">{t('Loading…')}</p> : null}
      <ErrLine text={w.err} />
      {w.loaded && !w.err && !w.orders.length ? (
        <div className="card stack-sm">
          <span className="h3">{t('No orders yet')}</span>
          <p className="sub">{t('Orders from your sales channels appear here once 2ACE has created them. First send us stock: add your products and announce a delivery.')}</p>
        </div>
      ) : null}
      {w.orders.length ? (
        <div className="list">
          {w.orders.map((o) => {
            const color = o.status === 'held' ? 'text-warn' : o.status === 'cancelled' ? 'text-muted' : 'text-ok';
            return (
              <div className="item" key={o.id}>
                <div className="head"><strong>{o.ref}</strong><span className={'status ' + color}>{t(STATUS[o.status] ?? o.status)}</span></div>
                <span className="meta">{o.ship_name}, {o.ship_city} {o.ship_country} · {dateShort(o.created_at, lang)} {o.external_ref ? t('Your reference {ref}', { ref: o.external_ref }) : ''}</span>
                <span>{(o.order_lines || []).map((l) => l.products.sku + ' × ' + l.qty).join(', ')}</span>
                {o.status === 'held' && o.hold_reason ? <span className="text-warn">{o.hold_reason}</span> : null}
                {o.details_request_note && OPEN.includes(o.status) ? (
                  <span className="warnbox" style={{ fontSize: 14 }}>{t('We need a correction before we can ship this order:')} {o.details_request_note} {t('Please reply to our email, or write to hello@2ace.pl.')}</span>
                ) : null}
              </div>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}
