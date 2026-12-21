import { Suspense, useEffect, useState } from 'react';
import type React from 'react';
import { Link, NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import * as DropdownMenu from '@radix-ui/react-dropdown-menu';
import {
  BadgeCheck,
  BarChart3,
  BellRing,
  MessageCircle,
  Camera,
  ChevronDown,
  ChevronsLeft,
  ChevronsRight,
  Download,
  FileUp,
  LayoutDashboard,
  LogOut,
  Menu,
  Receipt,
  RefreshCw,
  ScrollText,
  Search,
  Settings,
  Smartphone,
  X,
  ShieldCheck,
  UserCog,
  Users,
  Wallet,
  type LucideIcon,
} from 'lucide-react';
import { useAuth } from '@/app/auth-context';
import type { RolePermissions } from '@/types/domain';
import { useDocumentTheme } from '@/hooks/useDocumentTheme';
import { useMediaQuery } from '@/hooks/useMediaQuery';
import { Avatar, IconButton, LoadingState, Sheet, cn } from '@/components/ui';
import { BrandLogo } from '@/components/brand-logo';
import { MyPhotoDialog } from '@/components/photo-dialogs';
import { displayLoginId } from '@/lib/login-id';
import { applyWebUpdate, openExternalUrl, useAppUpdate } from '@/app/app-update';
import { appUpdateMessage } from '@/components/app-update-row';
import { LanguageMenuRadioItems } from '@/components/language-picker';
import { MemberTabBar, type MobileTab } from '@/layouts/MobileShell';
import { useChangeLanguage } from '@/app/language';
import { hasKey, translateIn, useLanguage, useT, type TKey } from '@/lib/i18n';

interface NavLeaf {
  to: string;
  label: string;
  /** Translated label (lib/i18n); entries without one show `label`. */
  labelKey?: TKey;
  end?: boolean;
  /** Hidden when the signed-in admin has this permission explicitly switched off. */
  permission?: keyof RolePermissions;
}

interface NavEntry {
  label: string;
  labelKey?: TKey;
  icon: LucideIcon;
  to?: string;
  end?: boolean;
  children?: NavLeaf[];
  /** Hidden when the signed-in admin has this permission explicitly switched off. */
  permission?: keyof RolePermissions;
}

// DSD 3.1 admin navigation.
export const adminNav: NavEntry[] = [
  { to: '/admin', label: 'Dashboard', labelKey: 'shell.admin.nav.dashboard', icon: LayoutDashboard, end: true },
  { to: '/admin/members', label: 'Members', labelKey: 'shell.admin.nav.members', icon: Users },
  { to: '/admin/memberships', label: 'Memberships', labelKey: 'shell.admin.nav.memberships', icon: BadgeCheck },
  {
    label: 'Payments & Invoices',
    labelKey: 'shell.admin.nav.paymentsInvoices',
    icon: Wallet,
    children: [
      // `end`: otherwise Payments is also highlighted on /admin/payments/upi.
      { to: '/admin/payments', label: 'Payments', labelKey: 'shell.admin.nav.payments', end: true, permission: 'manage_payments' },
      { to: '/admin/payments/upi', label: 'UPI verification', labelKey: 'shell.admin.nav.upi', permission: 'verify_upi_payments' },
      { to: '/admin/invoices', label: 'Invoices', labelKey: 'shell.admin.nav.invoices' },
      { to: '/admin/coupons', label: 'Coupons', labelKey: 'shell.admin.nav.coupons', permission: 'manage_coupons' },
    ],
  },
  {
    label: 'Staff & Attendance',
    labelKey: 'shell.admin.nav.staffAttendance',
    icon: UserCog,
    children: [
      { to: '/admin/staff', label: 'Staff', labelKey: 'shell.admin.nav.staff', permission: 'manage_staff' },
      { to: '/admin/attendance', label: 'Attendance', labelKey: 'shell.admin.nav.attendance' },
      { to: '/admin/payroll', label: 'Payroll', labelKey: 'shell.admin.nav.payroll', permission: 'manage_staff' },
      { to: '/admin/timetable', label: 'Timetable', labelKey: 'adminMembers.nav.timetable' },
    ],
  },
  { to: '/admin/notifications', label: 'Reminders', labelKey: 'shell.admin.nav.reminders', icon: BellRing },
  { to: '/admin/whatsapp', label: 'WhatsApp queue', labelKey: 'shell.admin.nav.whatsapp', icon: MessageCircle, permission: 'send_whatsapp' },
  { to: '/admin/reports', label: 'Reports', labelKey: 'shell.admin.nav.reports', icon: BarChart3 },
  { to: '/admin/settings', label: 'Settings', labelKey: 'shell.admin.nav.settings', icon: Settings, permission: 'manage_settings' },
  { to: '/admin/import', label: 'Import data', labelKey: 'shell.admin.nav.import', icon: FileUp, permission: 'import_data' },
  { to: '/admin/privacy-requests', label: 'Privacy requests', labelKey: 'shell.admin.nav.privacy', icon: ShieldCheck },
  { to: '/admin/audit', label: 'Audit Log', labelKey: 'shell.admin.nav.audit', icon: ScrollText },
];

/** Bottom pill menu below lg: the four most used places, then "More" (the full menu). */
const adminTabs: MobileTab[] = [
  { to: '/admin', label: 'Dashboard', labelKey: 'shell.admin.nav.dashboard', icon: LayoutDashboard, end: true },
  { to: '/admin/members', label: 'Members', labelKey: 'shell.admin.nav.members', icon: Users },
  { to: '/admin/payments', label: 'Payments', labelKey: 'shell.admin.nav.payments', icon: Receipt },
  { to: '/admin/attendance', label: 'Attendance', labelKey: 'shell.admin.nav.attendance', icon: UserCog },
];

const COLLAPSE_KEY = 'rg:admin-nav-collapsed';

function isActivePath(pathname: string, to: string, end?: boolean) {
  return end ? pathname === to : pathname === to || pathname.startsWith(`${to}/`);
}

function NavItems({ collapsed, onNavigate }: { collapsed: boolean; onNavigate?: () => void }) {
  const { pathname } = useLocation();
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const { user } = useAuth();
  const language = useLanguage();
  const labelOf = (item: { label: string; labelKey?: TKey }) => (item.labelKey ? translateIn(language, item.labelKey) : item.label);
  const visibleNav = adminNav
    .filter((entry) => !entry.permission || user?.permissions?.[entry.permission] !== false)
    .map((entry) =>
      entry.children
        ? { ...entry, children: entry.children.filter((child) => !child.permission || user?.permissions?.[child.permission] !== false) }
        : entry,
    )
    .filter((entry) => !entry.children || entry.children.length > 0);

  const linkClass = (active: boolean, nested = false) =>
    cn(
      'focus-ring flex min-h-11 items-center gap-3 rounded-full text-sm font-medium transition-colors lg:min-h-10 coarse:min-h-11',
      nested ? 'pl-11 pr-3' : collapsed ? 'justify-center px-0' : 'px-3',
      active ? 'bg-member-glow font-semibold text-ink shadow-[0_8px_20px_-10px_rgba(242,195,139,0.6)]' : 'text-muted hover:bg-surface-raised hover:text-fg',
    );

  return (
    <ul className="space-y-1">
      {visibleNav.map((entry) => {
        const Icon = entry.icon;
        if (!entry.children) {
          const active = isActivePath(pathname, entry.to!, entry.end);
          return (
            <li key={entry.label}>
              <NavLink to={entry.to!} end={entry.end} onClick={onNavigate} className={linkClass(active)} title={collapsed ? labelOf(entry) : undefined} aria-label={collapsed ? labelOf(entry) : undefined}>
                <Icon aria-hidden className="size-[18px] shrink-0" />
                {!collapsed && <span className="truncate">{labelOf(entry)}</span>}
              </NavLink>
            </li>
          );
        }
        const groupActive = entry.children.some((c) => isActivePath(pathname, c.to, c.end));
        if (collapsed) {
          const first = entry.children[0]!;
          return (
            <li key={entry.label}>
              <NavLink to={first.to} onClick={onNavigate} className={linkClass(groupActive)} title={labelOf(entry)} aria-label={labelOf(entry)}>
                <Icon aria-hidden className="size-[18px] shrink-0" />
              </NavLink>
            </li>
          );
        }
        const expanded = open[entry.label] ?? groupActive;
        const groupId = `nav-${entry.label.replace(/\W+/g, '-').toLowerCase()}`;
        return (
          <li key={entry.label}>
            <button
              type="button"
              aria-expanded={expanded}
              aria-controls={groupId}
              onClick={() => setOpen((s) => ({ ...s, [entry.label]: !expanded }))}
              className={cn(
                'focus-ring flex min-h-11 w-full items-center gap-3 rounded-full px-3 text-left text-sm font-medium transition-colors lg:min-h-10 coarse:min-h-11',
                groupActive ? 'text-fg' : 'text-muted hover:bg-surface-raised hover:text-fg',
              )}
            >
              <Icon aria-hidden className="size-[18px] shrink-0" />
              <span className="flex-1 truncate">{labelOf(entry)}</span>
              <ChevronDown aria-hidden className={cn('size-4 transition-transform', expanded && 'rotate-180')} />
            </button>
            {expanded && (
              <ul id={groupId} className="mt-1 space-y-1">
                {entry.children.map((child) => (
                  <li key={child.to}>
                    <NavLink to={child.to} end={child.end} onClick={onNavigate} className={linkClass(isActivePath(pathname, child.to, child.end), true)}>
                      {labelOf(child)}
                    </NavLink>
                  </li>
                ))}
              </ul>
            )}
          </li>
        );
      })}
    </ul>
  );
}

function Brand({ collapsed, gymName }: { collapsed: boolean; gymName: string }) {
  const t = useT();
  const { logoUrl } = useAuth();
  return (
    <Link to="/admin" className={cn('focus-ring flex min-h-11 min-w-11 items-center gap-3 rounded-xl', collapsed && 'justify-center')} aria-label={collapsed ? t('shell.admin.dashboardOf', { gym: gymName }) : undefined}>
      <BrandLogo eager src={logoUrl} className="size-10" />
      {!collapsed && (
        <span className="min-w-0 leading-tight">
          <span className="block truncate font-display text-base font-bold text-fg">Rangade</span>
          <span className="block truncate text-xs text-muted">{t('shell.admin.console')}</span>
        </span>
      )}
    </Link>
  );
}

function GlobalSearch({ className, autoFocus, onSubmitted }: { className?: string; autoFocus?: boolean; onSubmitted?: () => void }) {
  const navigate = useNavigate();
  const t = useT();
  const [q, setQ] = useState('');
  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const term = q.trim();
    if (!term) return;
    navigate(`/admin/members?q=${encodeURIComponent(term)}`);
    setQ('');
    onSubmitted?.();
  };
  return (
    <form role="search" onSubmit={submit} className={cn('relative', className)}>
      <Search aria-hidden className="pointer-events-none absolute left-3.5 top-1/2 size-4 -translate-y-1/2 text-muted" />
      <input
        type="search"
        value={q}
        onChange={(e) => setQ(e.target.value)}
        aria-label={t('shell.admin.searchLabel')}
        placeholder={t('shell.admin.searchPlaceholder')}
        enterKeyHint="search"
        autoFocus={autoFocus}
        className="block h-11 w-full rounded-full border border-line bg-surface pl-10 pr-3 text-base text-fg placeholder:text-subtle focus:border-focus focus:outline-none focus:ring-2 focus:ring-focus/30 lg:h-10 lg:text-sm coarse:h-11 coarse:text-base"
      />
    </form>
  );
}

