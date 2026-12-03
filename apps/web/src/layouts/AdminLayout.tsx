import { Outlet, NavLink, useLocation, useNavigate } from 'react-router-dom';
import { useAuth } from '@/app/auth-context';
import { LogOut } from 'lucide-react';

const nav = [
  { to: '/admin', label: 'Dashboard', end: true },
  { to: '/admin/members', label: 'Members' },
  { to: '/admin/memberships', label: 'Memberships' },
  { to: '/admin/payments', label: 'Payments' },
  { to: '/admin/invoices', label: 'Invoices' },
  { to: '/admin/staff', label: 'Staff' },
  { to: '/admin/attendance', label: 'Attendance' },
  { to: '/admin/notifications', label: 'Notifications' },
  { to: '/admin/reports', label: 'Reports' },
  { to: '/admin/settings', label: 'Settings' },
  { to: '/admin/audit', label: 'Audit' },
];

export default function AdminLayout() {
  const { user, signOut } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const selectedPage = [...nav].reverse().find((item) => location.pathname === item.to || location.pathname.startsWith(`${item.to}/`))?.to ?? '/admin';
  return (
    <div className="flex h-screen bg-canvas text-adminink">
      <aside className="hidden w-64 flex-col border-r border-adminline bg-white lg:flex">
        <div className="px-6 py-5">
          <div className="font-display text-xl font-bold">Rangade</div>
          <div className="text-xs text-adminmuted">Gymnasium Console</div>
        </div>
        <nav className="flex-1 space-y-1 overflow-y-auto px-3">
          {nav.map((item) => (
            <NavLink
              key={item.to}
              to={item.to}
              end={item.end}
              className={({ isActive }) =>
                `block rounded-xl px-3 py-2 text-sm font-medium transition ${isActive ? 'bg-ink text-white' : 'text-adminink hover:bg-canvas'}`
              }
            >
              {item.label}
            </NavLink>
          ))}
        </nav>
        <div className="border-t border-adminline p-4">
          <div className="mb-2 text-xs text-adminmuted">{user?.display_name}</div>
          <button
            onClick={async () => { await signOut(); navigate('/login'); }}
            className="flex w-full items-center gap-2 rounded-xl px-3 py-2 text-sm text-adminmuted hover:bg-canvas"
          >
            <LogOut size={16} /> Sign out
          </button>
        </div>
      </aside>
      <header className="flex items-center justify-between gap-3 border-b border-adminline bg-white px-4 py-3 lg:hidden">
        <div className="shrink-0"><div className="font-display text-lg font-bold">Rangade</div><div className="text-xs text-adminmuted">Gymnasium Console</div></div>
        <select aria-label="Admin navigation" value={selectedPage} onChange={(event) => navigate(event.target.value)} className="min-w-0 flex-1 rounded-xl border border-adminline bg-white px-2 py-2 text-sm">
          {nav.map((item) => <option key={item.to} value={item.to}>{item.label}</option>)}
        </select>
        <button aria-label="Sign out" onClick={async () => { await signOut(); navigate('/login'); }} className="shrink-0 text-adminmuted hover:text-adminink"><LogOut size={18} /></button>
      </header>
      <main className="flex-1 overflow-y-auto">
        <div className="mx-auto max-w-7xl p-4 lg:p-8">
          <Outlet />
        </div>
      </main>
    </div>
  );
}
