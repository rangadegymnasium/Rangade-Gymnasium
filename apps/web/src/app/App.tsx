import { Navigate, Route, Routes } from 'react-router-dom';
import { useEffect, useState } from 'react';
import { Capacitor } from '@capacitor/core';
import { App as CapacitorApp } from '@capacitor/app';
import { useQueryClient } from '@tanstack/react-query';
import { Network } from '@capacitor/network';
import { useAuth } from '@/app/auth-context';
import Login from '@/pages/Login';
import AdminLayout from '@/layouts/AdminLayout';
import StaffLayout from '@/layouts/StaffLayout';
import MemberLayout from '@/layouts/MemberLayout';
import AdminDashboard from '@/pages/admin/Dashboard';
import AdminMembers from '@/pages/admin/Members';
import AdminMemberDetail from '@/pages/admin/MemberDetail';
import AdminMemberships from '@/pages/admin/Memberships';
import AdminPayments from '@/pages/admin/Payments';
import AdminInvoices from '@/pages/admin/Invoices';
import AdminStaff from '@/pages/admin/Staff';
import AdminAttendance from '@/pages/admin/Attendance';
import AdminReports from '@/pages/admin/Reports';
import AdminNotifications from '@/pages/admin/Notifications';
import AdminSettings from '@/pages/admin/Settings';
import AdminAudit from '@/pages/admin/Audit';
import StaffHome from '@/pages/staff/Home';
import StaffAttendance from '@/pages/staff/Attendance';
import StaffMembers from '@/pages/staff/Members';
import StaffTasks from '@/pages/staff/Tasks';
import MemberHome from '@/pages/member/Home';
import MemberMembership from '@/pages/member/Membership';
import MemberPayments from '@/pages/member/Payments';
import MemberProfile from '@/pages/member/Profile';
import MemberHealth from '@/pages/member/Health';
import MemberNotifications from '@/pages/member/Notifications';
import MemberSupport from '@/pages/member/Support';
import ResetPassword from '@/pages/ResetPassword';
import ActivateAccount from '@/pages/ActivateAccount';
import { api } from '@/lib/api/client';

function Protected({ role, children }: { role: 'admin' | 'staff' | 'member'; children: React.ReactNode }) {
  const { user, loading } = useAuth();
  if (loading) return <div className="flex h-screen items-center justify-center text-muted">Loading…</div>;
  if (!user) return <Navigate to="/login" replace />;
  if (role === 'admin' && user.role !== 'admin') return <Navigate to={user.role === 'staff' ? '/staff' : '/member'} replace />;
  if (role === 'staff' && user.role !== 'staff' && user.role !== 'admin') return <Navigate to="/member" replace />;
  if (role === 'member' && user.role !== 'member') return <Navigate to={user.role === 'admin' ? '/admin' : '/staff'} replace />;
  return <>{children}</>;
}

export default function App() {
  const { user, loading, refresh } = useAuth();
  const queryClient = useQueryClient();
  const [connected, setConnected] = useState(true);
  useEffect(() => {
    const onOffline = () => { setConnected(false); queryClient.clear(); };
    const onOnline = () => setConnected(true);
    window.addEventListener('offline', onOffline);
    window.addEventListener('online', onOnline);
    if (!Capacitor.isNativePlatform()) return () => {
      window.removeEventListener('offline', onOffline);
      window.removeEventListener('online', onOnline);
    };
    let disposed = false;
    let removeNetworkListener: (() => Promise<void>) | undefined;
    let removeAppListener: (() => Promise<void>) | undefined;
    void Network.getStatus().then((status) => { if (!disposed) setConnected(status.connected); });
    void Network.addListener('networkStatusChange', (status) => {
      setConnected(status.connected);
      if (!status.connected) queryClient.clear();
    }).then((handle) => {
      removeNetworkListener = () => handle.remove();
    });
    void CapacitorApp.addListener('appStateChange', ({ isActive }) => {
      if (isActive) void api.auth.refreshSession().then(refresh).catch(() => undefined);
    }).then((handle) => { removeAppListener = () => handle.remove(); });
    return () => {
      disposed = true;
      void removeNetworkListener?.();
      void removeAppListener?.();
      window.removeEventListener('offline', onOffline);
      window.removeEventListener('online', onOnline);
    };
  }, [queryClient, refresh]);
  if (loading) return <div className="flex h-screen items-center justify-center text-muted">Loading…</div>;

  return (
    <>
    <Routes>
      <Route path="/reset-password" element={<ResetPassword />} />
      <Route path="/activate-account" element={<ActivateAccount />} />
      <Route path="/login" element={user ? <Navigate to={user.role === 'admin' ? '/admin' : user.role === 'staff' ? '/staff' : '/member'} replace /> : <Login />} />
      <Route path="/admin/*" element={<Protected role="admin"><AdminLayout /></Protected>}>
        <Route index element={<AdminDashboard />} />
        <Route path="members" element={<AdminMembers />} />
        <Route path="members/:id" element={<AdminMemberDetail />} />
        <Route path="memberships" element={<AdminMemberships />} />
        <Route path="payments" element={<AdminPayments />} />
        <Route path="invoices" element={<AdminInvoices />} />
        <Route path="staff" element={<AdminStaff />} />
        <Route path="attendance" element={<AdminAttendance />} />
        <Route path="reports" element={<AdminReports />} />
        <Route path="notifications" element={<AdminNotifications />} />
        <Route path="settings" element={<AdminSettings />} />
        <Route path="audit" element={<AdminAudit />} />
      </Route>
      <Route path="/staff/*" element={<Protected role="staff"><StaffLayout /></Protected>}>
        <Route index element={<StaffHome />} />
        <Route path="attendance" element={<StaffAttendance />} />
        <Route path="members" element={<StaffMembers />} />
        <Route path="tasks" element={<StaffTasks />} />
      </Route>
      <Route path="/member/*" element={<Protected role="member"><MemberLayout /></Protected>}>
        <Route index element={<MemberHome />} />
        <Route path="membership" element={<MemberMembership />} />
        <Route path="payments" element={<MemberPayments />} />
        <Route path="profile" element={<MemberProfile />} />
        <Route path="health" element={<MemberHealth />} />
        <Route path="notifications" element={<MemberNotifications />} />
        <Route path="support" element={<MemberSupport />} />
      </Route>
      <Route path="*" element={<Navigate to={user ? (user.role === 'admin' ? '/admin' : user.role === 'staff' ? '/staff' : '/member') : '/login'} replace />} />
    </Routes>
    {api.mode === 'demo' && (
      <div role="status" className="sticky bottom-0 z-50 border-t border-amber-300/30 bg-amber-300 px-4 py-1.5 text-center text-xs font-semibold text-ink">
        Development demo · changes are saved only in this browser and are not connected to Supabase
      </div>
    )}
    {!connected && <div role="status" className="fixed bottom-0 z-[60] w-full bg-amber-300 px-4 py-2 text-center text-xs font-semibold text-ink">Offline · changes will not reach the gym system until the connection returns.</div>}
    </>
  );
}
