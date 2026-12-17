import { el, clear, toast, field, failure } from './ui.js';

// Admin shell: sign-in check, second factor, role-based navigation, hash router. Real authorization is in the database and
// admin-api; hiding menu entries here is only convenience.
const SUPABASE_URL = window.ACE_CONFIG.supabaseUrl;
const ANON = window.ACE_CONFIG.supabaseAnonKey;
const sb = window.supabase.createClient(SUPABASE_URL, ANON);
const V = new URL(import.meta.url).search;            // ?v=N keeps modules in step with this file
const app = document.getElementById('app');

async function api(action, payload) {
  const { data } = await sb.auth.getSession();
  if (!data.session) { location.replace('/login?next=%2Fadmin'); throw new Error('Signed out'); }
  const r = await fetch(SUPABASE_URL + '/functions/v1/admin-api', {
    method: 'POST', headers: { 'Content-Type': 'application/json', apikey: ANON, Authorization: 'Bearer ' + data.session.access_token },
    body: JSON.stringify({ action, ...(payload || {}) }),
  });
  const out = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(out.error || 'Request failed'), { code: out.error, status: r.status });
  return out;
}

const WH_READ = [['approvals', 'Approvals'], ['listings', 'Listings'], ['orders', 'Orders'], ['returns', 'Returns'], ['inbound', 'Inbound'], ['stock', 'Stock'], ['products', 'Products'], ['discrepancies', 'Discrepancies']];
const NAV = {
  admin: [['', 'Overview'], ['customers', 'Customers'], ['requests', 'Requests'], ['appointments', 'Appointments'], ['sell', 'Sell for you'], ...WH_READ, ['locations', 'Locations'], ['finance', 'Finance'], ['billing', 'Billing'], ['shipping', 'Shipping'], ['bridge', 'Shop link'], ['staff', 'Staff'], ['audit', 'Audit log'], ['help', 'Help'], ['/scan', 'Scan app ↗']],
  support: [['', 'Overview'], ['customers', 'Customers'], ['requests', 'Requests'], ['appointments', 'Appointments'], ['sell', 'Sell for you'], ...WH_READ, ['finance', 'Finance'], ['audit', 'Audit log'], ['help', 'Help']],
  warehouse: [['', 'Overview'], ...WH_READ, ['locations', 'Locations'], ['help', 'Help'], ['/scan', 'Scan app ↗']],
};
// Menu headings (only a visual grouping; the links themselves are unchanged).
const GROUP = { customers: 'Customers', requests: 'Customers', appointments: 'Customers', sell: 'Customers', approvals: 'Warehouse', listings: 'Warehouse', orders: 'Warehouse', returns: 'Warehouse', inbound: 'Warehouse', stock: 'Warehouse', products: 'Warehouse', discrepancies: 'Warehouse', locations: 'Warehouse',
  finance: 'Money', billing: 'Money', shipping: 'Settings', bridge: 'Settings', staff: 'Settings', audit: 'Settings', help: 'More', '/scan': 'More' };
const menuItems = (role) => { const out = []; let last = ''; for (const [r, label] of NAV[role]) { const g = GROUP[r] || ''; if (g && g !== last) out.push(el('div', { class: 'grp', role: 'presentation', text: g })); if (g) last = g; out.push(el('a', { href: r.startsWith('/') ? r : '#' + r, 'data-route': r, text: label })); } return out; };
const screen = (children) => clear(app).append(el('div', { class: 'center' }, el('div', { class: 'auth-card' }, el('span', { class: 'logomark dark', role: 'img', 'aria-label': '2ACE' }), children)));

// ---------- sign-in extras ----------
async function setPassword(reason) {
  return new Promise((resolve) => {
    const pw = el('input', { type: 'password', autocomplete: 'new-password', minlength: '8' });
    const err = el('p', { class: 'err' });
    screen([el('h1', { text: reason === 'invite' ? 'Welcome to the 2ACE admin' : 'Choose a new password' }), el('p', { class: 'muted', text: 'Set a password (at least 8 characters).' }), field('Password', pw), err,
      el('button', { class: 'btn', text: 'Save password', onclick: async () => {
        if (pw.value.length < 8) { err.textContent = 'Use at least 8 characters.'; return; }
        const { error } = await sb.auth.updateUser({ password: pw.value });
        if (error) { err.textContent = error.message; return; }
        history.replaceState(null, '', '/admin'); resolve();
      } })]);
  });
}

