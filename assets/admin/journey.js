import { el, clear } from './ui.js';

// Line icons (24x24, drawn here, no emoji): one per station.
const ICONS = {
  booked: '<rect x="4" y="5" width="16" height="15" rx="1.5"/><path d="M8 3v4M16 3v4M4 10h16"/>',
  arrived: '<path d="M2.5 6.5h11v10h-11zM13.5 10h4l3 3v3.5h-7"/><circle cx="7" cy="18" r="1.8"/><circle cx="17" cy="18" r="1.8"/>',
  shelf: '<rect x="3.5" y="3.5" width="17" height="17" rx="1.5"/><path d="M3.5 9.2h17M3.5 14.8h17"/>',
  ordered: '<path d="M5 8.5h14l-1 11.5H6z"/><path d="M9 8.5V7a3 3 0 0 1 6 0v1.5"/>',
  picking: '<path d="M4 6.5l1.6 1.6L8.4 5M4 12.5l1.6 1.6 2.8-3.1M4 18.5l1.6 1.6 2.8-3.1M11.5 7h9M11.5 13h9M11.5 19h9"/>',
  packed: '<path d="M3 7.5L12 3l9 4.5v9L12 21l-9-4.5zM3 7.5L12 12l9-4.5M12 12v9"/>',
  shipped: '<path d="M4 12h15M13 6l6 6-6 6"/>',
};
export const icon = (k) => { const s = el('span', { class: 'ico-svg', 'aria-hidden': 'true' }); s.innerHTML = `<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">${ICONS[k] || ''}</svg>`; return s; };

// The journey of goods and orders, as a picture. Numbers are live; every station links to the screen where you work on it.
export const STEPS = [
  { k: 'booked', title: 'Booked', hint: 'A customer announces a delivery', route: 'inbound' },
  { k: 'arrived', title: 'Arriving', hint: 'You scan the goods in', route: 'inbound' },
  { k: 'shelf', title: 'On the shelf', hint: "Stored on a shelf, ready to sell", route: 'stock', unit: 'units' },
  { k: 'ordered', title: 'Ordered', hint: 'An order reserves its stock', route: 'orders' },
  { k: 'picking', title: 'Picking', hint: 'Collected from the shelves', route: 'orders' },
  { k: 'packed', title: 'Packed', hint: 'Boxed, weighed, waiting for a label', route: 'orders' },
  { k: 'shipped', title: 'Shipped', hint: 'Label bought, on its way (last 7 days)', route: 'orders' },
];

const count = (ctx, table, build) => build(ctx.sb.from(table).select('id', { count: 'exact', head: true })).then((r) => r.count ?? 0);

export async function loadJourney(ctx) {
  const week = new Date(Date.now() - 7 * 864e5).toISOString();
  const [booked, arrived, ordered, held, picking, packed, shipped, stock] = await Promise.all([
    count(ctx, 'inbound_bookings', (q) => q.eq('status', 'booked')),
    count(ctx, 'inbound_bookings', (q) => q.eq('status', 'receiving')),
    count(ctx, 'orders', (q) => q.eq('status', 'allocated')),
    count(ctx, 'orders', (q) => q.eq('status', 'held')),
    count(ctx, 'orders', (q) => q.eq('status', 'picking')),
    count(ctx, 'orders', (q) => q.eq('status', 'packed')),
    count(ctx, 'orders', (q) => q.eq('status', 'shipped').gte('shipped_at', week)),
    ctx.sb.from('stock_levels').select('on_hand, locations(kind)').gt('on_hand', 0).limit(5000),
  ]);
  const shelf = (stock.data || []).filter((r) => r.locations && ['bin', 'pallet'].includes(r.locations.kind)).reduce((t, r) => t + r.on_hand, 0);
  return { booked, arrived, shelf, ordered, held, picking, packed, shipped };
}

// The strip for the Overview screen.
export function journeyStrip(ctx) {
  const track = el('ol', { class: 'track' }, el('li', { class: 'muted', text: 'Loading…' }));
  const box = el('section', { class: 'journey card' },
    el('h2', { text: 'Goods and orders, live' }),
    el('p', { class: 'muted', text: 'From a booked delivery to a shipped parcel. Click a step to open it.' }),
    el('div', { class: 'lane' }, track));
  loadJourney(ctx).then((c) => {
    clear(track).append(...STEPS.map((s, i) => {
      const n = c[s.k] ?? 0;
      return el('li', { class: 'station' + (n > 0 ? ' on' : '') },
        el('a', { href: '#' + s.route, 'aria-label': `${s.title}: ${n}${s.unit ? ' ' + s.unit : ''}. ${s.hint}` },
          el('span', { class: 'ico' }, icon(s.k), s.k === 'ordered' && c.held > 0 && el('em', { class: 'badge', title: 'Orders on hold, not enough stock', text: c.held + ' on hold' })),
          el('b', { class: 'n', text: String(n) }), el('span', { class: 't', text: s.title }), el('small', { text: s.hint })),
        i < STEPS.length - 1 && el('i', { class: 'hop', 'aria-hidden': 'true' }));
    }));
  }).catch((e) => { clear(track).append(el('li', { class: 'err', text: 'Could not load the journey: ' + e.message })); });
  return box;
}

// A small progress tracker for one order.
const ORDER_STEPS = [['Received'], ['Reserved'], ['Picking'], ['Packed'], ['Shipped']];
const AT = { new: 0, held: 1, allocated: 1, picking: 2, packed: 3, shipped: 4 };
export function orderStepper(status) {
  if (status === 'cancelled') return el('div', { class: 'note' }, el('b', { text: 'Cancelled' }), el('p', { text: 'This order was cancelled and its stock released.' }));
  const at = AT[status] ?? 0, held = status === 'held';
  return el('ol', { class: 'stepper', 'aria-label': 'Order progress' }, ORDER_STEPS.map(([label], i) => {
    const state = held && i === 1 ? 'stuck' : i < at || (status === 'shipped' && i === 4) ? 'done' : i === at ? 'now' : 'todo';
    return el('li', { class: state, 'aria-current': state === 'now' ? 'step' : null },
      el('span', { class: 'dot' }, state === 'done' ? '✓' : state === 'stuck' ? '!' : String(i + 1)),
      el('span', { class: 'lbl', text: held && i === 1 ? 'Waiting for stock' : label }));
  }));
}
