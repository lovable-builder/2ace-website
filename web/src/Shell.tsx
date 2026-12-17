import { Link, Outlet, useLocation } from 'react-router-dom';
import { LANGS, useLang } from './i18n';
import { customerName, useAccount } from './state/account';
import { loginUrl } from './lib/session';
import type { Lang } from './lib/format';
import { leave } from './lib/nav';
import { endDemo, isDemo } from './lib/demo';

// Header (dashboard link, who is signed in, language) and footer around every screen.
export function Shell() {
  const { t, lang, setLang } = useLang();
  const a = useAccount();
  const loc = useLocation();
  const onDash = loc.pathname.startsWith('/dashboard');
  const signedIn = !!a.session;
  const name = customerName('', a);
  const initials = (name || a.email).split(/\s+/).map((w) => w[0]).join('').slice(0, 2).toUpperCase();

  const goDash = (e: React.MouseEvent) => {
    if (signedIn) return;
    e.preventDefault();
    leave.to(loginUrl('/app/dashboard'));
  };
  const demo = isDemo();
  const exitDemo = () => { endDemo(); leave.to('/'); };
  const onAuth = () => {
    if (demo) { exitDemo(); return; }
    if (signedIn) { a.signOut(); leave.to('/'); }
    else leave.to(loginUrl('/app' + loc.pathname + loc.search));
  };

  return (
    <div style={{ minHeight: '100vh', display: 'flex', flexDirection: 'column' }}>
      <header className="top">
        <div className="brand"><a href="/" aria-label="2ACE"><span className="logomark" role="img" aria-label="2ACE" /></a><span>PLATFORM</span></div>
        <nav className="vtabs" aria-label={t('Sections')}>
          <Link to="/dashboard" className={onDash ? 'on' : ''} onClick={goDash}>{t('Dashboard')}</Link>
        </nav>
        <div className="who">
          {signedIn ? <span className="welcome">{t('Welcome, {name}', { name: a.orgName || a.userName || a.email })}</span> : null}
          <label className="sr-only" htmlFor="lang">{t('Language')}</label>
          <select id="lang" value={lang} onChange={(e) => setLang(e.target.value as Lang)}>
            {LANGS.map((l) => <option key={l.k} value={l.k}>{l.label}</option>)}
          </select>
          <button className="auth" onClick={onAuth} title={a.email || t('Not signed in')}>{demo ? t('Exit demo') : signedIn ? t('Log out') : t('Log in')}</button>
          {signedIn && !demo ? (
            <a href="/account" title={t('Your account')} aria-label={t('Your account')}>
              <span className="avatar" style={a.logoUrl ? { backgroundColor: '#FFFFFF', backgroundImage: `url(${a.logoUrl})` } : undefined}>{a.logoUrl ? '' : initials}</span>
            </a>
          ) : null}
        </div>
      </header>
      {demo ? (
        <div className="demobar" role="note">
          <strong>{t('Demo')}</strong>
          <span>{t('Everything here is sample data. Look around freely: nothing you do is saved.')}</span>
          <span className="demobar-actions">
            <a className="btn small" href="/quote">{t('Request pricing')}</a>
            <a className="btn ghost small" href="/book">{t('Book a call')}</a>
            <button className="btn ghost small" onClick={exitDemo}>{t('Exit demo')}</button>
          </span>
        </div>
      ) : null}
      <div style={{ flex: 1 }}><Outlet /></div>
      <Footer />
    </div>
  );
}

export function Footer() {
  const { t } = useLang();
  return (
    <footer className="foot">
      <span>2ACE · Poland</span>
      <a href="/help" target="_blank" rel="noopener">{t('Help')}</a>
      <a href="/terms" target="_blank" rel="noopener">{t('Terms')}</a>
      <a href="/privacy" target="_blank" rel="noopener">{t('Privacy')}</a>
      <a href="mailto:hello@2ace.pl">hello@2ace.pl</a>
      <span className="legal">2ACE sp. z o.o. · ul. Ostrobramska 101A lok. 301, 04-041 Warszawa · NIP 1133212948 · REGON 545746743 · KRS 0001267111 · tel. +48 608 180 946</span>
    </footer>
  );
}
