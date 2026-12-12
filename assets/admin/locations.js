import { el, clear, table, pill, field, modal, toast, confirmBox } from './ui.js';
import { rpc, canAct, loadOrgs, orgName, guarded } from './wms.js';

// Locations are just labelled places. A shelf holds any customer's goods: the 2ACE code on the box and on every unit says whose they are.
// The shared areas (receiving, quarantine, packing, returns) are created by the system the first time they are needed.
const KIND_NAME = { bin: 'Shelf', pallet: 'Pallet place', receiving: 'Receiving', quarantine: 'Quarantine', pack: 'Packing station', returns: 'Returns', shipping: 'Shipping' };
const AREA = { receiving: 'Goods wait here until they are put on a shelf', quarantine: 'Damaged goods or goods on hold. Not for sale', pack: 'Picked goods wait here until shipped', returns: 'Returned items wait here until checked', shipping: 'Parcels ready for the carrier' };

function printLabels(sel) {
  const w = window.open('', '_blank'); if (!w) return toast('Allow pop-ups to print labels', true);
  const data = JSON.stringify(sel.map((l) => ({ c: l.code, k: KIND_NAME[l.kind] || l.kind }))).replace(/</g, '\\u003c');
  w.document.write(`<!doctype html><meta charset="utf-8"><title>Location labels</title><style>body{margin:12px;font-family:Arial,sans-serif}.g{display:grid;grid-template-columns:repeat(3,1fr);gap:8px}.l{border:1px dashed #999;padding:8px;text-align:center;break-inside:avoid}.l b{display:block;font-size:20px;margin-top:2px}.l small{color:#555;text-transform:uppercase;letter-spacing:.08em}svg{max-width:100%;height:60px}@media print{.no{display:none}}</style><button class="no" onclick="print()">Print</button><div class="g" id="g"></div><script src="https://cdnjs.cloudflare.com/ajax/libs/jsbarcode/3.11.6/JsBarcode.all.min.js"><\/script><script>const d=${data},g=document.getElementById('g');for(const x of d){const e=document.createElement('div');e.className='l';e.innerHTML='<small></small><svg></svg><b></b>';e.querySelector('small').textContent=x.k;e.querySelector('b').textContent=x.c;g.appendChild(e);JsBarcode(e.querySelector('svg'),x.c,{format:'CODE128',displayValue:false,height:60,margin:0});}<\/script>`);
  w.document.close();
}