const menuItemClass = 'flex min-h-10 cursor-pointer items-center gap-2 rounded-xl px-3 text-sm outline-none data-[highlighted]:bg-surface-raised';

/** "App version" block in the account menu: version, last check result and the matching update action. */
function AppVersionMenuItems() {
  const update = useAppUpdate();
  const t = useT();
  const message = appUpdateMessage(update);
  const { status, platform } = update;
  return (
    <>
      <div className="px-3 py-2" data-testid="admin-app-version">
        <p className="flex items-center gap-2 text-xs text-muted">
          <Smartphone aria-hidden className="size-4" /> {t('update.appVersion')} <span className="tabular text-fg">{update.installedVersion ? `v${update.installedVersion}` : '—'}</span>
        </p>
        {message && <p role="status" aria-live="polite" className="mt-1 text-xs text-muted">{message}</p>}
      </div>
      {platform === 'android' && status === 'update-available' && update.apkUrl ? (
        <DropdownMenu.Item onSelect={() => openExternalUrl(update.apkUrl!)} className={cn(menuItemClass, 'font-semibold')}>
          <Download aria-hidden className="size-4 text-muted" /> {t('update.download')}
        </DropdownMenu.Item>
      ) : platform === 'web' && status === 'update-available' ? (
        <DropdownMenu.Item onSelect={() => void applyWebUpdate(update.latestBuild)} className={cn(menuItemClass, 'font-semibold')}>
          <RefreshCw aria-hidden className="size-4 text-muted" /> {t('update.reload')}
        </DropdownMenu.Item>
      ) : platform !== 'ios' ? (
        <DropdownMenu.Item
          disabled={status === 'checking'}
          // Keep the menu open so the result shows in place.
          onSelect={(e) => { e.preventDefault(); void update.check(); }}
          className={cn(menuItemClass, 'data-[disabled]:opacity-60')}
        >
          <RefreshCw aria-hidden className={cn('size-4 text-muted', status === 'checking' && 'animate-spin')} /> {t('update.checkForUpdates')}
        </DropdownMenu.Item>
      ) : null}
    </>
  );
}

