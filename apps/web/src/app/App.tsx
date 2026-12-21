import { lazy as reactLazy, Suspense, useCallback, useLayoutEffect, useRef } from 'react';
import type React from 'react';
import { Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { SpeedInsights } from '@vercel/speed-insights/react';
import { Analytics } from '@vercel/analytics/react';
import { useAuth } from '@/app/auth-context';
// Route screens/layouts: React.lazy + per-route error boundary + stale-deploy chunk reload (app/lazy-route.tsx).
import { lazyRoute as lazy } from '@/app/lazy-route';
import { InactivityGuard } from '@/app/inactivity';
import { isNative, useNativeShell } from '@/app/native-shell';
import { shouldSkipLanding } from '@/pages/landing/app-mode';
import { useOnlineStatus } from '@/hooks/useOnlineStatus';
import { LoadingState, OfflineBanner } from '@/components/ui';
import { api } from '@/lib/api/client';
import type { UserRole } from '@/types/domain';
import { BrandLogo } from '@/components/brand-logo';

// Route-level code splitting: each screen is its own chunk (layouts load with the first screen of each role).
const Login = lazy(() => import('@/pages/Login'));
// Public marketing page at "/" (web only). Native app / installed PWA skip it (pages/landing/app-mode.ts).
const Landing = lazy(() => import('@/pages/landing/Landing'));
const ResetPassword = lazy(() => import('@/pages/ResetPassword'));
const ActivateAccount = lazy(() => import('@/pages/ActivateAccount'));

const AdminLayout = lazy(() => import('@/layouts/AdminLayout'));
const StaffLayout = lazy(() => import('@/layouts/StaffLayout'));
const MemberLayout = lazy(() => import('@/layouts/MemberLayout'));

const AdminDashboard = lazy(() => import('@/pages/admin/Dashboard'));
const AdminMembers = lazy(() => import('@/pages/admin/Members'));
const AdminMemberRegistration = lazy(() => import('@/pages/admin/MemberRegistration'));
const AdminMemberDetail = lazy(() => import('@/pages/admin/MemberDetail'));
const AdminMemberships = lazy(() => import('@/pages/admin/Memberships'));
const AdminPayments = lazy(() => import('@/pages/admin/Payments'));
const AdminInvoices = lazy(() => import('@/pages/admin/Invoices'));
const AdminStaff = lazy(() => import('@/pages/admin/Staff'));
const AdminAttendance = lazy(() => import('@/pages/admin/Attendance'));
const AdminPayroll = lazy(() => import('@/pages/admin/payroll/Payroll'));
const AdminTimetable = lazy(() => import('@/pages/admin/timetable/Timetable'));
const AdminReports = lazy(() => import('@/pages/admin/Reports'));
const AdminNotifications = lazy(() => import('@/pages/admin/Notifications'));
const AdminSettings = lazy(() => import('@/pages/admin/Settings'));
const AdminPrivacyRequests = lazy(() => import('@/pages/admin/PrivacyRequests'));
const AdminAudit = lazy(() => import('@/pages/admin/Audit'));
const AdminImportData = lazy(() => import('@/pages/admin/import/ImportData'));
const AdminCoupons = lazy(() => import('@/pages/admin/coupons/Coupons'));
// Own-number WhatsApp queue (shared by admin and staff) and the public invoice link page (/i/:token).
const WhatsappQueue = lazy(() => import('@/pages/admin/whatsapp/WhatsappQueue'));
const InvoicePublic = lazy(() => import('@/pages/public/InvoicePublic'));
const AdminUpiVerification = lazy(() => import('@/pages/admin/upi/UpiVerification'));
const StaffUpiDesk = lazy(() => import('@/pages/staff/UpiDesk'));
const MemberBuyMembership = lazy(() => import('@/pages/member/upi/BuyMembership'));
const MemberUpiOrder = lazy(() => import('@/pages/member/upi/UpiOrder'));

const StaffHome = lazy(() => import('@/pages/staff/Home'));
const StaffAttendance = lazy(() => import('@/pages/staff/Attendance'));
const StaffMembers = lazy(() => import('@/pages/staff/Members'));
const StaffMemberSummary = lazy(() => import('@/pages/staff/MemberSummary'));
const StaffTasks = lazy(() => import('@/pages/staff/Tasks'));
const StaffProfile = lazy(() => import('@/pages/staff/Profile'));
const StaffPayslips = lazy(() => import('@/pages/staff/Payslips'));
const StaffTimetable = lazy(() => import('@/pages/staff/Timetable'));

const MemberHome = lazy(() => import('@/pages/member/Home'));
const MemberMembership = lazy(() => import('@/pages/member/Membership'));
const MemberPayments = lazy(() => import('@/pages/member/Payments'));
const MemberInvoiceViewer = lazy(() => import('@/pages/member/InvoiceViewer'));
const MemberProfile = lazy(() => import('@/pages/member/Profile'));
const MemberHealth = lazy(() => import('@/pages/member/Health'));
const MemberNotifications = lazy(() => import('@/pages/member/Notifications'));
const MemberSupport = lazy(() => import('@/pages/member/Support'));
const MemberTimetable = lazy(() => import('@/pages/member/Timetable'));
const MemberBody = lazy(() => import('@/pages/member/body/Body'));
const MemberActivity = lazy(() => import('@/pages/member/activity/Activity'));
const MemberGoals = lazy(() => import('@/pages/member/goals/Goals'));

// Service worker + update prompt: web/PWA production builds only, never in the Capacitor shell.
// Optional: if its chunk cannot be downloaded (flaky mobile network) the app must keep working, so a failed
// import renders nothing instead of reaching the app-level error boundary and blanking every page.
const PwaUpdatePrompt = reactLazy(() => import('@/app/pwa').catch(() => ({ default: () => null })));
const enablePwa = !isNative && import.meta.env.PROD && typeof navigator !== 'undefined' && 'serviceWorker' in navigator;
// Forced update screen (new deploy on web/PWA, new APK release on Android): production builds only. Same
// fail-soft lazy import as the PWA prompt.
const UpdateGate = reactLazy(() => import('@/app/update-gate').catch(() => ({ default: () => null })));
const enableUpdateGate = import.meta.env.PROD && api.mode !== 'demo';

export function homeFor(role: UserRole | undefined): string {
  return role === 'admin' ? '/admin' : role === 'staff' ? '/staff' : role === 'member' ? '/member' : '/login';
}

function BootScreen() {
  return (
    <div className="theme-dark flex min-h-dvh items-center justify-center bg-canvas" role="status" aria-live="polite">
      <BrandLogo eager className="size-24 animate-pulse" />
      <span className="sr-only">Loading Rangade Gymnasium…</span>
    </div>
  );
}

/**
 * Dev-only demo notice. It sits in normal flow, sticks to the top, and publishes its height as
 * `--demo-banner-h` so sticky headers and the admin sidebar sit below it (never covering the
 * sidebar's Collapse button or header controls).
 */
function DemoBanner() {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const root = document.documentElement;
    const update = () => root.style.setProperty('--demo-banner-h', `${el.offsetHeight}px`);
    update();
    const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(update) : null;
    observer?.observe(el);
    return () => {
      observer?.disconnect();
      root.style.removeProperty('--demo-banner-h');
    };
  }, []);
  return (
    <div ref={ref} role="note" className="sticky top-0 z-50 bg-amber-300 px-4 py-1 pt-[max(0.25rem,env(safe-area-inset-top))] text-center text-[11px] font-semibold leading-tight text-ink">
      Development demo · data stays in this browser and is not connected to Supabase
    </div>
  );
}

