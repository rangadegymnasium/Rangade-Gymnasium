import { Suspense, useState } from 'react';
import type React from 'react';
import { Link, NavLink, Outlet, useNavigate } from 'react-router-dom';
import { Bell, ChevronRight, LogOut, type LucideIcon } from 'lucide-react';
import { useAuth } from '@/app/auth-context';
import { useDocumentTheme } from '@/hooks/useDocumentTheme';
import { Avatar, Button, IconButton, LoadingState, Sheet, cn } from '@/components/ui';

export interface MobileTab {
  to: string;
  label: string;
  icon: LucideIcon;
  end?: boolean;
}

export interface AccountLink {
  to: string;
  label: string;
  icon: LucideIcon;
}

interface MobileShellProps {
  tabs: MobileTab[];
  roleLabel: string;
  homePath: string;
  notificationsPath?: string;
  /** Unread notification count shown on the bell. */
  notificationsBadge?: number;
  accountLinks: AccountLink[];
  /** Optional content rendered above the page outlet on every screen (e.g. banners). */
  topSlot?: React.ReactNode;
}

/**
 * Dark mobile shell for Staff and Member (DSD 4.4 / 5.2 / 6): compact top bar (mark, bell, avatar → account sheet),
 * scrollable content and a floating rounded bottom tab bar with safe-area insets. Pages render their own
 * GreetingHeader / PageHeader at the top of the content.
 */
export function MobileShell({ tabs, roleLabel, homePath, notificationsPath, notificationsBadge, accountLinks, topSlot }: MobileShellProps) {
  useDocumentTheme('dark');
  const { user, gymName, signOut } = useAuth();
  const navigate = useNavigate();
  const [accountOpen, setAccountOpen] = useState(false);
  const [signingOut, setSigningOut] = useState(false);

  const handleSignOut = async () => {
    setSigningOut(true);
    try {
      await signOut();
      setAccountOpen(false);
      navigate('/login', { replace: true });
    } finally {
      setSigningOut(false);
    }
  };

  return (
    <div className="theme-dark flex min-h-dvh flex-col bg-canvas text-fg">
      <a href="#main" className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-[100] focus:rounded-xl focus:bg-brand focus:px-4 focus:py-2 focus:text-ink">
        Skip to content
      </a>
      <header className="sticky top-[var(--demo-banner-h,0px)] z-30 bg-canvas/90 pt-safe backdrop-blur-md">
        <div className="mx-auto flex h-14 w-full max-w-2xl items-center justify-between gap-3 px-4 pl-[max(1rem,env(safe-area-inset-left))] pr-[max(1rem,env(safe-area-inset-right))]">
          <Link to={homePath} className="focus-ring flex min-h-11 items-center gap-2 rounded-xl" aria-label={`${gymName} home`}>
            <span aria-hidden className="flex size-8 items-center justify-center rounded-[10px] bg-brand font-display text-base font-bold text-ink">R</span>
            <span className="leading-tight">
              <span className="block font-display text-[15px] font-bold">Rangade</span>
              <span className="block text-[11px] text-muted">{roleLabel}</span>
            </span>
          </Link>
          <div className="flex items-center gap-1">
            {notificationsPath && (
              <IconButton label={notificationsBadge ? `Notifications, ${notificationsBadge} unread` : 'Notifications'} badge={notificationsBadge || undefined} icon={<Bell aria-hidden className="size-5" />} onClick={() => navigate(notificationsPath)} className="bg-surface text-fg" />
            )}
            <button
              type="button"
              onClick={() => setAccountOpen(true)}
              aria-label="Account menu"
              aria-haspopup="dialog"
              className="focus-ring flex size-11 items-center justify-center rounded-full"
            >
              <Avatar name={user?.display_name} size="sm" />
            </button>
          </div>
        </div>
      </header>

      {topSlot}

      <main
        id="main"
        tabIndex={-1}
        className="mx-auto w-full max-w-2xl flex-1 px-4 pb-[calc(7rem+env(safe-area-inset-bottom))] pl-[max(1rem,env(safe-area-inset-left))] pr-[max(1rem,env(safe-area-inset-right))] pt-2 outline-none [.keyboard-open_&]:pb-6"
      >
        <Suspense fallback={<LoadingState className="py-6" />}>
          <Outlet />
        </Suspense>
      </main>

      <nav
        aria-label="Primary"
        className="pointer-events-none fixed inset-x-0 bottom-0 z-40 px-4 pb-[max(0.75rem,env(safe-area-inset-bottom))] [.keyboard-open_&]:hidden"
      >
        <ul className="pointer-events-auto mx-auto flex max-w-md items-center justify-between gap-1 rounded-full border border-white/5 bg-[#2A2E31]/95 p-1.5 shadow-dock backdrop-blur-md">
          {tabs.map((tab) => (
            <li key={tab.to} className="flex-1">
              <NavLink
                to={tab.to}
                end={tab.end}
                className={({ isActive }) =>
                  cn(
                    'focus-ring flex min-h-[3.25rem] flex-col items-center justify-center gap-0.5 rounded-full px-1 text-[11px] font-semibold transition-colors',
                    isActive ? 'bg-brand text-ink' : 'text-muted hover:text-fg',
                  )
                }
              >
                <tab.icon aria-hidden className="size-5" strokeWidth={2.2} />
                <span className="leading-none">{tab.label}</span>
              </NavLink>
            </li>
          ))}
        </ul>
      </nav>

      <Sheet open={accountOpen} onOpenChange={setAccountOpen} side="bottom" title="Account">
        <div className="flex items-center gap-3 pb-4">
          <Avatar name={user?.display_name} size="lg" />
          <div className="min-w-0">
            <p className="truncate font-display text-lg font-semibold">{user?.display_name}</p>
            <p className="truncate text-sm text-muted">{user?.email}</p>
            <p className="text-xs capitalize text-muted">{roleLabel} · {gymName}</p>
          </div>
        </div>
        <ul className="-mx-5 divide-y divide-line border-y border-line">
          {accountLinks.map((link) => (
            <li key={link.to}>
              <Link
                to={link.to}
                onClick={() => setAccountOpen(false)}
                className="focus-ring flex min-h-14 items-center gap-3 px-5 text-[15px] font-medium hover:bg-surface-raised"
              >
                <link.icon aria-hidden className="size-5 text-muted" />
                <span className="flex-1">{link.label}</span>
                <ChevronRight aria-hidden className="size-4 text-subtle" />
              </Link>
            </li>
          ))}
        </ul>
        <Button variant="secondary" fullWidth className="mb-2 mt-5" onClick={handleSignOut} loading={signingOut} leftIcon={<LogOut aria-hidden className="size-4" />}>
          Sign out
        </Button>
      </Sheet>
    </div>
  );
}
