import { useEffect, type ReactNode } from 'react';
import { BrowserRouter, Navigate, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import { LangProvider, useT } from './i18n';
import { AccountProvider } from './state/account';
import { currentSession, loginUrl } from './lib/session';
import { ErrorBoundary, ToastProvider } from './ui';
import { Shell } from './Shell';
import { Dashboard } from './pages/Dashboard';
import { leave } from './lib/nav';
import { startDemo } from './lib/demo';

export function Providers({ children }: { children: ReactNode }) {
  return (
    <LangProvider>
      <ToastProvider>
        <AccountProvider>
          {children}
        </AccountProvider>
      </ToastProvider>
    </LangProvider>
  );
}

export function AppRoutes() {
  return (
    <Routes>
      <Route element={<Shell />}>
        <Route index element={<Entry />} />
        <Route path="plan/*" element={<Navigate to="/dashboard" replace />} />   {/* old bookmarks: the self-service plan builder no longer exists */}
        <Route path="checkout/*" element={<Navigate to="/dashboard" replace />} />
        <Route path="dashboard/:tab?" element={<SignedIn><Dashboard /></SignedIn>} />
        <Route path="demo" element={<StartDemo />} />
        <Route path="*" element={<NotFound />} />
      </Route>
    </Routes>
  );
}

export default function App() {
  return (
    <ErrorBoundary>
      <Providers>
        <BrowserRouter basename="/app"><AppRoutes /></BrowserRouter>
      </Providers>
    </ErrorBoundary>
  );
}

// Sends someone without a session to /login, and back here afterwards.
function SignedIn({ children }: { children: ReactNode }) {
  const loc = useLocation();
  const ok = !!currentSession();
  useEffect(() => { if (!ok) leave.to(loginUrl('/app' + loc.pathname)); }, [ok, loc.pathname]);
  return ok ? <>{children}</> : null;
}

// /app/ itself, and the links the old /platform page used (Stripe and the emails send people to them):
// ?checkout=..., ?domain=..., ?tab=domain, ?view=dash: all of them end on the dashboard (the self-service plans no longer exist).
function Entry() {
  const nav = useNavigate();
  const { search } = useLocation();
  useEffect(() => {
    const q = new URLSearchParams(search);
    const signed = !!currentSession();
    const need = (to: string) => { if (signed) nav(to, { replace: true }); else leave.to(loginUrl('/app' + to.replace(/\?.*$/, ''))); };
    if (q.get('checkout') || q.get('domain') || q.get('tab') || q.get('view') === 'dash') need('/dashboard');
    else nav('/dashboard', { replace: true });
  }, [nav, search]);
  return null;
}

// /app/demo: the dashboard with sample data (lib/demo.ts), for the "Watch a demo" links on the site. A full page load,
// so the account and the data are read again in demo mode.
function StartDemo() {
  useEffect(() => { startDemo(); leave.to('/app/dashboard'); }, []);
  return null;
}

function NotFound() {
  const t = useT();
  return (
    <div className="center">
      <div className="stack-sm">
        <h1 className="h1">{t('This page does not exist.')}</h1>
        <p className="sub"><a className="linkbtn" href="/app/dashboard">{t('Dashboard')}</a></p>
      </div>
    </div>
  );
}

