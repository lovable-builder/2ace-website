import { el, clear, loading } from './ui.js';
import { uploadPhotos, printUnitLabels } from './wms.js';
import { showWarehouseAnimation } from './warehouse-animation.js?v=3';

// Phone / handheld scanner app for the warehouse: receive deliveries and put goods away. A keyboard-wedge scanner types into the
// big input and presses Enter; on phones the Camera button reads barcodes with the browser's own reader, or the bundled ZXing library where the browser has none.
// Every write is a database function that checks the role and is safe to repeat (idempotency key).
const SUPABASE_URL = window.ACE_CONFIG.supabaseUrl;
const ANON = window.ACE_CONFIG.supabaseAnonKey;
const sb = window.supabase.createClient(SUPABASE_URL, ANON);
const app = document.getElementById('app');
const key = () => (crypto.randomUUID ? crypto.randomUUID() : Date.now() + '-' + Math.random().toString(16).slice(2));
let audio;
const beep = (good = true) => { try { navigator.vibrate && navigator.vibrate(good ? 40 : [80, 60, 80]); audio = audio || new AudioContext(); const o = audio.createOscillator(), g = audio.createGain(); o.frequency.value = good ? 880 : 220; g.gain.value = 0.08; o.connect(g); g.connect(audio.destination); o.start(); o.stop(audio.currentTime + (good ? 0.08 : 0.25)); } catch { /* sound is optional */ } };
const rpc = async (fn, args) => { const { data, error } = await sb.rpc(fn, args); if (error) throw new Error(error.message); return data; };
let orgs = [];
const orgName = (id) => (orgs.find((o) => o.id === id) || {}).name || '';

const msg = el('div', { class: 'msg', role: 'status' });
const zl2 = (n) => Number(n || 0).toFixed(2).replace('.', ',') + ' zł';
let packPick = null;       // the parcel class staff chose for the order being packed: { id, cls, heavy }
const say = (text, bad) => { msg.textContent = text; msg.className = 'msg' + (bad ? ' bad' : text ? ' good' : ''); beep(!bad); };
// The AIN (2ACE Item Number, 2A-000123) is on a 2ACE label stuck on every piece. It is the only code that moves stock:
// a GTIN can belong to many sellers and a SKU is the seller's own name, so neither proves which goods moved.
const AIN_RE = /^2A-\d{6}$/;
const norm = (c) => String(c || '').trim().toUpperCase();
const NOT_AIN = 'That is not an AIN. Scan the 2ACE label (2A-...) on the piece, not the product barcode.';
const fill = (ain, n) => Array.from({ length: n }, () => ain);

function scanInput(onCode, placeholder, opts = {}) {
  const i = el('input', { class: 'scan', type: 'text', inputmode: 'text', autocomplete: 'off', autocapitalize: 'off', placeholder: placeholder || 'Scan or type a code', 'aria-label': 'Scan a barcode' });
  const submit = () => { const v = i.value.trim(); i.value = ''; if (v) onCode(v); i.focus(); };
  i.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); submit(); } });
  const cam = navigator.mediaDevices && navigator.mediaDevices.getUserMedia ? el('button', { class: 'btn ghost', text: 'Camera', onclick: () => camera(onCode, opts) }) : null;
  setTimeout(() => i.focus(), 50);
  return el('div', { class: 'scanrow' }, i, el('button', { class: 'btn', text: 'OK', onclick: submit }), cam);
}
// The camera reader. Browsers that have a built-in barcode reader (most Android phones) use it; every other browser (iPhone, desktop)
// loads the bundled ZXing library the first time the camera is opened. { keep: true } leaves the camera open for scanning many items in a row.
let zxingLoad = null;
const loadZXing = () => window.ZXing ? Promise.resolve(window.ZXing) : (zxingLoad ||= new Promise((ok, no) => { const s = document.createElement('script'); s.src = '/assets/vendor/zxing-library.min.js?v=1'; s.onload = () => ok(window.ZXing); s.onerror = () => { zxingLoad = null; no(new Error('reader')); }; document.head.append(s); }));
const FORMATS = ['code_128', 'ean_13', 'ean_8', 'upc_a', 'upc_e', 'code_39', 'itf', 'qr_code', 'data_matrix'];
async function nativeReader() {
  if (!('BarcodeDetector' in window)) return null;
  try { const have = await BarcodeDetector.getSupportedFormats(); return have.includes('code_128') ? new BarcodeDetector({ formats: FORMATS.filter((f) => have.includes(f)) }) : null; } catch { return null; }
}
async function camera(onCode, opts = {}) {
  const v = el('video', { playsinline: 'true', autoplay: 'true', muted: 'true' }), say2 = el('div', { class: 'camsay', role: 'status' });
  const torch = el('button', { class: 'btn ghost', text: 'Light', hidden: true });
  const wrap = el('div', { class: 'cam' }, v, el('div', { class: 'camframe', 'aria-hidden': 'true' }), say2, el('div', { class: 'camrow' }, torch, el('button', { class: 'btn', text: opts.keep ? 'Done' : 'Close' })));
  document.body.append(wrap); let stream, stop = false, last = '', lastAt = 0;
  const obs = new MutationObserver(() => { say2.textContent = msg.textContent; say2.className = 'camsay ' + (msg.className.includes('bad') ? 'bad' : 'good'); }); obs.observe(msg, { childList: true, characterData: true, subtree: true, attributes: true });
  const end = () => { stop = true; obs.disconnect(); stream && stream.getTracks().forEach((t) => t.stop()); wrap.remove(); };
  wrap.querySelector('.camrow .btn:last-child').onclick = end;
  // One code per scan: the same code is ignored for two seconds so a held-up label does not count twice.
  const got = (code) => {
    const now = Date.now(); if (!code || (code === last && now - lastAt < 2000)) return; last = code; lastAt = now;
    if (navigator.vibrate) navigator.vibrate(60);
    if (opts.keep) onCode(code); else { end(); onCode(code); }
  };
  try {
    const native = await nativeReader();
    stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment', width: { ideal: 1280 }, height: { ideal: 720 } } }); v.srcObject = stream; await v.play();
    if (native) {
      const loop = async () => { if (stop) return; try { const r = await native.detect(v); if (r[0]) got(r[0].rawValue); } catch { /* try again */ } setTimeout(loop, 120); };
      loop();
    } else {
      // No built-in reader (iPhone, Firefox): grab a frame every ~150 ms and decode it with ZXing. Done by hand because the library's own video mode gave no result on some phones.
      const Z = await loadZXing(), canvas = document.createElement('canvas'), g = canvas.getContext('2d', { willReadFrequently: true });
      const hints = new Map([[Z.DecodeHintType.POSSIBLE_FORMATS, [Z.BarcodeFormat.CODE_128, Z.BarcodeFormat.EAN_13, Z.BarcodeFormat.EAN_8, Z.BarcodeFormat.UPC_A, Z.BarcodeFormat.UPC_E, Z.BarcodeFormat.CODE_39, Z.BarcodeFormat.ITF, Z.BarcodeFormat.QR_CODE, Z.BarcodeFormat.DATA_MATRIX]], [Z.DecodeHintType.TRY_HARDER, true]]);
      const mf = new Z.MultiFormatReader(); mf.setHints(hints);
      const tick = () => {
        if (stop) return;
        if (v.videoWidth) {
          // Work at up to 1024 px wide: enough detail for a small barcode, quick enough for a phone.
          const k = Math.min(1, 1024 / v.videoWidth); canvas.width = Math.round(v.videoWidth * k); canvas.height = Math.round(v.videoHeight * k); g.drawImage(v, 0, 0, canvas.width, canvas.height);
          try { got(mf.decodeWithState(new Z.BinaryBitmap(new Z.HybridBinarizer(new Z.HTMLCanvasElementLuminanceSource(canvas)))).getText()); } catch { /* nothing readable in this frame */ }
        }
        setTimeout(tick, 150);
      };
      tick();
    }
    // A light button where the phone allows it (most Android phones).
    const track = stream && stream.getVideoTracks && stream.getVideoTracks()[0], caps = track && track.getCapabilities ? track.getCapabilities() : {};
    if (caps.torch) { let on = false; torch.hidden = false; torch.onclick = async () => { on = !on; try { await track.applyConstraints({ advanced: [{ torch: on }] }); } catch { /* not allowed */ } }; }
  } catch (e) { end(); say(e && e.name === 'NotAllowedError' ? 'Allow the camera for this page in your browser settings, then try again.' : 'The camera could not start. Use a scanner or type the code.', true); }
}