async function secondFactor() {
  const { data: f } = await sb.auth.mfa.listFactors();
  const verified = (f?.totp || []).find((x) => x.status === 'verified');
  const code = el('input', { type: 'text', inputmode: 'numeric', autocomplete: 'one-time-code', maxlength: '6', placeholder: '123456' });
  const err = el('p', { class: 'err' });
  if (verified) {
    return new Promise((resolve) => {
      const go = async () => {
        const { error } = await sb.auth.mfa.challengeAndVerify({ factorId: verified.id, code: code.value.trim() });
        if (error) { err.textContent = 'That code did not work. Try the newest one.'; return; }
        await sb.auth.refreshSession(); resolve();
      };
      code.addEventListener('keydown', (e) => { if (e.key === 'Enter') go(); });
      screen([el('h1', { text: 'Two-step check' }), el('p', { class: 'muted', text: 'Enter the 6-digit code from your authenticator app.' }), field('Code', code), err, el('button', { class: 'btn', text: 'Continue', onclick: go }), signOutLink()]);
    });
  }
  // First time: remove half-finished attempts, then enroll a new authenticator.
  for (const u of (f?.all || []).filter((x) => x.status === 'unverified')) await sb.auth.mfa.unenroll({ factorId: u.id });
  const { data, error } = await sb.auth.mfa.enroll({ factorType: 'totp', friendlyName: '2ACE admin ' + new Date().toISOString().slice(0, 10) });
  if (error) { screen([el('h1', { text: 'Could not start setup' }), failure(error), signOutLink()]); return new Promise(() => {}); }
  return new Promise((resolve) => {
    const go = async () => {
      const { error: e2 } = await sb.auth.mfa.challengeAndVerify({ factorId: data.id, code: code.value.trim() });
      if (e2) { err.textContent = 'That code did not work. Check the time on your phone and try again.'; return; }
      await sb.auth.refreshSession(); resolve();
    };
    code.addEventListener('keydown', (e) => { if (e.key === 'Enter') go(); });
    screen([el('h1', { text: 'Set up your authenticator' }),
      el('p', { class: 'muted', text: 'Admin and support accounts need a second step. Scan this code with Google Authenticator, 1Password, Authy or a similar app.' }),
      el('img', { class: 'qr', src: data.totp.qr_code, alt: 'Authenticator QR code' }), el('p', { class: 'muted', text: 'Cannot scan? Enter this key by hand: ' + data.totp.secret }),
      field('Code from the app', code), err, el('button', { class: 'btn', text: 'Finish setup', onclick: go }), signOutLink()]);
  });
}
const signOutLink = () => el('button', { class: 'btn ghost tiny', text: 'Sign out', onclick: async () => { await sb.auth.signOut(); location.replace('/login?next=%2Fadmin'); } });

