import { el, clear, kv, pill, toast, field, loading, failure } from './ui.js';
import { guarded, rpc } from './wms.js';

const balanceText = (b) => { const n = b && typeof b.balance === 'number' ? b.balance : null; return n === null ? 'Not shown by Furgonetka' : n.toLocaleString('pl-PL', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' ' + (b.currency || 'PLN'); };

// Shipping connection (Furgonetka). Admin only. "Test connection" logs in, reads the balance and the carrier services. It buys nothing.
export async function render(ctx, root) {
  const out = el('div'), err = el('p', { class: 'err' });
  const test = el('button', { class: 'btn', text: 'Test connection', onclick: () => guarded(test, err, async () => {
    clear(out).append(el('p', { class: 'muted', text: 'Connecting…' }));
    const r = await ctx.api('shipping.test');
    clear(out);
    if (!r.ok) {
      out.append(el('div', { class: 'rule' }, el('b', { text: r.step === 'settings' ? 'Not set up yet' : 'The connection failed' }), el('p', { text: r.error }),
        r.env && el('p', { class: 'muted', text: 'Environment: ' + r.env + (r.status ? ' · HTTP ' + r.status : '') })));
      return;
    }
    const svc = Array.isArray(r.services) ? r.services : [];
    const label = (s) => [s.name || s.service_name || s.label, s.carrier || s.courier || s.service || s.carrier_name].filter(Boolean).join(' · ') || JSON.stringify(s).slice(0, 80);
    const id = (s) => s.id ?? s.service_id ?? s.code ?? '';
    out.append(
      el('div', { class: 'ex' }, el('b', { text: 'Connected' }), el('p', {}, 'Logged in to Furgonetka ', pill(r.env, r.env === 'production' ? 'bad' : 'ok'), r.env === 'production' ? ' This is the LIVE account: real labels cost real money.' : ' This is the test environment: nothing is charged.')),
      el('section', { class: 'card' }, el('h2', { text: 'Balance' }),
        el('p', { style: 'font-size:28px;margin:0;font-weight:600' }, balanceText(r.balance)),
        el('p', { class: 'muted', text: r.env === 'production' ? 'Labels are charged from this balance, one per parcel.' : 'Test money in the sandbox. Nothing here is real.' }),
        el('details', {}, el('summary', { text: 'Show the raw answer' }), el('pre', { style: 'white-space:pre-wrap;max-height:320px;overflow:auto', text: JSON.stringify(r.balance, null, 2) }))),
      el('section', { class: 'card' }, el('h2', { text: svc.length ? `Carrier services (${svc.length})` : 'Carrier services' }),
        svc.length ? el('ul', {}, svc.map((s) => el('li', {}, id(s) !== '' ? el('code', { text: String(id(s)) }) : null, ' ', label(s)))) : el('p', { class: 'muted', text: 'The account returned no services in a list form. Raw answer below.' }),
        el('details', {}, el('summary', { text: 'Show the raw answer' }), el('pre', { style: 'white-space:pre-wrap;max-height:320px;overflow:auto', text: JSON.stringify(r.services, null, 2) }))));
    toast('Connection works');
  }) });
  // The one price list, shared with the storage calculator: pick and pack, returns, relabelling, pallets, materials, consultation.
  const prices = el('section', { class: 'card' });
  const drawPrices = async () => {
    clear(prices).append(el('h2', { text: 'Service price list' }), loading());
    let cat = []; try { cat = (await rpc(ctx, 'service_catalogue')) || []; } catch (e) { return clear(prices).append(el('h2', { text: 'Service price list' }), el('p', { class: 'err', text: e.message })); }
    const pad = (n) => String(n).padStart(2, '0');
    const local = (iso) => { if (!iso) return ''; const d = new Date(iso); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`; };
    const inputs = {}, err = el('p', { class: 'err' });
    const rowsEl = cat.map((c) => {
      const onSale = c.regular_net !== null && c.regular_net !== undefined;
      const price = el('input', { type: 'number', min: '0', step: '0.01', value: String(onSale ? c.regular_net : c.net), style: 'width:90px', disabled: !isAdmin, 'aria-label': 'Normal price' });
      const sale = el('input', { type: 'number', min: '0', step: '0.01', placeholder: 'No sale', value: onSale ? String(c.net) : '', style: 'width:90px', disabled: !isAdmin, 'aria-label': 'Sale price' });
      const until = el('input', { type: 'datetime-local', value: onSale ? local(c.sale_until) : '', disabled: !isAdmin, 'aria-label': 'Sale ends' });
      inputs[c.key] = { price, sale, until };
      return el('tr', {}, el('td', { 'data-label': 'Service' }, c.label, onSale && el('span', { class: 'pill', style: 'margin-left:6px', text: 'SALE' })), el('td', { 'data-label': 'Normal price (zł net)' }, price), el('td', { 'data-label': 'Sale price' }, sale), el('td', { 'data-label': 'Sale ends' }, until), el('td', { 'data-label': 'Per' }, c.unit));
    });
    const save = el('button', { class: 'btn', text: 'Save the price list', onclick: () => guarded(save, err, async () => {
      const rows = cat.map((c) => { const i = inputs[c.key]; return { key: c.key, price: Number(i.price.value), sale: i.sale.value === '' ? null : Number(i.sale.value), sale_until: i.sale.value !== '' && i.until.value ? new Date(i.until.value).toISOString() : null }; });
      for (const r of rows) if (r.sale !== null && r.sale >= r.price) throw new Error('A sale price must be lower than the normal price (' + cat.find((c) => c.key === r.key).label + ').');
      await rpc(ctx, 'set_price_list', { p_rows: rows }); toast('Price list saved'); drawPrices(); }) });
    clear(prices).append(el('h2', { text: 'Service price list' }),
      el('p', { class: 'muted', text: 'These are the prices the storage calculator shows to customers, and the prices staff choose from when packing, handling returns or adding services. To run a sale, enter a sale price (and when it ends): while it runs, the sale price is what customers are charged and the calculator shows the normal price crossed out. When the sale ends, the normal price comes back by itself. Clear the sale price to end a sale now. A new price applies to work done after you save; charges already recorded keep the price they had.' }),
      el('div', { class: 'tbl-wrap' }, el('table', { class: 'tbl' }, el('thead', {}, el('tr', {}, ['Service', 'Normal price (zł net)', 'Sale price', 'Sale ends (optional)', 'Per'].map((h) => el('th', { text: h })))), el('tbody', {}, rowsEl))),
      err, isAdmin && el('div', { class: 'row' }, save), el('p', { class: 'muted small', text: 'Prices exclude VAT. Receiving is included in storage and has no separate price. Parcels above the largest class are quoted. Pick and pack prices are the same as in the handling fee tariff below: a change in either place changes both.' }));
  };
  drawPrices();
  // The handling fee tariff: what packing one order costs, by the size of the parcel (like Allegro). Everyone on staff reads it, only admins change it.
  const tariff = el('section', { class: 'card' }), isAdmin = ctx.me.role === 'admin';
  const drawTariff = async () => {
    clear(tariff).append(el('h2', { text: 'Parcel classes' }), loading());
    const [t, r] = await Promise.all([ctx.sb.from('handling_tiers').select('*').order('sort'), ctx.sb.from('billing_rates').select('*')]);
    if (t.error) return clear(tariff).append(el('h2', { text: 'Parcel classes' }), el('p', { class: 'err', text: t.error.message }));
    const rates = Object.fromEntries((r.data || []).map((x) => [x.key, Number(x.value)]));
    const rows = (t.data || []).map((x) => ({ ...x }));
    const inp = (v, w = '84px', step = 'any') => el('input', { type: 'number', min: '0', step, value: String(v), style: 'width:' + w });
    const body = el('tbody');
    const draw = () => { clear(body); rows.forEach((x, i) => { const cls = el('input', { value: x.size_class, style: 'width:80px', maxlength: '12', disabled: !isAdmin }), w = inp(x.max_weight_g), sd = inp(x.max_side_cm), h = inp(x.handling_net), ret = inp(x.return_net);
      [[cls, 'size_class'], [w, 'max_weight_g'], [sd, 'max_side_cm'], [h, 'handling_net'], [ret, 'return_net']].forEach(([n, k]) => { n.disabled = !isAdmin || k === 'handling_net' || k === 'return_net'; n.addEventListener('input', () => { x[k] = n.value; }); });
      body.append(el('tr', {}, el('td', { 'data-label': 'Class' }, cls), el('td', { 'data-label': 'Up to (g)' }, w), el('td', { 'data-label': 'Longest side up to (cm)' }, sd), el('td', { 'data-label': 'Packing one order (zł net)' }, h), el('td', { 'data-label': 'Handling one return (zł net)' }, ret),
        isAdmin && el('td', {}, el('button', { class: 'btn ghost tiny', text: 'Remove', onclick: () => { rows.splice(i, 1); draw(); } })))); }); };
    const extra = inp(rates.handling_extra_parcel ?? 0, '84px', '0.01'), rextra = inp(rates.return_extra_parcel ?? 0, '84px', '0.01'), err = el('p', { class: 'err' });
    extra.disabled = rextra.disabled = !isAdmin; draw();
    const save = el('button', { class: 'btn', text: 'Save the tariff', onclick: () => guarded(save, err, async () => {
      await rpc(ctx, 'set_handling_tiers', { p_tiers: rows.map((x) => ({ size_class: String(x.size_class).trim(), max_weight_g: Number(x.max_weight_g), max_side_cm: Number(x.max_side_cm), handling_net: Number(x.handling_net), return_net: Number(x.return_net) })), p_rates: { handling_extra_parcel: Number(extra.value), return_extra_parcel: Number(rextra.value) } });
      toast('Tariff saved'); drawTariff(); }) });
    clear(tariff).append(el('h2', { text: 'Parcel classes' }),
      el('p', { class: 'muted', text: 'The class suggested when packing, from the packed parcel (its heaviest or longest parcel decides). The PRICES come from the price list below, and staff can pick another class on the packing screen. Customers on Fulfilment as you go pay one fee per order. Anything above the last class is quoted. Classes must grow in weight and length. Returns use the second price. A parcel above the biggest class has no tariff: the order is recorded with 0 and you add the charge by hand.' }),
      el('div', { class: 'tbl-wrap' }, el('table', { class: 'tbl' }, el('thead', {}, el('tr', {}, ['Class', 'Up to (g)', 'Longest side up to (cm)', 'Packing one order (zł net)', 'Handling one return (zł net)', ''].map((h) => el('th', { text: h })))), body)),
      isAdmin && el('div', { class: 'row' }, el('button', { class: 'btn ghost tiny', text: '+ Add a class', onclick: () => { const l = rows[rows.length - 1] || { max_weight_g: 0, max_side_cm: 0 }; rows.push({ size_class: '', max_weight_g: Number(l.max_weight_g) + 1000, max_side_cm: Number(l.max_side_cm), handling_net: 0, return_net: 0 }); draw(); } })),
      el('div', { class: 'row' }, field('Each further parcel in an order (zł net)', extra), field('Each further parcel in a return (zł net)', rextra)), err, isAdmin && el('div', { class: 'row' }, save),
      el('p', { class: 'muted small', text: 'Prices exclude VAT. A new tariff applies to orders that ship after you save it. A discount or surcharge for one customer is set under Customers.' }));
  };
  drawTariff();
  // Storage promotion: new customers get their first 1, 2 or 3 months free, optionally only up to a volume. The offer is
  // written on each new customer's reservation when an admin sets it, and the monthly storage bill really charges nothing for
  // those months. Customers who already store with us are not eligible. The calculator shows it with a countdown to the end.
  const promoBox = (data) => {
    const pad = (n) => String(n).padStart(2, '0');
    const local = (iso) => { if (!iso) return ''; const d = new Date(iso); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`; };
    const live = !!data.promo_free && (!data.promo_until || Date.parse(data.promo_until) > Date.now());
    const on = el('input', { type: 'checkbox', checked: live, disabled: !isStorageAdmin, 'aria-label': 'Storage promotion' });
    const months = el('select', { disabled: !isStorageAdmin, 'aria-label': 'Free months' }, [1, 2, 3].map((n) => el('option', { value: String(n), text: n === 1 ? 'First month free' : 'First ' + n + ' months free', ...(Number(data.promo_free_months || 1) === n ? { selected: true } : {}) })));
    const maxM3 = el('input', { type: 'number', min: '0', step: '0.5', placeholder: 'No limit', value: live && data.promo_max_m3 ? String(data.promo_max_m3) : '', style: 'width:110px', disabled: !isStorageAdmin, 'aria-label': 'Free up to m³' });
    const until = el('input', { type: 'datetime-local', value: live ? local(data.promo_until) : '', disabled: !isStorageAdmin, 'aria-label': 'Offer ends' });
    const perr = el('p', { class: 'err' });
    const describe = (o) => !o.on ? 'Off' : 'ON: ' + (o.months === 1 ? 'first month' : 'first ' + o.months + ' months') + ' free' + (o.max ? ', up to ' + o.max + ' m³' : '') + (o.end ? ', for storage starting before ' + new Date(o.end).toLocaleString('pl-PL') : ', no end date: every new customer gets it until you switch it off');
    const status = el('p', { class: 'muted', text: describe({ on: live, months: Number(data.promo_free_months || 1), max: live ? data.promo_max_m3 : null, end: live ? data.promo_until : null }) });
    const psave = el('button', { class: 'btn', text: 'Save the promotion', onclick: () => guarded(psave, perr, async () => {
      const end = on.checked && until.value ? new Date(until.value).toISOString() : null, m = Number(months.value), max = maxM3.value === '' ? null : Number(maxM3.value);
      await rpc(ctx, 'set_storage_promo', { p_on: on.checked, p_until: end, p_months: m, p_max_m3: max });
      status.textContent = describe({ on: on.checked, months: m, max, end });
      toast(on.checked ? 'Promotion is on' : 'Promotion is off');
    }) });
    return el('div', { class: 'ex', style: 'margin-top:16px' }, el('b', { text: 'Storage promotion (new customers)' }),
      el('p', { class: 'muted', text: 'New customers whose storage starts while the offer runs get their first months free. It is written on their storage reservation when you set it, and the monthly storage bill charges nothing for those months (above the free volume, they pay only for the part above it). Customers who already store with us do not get it. The public calculator shows the offer with a countdown to the end. Changing or switching it off never touches customers who already have it.' }),
      el('div', { class: 'row' }, el('label', {}, on, ' Promotion on'), field('Free period', months), field('Free up to (m³, optional)', maxM3), field('Offer ends (recommended)', until)), status, perr, isStorageAdmin && psave);
  };
  // Storage tuning and the contribution-margin guard.
  const profit = el('section', { class: 'card' });
  const isStorageAdmin = ctx.me.role === 'admin';
  (async () => {
    clear(profit).append(el('h2', { text: 'Storage profit guard' }), el('p', { class: 'muted', text: 'Loading settings…' }));
    const { data, error } = await ctx.sb.from('storage_settings').select('*').eq('id', true).single();
    if (error) return clear(profit).append(el('h2', { text: 'Storage profit guard' }), failure(error));
    const keys = [
      ['rent','Rent / month'],['other_fixed','Other fixed costs / month'],['sellable_share','Sellable share'],
      ['target_occupancy','Target occupancy'],['margin','Target gross margin'],['floor_multiplier','Hard-floor multiplier'],
      ['minimum_monthly','Monthly minimum'],['minimum_volume','Minimum volume'],['occupied_m3','Billed m³ of current customers'],
      ['tier1_from_m3','First volume discount from (m³)'],['tier1_discount','First volume discount (0.08 = 8%)'],
      ['tier2_from_m3','Second volume discount from (m³)'],['tier2_discount','Second volume discount (0.15 = 15%)'],
      ['range_percent','Calculator range ± (0.08 = 8%)']
    ];
    const inputs = Object.fromEntries(keys.map(([k]) => [k, el('input', { type:'number', step:'any', value:String(data[k]), disabled:!isStorageAdmin })]));
    const err = el('p', { class: 'err' });
    const sellable = 250 * Number(data.sellable_share);
    const billable = sellable * Number(data.target_occupancy);
    const cost = (Number(data.rent) + Number(data.other_fixed)) / billable;
    const list = cost / (1 - Number(data.margin));
    const save = el('button', { class:'btn', text:'Save storage settings', onclick:()=>guarded(save, err, async()=>{
      const patch = Object.fromEntries(keys.map(([k]) => [k, Number(inputs[k].value)]));
      await rpc(ctx, 'set_storage_settings', { p_patch: patch }); toast('Storage settings saved');
    }) });
    clear(profit).append(
      el('h2', { text:'Storage profit guard' }),
      el('p', { class:'muted', text:'The public storage calculator prices storage from these values, on the server, the moment you save. Its add-ons (pick and pack, returns, ship in original box, relabelling) use the service price list above. A volume discount never takes the price below the hard floor.' }),
      el('div', { class:'row' }, ...keys.map(([k,l])=>field(l, inputs[k]))),
      el('div', { class:'ex' }, el('b', { text:'Derived check' }), el('p', { text:`Sellable capacity ${sellable.toFixed(1)} m³ · target billable ${billable.toFixed(1)} m³ · cost ${cost.toFixed(0)} PLN/m³ · list ${list.toFixed(0)} PLN/m³ · hard floor ${(cost*Number(data.floor_multiplier)).toFixed(0)} PLN/m³` })),
      err, isStorageAdmin && save,
      promoBox(data)
    );
  })();
  clear(root).append(el('h1', { text: 'Shipping' }),
    el('p', { class: 'muted', text: 'The connection to Furgonetka, which buys shipping labels from InPost, DPD, DHL, GLS and more. This test only logs in and reads your balance and the available carrier services. It never buys a label.' }),
    el('div', { class: 'row' }, test), err, out, prices, tariff, profit);
}