function UserMenu() {
  const { user, avatarUrl, signOut } = useAuth();
  const navigate = useNavigate();
  const t = useT();
  const language = useLanguage();
  const changeLanguage = useChangeLanguage();
  const [photoOpen, setPhotoOpen] = useState(false);
  const roleKey = `shell.roles.${user?.role ?? ''}`;
  return (
    <>
    <DropdownMenu.Root>
      <DropdownMenu.Trigger asChild>
        <button type="button" className="focus-ring flex min-h-11 items-center gap-2 rounded-full py-1 pl-1 pr-2 hover:bg-surface-raised">
          {/* Name comes from content (no aria-label) so it always includes the visible name (WCAG 2.5.3). */}
          <span className="sr-only">{t('shell.accountMenu')}</span>
          <Avatar name={user?.display_name} src={avatarUrl} size="sm" />
          <span className="hidden max-w-[10rem] truncate text-sm font-medium text-fg md:block">{user?.display_name}</span>
          <ChevronDown aria-hidden className="hidden size-4 text-muted md:block" />
        </button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content align="end" sideOffset={8} className="theme-dark member-shell z-[70] min-w-56 rounded-2xl border border-line bg-surface p-1.5 text-fg shadow-lift animate-fade-in">
          <div className="flex items-center gap-3 px-3 py-2">
            <Avatar name={user?.display_name} src={avatarUrl} size="md" />
            <div className="min-w-0">
              <p className="truncate text-sm font-semibold">{user?.display_name}</p>
              <p className="truncate text-xs text-muted">{displayLoginId(user?.email)}</p>
              <p className="mt-0.5 text-xs capitalize text-muted">{hasKey(roleKey) ? translateIn(language, roleKey) : user?.role}</p>
            </div>
          </div>
          <DropdownMenu.Separator className="my-1 h-px bg-line" />
          <DropdownMenu.Item onSelect={() => setPhotoOpen(true)} className={menuItemClass}>
            <Camera aria-hidden className="size-4 text-muted" /> {t('photo.myPhotoMenu')}
          </DropdownMenu.Item>
          <DropdownMenu.Item onSelect={() => navigate('/admin/settings')} className="flex min-h-10 cursor-pointer items-center gap-2 rounded-xl px-3 text-sm outline-none data-[highlighted]:bg-surface-raised">
            <Settings aria-hidden className="size-4 text-muted" /> {t('shell.admin.settings')}
          </DropdownMenu.Item>
          <DropdownMenu.Separator className="my-1 h-px bg-line" />
          <LanguageMenuRadioItems value={language} onChange={(next) => void changeLanguage(next)} label={t('language.label')} />
          <DropdownMenu.Separator className="my-1 h-px bg-line" />
          <AppVersionMenuItems />
          <DropdownMenu.Separator className="my-1 h-px bg-line" />
          <DropdownMenu.Item
            onSelect={async () => {
              await signOut();
              navigate('/login', { replace: true });
            }}
            className="flex min-h-10 cursor-pointer items-center gap-2 rounded-xl px-3 text-sm text-danger-fg outline-none data-[highlighted]:bg-surface-raised"
          >
            <LogOut aria-hidden className="size-4" /> {t('shell.signOut')}
          </DropdownMenu.Item>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
    <MyPhotoDialog open={photoOpen} onOpenChange={setPhotoOpen} />
    </>
  );
}

