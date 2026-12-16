import { useEffect, useState } from 'react';
import { useT } from '../../i18n';
import { useAccount } from '../../state/account';
import { useWarehouse, type InvRow } from '../../state/warehouse';
import { callFn, errText, rest, rpc, signUrls } from '../../lib/api';
import { uploadPhotos } from '../../lib/requests';
import { EMPTY, fromRow, MAX_LISTING_PHOTOS, problems, shopPrice, specRows, commas, path, toArgs, lines, type Draft, type Row } from '../../lib/listing';
import { ErrLine, Field, Note } from '../../ui';

// i18n
const STATUS: Record<string, string> = { draft: 'Draft', submitted: 'Waiting for 2ACE to approve', approved: 'Approved. It goes live in the shop once your stock is checked in', rejected: 'Needs changes', published: 'Live in the shop', withdrawn: 'Taken back', removed: 'Removed from the shop', superseded: 'Replaced by a newer version' };
const OPEN = ['draft', 'submitted', 'approved', 'rejected', 'removed'];
// i18n
const REMOVED: Record<string, string> = { deleted: 'it was deleted', trashed: 'it was moved to the trash', unpublished: 'it was switched off' };

// The seller writes the shop listing (in Polish), submits it, and 2ACE approves it before it can appear on 2acetech.pl.
export function Listings() {
  const t = useT();
  const { orgId } = useAccount();
  const w = useWarehouse();
  const [rows, setRows] = useState<Row[] | null>(null);
  const [open, setOpen] = useState<string | null>(null);        // product_id being edited
  const [d, setD] = useState<Draft>(EMPTY);
  const [err, setErr] = useState(''); const [note, setNote] = useState(''); const [busy, setBusy] = useState(false);
  const [facts, setFacts] = useState(''); const [ai, setAi] = useState(false);
  const [urls, setUrls] = useState<Record<string, string>>({}); const [up, setUp] = useState(false);
  const [view, setView] = useState(false); const [big, setBig] = useState(0);

  const load = () => rest<Row[]>('v_listings?select=*&order=updated_at.desc&limit=200').then((r) => { setRows(r); setErr(''); window.dispatchEvent(new Event('listings-changed')); }).catch((e) => { setRows([]); setErr(errText(e)); });
  useEffect(() => { void load(); }, []);

  const openOf = (pid: string) => (rows || []).find((x) => x.product_id === pid && OPEN.includes(x.status));
  const liveOf = (pid: string) => (rows || []).find((x) => x.product_id === pid && x.status === 'published');
  const edit = (p: InvRow) => { const r = openOf(p.product_id) || liveOf(p.product_id); /* no open listing but a live one: editing it starts a revision */ setD(r ? fromRow(r) : { ...EMPTY, photos: (p.photo_paths || []).slice(0, MAX_LISTING_PHOTOS) }); setOpen(p.product_id); setErr(''); setNote(''); setFacts(''); setView(false); setBig(0);
    const own = (r ? r.photo_paths : []).filter((x) => !w.photoUrls[x]); if (own.length) void signUrls('products', own).then((u) => setUrls((o) => ({ ...o, ...u }))); };
  const addPhotos = async (files: FileList | null) => {
    if (!files?.length || !open || !orgId || up) return;
    const room = MAX_LISTING_PHOTOS - d.photos.length;
    if (room <= 0) return setErr(t('At most 5 photos. Remove one first.'));
    setUp(true); setErr('');
    try { const paths = await uploadPhotos(orgId, open, files, room); setUrls({ ...urls, ...(await signUrls('products', paths)) }); setD({ ...d, photos: [...d.photos, ...paths] }); }
    catch (e) { setErr(errText(e)); } finally { setUp(false); }
  };
  const set = (k: keyof Draft) => (e: { target: { value: string } }) => setD({ ...d, [k]: e.target.value });
  const probs = problems(d);

  const save = async (submit: boolean) => {
    if (busy || !open || !orgId) return;
    setBusy(true); setErr('');
    try {
      const id = await rpc<string>('save_listing', toArgs(orgId, open, d));
      if (submit) { await rpc('submit_listing', { p_listing: id }); setNote(t('Sent to 2ACE for approval.')); setOpen(null); } else setNote(t('Draft saved.'));
      await load();
    } catch (e) { setErr(errText(e)); } finally { setBusy(false); }
  };

  const draftWithAi = async () => {
    if (ai || !open) return;
    setAi(true); setErr(''); setNote('');
    try {
      const r = await callFn<{ draft: { title: string; bullets: string[]; intro: string; features: string[]; spec_rows: string[][]; tags: string[]; category: string[]; brand: string | null } }>('listing-ai', { product_id: open, facts });
      if (!r.ok || !r.data.draft) { setErr(r.data.error || t('The AI helper failed. Try again in a minute, or write the listing yourself.')); return; }
      const x = r.data.draft;
      setD({ ...d, title: x.title, bullets: x.bullets.join('\n'), intro: x.intro, features: x.features.join('\n'), spec: x.spec_rows.map((q) => q[0] + ': ' + q[1]).join('\n'), tags: x.tags.join(', '), category: x.category.join(' > '), brand: x.brand || '' });
      setNote(t('The AI wrote a draft. Read every line and fix anything that is not true before you send it.'));
    } catch (e) { setErr(errText(e)); } finally { setAi(false); }
  };

  const cur = open ? w.inv.find((p) => p.product_id === open) : null;
  return (
    <div className="stack narrow">
      <h1 className="h1">{t('Listings')}</h1>
      <p className="small">{t('Write the shop listing for a product, in Polish. 2ACE approves it before it appears on 2acetech.pl.')}</p>
      <Note text={note} onClear={() => setNote('')} />
      <ErrLine text={err} />
      {!cur ? (
        w.inv.length ? (
          <div className="list">
            {w.inv.map((p) => {
              const r = openOf(p.product_id), live = liveOf(p.product_id), shown = r || live;
              return (
                <div className="item" key={p.product_id}>
                  <div className="head"><strong>{p.sku}</strong><span className="status">{shown ? t(STATUS[shown.status] ?? shown.status) : t('No listing yet')}</span></div>
                  <span>{p.name}</span>
                  {r && live ? <span className="small">{t('Your live listing stays as it is until 2ACE approves your changes.')}</span> : null}
                  {live?.shop_edit_note ? <span className="small text-warn">{t('This listing was changed in the shop ({what}). Buyers now see the shop version, not the one 2ACE approved.', { what: live.shop_edit_note })} <button className="btn ghost small" onClick={async () => { await rpc('ack_shop_edit', { p_listing: live.id }).catch((e) => setErr(errText(e))); await load(); }}>{t('Keep the shop version')}</button> {t('Or edit it and send it again to make the shop match.')}</span> : null}
                  {r?.status === 'removed' ? <span className="small text-warn">{t('This product was removed from the shop: {why}. Edit it and send it again to put it back.', { why: t(REMOVED[r.removed_reason ?? ''] ?? 'it was removed') })}</span> : null}
                  {r?.review_note && r.status === 'rejected' ? <span className="small text-warn">{t('2ACE says:')} {r.review_note}</span> : null}
                  {r && ['submitted', 'approved'].includes(r.status) ? <button className="btn ghost small" onClick={async () => { await rpc('withdraw_listing', { p_listing: r.id }).catch((e) => setErr(errText(e))); await load(); }}>{t('Take back to edit')}</button>
                    : <button className="btn small" onClick={() => edit(p)}>{r ? t('Edit listing') : live ? t('Edit live listing') : t('Write listing')}</button>}
                </div>
              );
            })}
          </div>
        ) : <div className="card stack-sm"><span className="h3">{t('No products yet')}</span><p className="sub">{t('Add a product first, then write its listing here.')}</p></div>
      ) : (
        <div className="card stack-sm">
          <div className="head"><strong>{cur.sku}</strong><button className="btn ghost small" onClick={() => setOpen(null)}>{t('Close')}</button></div>
          {view ? (
            <div className="stack-sm">
              <p className="small">{t('This is how your listing will look in the shop. Photos and layout are close to the real page.')}</p>
              <div className="card stack-sm" aria-label={t('Shop preview')}>
                <span className="small">{['2acetech.pl', ...path(d.category)].join(' › ')}</span>
                <div className="row">
                  <div className="stack-sm">
                    {d.photos.length ? <img src={w.photoUrls[d.photos[big]] || urls[d.photos[big]]} alt="" style={{ maxWidth: 280, width: '100%', borderRadius: 8 }} /> : <div className="small">{t('No photo yet')}</div>}
                    <div className="row">{d.photos.map((ph, i) => <button key={ph} type="button" className="btn ghost small" onClick={() => setBig(i)}><img className="thumb" src={w.photoUrls[ph] || urls[ph]} alt="" /></button>)}</div>
                  </div>
                  <div className="stack-sm" style={{ flex: 1, minWidth: 240 }}>
                    <h2 className="h2">{d.title || t('(no title)')}</h2>
                    <strong style={{ fontSize: '1.4em' }}>{shopPrice(d.price) ?? t('No price yet')}</strong>
                    <ul>{lines(d.bullets).map((b, i) => <li key={i}>{b}</li>)}</ul>
                    <span className="small">{t('SKU')}: {cur.sku}{d.brand ? ' · ' + d.brand : ''}</span>
                  </div>
                </div>
                <p>{d.intro}</p>
                {lines(d.features).length ? <><h3 className="h3">{t('Key features')}</h3><ul>{lines(d.features).map((f, i) => <li key={i}>{f}</li>)}</ul></> : null}
                {specRows(d.spec).length ? <><h3 className="h3">{t('Specification')}</h3><table><tbody>{specRows(d.spec).map((r, i) => <tr key={i}><th style={{ textAlign: 'start', paddingInlineEnd: 16 }}>{r[0]}</th><td>{r[1]}</td></tr>)}</tbody></table></> : null}
                {commas(d.tags).length ? <span className="small">{t('Tags')}: {commas(d.tags).join(', ')}</span> : null}
              </div>
              <div className="row"><button className="btn small" onClick={() => setView(false)}>{t('Back to editing')}</button></div>
            </div>
          ) : (<>
          <p className="small">{t('Write in Polish. Use only facts you can prove: no guarantees, certificates, delivery promises or "best".')}</p>
          <div className="stack-sm">
            <label className="field"><span>{t('Tell the AI about the product (material, size, use, what is in the box). It writes the Polish draft.')}</span><textarea rows={3} value={facts} onChange={(e) => setFacts(e.target.value)} /></label>
            <div className="row"><button type="button" className="btn ghost small" disabled={ai || facts.trim().length < 15} onClick={draftWithAi}>{ai ? t('Writing…') : t('Draft with AI')}</button></div>
          </div>
          <Field label={t('Title (45 to 65 characters)') + ' · ' + [...d.title.trim()].length} value={d.title} onChange={set('title')} />
          <label className="field"><span>{t('Short points, one per line (4 to 6, up to 10 words each)') + ' · ' + lines(d.bullets).length}</span><textarea rows={5} value={d.bullets} onChange={set('bullets')} /></label>
          <label className="field"><span>{t('Introduction (2 or 3 sentences)')}</span><textarea rows={3} value={d.intro} onChange={set('intro')} /></label>
          <label className="field"><span>{t('Features, one per line (3 to 8)') + ' · ' + lines(d.features).length}</span><textarea rows={4} value={d.features} onChange={set('features')} /></label>
          <label className="field"><span>{t('Specification, one per line as "Name: value" (at least 3)')}</span><textarea rows={4} value={d.spec} onChange={set('spec')} /></label>
          <Field label={t('Tags, separated by commas (3 to 5)')} value={d.tags} onChange={set('tags')} />
          <Field label={t('Category, levels separated by > (for example: Dom i ogród > Oświetlenie)')} value={d.category} onChange={set('category')} />
          <Field label={t('Brand, only if it is a real brand')} value={d.brand} onChange={set('brand')} />
          <Field label={t('Price in PLN')} inputMode="decimal" value={d.price} onChange={set('price')} />
          <div className="stack-sm"><span className="small">{t('Photos for the listing (up to {n}). Upload your own or choose from your product photos.', { n: MAX_LISTING_PHOTOS })}</span>
            <div className="row">{[...new Set([...(cur.photo_paths || []), ...d.photos])].map((ph) => {
              const on = d.photos.includes(ph), url = w.photoUrls[ph] || urls[ph];
              return <button key={ph} type="button" className={on ? 'btn small' : 'btn ghost small'} aria-pressed={on} onClick={() => setD({ ...d, photos: on ? d.photos.filter((x) => x !== ph) : d.photos.length < MAX_LISTING_PHOTOS ? [...d.photos, ph] : d.photos })}>
                {url ? <img className="thumb" src={url} alt="" /> : null}{on ? t('Selected') : t('Select')}</button>;
            })}</div>
            <label className="field"><span>{up ? t('Uploading…') : t('Upload photos')}</span><input type="file" accept="image/jpeg,image/png,image/webp" multiple disabled={up} onChange={(e) => { void addPhotos(e.target.files); e.target.value = ''; }} /></label></div>
          {probs.length ? <ul className="small text-warn">{probs.map(([m, v], i) => <li key={i}>{t(m, v)}</li>)}</ul> : <p className="small">{t('Everything meets the standard. You can send it to 2ACE.')}</p>}
          <div className="row">
            <button className="btn ghost small" disabled={busy} onClick={() => { setBig(0); setView(true); }}>{t('Preview')}</button>
            <button className="btn ghost small" disabled={busy} onClick={() => save(false)}>{t('Save draft')}</button>
            <button className="btn small" disabled={busy || probs.length > 0} onClick={() => save(true)}>{t('Send to 2ACE for approval')}</button>
          </div>
          </>)}
        </div>
      )}
    </div>
  );
}

