import { useState } from 'react';
import { Navigate, NavLink, Outlet, useLocation } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { roleLabel } from '../lib/format';
import type { Role } from '../lib/types';
import { Spinner } from './ui';

const NAV: { to: string; label: string; icon: string; roles?: Role[] }[] = [
  { to: '/', label: 'Dashboard', icon: '◈' },
  { to: '/pos', label: 'Checkout', icon: '⌁' },
  { to: '/sales', label: 'Sales history', icon: '≡' },
  { to: '/cash', label: 'Cash session', icon: '◎' },
  { to: '/products', label: 'Products', icon: '⬡' },
  { to: '/customers', label: 'Customers', icon: '☺' },
  { to: '/purchasing', label: 'Purchasing', icon: '⇲', roles: ['OWNER', 'MANAGER'] },
  { to: '/promotions', label: 'Promotions', icon: '%', roles: ['OWNER', 'MANAGER'] },
  { to: '/expenses', label: 'Expenses', icon: '↯', roles: ['OWNER', 'MANAGER'] },
  { to: '/accounting', label: 'Accounting', icon: '⚖', roles: ['OWNER', 'MANAGER'] },
  { to: '/users', label: 'Staff', icon: '⚇', roles: ['OWNER'] },
  { to: '/audit', label: 'Audit trail', icon: '⌕', roles: ['OWNER'] },
];

export function Brand() {
  return (
    <div className="brand">
      <img className="brand-mark" src="/hufan-shield.png" alt="" aria-hidden />
      <span>
        <strong>HUFAN</strong>
        <small>AI &amp; Robotics · POS</small>
      </span>
    </div>
  );
}

/** Frontend gate only, for a friendly experience. The API's JWT and role guards are the real security. */
export function ProtectedRoute({ roles }: { roles?: Role[] }) {
  const { status, user } = useAuth();
  const location = useLocation();
  if (status === 'checking') return <Spinner label="Checking your session…" />;
  if (status === 'signedOut') return <Navigate to="/login" replace state={{ from: location.pathname }} />;
  if (roles && user && !roles.includes(user.role)) return <Navigate to="/" replace />;
  return <Outlet />;
}

export function Layout() {
  const { user, logout } = useAuth();
  const [open, setOpen] = useState(false);
  const items = NAV.filter((n) => !n.roles || (user && n.roles.includes(user.role)));
  return (
    <div className="shell">
      <aside className={`sidebar ${open ? 'open' : ''}`}>
        <Brand />
        <nav onClick={() => setOpen(false)}>
          {items.map((n) => (
            <NavLink key={n.to} to={n.to} end={n.to === '/'} className="nav-link">
              <span className="nav-icon" aria-hidden>
                {n.icon}
              </span>
              {n.label}
            </NavLink>
          ))}
        </nav>
        <div className="sidebar-foot">
          <div>
            <strong>{user?.name}</strong>
            <small className="muted">{user && roleLabel[user.role]}</small>
          </div>
          <button className="btn btn-ghost btn-sm" onClick={logout}>
            Sign out
          </button>
        </div>
      </aside>
      <div className="main">
        <div className="topbar">
          <button className="btn btn-ghost menu-btn" onClick={() => setOpen((o) => !o)} aria-label="Menu">
            ☰
          </button>
          <Brand />
        </div>
        <main className="content">
          <Outlet />
        </main>
      </div>
    </div>
  );
}