/**
 * Admin workspace (DSD 7): light dense canvas, dark sidebar. Below lg: off-canvas drawer (focus-trapped, Esc / overlay /
 * swipe to close). lg–xl: icon rail by default (expandable). ≥ xl: full sidebar by default. An explicit collapse/expand
 * choice is remembered. Top bar: member search (an icon that opens a search row on phones) and user menu.
 */
export default function AdminLayout() {
  useDocumentTheme('dark', '#141414');
  const t = useT();
  const { gymName } = useAuth();
  const language = useLanguage();
  const location = useLocation();
  const isXl = useMediaQuery('(min-width: 1280px)');
  // null = no explicit choice: rail on lg (1024–1279, e.g. landscape tablets), full sidebar from xl.
  const [collapsePref, setCollapsePref] = useState<boolean | null>(() => {
    try {
      const v = localStorage.getItem(COLLAPSE_KEY);
      return v === '1' ? true : v === '0' ? false : null;
    } catch { return null; }
  });
  const collapsed = collapsePref ?? !isXl;
  const setCollapsed = (next: boolean) => {
    setCollapsePref(next);
    try { localStorage.setItem(COLLAPSE_KEY, next ? '1' : '0'); } catch { /* ignore */ }
  };
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);

  useEffect(() => { setDrawerOpen(false); setSearchOpen(false); }, [location.pathname]);
  // Rotating a tablet to landscape (≥ lg) shows the sidebar; don't leave the drawer open over it.
  const isLg = useMediaQuery('(min-width: 1024px)');
  useEffect(() => { if (isLg) setDrawerOpen(false); }, [isLg]);

  return (
    <div className="theme-dark member-shell flex min-h-dvh bg-canvas text-fg">
      <a href="#main" className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-[100] focus:rounded-xl focus:bg-brand focus:px-4 focus:py-2 focus:text-ink">
        {t('shell.skipToContent')}
      </a>

      {/* The column wrapper stretches to the page height so the dark sidebar never ends above long pages; the aside inside stays sticky. */}
      <div className="hidden shrink-0 border-r border-line bg-canvas lg:block">
      <aside
        aria-label={t('shell.admin.navigation')}
        className={cn('sticky top-[var(--demo-banner-h,0px)] flex h-[calc(100dvh_-_var(--demo-banner-h,0px))] flex-col bg-canvas pl-safe transition-[width] duration-200', collapsed ? 'w-[76px]' : 'w-64')}
      >
        <div className={cn('px-4 pb-4 pt-5', collapsed && 'px-3')}>
          <Brand collapsed={collapsed} gymName={gymName} />
        </div>
        <nav aria-label={t('shell.primaryNav')} className={cn('scrollbar-none flex-1 overflow-y-auto pb-4', collapsed ? 'px-3' : 'px-3')}>
          <NavItems collapsed={collapsed} />
        </nav>
        <div className={cn('border-t border-line p-3', collapsed && 'flex justify-center')}>
          <button
            type="button"
            onClick={() => setCollapsed(!collapsed)}
            aria-label={collapsed ? t('shell.admin.expandNav') : t('shell.admin.collapseNav')}
            aria-expanded={!collapsed}
            className={cn('focus-ring flex min-h-10 items-center gap-3 rounded-xl px-3 text-sm text-muted hover:bg-white/5 hover:text-fg coarse:min-h-11', !collapsed && 'w-full')}
          >
            {collapsed ? <ChevronsRight aria-hidden className="size-[18px]" /> : <ChevronsLeft aria-hidden className="size-[18px]" />}
            {!collapsed && t('shell.admin.collapse')}
          </button>
        </div>
      </aside>
      </div>

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-[var(--demo-banner-h,0px)] z-30 bg-canvas/90 pt-safe backdrop-blur-md">
          <div className="flex h-16 items-center gap-2 pl-[max(1rem,env(safe-area-inset-left))] pr-[max(1rem,env(safe-area-inset-right))] short:h-14 sm:gap-3 sm:pl-[max(1.5rem,env(safe-area-inset-left))] sm:pr-[max(1.5rem,env(safe-area-inset-right))] lg:px-8">
            <IconButton className="lg:hidden" label={t('shell.admin.openNav')} aria-expanded={drawerOpen} icon={<Menu aria-hidden className="size-5" />} onClick={() => setDrawerOpen(true)} />
            <div className="lg:hidden">
              <Brand collapsed gymName={gymName} />
            </div>
            <GlobalSearch className="hidden min-w-0 max-w-md flex-1 sm:block" />
            <div className="ml-auto flex items-center gap-1">
              <IconButton
                className="sm:hidden"
                label={searchOpen ? t('shell.admin.closeSearch') : t('shell.admin.searchMembers')}
                aria-expanded={searchOpen}
                aria-controls="admin-mobile-search"
                icon={searchOpen ? <X aria-hidden className="size-5" /> : <Search aria-hidden className="size-5" />}
                onClick={() => setSearchOpen((o) => !o)}
              />
              <UserMenu />
            </div>
          </div>
          {searchOpen && (
            <div id="admin-mobile-search" className="border-t border-line px-4 py-2 sm:hidden">
              <GlobalSearch autoFocus onSubmitted={() => setSearchOpen(false)} />
            </div>
          )}
        </header>

        <main id="main" tabIndex={-1} className="min-w-0 flex-1 outline-none">
          <div className="mx-auto w-full max-w-7xl py-5 pb-[calc(7rem+env(safe-area-inset-bottom))] lg:pb-[max(1.5rem,env(safe-area-inset-bottom))] pl-[max(1rem,env(safe-area-inset-left))] pr-[max(1rem,env(safe-area-inset-right))] sm:py-6 sm:pl-[max(1.5rem,env(safe-area-inset-left))] sm:pr-[max(1.5rem,env(safe-area-inset-right))] lg:px-8 lg:py-8 2xl:max-w-screen-2xl">
            <Suspense fallback={<LoadingState className="py-6" />}>
              <Outlet />
            </Suspense>
          </div>
        </main>
      </div>

      {/* Phones and portrait tablets: the member app's floating pill menu; "More" opens the full menu. */}
      <nav
        aria-label={t('shell.admin.quickNav')}
        className="pointer-events-none fixed inset-x-0 bottom-0 z-40 pb-[max(0.75rem,env(safe-area-inset-bottom))] pl-[max(1rem,env(safe-area-inset-left))] pr-[max(1rem,env(safe-area-inset-right))] lg:hidden short:pb-[max(0.375rem,env(safe-area-inset-bottom))] [.keyboard-open_&]:hidden [.web-keyboard-open_&]:hidden"
      >
        <MemberTabBar tabs={adminTabs} labelOf={(item) => (item.labelKey ? translateIn(language, item.labelKey) : item.label)} onMore={() => setDrawerOpen(true)} moreLabel={t('shell.admin.more')} moreActive={drawerOpen} />
      </nav>

      <Sheet open={drawerOpen} onOpenChange={setDrawerOpen} side="left" title="Rangade Gymnasium" className="theme-dark member-shell bg-canvas">
        <GlobalSearch className="mb-4 sm:hidden" />
        <nav aria-label={t('shell.primaryNav')}>
          <NavItems collapsed={false} onNavigate={() => setDrawerOpen(false)} />
        </nav>
      </Sheet>
    </div>
  );
}
