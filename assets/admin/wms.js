import { el } from './ui.js';

// Shared bits for the warehouse screens. All writes are database functions (RPCs): they check the caller's role, validate and audit.
export async function rpc(ctx, fn, args) {
  const { data, error } = await ctx.sb.rpc(fn, args || {});
  if (error) throw new Error(error.message);
  return data;
}
export const canAct = (ctx) => ctx.me.role === 'admin' || ctx.me.role === 'warehouse';
export const newKey = () => (crypto.randomUUID ? crypto.randomUUID() : Date.now() + '-' + Math.random().toString(16).slice(2));
export const KINDS = ['receiving', 'bin', 'pallet', 'pack', 'returns', 'quarantine', 'shipping'];

export async function loadOrgs(ctx) {
  if (!ctx.session.orgs) { const { data, error } = await ctx.sb.rpc('wms_orgs'); if (error) throw new Error(error.message); ctx.session.orgs = data || []; }
  return ctx.session.orgs;
}
export const orgName = (orgs, id) => (orgs.find((o) => o.id === id) || {}).name || '-';
export const orgSelect = (orgs, value, allLabel) => el('select', {}, allLabel != null && el('option', { value: '', text: allLabel }),
  orgs.map((o) => el('option', { value: o.id, text: o.name, ...(o.id === value ? { selected: true } : {}) })));

// Run an async action from a button: disable it while it works, show errors in `err`.
export async function guarded(btn, err, fn) {
  btn.disabled = true; if (err) err.textContent = '';
  try { return await fn(); } catch (e) { if (err) err.textContent = e.message; else throw e; } finally { btn.disabled = false; }
}

// ---- photos of damaged goods ----
// Phone photos are big: shrink to at most 1600px and re-encode as JPEG before upload. If the browser cannot, upload the original.
export async function resizeImage(file, max = 1600) {
  try {
    const bmp = await createImageBitmap(file);
    const k = Math.min(1, max / Math.max(bmp.width, bmp.height));
    const c = document.createElement('canvas'); c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k);
    c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
    const blob = await new Promise((res) => c.toBlob(res, 'image/jpeg', 0.82));
    return blob || file;
  } catch { return file; }
}
const ext = (t) => (t === 'image/png' ? 'png' : t === 'image/webp' ? 'webp' : 'jpg');
async function uploadTo(ctx, bucket, orgId, folderId, files, max) {
  const paths = [];
  for (const f of [...files].slice(0, max)) {
    const blob = await resizeImage(f);
    const type = blob.type && /^image\/(jpeg|png|webp)$/.test(blob.type) ? blob.type : 'image/jpeg';
    const path = `${orgId}/${folderId}/${newKey()}.${ext(type)}`;
    const { error } = await ctx.sb.storage.from(bucket).upload(path, blob, { contentType: type });
    if (error) throw new Error(error.message);
    paths.push(path);
  }
  return paths;
}
export const uploadPhotos = (ctx, orgId, bookingId, files) => uploadTo(ctx, 'receiving', orgId, bookingId, files, 8);
export const uploadProductPhotos = (ctx, orgId, productId, files) => uploadTo(ctx, 'products', orgId, productId, files, 4);
export async function signedUrls(ctx, paths, bucket = 'receiving') {
  const out = {}; if (!paths.length) return out;
  const { data } = await ctx.sb.storage.from(bucket).createSignedUrls([...new Set(paths)], 3600);
  for (const x of data || []) if (x.signedUrl && x.path) out[x.path] = x.signedUrl;
  return out;
}
// Replace a product's photo list. The database returns the files that dropped out; delete them from storage.
export async function setProductPhotos(ctx, productId, paths) {
  const removed = await rpc(ctx, 'set_product_photos', { p_product: productId, p_paths: paths });
  if (removed && removed.length) await ctx.sb.storage.from('products').remove(removed);
}
export const thumb = (url, size = 44) => (url ? el('img', { src: url, alt: '', style: `width:${size}px;height:${size}px;object-fit:cover;border-radius:3px;display:block` }) : el('span', { style: `width:${size}px;height:${size}px;border-radius:3px;background:rgba(11,12,14,.08);display:inline-block` }));

// One sticker per item, 50 x 25 mm: the product's AIN (2ACE Item Number) as a barcode. Returns false when the browser blocked the window.
// At the desk a hand scanner types each AIN label it reads and presses Enter, so this box gets one AIN per line: one line = one piece.
// The AIN (2ACE Item Number, 2A-000123) is the only code that moves stock. The server checks every scan again.
export function ainScans(label) {
  const t = el('textarea', { rows: '3', class: 'mono', placeholder: 'Scan the AIN label (2A-...) on every piece', 'aria-label': label || 'AIN scans' });
  const count = el('small', { class: 'muted', text: '0 pieces scanned' });
  const list = () => t.value.split(/[\s,;]+/).map((x) => x.trim().toUpperCase()).filter(Boolean);
  t.addEventListener('input', () => { const n = list().length; count.textContent = n + (n === 1 ? ' piece' : ' pieces') + ' scanned'; });
  return { box: el('div', { class: 'grow' }, t, count), list };
}

export function printUnitLabels(code, sku, name, copies, gtin) {
  const n = Math.max(1, Math.min(500, Math.floor(copies) || 1));
  const w = window.open('', '_blank'); if (!w) return false;
  const data = JSON.stringify({ c: code, s: sku, n: String(name || '').length > 34 ? String(name).slice(0, 33) + '…' : String(name || ''), k: n, g: gtin ? 'GTIN ' + gtin + ' \u00b7 ' : '' }).replace(/</g, '\\u003c');
  w.document.write(`<!doctype html><meta charset="utf-8"><title>AIN labels</title><style>@page{size:50mm 25mm;margin:0}body{margin:0;font-family:Arial,sans-serif}.l{width:50mm;height:25mm;box-sizing:border-box;padding:1.5mm 2mm;text-align:center;page-break-after:always;overflow:hidden}svg{max-width:100%;height:11mm}.c{font:700 11px monospace;margin-top:.5mm}.n{font-size:8px;margin-top:.5mm;white-space:nowrap;overflow:hidden}.no{position:fixed;top:4px;right:4px}@media print{.no{display:none}}</style><button class="no" onclick="print()">Print</button><div id="g"></div><script src="${window.location.origin}/assets/vendor/JsBarcode.all.min.js"><\/script><script>const d=${data},g=document.getElementById('g');for(let i=0;i<d.k;i++){const e=document.createElement('div');e.className='l';e.innerHTML='<svg></svg><div class="c"></div><div class="n"></div>';e.querySelector('.c').textContent='AIN '+d.c;e.querySelector('.n').textContent=d.g+d.s+' \\u00b7 '+d.n;g.appendChild(e);JsBarcode(e.querySelector('svg'),d.c,{format:'CODE128',displayValue:false,height:36,margin:0});}<\/script>`);
  w.document.close(); return true;
}