/** Fallback while a route chunk downloads (rendered inside the active layout). */
export function RouteFallback() {
  return <LoadingState className="py-6" />;
}

/** UX-only route guard: the backend (RLS/RPC) is the access-control boundary. */
function Protected({ role, children }: { role: UserRole; children: React.ReactNode }) {
  const { user, loading, signedOutReason } = useAuth();
  if (loading) return <BootScreen />;
  if (!user) return <Navigate to="/login" replace state={signedOutReason ? { reason: signedOutReason } : undefined} />;
  if (role === 'admin' && user.role !== 'admin') return <Navigate to={homeFor(user.role)} replace />;
  if (role === 'staff' && user.role !== 'staff' && user.role !== 'admin') return <Navigate to="/member" replace />;
  if (role === 'member' && user.role !== 'member') return <Navigate to={homeFor(user.role)} replace />;
  return <>{children}</>;
}

export default function App() {
  const { user, loading, refresh } = useAuth();
  const online = useOnlineStatus();
  const { pathname } = useLocation();
  // The public landing page needs no session, so it is never hidden behind the auth bootstrap: a returning
  // visitor with a stored (possibly expired) session would otherwise see only the boot logo until Supabase
  // answers — indefinitely on a slow, blocked or paused backend. Native / installed PWA still wait (they redirect).
  const landingWithoutAuth = pathname === '/' && !shouldSkipLanding();

  const onResume = useCallback(() => {
    void api.auth.refreshSession().catch(() => undefined).then(() => refresh());
  }, [refresh]);
  useNativeShell({ ready: !loading, onResume });

  if (loading && !landingWithoutAuth) return <BootScreen />;

  return (
    <>
      {api.mode === 'demo' && <DemoBanner />}
      {!online && (
        <OfflineBanner
          className="fixed left-1/2 top-[calc(env(safe-area-inset-top)+0.5rem)] z-[95] w-max max-w-[calc(100%-2rem)] -translate-x-1/2 rounded-full shadow-lift"
          message="Offline — nothing can be saved until you reconnect"
        />
      )}
      <Suspense fallback={<BootScreen />}>
        <Routes>
          <Route path="/reset-password" element={<ResetPassword />} />
          <Route path="/i/:token" element={<InvoicePublic />} />
          <Route path="/activate-account" element={<ActivateAccount />} />
          <Route path="/" element={shouldSkipLanding() ? <Navigate to={user ? homeFor(user.role) : '/login'} replace /> : <Landing />} />
          <Route path="/login" element={user ? <Navigate to={homeFor(user.role)} replace /> : <Login />} />
          <Route path="/admin/*" element={<Protected role="admin"><AdminLayout /></Protected>}>
            <Route index element={<AdminDashboard />} />
            <Route path="members" element={<AdminMembers />} />
            <Route path="members/new" element={<AdminMemberRegistration />} />
            <Route path="members/:id" element={<AdminMemberDetail />} />
            <Route path="memberships" element={<AdminMemberships />} />
            <Route path="payments" element={<AdminPayments />} />
            <Route path="payments/upi" element={<AdminUpiVerification />} />
            <Route path="invoices" element={<AdminInvoices />} />
            <Route path="staff" element={<AdminStaff />} />
            <Route path="attendance" element={<AdminAttendance />} />
            <Route path="payroll" element={<AdminPayroll />} />
            <Route path="timetable" element={<AdminTimetable />} />
            <Route path="reports" element={<AdminReports />} />
            <Route path="notifications" element={<AdminNotifications />} />
            <Route path="reminders" element={<Navigate to="/admin/notifications" replace />} />
            <Route path="settings" element={<AdminSettings />} />
            <Route path="privacy-requests" element={<AdminPrivacyRequests />} />
            <Route path="audit" element={<AdminAudit />} />
            <Route path="import" element={<AdminImportData />} />
            <Route path="coupons" element={<AdminCoupons />} />
            <Route path="whatsapp" element={<WhatsappQueue />} />
            <Route path="*" element={<Navigate to="/admin" replace />} />
          </Route>
          <Route path="/staff/*" element={<Protected role="staff"><StaffLayout /></Protected>}>
            <Route index element={<StaffHome />} />
            <Route path="attendance" element={<StaffAttendance />} />
            <Route path="members" element={<StaffMembers />} />
            <Route path="members/:id" element={<StaffMemberSummary />} />
            <Route path="tasks" element={<StaffTasks />} />
            <Route path="profile" element={<StaffProfile />} />
            <Route path="payslips" element={<StaffPayslips />} />
            <Route path="timetable" element={<StaffTimetable />} />
            <Route path="whatsapp" element={<WhatsappQueue />} />
            <Route path="upi" element={<StaffUpiDesk />} />
            <Route path="*" element={<Navigate to="/staff" replace />} />
          </Route>
          <Route path="/member/*" element={<Protected role="member"><MemberLayout /></Protected>}>
            <Route index element={<MemberHome />} />
            <Route path="membership" element={<MemberMembership />} />
            <Route path="payments" element={<MemberPayments />} />
            <Route path="invoices/:id" element={<MemberInvoiceViewer />} />
            <Route path="profile" element={<MemberProfile />} />
            <Route path="health" element={<MemberHealth />} />
            <Route path="notifications" element={<MemberNotifications />} />
            <Route path="support" element={<MemberSupport />} />
            <Route path="timetable" element={<MemberTimetable />} />
            <Route path="body" element={<MemberBody />} />
            <Route path="activity" element={<MemberActivity />} />
            <Route path="goals" element={<MemberGoals />} />
            <Route path="buy" element={<MemberBuyMembership />} />
            <Route path="upi/:id" element={<MemberUpiOrder />} />
            <Route path="*" element={<Navigate to="/member" replace />} />
          </Route>
          <Route path="*" element={<Navigate to={user ? homeFor(user.role) : '/login'} replace />} />
        </Routes>
      </Suspense>
      <InactivityGuard />
      {enablePwa && (
        <Suspense fallback={null}>
          <PwaUpdatePrompt />
        </Suspense>
      )}
      {enableUpdateGate && (
        <Suspense fallback={null}>
          <UpdateGate />
        </Suspense>
      )}
      <SpeedInsights />
      <Analytics />
    </>
  );
}
