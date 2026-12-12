import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useT } from '../i18n';
import { customerName, useAccount } from '../state/account';
import { WarehouseProvider, useWarehouse } from '../state/warehouse';
import { scrollTop } from '../ui';
import { rest } from '../lib/api';
import { Overview } from './dash/Overview';
import { Inventory } from './dash/Inventory';
import { Products } from './dash/Products';
import { Inbound } from './dash/Inbound';
import { Orders } from './dash/Orders';
import { Returns } from './dash/Returns';
import { Approvals } from './dash/Approvals';
import { Listings } from './dash/Listings';
import { Contact, type Topic } from './dash/Contact';

// i18n
export const TABS = [
  ['', 'Overview'], ['inbound', 'Inbound'], ['products', 'Products'], ['listings', 'Listings'], ['inventory', 'Inventory'],
  ['orders', 'Orders'], ['returns', 'Returns'], ['approvals', 'Approvals'], ['storefront', 'Storefront'], ['team', 'Team'],
] as const;
export type Tab = (typeof TABS)[number][0];
const WAREHOUSE_TABS = ['inbound', 'products', 'inventory', 'listings'];
// Tabs whose red dot counts what is new since the tab was last opened in this browser (first visit: the last 7 days).
const NEW_SINCE: string[] = ['inbound', 'orders', 'returns'];
const SEEN = 'dash-seen:';
export function seenAt(tab: string): string {
  let v = localStorage.getItem(SEEN + tab);
  if (!v) { v = new Date(Date.now() - 7 * 864e5).toISOString(); localStorage.setItem(SEEN + tab, v); }
  return v;
}
const markSeen = (tab: string) => localStorage.setItem(SEEN + tab, new Date().toISOString());

export function Dashboard() {
  return <WarehouseProvider><DashboardInner /></WarehouseProvider>;
}

