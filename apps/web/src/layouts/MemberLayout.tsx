import { Outlet, NavLink, useNavigate } from 'react-router-dom';
import { useAuth } from '@/app/auth-context';
import { Home, CreditCard, User, Heart, Bell, LogOut } from 'lucide-react';

const tabs = [
  { to: '/member', label: 'Home', icon: Home, end: true },
  { to: '/member/membership', label: 'Plan', icon: CreditCard },
  { to: '/member/payments', label: 'Payments', icon: CreditCard },
  { to: '/member/profile', label: 'Profile', icon: User },
];

export default function MemberLayout() {
  const { signOut } = useAuth();
  const navigate = useNavigate();
  return (
    <div className="flex min-h-screen flex-col bg-ink text-white">
      <header className="flex items-center justify-between border-b border-surface-line px-4 py-3">
        <div>
          <div className="font-display text-lg font-bold">Rangade</div>
          <div className="text-xs text-muted">Member</div>
        </div>
        <div className="flex gap-3">
          <NavLink to="/member/notifications" className="text-muted hover:text-white"><Bell size={18} /></NavLink>
          <NavLink to="/member/health" className="text-muted hover:text-white"><Heart size={18} /></NavLink>
          <button onClick={async () => { await signOut(); navigate('/login'); }} className="text-muted hover:text-white">
            <LogOut size={18} />
          </button>
        </div>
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
    </div>
  );
}