const shell = (title, back, ...kids) => clear(app).append(el('header', { class: 'bar' }, back ? el('button', { class: 'back', text: '‹', 'aria-label': 'Back', onclick: back }) : el('span', { class: 'logo', role: 'img', 'aria-label': '2ACE' }), el('strong', { text: title }), el('a', { class: 'out', href: '/admin', text: 'Admin' })), el('main', {}, msg, ...kids));

// First photo of a product, so the person at the shelf can check they hold the right thing. Optional: no photo, no picture.
async function productPhoto(productId) {
  try {
    const { data } = await sb.from('products').select('photo_paths').eq('id', productId).maybeSingle();
    const path = data && (data.photo_paths || [])[0]; if (!path) return null;
    const { data: sg } = await sb.storage.from('products').createSignedUrl(path, 3600);
    return sg && sg.signedUrl ? el('img', { src: sg.signedUrl, alt: '', class: 'pimg' }) : null;
  } catch { return null; }
}

// Tell the customer (and our inbox) about the differences, once. A failure here never undoes the receiving.
// After packing, ask the server to buy the cheapest label (only if an admin switched automatic labels on). Never blocks packing: whatever happens, the order is packed.
async function autoLabel(orderId) {
  try {
    const { data } = await sb.auth.getSession();
    const r = await fetch(SUPABASE_URL + '/functions/v1/admin-api', { method: 'POST', headers: { 'Content-Type': 'application/json', apikey: ANON, Authorization: 'Bearer ' + data.session.access_token }, body: JSON.stringify({ action: 'shipping.auto', order_id: orderId }) });
    const out = await r.json().catch(() => ({}));
    if (!r.ok) return { text: '. No label created automatically: ' + (out.error || 'something went wrong') + '. Create it from the admin panel.', bad: true, labelBought: false };
    if (out.status === 'bought') return { text: '. Label bought: ' + out.service + (out.shipment && out.shipment.tracking_numbers && out.shipment.tracking_numbers.length ? ', tracking ' + out.shipment.tracking_numbers.join(', ') : '') + '. Print it from the admin panel.', bad: false, labelBought: true };
    if (out.status === 'skipped') return { text: out.reason === 'off' ? '. Ready for its label' : out.reason === 'has_label' ? '. The label is already bought (by the customer). Print it and mark the order shipped in the admin panel' : '. ' + out.message, bad: false, labelBought: false };
    return { text: '. No label created automatically: ' + (out.message || 'a person needs to check') + ' Create it from the admin panel.' + (/rejected|receiver|recipient|phone|postal|post code|street|name/i.test(out.message || '') ? ' If the delivery details are wrong, you can edit them there or ask the customer to correct them.' : ''), bad: true, labelBought: false };
  } catch { return { text: '. No label created automatically (no connection). Create it from the admin panel.', bad: true, labelBought: false }; }
}

// Allegro orders (We sell for you) do not get a bought label: the label comes from Base.com, which tells Allegro the tracking number.
async function allegroLabel(orderId) {
  try {
    const { data } = await sb.auth.getSession();
    const r = await fetch(SUPABASE_URL + '/functions/v1/admin-api', { method: 'POST', headers: { 'Content-Type': 'application/json', apikey: ANON, Authorization: 'Bearer ' + data.session.access_token }, body: JSON.stringify({ action: 'base.label', order_id: orderId }) });
    const out = await r.json().catch(() => ({}));
    if (!r.ok) return { text: '. No Allegro label yet: ' + (out.error || 'something went wrong') + '. Get it from the order in the admin panel.', bad: true, labelBought: false };
    return { text: '. Allegro label ready' + (out.tracking && out.tracking.length ? ', tracking ' + out.tracking.join(', ') : '') + (out.orders && out.orders.length > 1 ? '. Same parcel as ' + out.orders.join(', ') : '') + '. Print it from the admin panel.', bad: false, labelBought: true };
  } catch { return { text: '. No Allegro label yet (no connection). Get it from the order in the admin panel.', bad: true, labelBought: false }; }
}

async function notify(bookingId) {
  try {
    const { data } = await sb.auth.getSession();
    const r = await fetch(SUPABASE_URL + '/functions/v1/admin-api', { method: 'POST', headers: { 'Content-Type': 'application/json', apikey: ANON, Authorization: 'Bearer ' + data.session.access_token }, body: JSON.stringify({ action: 'discrepancy.notify', booking_id: bookingId }) });
    return r.ok ? ', customer emailed' : ', customer email failed';
  } catch { return ', customer email failed'; }
}

// ---------- home ----------
async function home() {
  say('');
  shell('Warehouse', null,
    el('div', { class: 'tiles' }, el('button', { class: 'tile', onclick: receiveBox }, el('b', { text: 'Receive' }), el('span', { text: 'Scan the box label, then the AIN of every piece' })), el('button', { class: 'tile', onclick: moveStart }, el('b', { text: 'Put away' }), el('span', { text: 'Move goods from receiving to a shelf' })),
      el('button', { class: 'tile', onclick: pickList }, el('b', { text: 'Pick' }), el('span', { text: 'Collect the items of an order from the shelves' })), el('button', { class: 'tile', onclick: packList }, el('b', { text: 'Pack' }), el('span', { text: 'Check, weigh and measure the parcels' })),
      el('button', { class: 'tile', onclick: returnsHome }, el('b', { text: 'Returns' }), el('span', { text: 'Scan a returned or damaged item' })),
      el('button', { class: 'tile', onclick: servicesStart }, el('b', { text: 'Services' }), el('span', { text: 'Add relabelling, pallets, materials or other priced work' }))));
}