function DashboardInner() {
  const t = useT();
  const a = useAccount();
  const wh = useWarehouse();
  const nav = useNavigate();
  const { tab: tabParam } = useParams();
  const tabs = TABS;
  const wanted = tabParam === 'imports' || tabParam === 'tracking' ? 'inbound' : tabParam;   // old links: imports and tracking are the Inbound tab now
  const tab = (tabs.some(([k]) => k === (wanted ?? '')) ? wanted ?? '' : '') as Tab;
  const [menu, setMenu] = useState(false);
  const [contact, setContact] = useState<Topic | null>(null);
  const customer = customerName('', a);

  // Red dots on the menu. WAITING: something the customer has to do (a proposal to decide, a listing sent back, a delivery notice
  // not sent yet, an order on hold). NEW: what 2ACE did since this browser last opened the tab (a delivery received, an order
  // shipped, a return checked); opening the tab clears it. Refreshed on every tab change, every 30 seconds and when the window
  // comes back to the front.
  const [dots, setDots] = useState<Partial<Record<Tab, number>>>({});
  useEffect(() => {
    if (!a.session) return;
    if (NEW_SINCE.includes(tab)) markSeen(tab);
    const n = (path: string) => rest<{ id: string }[]>(path + '&limit=100').then((r) => (Array.isArray(r) ? r.length : 0)).catch(() => 0);
    const load = async () => {
      const [approvals, listings, inbound, orders, returns] = await Promise.all([
        n('customer_approvals?select=id&status=eq.pending'),
        n('v_listings?select=id&or=(status.in.(rejected,removed),shop_edited_at.not.is.null)'),
        n('inbound_bookings?select=id&or=(status.eq.draft,received_at.gt."' + seenAt('inbound') + '")'),
        n('orders?select=id&or=(status.eq.held,shipped_at.gt."' + seenAt('orders') + '")'),
        n('returns?select=id&or=(received_at.gt."' + seenAt('returns') + '",graded_at.gt."' + seenAt('returns') + '")'),
      ]);
      setDots({ approvals, listings, inbound, orders, returns });
    };
    void load();
    const timer = window.setInterval(load, 30000);
    const vis = () => { if (!document.hidden) void load(); };
    document.addEventListener('visibilitychange', vis);
    window.addEventListener('approvals-changed', load); window.addEventListener('listings-changed', load); window.addEventListener('warehouse-changed', load);
    return () => { window.clearInterval(timer); document.removeEventListener('visibilitychange', vis); window.removeEventListener('approvals-changed', load); window.removeEventListener('listings-changed', load); window.removeEventListener('warehouse-changed', load); };
  }, [tab, a.session]);

  // Opening Inbound, Products or Inventory always shows fresh numbers.
  const first = useRef(true);
  useEffect(() => {
    if (first.current) { first.current = false; return; }
    if (WAREHOUSE_TABS.includes(tab)) void wh.reload();
  }, [tab]); // only a change of tab reloads

  const go = (k: string) => { setMenu(false); nav('/dashboard' + (k ? '/' + k : '')); scrollTop(); };

  const EMPTY: Partial<Record<Tab, { title: string; text: string; cta: string; go: () => void }>> = {
    storefront: { title: t('A .pl storefront'), text: t('We can design, host and connect a Polish web store to your stock. Tell us what you need and we quote it for your case.'), cta: t('Contact us'), go: () => setContact('other') },
    team: { title: t('Your team'), text: t('You are the account owner ({email}). Inviting colleagues with their own roles for operations, finance and marketing is opening soon.', { email: a.email || t('your email') }), cta: t('Ask for team access'), go: () => setContact('team') },
  };
  const em = EMPTY[tab];

  return (
    <div className="dash">
      <nav className={'dashnav' + (menu ? ' open' : '')} aria-label={t('Dashboard')}>
        <button className="dashclose" onClick={() => setMenu(false)} aria-label={t('Close menu')}>×</button>
        <span className="who-co">{customer}</span>
        {tabs.map(([k, label]) => (
          <Link key={k} to={'/dashboard' + (k ? '/' + k : '')} className={tab === k ? 'on' : ''} aria-current={tab === k ? 'page' : undefined} onClick={() => { setMenu(false); scrollTop(); }}>
            <span>{t(label)}</span>{dots[k] ? <span className="dot" aria-label={t('{n} waiting', { n: dots[k] ?? 0 })}>{(dots[k] ?? 0) > 99 ? '99+' : dots[k]}</span> : null}
          </Link>
        ))}
        <button className="navbtn outline first" onClick={() => { setMenu(false); setContact('other'); }}>{t('Contact us')}</button>
        <a className="outline" href="/help" target="_blank" rel="noopener">{t('Help and user guide')}</a>
      </nav>
      <div className={'dashscrim' + (menu ? ' open' : '')} onClick={() => setMenu(false)} />
      <main className="dashmain">
        <button className="dashtoggle" onClick={() => setMenu(!menu)} aria-label={t('Open menu')}><span aria-hidden="true">☰</span> {t('Menu')}</button>
        {tab === '' ? <Overview customer={customer} go={go} /> : null}
        {tab === 'inventory' ? <Inventory go={go} /> : null}
        {tab === 'products' ? <Products /> : null}
        {tab === 'inbound' ? <Inbound /> : null}
        {tab === 'orders' ? <Orders /> : null}
        {tab === 'returns' ? <Returns /> : null}
        {tab === 'approvals' ? <Approvals /> : null}
        {tab === 'listings' ? <Listings /> : null}
        {em ? (
          <div className="stack narrow">
            <h1 className="h1">{t(tabs.find(([k]) => k === tab)![1])}</h1>
            <div className="card stack-sm">
              <span className="h3">{em.title}</span>
              <p className="sub">{em.text}</p>
              <button className="btn" style={{ alignSelf: 'flex-start' }} onClick={em.go}>{em.cta}</button>
            </div>
          </div>
        ) : null}
      </main>
      {contact ? <Contact topic={contact} onClose={() => setContact(null)} /> : null}
    </div>
  );
}

