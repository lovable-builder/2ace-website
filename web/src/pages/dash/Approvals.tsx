import { useEffect, useState } from 'react';
import { useLang } from '../../i18n';
import { errText, rest, rpc } from '../../lib/api';
import { dateShort } from '../../lib/format';
import { ErrLine, Field, Note } from '../../ui';

type Approval = { id: string; kind: string; qty: number | null; summary: string; proposal: string; status: string; decision_note: string | null; created_at: string; products: { sku: string; name: string } | null };

// i18n
const KIND: Record<string, string> = { delivery_difference: 'Delivery differs from your notice', damaged_goods: 'Goods arrived damaged', return_grade: 'Return in grade B or C', write_off: 'Write-off' };
// i18n
const STATUS: Record<string, string> = { pending: 'Waiting for your decision', approved: 'You approved', rejected: 'You declined', withdrawn: 'Withdrawn by 2ACE' };

// 2ACE does the work; when something needs the seller's say-so (a difference, damaged goods, a B/C return, a write-off) it lands here.
export function Approvals() {
  const { t, lang } = useLang();
  const [rows, setRows] = useState<Approval[] | null>(null);
  const [err, setErr] = useState(''); const [note, setNote] = useState('');
  const [text, setText] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState('');

  const load = () => rest<Approval[]>('customer_approvals?select=id,kind,qty,summary,proposal,status,decision_note,created_at,products(sku,name)&order=created_at.desc&limit=100')
    .then((r) => { setRows(r); setErr(''); }).catch((e) => { setRows([]); setErr(errText(e)); });
  useEffect(() => { void load(); }, []);

  const decide = async (a: Approval, yes: boolean) => {
    if (busy) return;
    if (!window.confirm(yes ? t('Approve this: {what}?', { what: a.proposal }) : t('Decline this proposal? 2ACE will contact you.'))) return;
    setBusy(a.id); setErr('');
    try { await rpc('decide_approval', { p_id: a.id, p_approve: yes, p_note: text[a.id]?.trim() || null }); setNote(yes ? t('Approved. Thank you.') : t('Declined. 2ACE will contact you.')); await load(); window.dispatchEvent(new Event('approvals-changed')); }
    catch (e) { setErr(errText(e)); }
    finally { setBusy(''); }
  };

  const pending = (rows || []).filter((r) => r.status === 'pending'), done = (rows || []).filter((r) => r.status !== 'pending');
  return (
    <div className="stack narrow">
      <h1 className="h1">{t('Approvals')}</h1>
      <p className="small">{t('2ACE handles your stock. When something needs your decision, it appears here.')}</p>
      <Note text={note} onClear={() => setNote('')} />
      <ErrLine text={err} />
      {rows === null ? <p className="small">{t('Loading…')}</p> : null}
      {rows && !rows.length && !err ? <div className="card stack-sm"><span className="h3">{t('Nothing to approve')}</span><p className="sub">{t('If a delivery differs from your notice, goods arrive damaged, a return comes back in grade B or C, or stock must be written off, we ask you here first.')}</p></div> : null}
      {pending.map((a) => (
        <div className="card stack-sm" key={a.id}>
          <div className="head"><strong>{t(KIND[a.kind] ?? a.kind)}</strong><span className="status text-warn">{t(STATUS.pending)}</span></div>
          <span className="meta">{dateShort(a.created_at, lang)}{a.products ? ' · ' + a.products.sku + (a.qty != null ? ' × ' + a.qty : '') : ''}</span>
          <span>{a.summary}</span>
          <span><strong>{t('2ACE proposes:')}</strong> {a.proposal}</span>
          <Field label={t('Your note, optional')} value={text[a.id] || ''} maxLength={500} onChange={(e) => setText({ ...text, [a.id]: e.target.value })} />
          <div className="row">
            <button className="btn small" disabled={!!busy} onClick={() => decide(a, true)}>{t('Approve')}</button>
            <button className="btn ghost small" disabled={!!busy} onClick={() => decide(a, false)}>{t('Decline')}</button>
          </div>
        </div>
      ))}
      {done.length ? (
        <div className="list">
          {done.map((a) => (
            <div className="item" key={a.id}>
              <div className="head"><strong>{t(KIND[a.kind] ?? a.kind)}</strong><span className="status">{t(STATUS[a.status] ?? a.status)}</span></div>
              <span className="meta">{dateShort(a.created_at, lang)}{a.products ? ' · ' + a.products.sku : ''}</span>
              <span>{a.summary} → {a.proposal}</span>
              {a.decision_note ? <span className="small">{t('Your note:')} {a.decision_note}</span> : null}
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}