export async function render(ctx, root) {
  clear(root).append(el('h1', { text: 'Locations' }), el('p', { class: 'muted', text: 'Loading…' }));
  const orgs = await loadOrgs(ctx);
  const [locs, lv] = await Promise.all([ctx.sb.from('locations').select('*').order('code'), ctx.sb.from('stock_levels').select('location_id, org_id, on_hand')]);
  if (locs.error) return clear(root).append(el('h1', { text: 'Locations' }), el('p', { class: 'err', text: locs.error.message }));
  const units = {}, who = {};
  for (const r of lv.data || []) { if (!(r.on_hand > 0)) continue; units[r.location_id] = (units[r.location_id] || 0) + r.on_hand; (who[r.location_id] = who[r.location_id] || new Set()).add(r.org_id); }
  const act = canAct(ctx), reload = () => render(ctx, root);
  const shelves = locs.data.filter((l) => l.kind === 'bin' || l.kind === 'pallet'), areas = locs.data.filter((l) => l.kind !== 'bin' && l.kind !== 'pallet' && l.active);
  const holds = (l) => (who[l.id] ? [...who[l.id]].map((o) => orgName(orgs, o)).sort().join(', ') : null);

  const addMany = () => modal('Add shelves', (body, done) => {
    const pre = el('input', { placeholder: 'A-01-', 'aria-label': 'Starts with' }), from = el('input', { type: 'number', value: '1', min: '0', 'aria-label': 'From' }), to = el('input', { type: 'number', value: '20', min: '1', 'aria-label': 'To' });
    const kind = el('select', { 'aria-label': 'Type' }, el('option', { value: 'bin', text: 'Shelf' }), el('option', { value: 'pallet', text: 'Pallet place' }));
    const err = el('p', { class: 'err' }), preview = el('p', { class: 'muted' });
    const codes = () => { const a = +from.value, b = +to.value, out = []; if (!pre.value.trim() || !(b >= a) || b - a > 199) return out; for (let i = a; i <= b; i++) out.push(pre.value.trim().toUpperCase() + String(i).padStart(2, '0')); return out; };
    const upd = () => { const c = codes(); preview.textContent = c.length ? c.length + ' to create: ' + c[0] + (c.length > 1 ? ' to ' + c[c.length - 1] : '') : 'Type how the codes start, then the range (up to 200)'; };
    [pre, from, to].forEach((i) => i.addEventListener('input', upd)); upd();
    const go = el('button', { class: 'btn', text: 'Create', onclick: () => guarded(go, err, async () => {
      const made = await rpc(ctx, 'create_shelves', { p_prefix: pre.value, p_from: +from.value, p_to: +to.value, p_kind: kind.value });
      clear(body).append(el('p', { text: made.length + ' created: ' + made[0] + (made.length > 1 ? ' to ' + made[made.length - 1] : '') + '. Print the labels and stick them on the shelves.' }),
        el('div', { class: 'row end' }, el('button', { class: 'btn ghost', text: 'Not now', onclick: () => done(true) }), el('button', { class: 'btn', text: 'Print these labels', onclick: () => { printLabels(made.map((c) => ({ code: c, kind: kind.value }))); done(true); } })));
    }) });
    body.append(el('p', { class: 'muted', text: 'For example "A-01-" from 1 to 20 makes A-01-01 to A-01-20. The code is what is printed on the label.' }), field('Codes start with', pre), el('div', { class: 'row' }, field('From', from), field('To', to)), field('Type', kind), preview, err,
      el('div', { class: 'row end' }, el('button', { class: 'btn ghost', onclick: () => done(null), text: 'Cancel' }), go));
  }).then((ok) => { if (ok) reload(); });

  const addOne = () => modal('Add one shelf', (body, done) => {
    const code = el('input', { placeholder: 'A-01-07', maxlength: '30', 'aria-label': 'Shelf code' }), err = el('p', { class: 'err' });
    const go = el('button', { class: 'btn', text: 'Create', onclick: () => guarded(go, err, async () => { await rpc(ctx, 'create_location', { p_code: code.value, p_kind: 'bin', p_label: null }); done(true); }) });
    body.append(field('Shelf code (printed on its label)', code), err, el('div', { class: 'row end' }, el('button', { class: 'btn ghost', onclick: () => done(null), text: 'Cancel' }), go));
  }).then((ok) => { if (ok) { toast('Shelf created'); reload(); } });

  const toggle = async (l) => { try { await rpc(ctx, 'set_location_active', { p_location: l.id, p_active: !l.active }); toast(l.active ? 'Switched off' : 'Switched on'); reload(); } catch (e) { toast(e.message, true); } };
  const remove = async (l) => {
    if (!(await confirmBox('Delete ' + l.code + '?', 'Only a shelf that was never used can be deleted. Otherwise switch it off.', 'Delete'))) return;
    try { await rpc(ctx, 'delete_location', { p_id: l.id }); toast('Deleted'); reload(); } catch (e) { toast(e.message, true); }
  };
  const q = el('input', { type: 'search', placeholder: 'Search a shelf code', class: 'grow', 'aria-label': 'Search a shelf code' });
  const holder = el('div');
  const draw = () => {
    const t = q.value.trim().toUpperCase();
    const rows = shelves.filter((l) => !t || l.code.includes(t));
    clear(holder).append(shelves.length ? table([
      { label: 'Shelf', render: (l) => el('span', {}, el('strong', { class: 'mono', text: l.code }), ' ', !l.active && pill('off', 'muted'), l.kind === 'pallet' && el('small', { class: 'muted', text: ' pallet place' })) },
      { label: 'Holds', render: (l) => (holds(l) ? el('span', { text: holds(l) }) : el('span', { class: 'muted', text: 'empty' })) },
      { label: 'Units', render: (l) => String(units[l.id] || 0) },
      act && { label: '', render: (l) => el('div', { class: 'row' }, el('button', { class: 'btn ghost tiny', text: 'Print label', onclick: () => printLabels([l]) }),
        el('button', { class: 'btn ghost tiny', text: l.active ? 'Switch off' : 'Switch on', onclick: () => toggle(l) }), !units[l.id] && el('button', { class: 'btn ghost tiny', text: 'Delete', onclick: () => remove(l) })) },
    ].filter(Boolean), rows) : el('p', { class: 'muted', text: act ? 'No shelves yet. Click Add shelves.' : 'No shelves yet.' }));
  };
  q.addEventListener('input', draw); draw();

  clear(root).append(
    el('div', { class: 'row between' }, el('h1', { text: 'Locations' }), act && el('div', { class: 'row' },
      el('button', { class: 'btn ghost', text: 'Print all labels', onclick: () => { const all = locs.data.filter((l) => l.active); all.length ? printLabels(all) : toast('Nothing to print yet', true); } }),
      el('button', { class: 'btn ghost', text: 'Add one shelf', onclick: addOne }), el('button', { class: 'btn', text: 'Add shelves', onclick: addMany }))),
    el('p', { class: 'muted', text: 'A shelf is just a place. Any customer’s goods can be on it: the 2ACE code on the box and on every item says whose they are. When goods arrive, scan the box label, then the shelf label.' }),
    el('h2', { text: 'Shelves' }), el('div', { class: 'row' }, q), holder,
    el('h2', { text: 'Shared areas' }),
    areas.length ? table([
      { label: 'Area', render: (l) => el('span', {}, el('strong', { text: KIND_NAME[l.kind] || l.kind }), el('small', { class: 'muted', text: ' ' + (AREA[l.kind] || '') })) },
      { label: 'Code', render: (l) => el('span', { class: 'mono', text: l.code }) },
      { label: 'Units', render: (l) => String(units[l.id] || 0) },
      act && { label: '', render: (l) => el('button', { class: 'btn ghost tiny', text: 'Print label', onclick: () => printLabels([l]) }) },
    ].filter(Boolean), areas) : el('p', { class: 'muted', text: 'None yet. Receiving, Quarantine, Packing and Returns appear by themselves the first time they are needed.' }));
}
