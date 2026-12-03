import { Outlet, NavLink, useNavigate } from 'react-router-dom';
import { useAuth } from '@/app/auth-context';
import { Home, Users, Clock, ListChecks, LogOut } from 'lucide-react';

const tabs = [
  { to: '/staff', label: 'Home', icon: Home, end: true },
  { to: '/staff/members', label: 'Members', icon: Users },
  { to: '/staff/attendance', label: 'Attendance', icon: Clock },
  { to: '/staff/tasks', label: 'Tasks', icon: ListChecks },
];

export default function StaffLayout() {
  const { user, signOut } = useAuth();
  const navigate = useNavigate();
  return (
    <div className="flex min-h-screen flex-col bg-ink text-white">
      <header className="flex items-center justify-between border-b border-surface-line px-4 py-3">
        <div>
          <div className="font-display text-lg font-bold">Rangade</div>
          <div className="text-xs text-muted">Staff</div>
        </div>
        <button onClick={async () => { await signOut(); navigate('/login'); }} className="text-muted hover:text-white">
          <LogOut size={18} />
        </button>
      </header>
      <main className="flex-1 overflow-y-auto px-4 py-4">
        <Outlet />
      </main>
      <nav className="sticky bottom-0 grid grid-cols-4 border-t border-surface-line bg-surface">
        {tabs.map((t) => (
          <NavLink
            key={t.to}
            to={t.to}
            end={t.end}
            className={({ isActive }) => `flex flex-col items-center gap-1 py-2 text-[11px] ${isActive ? 'text-brand' : 'text-muted'}`}
          >
            <t.icon size={18} />
            {t.label}
          </NavLink>
        ))}
      </nav>
      <div className="hidden">{user?.display_name}</div>
    </div>
  );
}