// ---------- shell + router ----------
async function start() {
  clear(app).append(el('p', { class: 'muted pad', text: 'Loading…' }));
  const h = new URLSearchParams(location.hash.replace(/^#/, ''));
  if (['invite', 'recovery'].includes(h.get('type'))) { await sb.auth.getSession(); await setPassword(h.get('type')); }
  const { data: s } = await sb.auth.getSession();
  if (!s.session) return location.replace('/login?next=%2Fadmin');

  let me;
  for (let tries = 0; tries < 3 && !me; tries++) {
    try { me = await api('me'); }
    catch (e) {
      if (e.code === 'mfa_required') { await secondFactor(); continue; }
      if (e.code === 'no_staff_access' || e.code === 'forbidden') return screen([el('h1', { text: 'No access' }), el('p', { class: 'muted', text: 'This account is not part of the 2ACE staff. If you should have access, ask an admin to invite you.' }), signOutLink(), el('a', { class: 'btn ghost tiny', href: '/', text: 'Back to the website' })]);
      if (e.code === 'unauthorized') return location.replace('/login?next=%2Fadmin');
      return screen([el('h1', { text: 'Something went wrong' }), el('p', { class: 'err', text: e.message }), el('button', { class: 'btn', onclick: () => location.reload(), text: 'Try again' })]);
    }
  }
  if (!me) return screen([el('h1', { text: 'Sign-in incomplete' }), el('button', { class: 'btn', onclick: () => location.reload(), text: 'Try again' })]);

  let staff = [];
  if (me.role !== 'warehouse') { try { staff = (await api('staff.directory')).staff; } catch { /* names only */ } }
  const ctx = { sb, api, me, staff, session: {}, go: (r) => { location.hash = r; } };
  const main = el('main', { class: 'main' });
  const nav = el('nav', { class: 'side', id: 'sidenav', 'aria-label': 'Admin menu' }, menuItems(me.role));
  // On a phone the menu is a drawer: the Menu button opens it, and it closes on a tap outside, on a link, on Escape and on every page change.
  const scrim = el('div', { class: 'scrim' });
  const menuBtn = el('button', { class: 'menubtn', type: 'button', 'aria-label': 'Open the menu', 'aria-expanded': 'false', 'aria-controls': 'sidenav', text: '☰ Menu' });
  const setMenu = (open) => { nav.classList.toggle('open', open); scrim.classList.toggle('open', open); document.body.classList.toggle('menu-open', open); menuBtn.setAttribute('aria-expanded', open ? 'true' : 'false'); menuBtn.setAttribute('aria-label', open ? 'Close the menu' : 'Open the menu'); };
  menuBtn.addEventListener('click', () => setMenu(!nav.classList.contains('open')));
  scrim.addEventListener('click', () => setMenu(false));
  nav.addEventListener('click', (e) => { if (e.target.closest && e.target.closest('a')) setMenu(false); });
  addEventListener('keydown', (e) => { if (e.key === 'Escape') setMenu(false); });
  addEventListener('resize', () => { if (window.innerWidth > 860) setMenu(false); });
  clear(app).append(el('div', { class: 'shell' },
    el('header', { class: 'top' }, menuBtn, el('a', { class: 'logo', href: '#', 'aria-label': '2ACE' }, el('span', { class: 'logomark', role: 'img', 'aria-label': '2ACE' })), el('span', { class: 'tag', text: 'admin' }), el('span', { class: 'sp' }),
      el('span', { class: 'who', text: me.email }), el('span', { class: 'pill', text: me.role }), signOutLink()),
    el('div', { class: 'body' }, nav, main), scrim));

  // Red dots on the menu. Two kinds:
  //  * WAITING: things that wait for a person (a delivery notice sent, an order on hold, a request not answered). They stay until the work is done.
  //  * NEW: things that arrived since this browser last opened that page (a new customer, product or appointment). Opening the page clears them.
  // Refreshed on every page change, every 30 seconds and whenever the tab comes back to the front.
  const DOTS = {
    approvals: ['change_requests', (q) => q.eq('status', 'pending')],
    sell: ['base_order_issues', (q) => q.is('resolved_at', null), 'waiting', 'base_order_id'],
    listings: ['product_listings', (q) => q.or('status.eq.submitted,shop_edited_at.not.is.null')],
    requests: ['requests', (q) => q.eq('status', 'new')],
    discrepancies: ['discrepancies', (q) => q.eq('status', 'open')],
    returns: ['returns', (q) => q.in('status', ['announced', 'received'])],
    orders: ['orders', (q) => q.or('status.in.(new,held),and(address_issue.not.is.null,status.in.(allocated,picking,packed))')],
    inbound: ['inbound_bookings', (q) => q.in('status', ['booked', 'receiving'])],
    customers: ['organizations', (q, since) => q.gt('created_at', since), 'new'],
    products: ['products', (q, since) => q.gt('created_at', since), 'new'],
    appointments: ['appointments', (q, since) => q.eq('status', 'confirmed').gt('created_at', since), 'new'],
  };
  const SEEN = 'admin-seen:';
  const store = globalThis.localStorage || { getItem: () => null, setItem: () => {} };
  const seenAt = (r) => { let v = null; try { v = store.getItem(SEEN + r); } catch { /* private mode */ } if (!v) { v = new Date(Date.now() - 7 * 864e5).toISOString(); try { store.setItem(SEEN + r, v); } catch { /* private mode */ } } return v; };   // first visit: the last 7 days
  const markSeen = (r) => { if (DOTS[r] && DOTS[r][2] === 'new') try { store.setItem(SEEN + r, new Date().toISOString()); } catch { /* private mode */ } };
  const dots = async () => {
    const here = location.hash.replace(/^#\/?/, '').split('/')[0] || '';
    markSeen(here);
    await Promise.all([...nav.querySelectorAll('a')].map(async (a) => {
      const d = DOTS[a.dataset.route]; if (!d) return;
      try {
        const { count, error } = await d[1](sb.from(d[0]).select(d[3] || 'id', { count: 'exact', head: true }), seenAt(a.dataset.route)); if (error) return;
        let b = a.querySelector('.dot'); if (!count) { if (b) b.remove(); return; }
        if (!b) { b = el('span', { class: 'dot' }); a.append(b); }
        b.textContent = count > 99 ? '99+' : String(count); b.setAttribute('aria-label', count + (d[2] === 'new' ? ' new' : ' waiting'));
      } catch { /* the dot is a convenience */ }
    }));
    const total = [...nav.querySelectorAll('.dot')].reduce((t, b) => t + (parseInt(b.textContent, 10) || 0), 0);
    document.title = (total ? '(' + (total > 99 ? '99+' : total) + ') ' : '') + document.title.replace(/^\(\d+\+?\)\s*/, '');
  };
  setInterval(dots, 30000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) void dots(); });
  const route = async () => {
    void dots();
    const parts = location.hash.replace(/^#\/?/, '').split('/').filter(Boolean);
    const name = parts[0] || '';
    nav.querySelectorAll('a').forEach((a) => a.classList.toggle('on', a.dataset.route === name));
    setMenu(false);
    if (name && !NAV[me.role].some(([r]) => r === name)) return clear(main).append(el('h1', { text: 'Not available' }), el('p', { class: 'muted', text: 'Your role cannot open this page.' }));
    try {
      const mod = await import(`./${name || 'home'}.js${V}`);
      await mod.render(ctx, main, parts.slice(1));
    } catch (e) { console.error(e); clear(main).append(el('h1', { text: 'Something went wrong' }), el('p', { class: 'err', text: e.message })); }
  };
  addEventListener('hashchange', route); route();
}
start().catch((e) => { console.error(e); screen([el('h1', { text: 'Something went wrong' }), el('p', { class: 'err', text: String(e.message || e) })]); });