// ---------- receive by box label ----------
// The seller prints one label per box. Scan it: the screen shows whose box it is and how many units should be inside. Count, say good or
// damaged, scan the shelf, done. When the last box of a delivery is in, the delivery is closed and any difference is reported by itself.
async function receiveBox() {
  const onCode = async (code) => {
    try {
      const r = await rpc('wms_lookup', { p_code: code });
      if (r.type === 'box') { if (r.received) return say('This box was already scanned (' + r.received_units + ' units)', true); return boxCard(r); }
      if (r.type === 'none') return say('Unknown label. Scan the label on the outside of the box.', true);
      say('That is not a box label. Scan the label on the outside of the box.', true);
    } catch (e) { say(e.message, true); }
  };
  shell('Receive', home, el('p', { class: 'hint', text: 'Scan the label on the box' }), scanInput(onCode, 'Scan the box label'),
    el('button', { class: 'btn ghost', text: 'No box label? Receive by delivery', onclick: receiveList }));
}
// Piece by piece: scan the AIN label on every piece (one scan = one piece; a label of another product, or a product barcode, is refused),
// then Good or Damaged and the shelf. The server gets every scan and checks them again. The count is kept in this browser tab, so a reload does not lose it.
const countKey = (box) => 'count:' + box.code;
async function boxCard(box) {
  if (!box.ain) return say('This product has no AIN yet. Ask the office to print its AIN labels.', true);
  return pieceCount(box);
}
async function pieceCount(box) {
  const k = countKey(box);
  let n = Number(sessionStorage.getItem(k) || 0);
  const pic = await productPhoto(box.product_id);
  const big = el('div', { class: 'qty', style: 'font-size:44px;font-weight:700;text-align:center' });
  const draw = () => { big.textContent = n + ' / ' + box.units; sessionStorage.setItem(k, String(n)); };
  const done = () => { sessionStorage.removeItem(k); const cam = document.querySelector('.cam .camrow .btn:last-child'); if (cam) cam.click(); boxFinish(box, n); };   // close a camera left open for counting
  const onCode = (code) => {
    const c = norm(code);
    if (c === box.ain) {
      n += 1; draw();
      if (n === box.units) { say('All ' + n + ' pieces scanned'); return done(); }
      return say('+1 ' + box.sku + (n > box.units ? ' (more than the label says)' : ''), n > box.units);
    }
    if (c === box.code) return say('That is the box label. Scan the AIN label on a piece.', true);
    if (AIN_RE.test(c)) return say('Wrong item: ' + c + ' is not ' + box.sku + '. Put this piece aside: it belongs to another product or seller.', true);
    say(NOT_AIN, true);
  };
  draw();
  shell('Scan every piece', receiveBox, el('div', { class: 'card' }, pic, el('small', { class: 'muted', text: orgName(box.org_id) + ' · ' + box.code }), el('b', { text: box.sku + ' · AIN ' + box.ain }), el('div', { text: box.name }), big),
    el('p', { class: 'hint', text: 'Scan the AIN label on each piece. One scan = one piece. The product barcode is not accepted.' }), scanInput(onCode, 'Scan an AIN label', { keep: true }),
    el('div', { class: 'row2' },
      el('button', { class: 'btn ghost', text: 'Undo last', onclick: () => { if (n > 0) { n -= 1; draw(); say('-1, now ' + n); } } }),
      el('button', { class: 'btn big', text: 'Done scanning', onclick: () => { if (!n) return say('Scan the AIN label on at least one piece.', true); done(); } })));
}
async function boxFinish(box, counted) {
  const pic = await productPhoto(box.product_id);
  const photos = el('input', { type: 'file', accept: 'image/*', capture: 'environment', multiple: true, 'aria-label': 'Photos of the damage' });
  const finish = async (cond, shelf) => {
    try {
      const r = await rpc('receive_box', { p_code: box.code, p_units: counted, p_condition: cond, p_note: null, p_shelf: shelf, p_ains: fill(box.ain, counted) });
      let extra = '';
      if (cond === 'damaged' && photos.files.length) { try { const paths = await uploadPhotos({ sb }, box.org_id, box.booking_id, photos.files); if (r.receipt_id) await rpc('add_receipt_photos', { p_line: r.receipt_id, p_paths: paths }); extra = ' with photos'; } catch { extra = ' (photos not saved)'; } }
      let told = '';
      if (!r.boxes_left) { try { const c = await rpc('receive_close', { p_booking: box.booking_id }); if (c.discrepancies) told = '. ' + c.discrepancies + ' difference(s) recorded' + (await notify(box.booking_id)); else told = '. Delivery complete'; } catch (e) { told = '. Could not close the delivery: ' + e.message; } }
      const where = cond === 'damaged' ? 'Damaged goods booked to quarantine' + extra : r.shelved ? counted + ' × ' + box.sku + ' on shelf ' + r.location : 'Received into ' + (r.location || 'receiving') + '. Put it on a shelf later';
      let over = ''; try { const u = await rpc('storage_usage', { p_org: box.org_id }); if (u && u.over) over = '. ATTENTION: ' + orgName(box.org_id) + ' now stores more than they reserved (' + u.used_m3 + ' m³ of ' + u.reserved_m3 + ' m³). Tell the office.'; } catch { /* the warning is only a help */ }
      say(where + (r.matches ? '' : '. Count differs from the label (' + r.declared + ')') + (r.boxes_left ? '. ' + r.boxes_left + ' box(es) left' : '') + told + over, !r.matches || !!over);
      receiveBox();
      if (cond === 'good' && r.shelved && r.location) showWarehouseAnimation(app.querySelector('main'), 'putaway', r.location, box.sku);
    } catch (e) { say(e.message, true); }
  };
  const shelfStep = () => {
    const onShelf = async (code) => {
      try {
        const r = await rpc('wms_lookup', { p_code: code });
        if (r.type !== 'location' || !['bin', 'pallet'].includes(r.kind)) return say('That is not a shelf label. Scan the label on the shelf.', true);
        finish('good', r.code);
      } catch (e) { say(e.message, true); }
    };
    shell('Shelf', () => boxFinish(box, counted), el('div', { class: 'card' }, pic, el('b', { text: counted + ' × ' + box.sku }), el('div', { text: box.name })), el('p', { class: 'hint', text: 'Now scan the shelf label' }), scanInput(onShelf, 'Scan the shelf'),
      el('button', { class: 'btn ghost', text: 'Leave in the receiving area for now', onclick: () => finish('good', null) }));
  };
  shell(box.code, receiveBox, el('div', { class: 'card' }, pic, el('small', { class: 'muted', text: orgName(box.org_id) + ' · ' + box.code }), el('b', { text: box.sku + ' · AIN ' + box.ain }), el('div', { text: box.name }),
    el('div', { class: 'row2' }, el('span', { text: 'Pieces scanned (label says ' + box.units + ')' }), el('b', { class: 'qty', text: String(counted) })),
    el('button', { class: 'btn ghost', text: 'Scan again from zero', onclick: () => { sessionStorage.removeItem(countKey(box)); pieceCount(box); } }),
    el('label', { class: 'photo' }, el('small', { class: 'muted', text: 'Photos if damaged (optional)' }), photos),
    el('div', { class: 'row2' }, el('button', { class: 'btn big', text: 'Good', onclick: shelfStep }), el('button', { class: 'btn big warn', text: 'Damaged', onclick: () => finish('damaged', null) }))));
}

