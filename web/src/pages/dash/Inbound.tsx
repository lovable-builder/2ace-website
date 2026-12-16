import { useState } from 'react';
import { useLang } from '../../i18n';
import { useAccount } from '../../state/account';
import { useWarehouse, type Booking, type InvRow } from '../../state/warehouse';
import { errText, rpc } from '../../lib/api';
import { changeRequest } from '../../lib/requests';
import { dateShort } from '../../lib/format';
import { printLabels } from '../../lib/labels';
import { ErrLine, Field, Note, scrollTop } from '../../ui';
import { PendingRequest } from './shared';

// i18n
const STATUS: Record<string, string> = { draft: 'Draft, not sent yet', booked: 'Sent to 2ACE, on its way', receiving: 'Being received', received: 'Received', cancelled: 'Cancelled' };
const ready = (p: InvRow) => p.active && !!p.gtin && (p.photo_paths || []).length > 0;

// One delivery notice is one product in outer boxes. Save a draft, add the airway bill when you have it, send it to 2ACE, print the box labels.
export function Inbound() {
  const { t, lang } = useLang();
  const a = useAccount();
  const w = useWarehouse();
  const [open, setOpen] = useState(false);
  const [editId, setEditId] = useState('');
  const [product, setProduct] = useState(''); const [full, setFull] = useState('1'); const [per, setPer] = useState(''); const [last, setLast] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [sendId, setSendId] = useState('');
  const [carrier, setCarrier] = useState(''); const [tracking, setTracking] = useState(''); const [date, setDate] = useState('');
  const [sendErr, setSendErr] = useState('');

  const reset = () => { setOpen(false); setEditId(''); setProduct(''); setFull('1'); setPer(''); setLast(''); setErr(''); };
  const edit = (b: Booking) => {
    const bx = (b.inbound_boxes || []).slice().sort((x, y) => x.box_no - y.box_no);
    const uneven = bx.length > 1 && bx.some((x) => x.units !== bx[0].units);
    setOpen(true); setEditId(b.id); setProduct(b.inbound_lines?.[0]?.product_id || '');
    setFull(String(uneven ? bx.length - 1 : bx.length)); setPer(String(bx[0]?.units ?? '')); setLast(uneven ? String(bx[bx.length - 1].units) : '');
    setErr(''); setSendId(''); w.setNote(''); scrollTop();
  };
  const boxes = () => {
    const n = parseInt(full, 10) || 0, u = parseInt(per, 10) || 0, l = parseInt(last, 10) || 0;
    return (n > 0 ? Array<number>(n).fill(u) : []).concat(l > 0 ? [l] : []);
  };
  const saveDraft = async () => {
    if (busy) return;
    const bx = boxes();
    if (!product) return setErr(t('Choose the product you are sending.'));
    if (!bx.length || bx.some((x) => !(x >= 1))) return setErr(t('Enter how many boxes and how many units are in each box.'));
    setBusy(true); setErr('');
    try {
      await rpc('save_notice_draft', { p_org: a.orgId, p_product: product, p_boxes: bx, p_units: null, p_notes: null, p_draft: editId || null });
      reset(); w.setNote(t('Draft saved. Add the airway bill and send it to 2ACE when you are ready.')); void w.reload();
    } catch (e) { setErr(errText(e)); }
    finally { setBusy(false); }
  };
  const dropDraft = async (b: Booking) => {
    if (!window.confirm(t('Delete draft {ref}?', { ref: b.ref }))) return;
    try { await rpc('delete_notice_draft', { p_booking: b.id }); w.setNote(t('Draft deleted.')); w.setErr(''); void w.reload(); }
    catch (e) { w.setNote(''); w.setErr(errText(e)); }
  };
  const send = async (b: Booking) => {
    if (busy) return;
    if (!carrier.trim() || !tracking.trim()) return setSendErr(t('Add the carrier and the airway bill (tracking number) before you send the notice.'));
    setBusy(true); setSendErr('');
    try {
      await rpc('submit_notice', { p_booking: b.id, p_carrier: carrier.trim(), p_tracking: tracking.trim(), p_expected: date || null });
      setSendId(''); w.setNote(t('Sent to 2ACE. Print the box labels and put one on each box.')); w.setErr(''); void w.reload();
    } catch (e) { setSendErr(errText(e)); }
    finally { setBusy(false); }
  };
  const labels = (b: Booking) => {
    const ln = b.inbound_lines?.[0], p = w.inv.find((x) => x.product_id === ln?.product_id), bx = (b.inbound_boxes || []).slice().sort((x, y) => x.box_no - y.box_no);
    const ok = printLabels(bx.map((x) => ({ code: x.code, box: x.box_no, of: bx.length, units: x.units, sku: ln?.products.sku || '', name: ln?.products.name || '', internal: p?.internal_code || '', gtin: p?.gtin ?? null })),
      { box: t('Box'), units: t('Units'), product: t('AIN (2ACE Item Number)'), gtin: 'GTIN', title: t('Box labels {ref}', { ref: b.ref }) });
    if (!ok) w.setErr(t('Your browser blocked the label window. Allow pop-ups for this page and try again.'));
  };
  const del = async (b: Booking) => {
    if (!window.confirm(t('Ask us to delete delivery {ref}? We review the request and email you the result.', { ref: b.ref }))) return;
    try { await changeRequest({ action: 'request', entity: 'inbound', id: b.id, kind: 'delete' }); w.setNote(t('Deletion requested. The delivery stays booked until we approve it.')); w.setErr(''); }
    catch (e) { w.setNote(''); w.setErr(errText(e)); }
  };

  const eligible = w.inv.filter(ready), blocked = w.inv.filter((p) => p.active && !ready(p));
  const total = boxes().reduce((s, x) => s + x, 0);
  return (
    <div className="stack narrow">
      <div className="spread">
        <h1 className="h1">{t('Inbound')}</h1>
        <button className={'btn' + (open ? ' ghost' : '')} onClick={() => (open ? reset() : (setOpen(true), setErr('')))}>{open ? t('Cancel') : t('New delivery notice')}</button>
      </div>
      <p className="small">{t('One delivery notice is one product, packed in outer boxes. Save it as a draft, add the airway bill when you have it, then send it to 2ACE.')}</p>
      <Note text={w.note} onClear={() => w.setNote('')} />
      {a.session && !a.activated ? <p className="small">{t('You can book deliveries once your plan is active.')}</p> : null}
      {open ? (
        <div className="card stack-sm">
          <span className="h3">{editId ? t('Change this draft') : t('New delivery notice')}</span>
          {!eligible.length ? <p className="errline">{t('Add a product with a GTIN and a photo first (Products tab), then create a notice.')}</p> : null}
          {blocked.length ? <p className="small">{t('Not available yet, missing a GTIN or a photo: {list}', { list: blocked.map((p) => p.sku).join(', ') })}</p> : null}
          <Field label={t('Product')}>
            <select value={product} onChange={(e) => { setProduct(e.target.value); setErr(''); }}>
              <option value="">{t('Choose a product')}</option>
              {eligible.map((p) => <option key={p.product_id} value={p.product_id}>{p.sku + ' - ' + p.name}</option>)}
            </select>
          </Field>
          <div className="grid-addr">
            <Field label={t('Number of full boxes')} type="number" min={0} value={full} onChange={(e) => { setFull(e.target.value); setErr(''); }} />
            <Field label={t('Units in each full box')} type="number" min={1} value={per} onChange={(e) => { setPer(e.target.value); setErr(''); }} />
            <Field label={t('Units in a last, smaller box (optional)')} type="number" min={0} value={last} onChange={(e) => { setLast(e.target.value); setErr(''); }} />
          </div>
          {total > 0 ? <p className="small">{t('{boxes} boxes, {n} units in total.', { boxes: boxes().length, n: total })}</p> : null}
          <ErrLine text={err} />
          <button className="btn" style={{ alignSelf: 'flex-start' }} onClick={saveDraft} disabled={busy}>{busy ? t('Saving…') : t('Save draft')}</button>
        </div>
      ) : null}
      {!w.loaded ? <p className="small">{t('Loading…')}</p> : null}
      <ErrLine text={w.err} />
      {w.loaded && !w.err && !w.book.length ? (
        <div className="card stack-sm">
          <span className="h3">{t('No deliveries yet')}</span>
          <p className="sub">{t('Create a delivery notice for each product you send us. We scan every box in, put the goods in your bin, and the stock shows under Inventory.')}</p>
        </div>
      ) : null}
      {w.book.length ? (
        <div className="list">
          {w.book.map((b) => {
            const ch = w.changes[b.id], pending = ch?.status === 'pending';
            const lines = b.inbound_lines || [], bx = b.inbound_boxes || [];
            const issues = w.issues[b.id] || [], photos = w.photos[b.id] || [];
            return (
              <div className="item" key={b.id}>
                <div className="head"><strong>{b.ref}</strong><span className="status">{t(STATUS[b.status] ?? b.status)}</span></div>
                <span className="meta">{b.expected_date ? dateShort(b.expected_date, lang) : t('No date')} · {t('{n} units', { n: lines.reduce((s, l) => s + l.expected_qty, 0) })}{bx.length ? ' · ' + t('{n} boxes', { n: bx.length }) : ''} {[b.carrier, b.tracking].filter(Boolean).join(' · ')}</span>
                <span>{lines.map((l) => l.products.sku + ' × ' + l.expected_qty).join(', ')}</span>
                {issues.length ? <span className="text-warn">{t('Differences found:')} {issues.join(' · ')}</span> : null}
                {photos.length ? <span className="row">{photos.map((u, i) => <a key={u} className="linkbtn" href={u} target="_blank" rel="noopener">{t('Photo {n}', { n: i + 1 })}</a>)}</span> : null}
                <PendingRequest ch={ch} />
                {b.status === 'draft' && sendId === b.id ? (
                  <div className="panel stack-sm">
                    <Field label={t('Carrier')} value={carrier} maxLength={80} placeholder={t('DHL, DSV, a freight forwarder…')} onChange={(e) => { setCarrier(e.target.value); setSendErr(''); }} />
                    <Field label={t('Airway bill (tracking number)')} value={tracking} maxLength={120} onChange={(e) => { setTracking(e.target.value); setSendErr(''); }} />
                    <Field label={t('Expected arrival date')} type="date" value={date} onChange={(e) => setDate(e.target.value)} />
                    <ErrLine text={sendErr} />
                    <button className="btn small" style={{ alignSelf: 'flex-start' }} onClick={() => send(b)} disabled={busy}>{busy ? t('Sending…') : t('Send to 2ACE')}</button>
                  </div>
                ) : null}
                <div className="row">
                  {b.status === 'draft' ? <button className="btn small" onClick={() => { setSendId(sendId === b.id ? '' : b.id); setSendErr(''); setCarrier(b.carrier || ''); setTracking(b.tracking || ''); setDate(b.expected_date || ''); }}>{t('Add airway bill and send')}</button> : null}
                  {b.status === 'draft' ? <button className="btn ghost small" onClick={() => edit(b)}>{t('Edit draft')}</button> : null}
                  {b.status === 'draft' ? <button className="btn ghost small" onClick={() => dropDraft(b)}>{t('Delete draft')}</button> : null}
                  {bx.length && b.status !== 'cancelled' ? <button className="btn ghost small" onClick={() => labels(b)}>{t('Print box labels')}</button> : null}
                  {(b.status === 'booked' || b.status === 'cancelled') && !pending ? <button className="btn ghost small" onClick={() => del(b)}>{t('Request delete')}</button> : null}
                </div>
              </div>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}
