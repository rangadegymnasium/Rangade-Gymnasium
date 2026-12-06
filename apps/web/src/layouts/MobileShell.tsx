import { Suspense, useEffect, useState } from 'react';
import type React from 'react';
import { Link, NavLink, Outlet, useNavigate } from 'react-router-dom';
import { Bell, ChevronRight, LogOut, type LucideIcon } from 'lucide-react';
import { useAuth } from '@/app/auth-context';
import { useDocumentTheme } from '@/hooks/useDocumentTheme';
import { Avatar, Button, IconButton, LoadingState, Sheet, cn } from '@/components/ui';
import { BrandLogo } from '@/components/brand-logo';
import { displayLoginId } from '@/lib/login-id';
import { hasKey, translateIn, useLanguage, useT, type TKey } from '@/lib/i18n';

export interface MobileTab {
  to: string;
  /** English label; shown when there is no labelKey. */
  label: string;
  /** Translated label (lib/i18n), e.g. 'shell.member.tabs.home'. */
  labelKey?: TKey;
  icon: LucideIcon;
  end?: boolean;
}

export interface AccountLink {
  to: string;
  label: string;
  labelKey?: TKey;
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
 * Mobile web: the on-screen keyboard shrinks the visual viewport; while a field is focused and the keyboard covers a
 * good part of the screen, set `web-keyboard-open` on <body> so the floating tab bar gets out of the way (the native
 * app gets `keyboard-open` from the Capacitor Keyboard plugin instead — see app/native-shell.ts).
 */
export function useWebKeyboardClass() {
  useEffect(() => {
    const vv = typeof window === 'undefined' ? undefined : window.visualViewport;
    if (!vv) return;
    const update = () => {
      const el = document.activeElement;
      const editing = el instanceof HTMLElement && (el.isContentEditable || (el.matches('input, textarea, select') && !el.matches('[type=checkbox],[type=radio],[type=button],[type=submit],[type=range],[type=file]')));
      const covered = window.innerHeight - vv.height;
      document.body.classList.toggle('web-keyboard-open', editing && covered > 150);
    };
    vv.addEventListener('resize', update);
    document.addEventListener('focusin', update);
    document.addEventListener('focusout', update);
    return () => {
      vv.removeEventListener('resize', update);
      document.removeEventListener('focusin', update);
      document.removeEventListener('focusout', update);
      document.body.classList.remove('web-keyboard-open');
    };
  }, []);
}

/**
 * Dark mobile shell for Staff and Member (DSD 4.4 / 5.2 / 6): compact top bar (mark, bell, avatar → account sheet),
 * scrollable content and a floating rounded bottom tab bar with safe-area insets. Pages render their own
 * GreetingHeader / PageHeader at the top of the content. Tablets/desktop: content is a centred column (wider from md);
 * landscape phones: compact tab bar, safe-area insets left/right (notch).
 */
export function MobileShell({ tabs, roleLabel, homePath, notificationsPath, notificationsBadge, accountLinks, topSlot }: MobileShellProps) {
  useDocumentTheme('dark');
  const t = useT();
  const language = useLanguage();
  const { user, gymName, signOut } = useAuth();
  const labelOf = (item: { label: string; labelKey?: TKey }) => (item.labelKey ? translateIn(language, item.labelKey) : item.label);
  const roleKey = `shell.roles.${user?.role ?? ''}`;
  const role = hasKey(roleKey) ? translateIn(language, roleKey) : roleLabel;
  const navigate = useNavigate();
  const [accountOpen, setAccountOpen] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  useWebKeyboardClass();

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
        {t('shell.skipToContent')}
      </a>
      <header className="sticky top-[var(--demo-banner-h,0px)] z-30 bg-canvas/90 pt-safe backdrop-blur-md">
        <div className="mx-auto flex h-14 w-full max-w-2xl items-center justify-between gap-3 pl-[max(1rem,env(safe-area-inset-left))] pr-[max(1rem,env(safe-area-inset-right))] short:h-12 md:max-w-3xl lg:max-w-5xl">
          {/* No aria-label: the accessible name must contain the visible text (WCAG 2.5.3, voice control). */}
          <Link to={homePath} className="focus-ring flex min-h-11 items-center gap-2 rounded-xl">
            <BrandLogo eager className="size-9" />
            <span className="leading-tight">
              <span className="block font-display text-[15px] font-bold">Rangade</span>
              <span className="block text-[11px] text-muted">{role}<span className="sr-only"> {t('shell.homeOf', { gym: gymName })}</span></span>
            </span>
          </Link>
          <div className="flex items-center gap-1">
            {notificationsPath && (
              <IconButton label={notificationsBadge ? t('shell.notificationsUnread', { count: notificationsBadge }) : t('shell.notifications')} badge={notificationsBadge || undefined} icon={<Bell aria-hidden className="size-5" />} onClick={() => navigate(notificationsPath)} className="bg-surface text-fg" />
            )}
            <button
              type="button"
              onClick={() => setAccountOpen(true)}
              aria-haspopup="dialog"
              className="focus-ring flex size-11 items-center justify-center rounded-full"
            >
              <Avatar name={user?.display_name} size="sm" />
              <span className="sr-only">{t('shell.accountMenu')}</span>
            </button>
          </div>
        </div>
      </header>

      {topSlot}

      <main
        id="main"
        tabIndex={-1}
        className="mx-auto w-full min-w-0 max-w-2xl flex-1 pb-[calc(7rem+env(safe-area-inset-bottom))] pl-[max(1rem,env(safe-area-inset-left))] pr-[max(1rem,env(safe-area-inset-right))] pt-2 outline-none short:pb-[calc(4.5rem+env(safe-area-inset-bottom))] md:max-w-3xl lg:max-w-5xl md:pl-[max(1.5rem,env(safe-area-inset-left))] md:pr-[max(1.5rem,env(safe-area-inset-right))] [.keyboard-open_&]:pb-6 [.web-keyboard-open_&]:pb-6"
      >
        <Suspense fallback={<LoadingState className="py-6" />}>
          <Outlet />
        </Suspense>
      </main>

      <nav
        aria-label={t('shell.primaryNav')}
        className="pointer-events-none fixed inset-x-0 bottom-0 z-40 pb-[max(0.75rem,env(safe-area-inset-bottom))] pl-[max(1rem,env(safe-area-inset-left))] pr-[max(1rem,env(safe-area-inset-right))] max-[359px]:pl-[max(0.5rem,env(safe-area-inset-left))] max-[359px]:pr-[max(0.5rem,env(safe-area-inset-right))] short:pb-[max(0.375rem,env(safe-area-inset-bottom))] [.keyboard-open_&]:hidden [.web-keyboard-open_&]:hidden"
      >
        <ul className="pointer-events-auto mx-auto flex max-w-md items-center justify-between gap-1 rounded-full border border-white/5 bg-[#2A2E31]/95 p-1.5 shadow-dock backdrop-blur-md max-[359px]:gap-0.5 max-[359px]:p-1 short:max-w-xl short:p-1">
          {tabs.map((tab) => (
            <li key={tab.to} className="min-w-0 flex-1">
              <NavLink
                to={tab.to}
                end={tab.end}
                className={({ isActive }) =>
                  cn(
                    // Landscape phones (short): icon and label side by side in a 44px bar so content keeps its height.
                    'focus-ring flex min-h-[3.25rem] min-w-0 flex-col items-center justify-center gap-0.5 rounded-full px-1 text-[11px] font-semibold transition-colors short:min-h-11 short:flex-row short:gap-1.5 short:text-xs',
                    isActive ? 'bg-brand text-ink' : 'text-muted hover:text-fg',
                  )
                }
              >
                <tab.icon aria-hidden className="size-5" strokeWidth={2.2} />
                <span className="max-w-full truncate leading-none">{labelOf(tab)}</span>
              </NavLink>
            </li>
          ))}
        </ul>
      </nav>

      <Sheet open={accountOpen} onOpenChange={setAccountOpen} side="bottom" title={t('shell.account')}>
        <div className="flex items-center gap-3 pb-4">
          <Avatar name={user?.display_name} size="lg" />
          <div className="min-w-0">
            <p className="truncate font-display text-lg font-semibold">{user?.display_name}</p>
            <p className="truncate text-sm text-muted">{displayLoginId(user?.email)}</p>
            <p className="text-xs capitalize text-muted">{role} · {gymName}</p>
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
                <span className="flex-1">{labelOf(link)}</span>
                <ChevronRight aria-hidden className="size-4 text-subtle" />
              </Link>
            </li>
          ))}
        </ul>
        <Button variant="secondary" fullWidth className="mb-2 mt-5" onClick={handleSignOut} loading={signingOut} leftIcon={<LogOut aria-hidden className="size-4" />}>
          {t('shell.signOut')}
        </Button>
      </Sheet>
    </div>
  );
}