// ---------- returns and damaged items ----------
// Every item carries a 2ACE label with its AIN. One scan counts one unit into the Returns area, or into Quarantine when it is
// damaged, on the right customer's account. Later the checked items are put on a shelf with Put away.
function returnsHome() {
  shell('Returns', home, el('div', { class: 'tiles' },
    el('button', { class: 'tile', onclick: () => returnsScan('returns') }, el('b', { text: 'Returned items' }), el('span', { text: 'Sent back by a buyer. Goes to the Returns area' })),
    el('button', { class: 'tile', onclick: () => returnsScan('damaged') }, el('b', { text: 'Damaged items' }), el('span', { text: 'Broken or not sellable. Goes to Quarantine' })),
    el('button', { class: 'tile', onclick: () => moveStart() }, el('b', { text: 'Put back on shelf' }), el('span', { text: 'Scan the AIN of a returned item, then the shelf' }))));
}
async function returnsScan(area) {
  const seen = [], list = el('div', { class: 'list' }), matchesBox = el('div', { class: 'list' });
  let prices = {}; if (area === 'returns') { try { prices = Object.fromEntries(((await rpc('service_catalogue')) || []).map((c) => [c.key, Number(c.net)])); } catch { /* the fee choice just shows no price */ } }
  let fee = '', ret = key(), inReturn = 0;   // everything scanned under one reference is ONE return: the return price once, then the extra-item price per further item
  const extraP = prices.pick_extra_item;
  const feeBar = area === 'returns' ? el('div', { class: 'card' }, el('small', { class: 'muted', text: 'Price for each item scanned' }), el('div', { class: 'row2' }, [['', 'No fee'], ['return_basic', 'Basic ' + zl2(prices.return_basic)], ['return_inspect', 'With inspection ' + zl2(prices.return_inspect)]].map(([v, l]) => { const b = el('button', { class: 'btn ' + (v === fee ? '' : 'ghost'), text: l, onclick: () => { fee = v; [...b.parentNode.children].forEach((x) => x.classList.add('ghost')); b.classList.remove('ghost'); } }); return b; }))) : null;
  const nextBtn = area === 'returns' ? el('button', { class: 'btn ghost', text: 'Start the next return', onclick: () => { ret = key(); inReturn = 0; nextBtn.textContent = 'Start the next return'; say('New return started. The next item carries the return price again.'); } }) : null;
  const draw = () => {
    clear(list).append(...seen.map((x) => el('div', { class: 'row static done' },
      el('b', { text: x.sku }),
      el('span', { text: x.name + ' · ' + orgName(x.org_id) }),
      el('small', { text: '+' + x.n + ' this session' }),
      area === 'returns' ? el('button', { class: 'btn tiny', text: 'Put on shelf', onclick: () => moveStart() }) : null)));
  };
  const showMatches = async (r) => {
    clear(matchesBox);
    try {
      const { data } = await sb.from('returns').select('id, ref, status, buyer_name, buyer_city, orders(ref, external_ref), return_lines!inner(product_id, qty)').eq('org_id', r.org_id).in('status', ['announced', 'label_issued', 'received']).eq('return_lines.product_id', r.product_id).order('created_at', { ascending: false }).limit(5);
      const rows = data || [];
      if (!rows.length) {
        matchesBox.append(el('p', { class: 'muted', text: 'No open return request for ' + r.sku + '.' }));
        return;
      }
      matchesBox.append(el('small', { class: 'muted', text: 'Matching open return requests for ' + r.sku }), ...rows.map((rt) => {
        const ord = rt.orders ? (rt.orders.external_ref || rt.orders.ref) : '';
        const q = (rt.return_lines || []).reduce((s, l) => s + (Number(l.qty) || 0), 0);
        return el('div', { class: 'row static' },
          el('b', { text: rt.ref }),
          el('span', { text: (ord ? ord + ' · ' : '') + (rt.buyer_name || '') + (rt.buyer_city ? ', ' + rt.buyer_city : '') }),
          el('small', { text: q + ' expected · ' + rt.status }));
      }));
    } catch { /* matching is a convenience */ }
  };
  const onCode = async (code) => {
    try {
      const r = await rpc('receive_unit', { p_code: code, p_area: area, p_qty: 1, p_note: null, p_key: key(), p_fee: area === 'returns' && fee ? fee : null, p_return: area === 'returns' && fee ? ret : null });
      if (fee) inReturn += 1;
      let x = seen.find((y) => y.product_id === r.product_id); if (!x) { x = { product_id: r.product_id, org_id: r.org_id, sku: r.sku, name: r.name, n: 0 }; seen.unshift(x); }
      x.n += 1; draw(); if (nextBtn) nextBtn.textContent = 'Finish this return (' + inReturn + ' item' + (inReturn === 1 ? '' : 's') + ') and start the next';
      say('+1 ' + r.sku + ' for ' + orgName(r.org_id) + ' (' + r.here + ' in ' + r.location + ')' + (r.fee ? ', charged ' + zl2(r.fee.net) : ''));
      showMatches(r);
    } catch (e) { say(e.message, true); }
  };
  shell(area === 'returns' ? 'Returned items' : 'Damaged items', returnsHome, el('p', { class: 'hint', text: 'Scan the AIN label (2A-...) on each item. One scan counts one item. The product barcode is not accepted.' }), feeBar, area === 'returns' ? el('small', { class: 'muted', text: 'One return = the price above once, then ' + zl2(extraP) + ' for each further item in the same return. Press the button below when the next parcel arrives.' }) : null, scanInput(onCode, 'Scan the AIN label', { keep: true }), nextBtn, matchesBox, list);
}

