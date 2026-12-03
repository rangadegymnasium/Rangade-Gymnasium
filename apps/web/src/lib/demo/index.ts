import type { AppApi } from '@/lib/api/types';
import { demoAuthApi, demoBootstrap } from './api-auth';
import { demoNotificationsApi } from './api-comms';
import { demoInvoicesApi, demoMembershipsApi, demoPaymentsApi, demoPlansApi } from './api-finance';
import { demoHealthApi, demoMembersApi } from './api-members';
import { demoAttendanceApi, demoDashboardApi, demoStaffApi, demoTasksApi } from './api-ops';
import { demoReportsApi } from './api-reports';
import { demoMemberPortalApi, demoSettingsApi } from './api-settings';

/**
 * Local demo adapter.
 *
 * This adapter persists to localStorage and simulates WhatsApp/Resend delivery
 * with a clearly labelled local simulator. It must never be used in production.
 * Production builds use the Supabase adapter, which enforces all rules in the
 * database and Edge Functions.
 */
export const demoApi: AppApi = {
  mode: 'demo',
  auth: demoAuthApi,
  bootstrap: demoBootstrap,
  dashboard: () => demoDashboardApi.get(),
  members: demoMembersApi,
  health: demoHealthApi,
  plans: demoPlansApi,
  memberships: demoMembershipsApi,
  payments: demoPaymentsApi,
  invoices: demoInvoicesApi,
  staff: demoStaffApi,
  attendance: demoAttendanceApi,
  tasks: demoTasksApi,
  notifications: demoNotificationsApi,
  reports: demoReportsApi,
  settings: demoSettingsApi,
  memberPortal: demoMemberPortalApi,
};

export { DEMO_CREDENTIALS, resetDemoDb } from './store';