// ---------- services ----------
// Priced work that is not an order or a return: relabelling, pallet dispatch, packaging materials, consultation. Staff pick the customer and the service from the price list.
async function servicesStart() {
  shell('Services', home, loading());
  let cat = []; try { cat = (await rpc('service_catalogue')) || []; } catch (e) { return say(e.message, true); }
  const cust = el('select', { 'aria-label': 'Customer' }, el('option', { value: '', text: 'Choose the customer' }), orgs.map((o) => el('option', { value: o.id, text: o.name })));
  const svc = el('select', { 'aria-label': 'Service' }, cat.map((c) => el('option', { value: c.key, text: c.label + ' · ' + zl2(c.net) + ' ' + c.unit })));
  const qty = el('input', { class: 'qty', type: 'number', inputmode: 'decimal', min: '0', step: 'any', value: '1', 'aria-label': 'How many' }), note = el('input', { maxlength: '200', placeholder: 'Note (optional)' });
  const add = el('button', { class: 'btn big', text: 'Add the charge', onclick: async () => {
    if (!cust.value) return say('Choose the customer first', true);
    add.disabled = true;
    try { const r = await rpc('add_service_charge', { p_org: cust.value, p_key: svc.value, p_qty: Number(qty.value), p_order: null, p_note: note.value || null }); say('Added ' + zl2(r.net) + ' for ' + orgName(cust.value) + (r.status === 'waived' ? ' (test customer: not invoiced)' : '')); qty.value = '1'; note.value = ''; }
    catch (e) { say(e.message, true); } add.disabled = false; } });
  shell('Services', home, el('div', { class: 'card' }, cust, svc, el('div', { class: 'row2' }, el('span', { text: 'How many' }), qty), note), add, el('p', { class: 'muted', text: "The price is taken from the price list at this moment and added to the customer's next invoice." }));
}

// ---------- receive ----------
async function receiveList() {
  shell('Receive', home, el('p', { class: 'muted', text: 'Loading deliveries…' }));
  const { data, error } = await sb.from('inbound_bookings').select('id, org_id, ref, status, expected_date, carrier, inbound_lines(expected_qty)').in('status', ['booked', 'receiving']).order('expected_date', { ascending: true, nullsFirst: false });
  if (error) return say(error.message, true);
  shell('Receive', home, data.length ? el('div', { class: 'list' }, data.map((b) => el('button', { class: 'row', onclick: () => receive(b.id) }, el('b', { text: b.ref }), el('span', { text: orgName(b.org_id) + (b.carrier ? ' · ' + b.carrier : '') }), el('small', { text: b.inbound_lines.reduce((s, l) => s + l.expected_qty, 0) + ' units · ' + b.status })))) : el('p', { class: 'muted', text: 'No deliveries are waiting.' }));
}
async function receive(id, current, scans = []) {
  const b = (await sb.from('inbound_bookings').select('*').eq('id', id).maybeSingle()).data;
  if (!b) return receiveList();
  const [ln, rc] = await Promise.all([sb.from('inbound_lines').select('product_id, expected_qty, products(sku, name)').eq('booking_id', id), sb.from('receipt_lines').select('product_id, qty, condition').eq('booking_id', id)]);
  const got = (pid, c) => (rc.data || []).filter((r) => r.product_id === pid && r.condition === c).reduce((s, r) => s + r.qty, 0);
  const photos = el('input', { type: 'file', accept: 'image/*', capture: 'environment', multiple: true, 'aria-label': 'Photos of the damage' });
  const post = async (p, cond) => {
    try {
      const r = await rpc('receive_line', { p_booking: id, p_product: p.id, p_qty: scans.length, p_condition: cond, p_lot: '', p_expiry: null, p_note: null, p_key: key(), p_ains: scans });
      let note = '';
      if (cond === 'damaged' && photos.files.length) { try { const paths = await uploadPhotos({ sb }, b.org_id, id, photos.files); await rpc('add_receipt_photos', { p_line: r.receipt_id, p_paths: paths }); note = ' with photos'; } catch (e) { note = ' (photos failed: ' + e.message + ')'; } }
      say(r.condition === 'unexpected' ? 'Received, but NOT on the booking' : cond === 'damaged' ? 'Damaged goods booked to quarantine' + note : r.location ? 'Stored in ' + r.location + '. Available now' : 'Booked in', r.condition === 'unexpected'); receive(id);
    } catch (e) { say(e.message, true); }
  };
  // The first AIN scan chooses the product; every further scan of the same AIN counts one more piece.
  const onCode = async (code) => {
    const c = norm(code);
    if (current) {
      if (c === current.ain) { scans.push(c); say('+1 ' + current.sku + ' (' + scans.length + ')'); return receive(id, current, scans); }
      return say(AIN_RE.test(c) ? 'Wrong item: ' + c + ' is not ' + current.sku + '. Book these pieces first, then scan the other product.' : NOT_AIN, true);
    }
    try {
      const r = await rpc('wms_lookup', { p_code: code });
      if (r.type === 'product' && r.org_id !== b.org_id) return say(r.sku + ' belongs to another customer, not ' + orgName(b.org_id) + '. Put it aside.', true);
      if (r.type !== 'product') return say(r.not_ain ? NOT_AIN : 'Unknown code. Scan the AIN label (2A-...) on the piece.', true);
      receive(id, r, [norm(r.ain)]);
    } catch (e) { say(e.message, true); }
  };
  const pic = current ? await productPhoto(current.id) : null;
  shell(b.ref, receiveList,
    el('p', { class: 'muted', text: orgName(b.org_id) + (b.tracking ? ' · ' + b.tracking : '') }),
    current ? el('div', { class: 'card' }, pic, el('b', { text: current.sku + ' · AIN ' + current.ain }), el('div', { text: current.name }), el('div', { class: 'row2' }, el('span', { text: 'Pieces scanned' }), el('b', { class: 'qty', text: String(scans.length) })),
      el('label', { class: 'photo' }, el('small', { class: 'muted', text: 'Photos if damaged (optional)' }), photos),
      el('div', { class: 'row2' }, el('button', { class: 'btn big', text: 'Good', onclick: () => post(current, 'good') }), el('button', { class: 'btn big warn', text: 'Damaged', onclick: () => post(current, 'damaged') })),
      el('button', { class: 'btn ghost', text: 'Start again', onclick: () => receive(id) })) : null,
    el('p', { class: 'hint', text: current ? 'Scan the AIN label on each further piece, then press Good or Damaged' : 'Scan the AIN label (2A-...) on a piece' }),
    scanInput(onCode, 'Scan an AIN label', { keep: !!current }),
    el('div', { class: 'list' }, (ln.data || []).map((l) => { const g = got(l.product_id, 'good'); return el('div', { class: 'row static' + (g >= l.expected_qty ? ' done' : '') }, el('b', { text: l.products.sku }), el('span', { text: l.products.name }), el('small', { text: `${g} / ${l.expected_qty} good` + (got(l.product_id, 'damaged') ? ` · ${got(l.product_id, 'damaged')} damaged` : '') })); })),
    el('button', { class: 'btn ghost', text: 'Finish delivery', onclick: async () => { if (!confirm('Finish receiving? Differences become discrepancies and this cannot be undone.')) return; try { const r = await rpc('receive_close', { p_booking: id }); let told = ''; if (r.discrepancies) told = await notify(id); say(r.discrepancies ? r.discrepancies + ' differences recorded' + told : 'Delivery complete', !!r.discrepancies); receiveList(); } catch (e) { say(e.message, true); } } }));
}

// ---------- put away ----------
async function moveStart(product) {
  const onCode = async (code) => {
    try {
      const r = await rpc('wms_lookup', { p_code: code });
      if (r.type !== 'product') return say(r.not_ain ? NOT_AIN : 'Scan the AIN label (2A-...) on the item first', true);
      moveStart({ ...r, scan: norm(code) });
    } catch (e) { say(e.message, true); }
  };
  if (!product || !product.id || !product.scan) return shell('Put away', home, el('p', { class: 'hint', text: 'Scan the AIN label (2A-...) on the item' }), scanInput(onCode, 'Scan the AIN label'));
  const { data } = await sb.from('stock_levels').select('org_id, product_id, location_id, lot, on_hand, reserved, locations(code, kind)').eq('product_id', product.id).gt('on_hand', 0);
  const rows = (data || []).filter((r) => (r.locations.kind === 'receiving' || r.locations.kind === 'returns') && r.on_hand - r.reserved > 0);
  if (!rows.length) { shell('Put away', home, el('div', { class: 'card' }, el('b', { text: product.sku }), el('div', { text: 'Nothing is waiting to be put away.' })), scanInput(onCode, 'Scan another AIN label')); return; }
  moveTo(product, rows[0], rows);
}
async function moveTo(product, row, rows) {
  const pic = await productPhoto(product.id);
  const free = row.on_hand - row.reserved;
  const qty = el('input', { class: 'qty', type: 'number', inputmode: 'numeric', min: '1', max: String(free), value: String(free), 'aria-label': 'Quantity' });
  const onCode = async (code) => {
    try {
      const r = await rpc('wms_lookup', { p_code: code });
      if (r.type !== 'location') return say('Scan the shelf label', true);
      await rpc('putaway', { p_org: row.org_id, p_product: product.id, p_from: row.location_id, p_to: r.id, p_qty: Number(qty.value), p_lot: row.lot, p_key: key(), p_scan: product.scan });
      say(`Moved ${qty.value} × ${product.sku} to ${r.code}`); moveStart(); showWarehouseAnimation(app.querySelector('main'), 'putaway', r.code, product.sku);
    } catch (e) { say(e.message, true); }
  };
  shell('Put away', () => moveStart(), el('div', { class: 'card' }, pic, el('b', { text: product.sku + ' · AIN ' + product.scan }), el('div', { text: product.name }), el('small', { class: 'muted', text: orgName(row.org_id) + ' · ' + free + ' waiting at ' + row.locations.code }), el('div', { class: 'row2' }, el('span', { text: 'Quantity' }), qty)),
    el('p', { class: 'hint', text: 'Now scan the shelf label' }), scanInput(onCode, 'Scan the shelf'));
}

// ---------- pick ----------
// Scan-to-pick: for each line, scan the shelf label, then the AIN label of every piece. A wrong shelf, a wrong item or a product barcode is refused,
// and the server checks the shelf and every scan again before anything moves.
async function pickList() {
  shell('Pick', home, el('p', { class: 'muted', text: 'Loading orders…' }));
  const { data, error } = await sb.from('orders').select('id, org_id, ref, status, ship_city, ship_country, created_at, allocations(status)').in('status', ['allocated', 'picking']).order('created_at', { ascending: true });
  if (error) return say(error.message, true);
  const todo = (data || []).filter((o) => o.allocations.some((a) => a.status === 'reserved'));
  shell('Pick', home, todo.length ? el('div', { class: 'list' }, todo.map((o) => el('button', { class: 'row', onclick: () => pickOrder(o.id) }, el('b', { text: o.ref }), el('span', { text: orgName(o.org_id) + ' · ' + o.ship_city + ' ' + o.ship_country }), el('small', { text: o.allocations.filter((a) => a.status === 'reserved').length + ' lines to pick' + (o.status === 'picking' ? ' · started' : '') })))) : el('p', { class: 'muted', text: 'Nothing to pick right now.' }));
}
async function pickOrder(id, stage = 'bin') {
  // allocations links to locations twice (the bin it comes from and the packing station), so the bin is named explicitly: locations!location_id
  const [{ data: o }, { data: al, error: ae }] = await Promise.all([
    sb.from('orders').select('id, org_id, ref, status').eq('id', id).maybeSingle(),
    sb.from('allocations').select('id, qty, status, product_id, location_id, locations!location_id(code), products(sku, name, photo_paths, internal_code)').eq('order_id', id),
  ]);
  if (!o) return pickList();
  if (ae) return shell(o.ref, pickList, el('p', { class: 'err', text: 'Could not load the lines of this order: ' + ae.message }));
  const lines = (al || []).filter((a) => a.status !== 'released').sort((a, b) => a.locations.code.localeCompare(b.locations.code));
  const cur = lines.find((a) => a.status === 'reserved');
  const done = lines.filter((a) => a.status === 'picked').length;
  const progress = el('div', { class: 'list' }, lines.map((a) => el('div', { class: 'row static' + (a.status === 'picked' ? ' done' : a === cur ? ' now' : '') }, el('b', { text: a.locations.code + ' · ' + a.products.sku }), el('span', { text: a.products.name }), el('small', { text: a.qty + ' × ' + (a.status === 'picked' ? 'picked' : a === cur ? 'next' : 'waiting') }))));
  if (!lines.length) return shell(o.ref, pickList, el('div', { class: 'card' }, el('b', { text: 'Nothing to pick' }), el('div', { text: 'This order has no stock reserved, so there is nothing to pick. Check it in the admin panel under Orders.' })));
  if (!cur && o.status !== 'picking') return shell(o.ref, pickList, el('div', { class: 'card' }, el('b', { text: 'Nothing left to pick here' }), el('div', { text: 'This order is "' + o.status + '". Check it in the admin panel under Orders.' })));
  if (!cur) {
    return shell(o.ref, pickList, el('div', { class: 'card' }, el('b', { text: 'All picked' }), el('div', { text: 'Take the items to the packing station.' }), el('button', { class: 'btn big', text: 'Pack this order', onclick: () => packOrder(id) })), progress);
  }
  const pic = await productPhoto(cur.product_id);
  const problem = () => shell('Problem', () => pickOrder(id), el('div', { class: 'card' }, el('b', { text: 'What is wrong?' }), el('small', { class: 'muted', text: 'The whole order stops and goes on hold. Return anything already picked to the shelf, then count the bin.' }),
    (() => { const t = el('textarea', { rows: '3', placeholder: 'For example: bin ' + cur.locations.code + ' is empty', 'aria-label': 'What is wrong' }); const b = el('button', { class: 'btn big warn', text: 'Stop this order', onclick: async () => { try { await rpc('report_pick_problem', { p_order: id, p_note: t.value }); say('Order stopped and put on hold'); pickList(); } catch (e) { say(e.message, true); } } }); return el('div', { class: 'row2' }, t, b); })()));
  const head = el('div', { class: 'card' }, pic, el('small', { class: 'muted', text: 'Line ' + (done + 1) + ' of ' + lines.length }), el('b', { text: 'Go to ' + cur.locations.code }), el('div', { text: cur.products.sku + ' · ' + cur.products.name }), el('div', { class: 'row2' }, el('span', { text: 'Pick' }), el('b', { text: cur.qty + ' ×' })));
  const stuck = el('button', { class: 'btn ghost', text: "Can't find it", onclick: problem });
  // Step 1: the shelf label. Step 2: the AIN label of every piece. When the last piece is scanned the line is booked.
  const ain = cur.products.internal_code, lineKey = key();
  let bin = null; const scans = [];
  const big = el('div', { class: 'qty', style: 'font-size:36px;font-weight:700;text-align:center' });
  const step = el('p', { class: 'hint' });
  const draw = () => { big.textContent = bin ? scans.length + ' / ' + cur.qty : cur.locations.code; step.textContent = bin ? 'Scan the AIN label (' + ain + ') on each piece you take' : 'Go to shelf ' + cur.locations.code + ' and scan its label'; };
  const book = async () => {
    try { const r = await rpc('pick_line', { p_allocation: cur.id, p_key: lineKey, p_bin: bin, p_ains: scans.slice() }); say(r.remaining ? 'Picked. ' + r.remaining + ' to go' : 'Everything is picked'); await pickOrder(id); showWarehouseAnimation(app.querySelector('main'), 'pick', cur.locations.code, cur.products.sku); }
    catch (e) { scans.length = 0; draw(); say(e.message + '. Scan the pieces again.', true); }
  };
  const onCode = (code) => {
    const c = norm(code);
    if (!bin) {
      if (c === cur.locations.code) { bin = c; draw(); return say('Right shelf ' + c + '. Now scan each piece.'); }
      return say(AIN_RE.test(c) ? 'Scan the shelf label first (' + cur.locations.code + ')' : 'Wrong shelf. This line is at ' + cur.locations.code, true);
    }
    if (c === ain) {
      if (scans.length >= cur.qty) return say('You already scanned all ' + cur.qty + '. Do not take more.', true);
      scans.push(c); draw();
      if (scans.length === cur.qty) { say('All ' + cur.qty + ' scanned'); return book(); }
      return say('+1 ' + cur.products.sku + ' (' + scans.length + ' / ' + cur.qty + ')');
    }
    if (c === bin) return say('That is the shelf again. Scan the AIN label on a piece.', true);
    if (AIN_RE.test(c)) return say('Wrong item: ' + c + '. This line needs ' + cur.products.sku + ' (' + ain + '). Put it back.', true);
    say(NOT_AIN, true);
  };
  draw();
  const undo = el('button', { class: 'btn ghost', text: 'Undo last piece', onclick: () => { if (scans.length) { scans.pop(); draw(); say('-1, now ' + scans.length); } } });
  shell(o.ref, pickList, head, big, step, scanInput(onCode, 'Scan the shelf, then each piece', { keep: true }), undo, stuck, progress);
}

// ---------- pack ----------
// Scan-to-pack: the AIN label of every piece is scanned into the parcel (a wrong item or a product barcode is refused; there is no way round it),
// then the parcels are weighed and measured. A piece whose label is missing gets a new AIN label printed here first.
async function packList() {
  shell('Pack', home, el('p', { class: 'muted', text: 'Loading orders…' }));
  const { data, error } = await sb.from('orders').select('id, org_id, ref, ship_city, ship_country, allocations(status)').eq('status', 'picking').order('created_at', { ascending: true });
  if (error) return say(error.message, true);
  const ready = (data || []).filter((o) => o.allocations.length && !o.allocations.some((a) => a.status === 'reserved'));
  shell('Pack', home, ready.length ? el('div', { class: 'list' }, ready.map((o) => el('button', { class: 'row', onclick: () => packOrder(o.id) }, el('b', { text: o.ref }), el('span', { text: orgName(o.org_id) + ' · ' + o.ship_city + ' ' + o.ship_country }), el('small', { text: 'Picked, ready to pack' })))) : el('p', { class: 'muted', text: 'No orders are waiting to be packed.' }));
}
async function packOrder(id, counts = {}, parcels = [{ kg: '', l: '', w: '', h: '' }]) {
  const [{ data: o }, { data: ln }] = await Promise.all([
    sb.from('orders').select('id, org_id, ref, status, ship_name, ship_line1, ship_postal, ship_city, ship_country, sales_channel, ship_point_id, ship_point_name, ship_method').eq('id', id).maybeSingle(),
    sb.from('allocations').select('product_id, qty, status, products(sku, name, internal_code)').eq('order_id', id).eq('status', 'picked'),
  ]);
  if (!o) return packList();
  if (o.status === 'packed') { say('This order is already packed'); return packList(); }
  if (o.status !== 'picking') { say('This order is ' + (o.status === 'allocated' ? 'reserved, not picked yet' : o.status) + '. Pick it first (Pick on the home screen).', true); return packList(); }
  const byP = {}; for (const a of ln || []) { const x = byP[a.product_id] || (byP[a.product_id] = { product_id: a.product_id, qty: 0, products: a.products }); x.qty += a.qty; }
  const lines = Object.values(byP), got = (l) => counts[l.product_id] || 0, allIn = lines.length > 0 && lines.every((l) => got(l) >= l.qty);
  const again = (c = counts, p = parcels) => packOrder(id, c, p);
  const checklist = el('div', { class: 'list' }, lines.map((l) => el('div', { class: 'row static' + (got(l) >= l.qty ? ' done' : '') }, el('b', { text: l.products.sku }), el('span', { text: l.products.name }), el('small', { text: got(l) + ' / ' + l.qty + ' scanned' }),
    got(l) < l.qty && el('button', { class: 'btn ghost tiny', text: 'Label missing? Print AIN label', onclick: () => { if (!printUnitLabels(l.products.internal_code, l.products.sku, l.products.name, 1)) say('Allow pop-ups to print the label', true); else say('Stick the new AIN label on the piece, then scan it.'); } }))));
  const to = el('div', { class: 'card' }, el('small', { class: 'muted', text: 'Ship to' }), el('b', { text: o.ship_name }), el('div', { text: o.ship_line1 + ', ' + o.ship_postal + ' ' + o.ship_city + ' ' + o.ship_country }),
    o.sales_channel === 'allegro' && el('small', { class: 'muted', text: 'Allegro order' + (o.ship_method ? ' · ' + o.ship_method : '') }),
    o.ship_point_id && el('b', { text: 'Pickup point: ' + (o.ship_point_name || o.ship_point_id) + (o.ship_point_name && !o.ship_point_name.includes(o.ship_point_id) ? ' (' + o.ship_point_id + ')' : '') }));
  if (!allIn) {
    const onCode = (code) => { const c = norm(code); const l = lines.find((x) => x.products.internal_code === c); if (!l) return say(AIN_RE.test(c) ? c + ' is not in this order. Keep it out of the parcel.' : NOT_AIN, true); if (got(l) >= l.qty) return say('You already scanned all ' + l.qty + ' of ' + l.products.sku, true); say(l.products.sku + ' ' + (got(l) + 1) + ' / ' + l.qty); again({ ...counts, [l.product_id]: got(l) + 1 }); };
    return shell(o.ref, packList, to, el('p', { class: 'hint', text: 'Scan the AIN label on every piece going in the parcel' }), scanInput(onCode, 'Scan an AIN label', { keep: true }), checklist);
  }
  const fields = parcels.map((p, i) => {
    const num = (k, ph, step) => { const inp = el('input', { type: 'number', inputmode: 'decimal', step: step || '0.1', min: '0', placeholder: ph, value: p[k], 'aria-label': ph + ' parcel ' + (i + 1), class: 'qty', style: 'width:100%' }); inp.addEventListener('input', () => { p[k] = inp.value; }); return inp; };
    return el('div', { class: 'card' }, el('b', { text: 'Parcel ' + (i + 1) }), el('div', { class: 'row2' }, el('span', { text: 'Weight (kg)' }), num('kg', 'kg', '0.01')),
      el('div', { class: 'row2' }, num('l', 'L cm'), num('w', 'W cm'), num('h', 'H cm')), parcels.length > 1 && el('button', { class: 'btn ghost', text: 'Remove this parcel', onclick: () => again(counts, parcels.filter((_, j) => j !== i)) }));
  });
  // Staff choose the price: the class is suggested from the weight and longest side, and can be changed.
  const toKg = (v) => Number(v) || 0, topW = Math.max(0, ...parcels.map((p) => toKg(p.kg) * 1000)), topS = Math.max(0, ...parcels.map((p) => Math.max(toKg(p.l), toKg(p.w), toKg(p.h))));
  const tierRows = (await sb.from('handling_tiers').select('size_class, max_weight_g, max_side_cm, handling_net').order('sort')).data, tiers = Array.isArray(tierRows) ? tierRows : [];
  const catRows = (await sb.rpc('service_catalogue')).data, cat = Object.fromEntries((Array.isArray(catRows) ? catRows : []).map((c) => [c.key, Number(c.net)]));
  const suggested = (tiers.find((t) => topW <= Number(t.max_weight_g) && topS <= Number(t.max_side_cm)) || {}).size_class || null;
  if (!packPick || packPick.id !== id) packPick = { id, cls: suggested || 'asis', heavy: false, auto: true };
  else if (packPick.auto && suggested) packPick.cls = suggested;
  const units = lines.reduce((t, l) => t + l.qty, 0), extraItem = cat.pick_extra_item ?? 0;
  const priceOf = (c) => c === 'asis' ? units * ((cat.pick_asis ?? 0) + (packPick.heavy ? (cat.asis_heavy_surcharge ?? 0) : 0)) : Number((tiers.find((t) => t.size_class === c) || {}).handling_net ?? 0) + extraItem * Math.max(0, units - 1);
  const chooser = el('div', { class: 'card' }, el('b', { text: 'Packing price' }), el('small', { class: 'muted', text: suggested ? 'Suggested: ' + suggested + ' (from the weight and size). Tap another to change.' : 'Heavier or larger than the biggest class: choose, or ask the office for a quote.' }),
    el('div', { class: 'row2' }, [...tiers.map((t) => t.size_class), 'asis'].map((c) => el('button', { class: 'btn ' + (packPick.cls === c ? '' : 'ghost'), text: (c === 'asis' ? 'In its own box' : c) + ' ' + zl2(priceOf(c)), onclick: () => { packPick = { ...packPick, cls: c, auto: false }; again(counts, parcels); } }))),
    packPick.cls === 'asis' && el('label', { class: 'row2' }, el('span', { text: 'Heavy item (surcharge ' + zl2(cat.asis_heavy_surcharge) + ' each)' }), el('input', { type: 'checkbox', ...(packPick.heavy ? { checked: true } : {}), onchange: (e) => { packPick = { ...packPick, heavy: e.target.checked, auto: false }; again(counts, parcels); } })),
    el('small', { class: 'muted', text: units + ' item(s) in the order. Extra items add ' + zl2(extraItem) + ' each.' }));
  const finish = el('button', { class: 'btn big', text: 'Finish packing', onclick: async () => {
    const list = parcels.map((p) => ({ weight_g: Math.round(Number(p.kg) * 1000), length_cm: Number(p.l), width_cm: Number(p.w), height_cm: Number(p.h) }));
    finish.disabled = true;
    try {
      const r = await rpc('pack_order', { p_order: id, p_parcels: list, p_ains: lines.flatMap((l) => fill(l.products.internal_code, got(l))) });
      if (packPick && packPick.id === id && packPick.auto) { const w = Math.max(...list.map((x) => x.weight_g)), sd = Math.max(...list.map((x) => Math.max(x.length_cm, x.width_cm, x.height_cm))); const t = tiers.find((x) => w <= Number(x.max_weight_g) && sd <= Number(x.max_side_cm)); if (t) packPick.cls = t.size_class; }
      if (packPick && packPick.id === id) { try { await rpc('set_pack_service', { p_order: id, p_choice: packPick.cls.toLowerCase(), p_heavy: !!packPick.heavy }); } catch (e) { say('Packed, but the price could not be set: ' + e.message, true); } }
      const packed = o.ref + ' packed in ' + r.parcels + ' parcel' + (r.parcels === 1 ? '' : 's');
      say(packed + '. Creating the label…');
      const a = o.sales_channel === 'allegro' ? await allegroLabel(id) : await autoLabel(id);
      say(packed + a.text, a.bad);
      await packList();
      const main = app.querySelector('main');
      await showWarehouseAnimation(main, 'pack', 'Packing station', o.ref);
      if (a.labelBought && main.isConnected) await showWarehouseAnimation(main, 'label', 'Packing station', o.ref);
    } catch (e) { finish.disabled = false; say(e.message, true); } } });
  shell(o.ref, () => again({}, parcels), to, el('div', { class: 'card' }, el('b', { text: 'Everything is in' }), el('small', { class: 'muted', text: 'Weigh and measure each parcel.' })), chooser, ...fields, el('button', { class: 'btn ghost', text: 'Add another parcel', onclick: () => again(counts, parcels.concat([{ kg: '', l: '', w: '', h: '' }])) }), finish);
}

// ---------- start ----------
(async () => {
  const { data } = await sb.auth.getSession();
  if (!data.session) { location.replace('/login?next=%2Fscan'); return; }
  const { data: st } = await sb.from('staff_users').select('role, active').eq('user_id', data.session.user.id).maybeSingle();
  if (!st || !st.active || !['warehouse', 'admin'].includes(st.role)) return shell('Warehouse', null, el('p', { class: 'err', text: 'This account is not set up for warehouse work. Ask an admin.' }));
  try { orgs = await rpc('wms_orgs'); } catch (e) { return shell('Warehouse', null, el('p', { class: 'err', text: st.role === 'admin' ? 'Admins need the two-step check. Sign in at /admin first, then come back here.' : e.message })); }
  home();
})().catch((e) => shell('Warehouse', null, el('p', { class: 'err', text: String(e.message || e) })));
