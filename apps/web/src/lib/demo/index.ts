import type { AppApi } from '@/lib/api/types';
import { demoAuthApi, demoBootstrap } from './api-auth';
import { demoCouponsApi } from './api-coupons';
import { demoImportsApi } from './api-imports';
import { demoPayrollApi } from './api-payroll';
import { demoTimetableApi } from './api-timetable';
import { demoBodyApi } from './api-body';
import { demoGoalsApi } from './api-goals';
import { demoActivityApi } from './api-activity';
import { demoPhotosApi } from './api-photos';
import { createDemoUpiApi } from './api-upi';
import { demoPublicSiteApi } from './api-public-site';
import { demoInvoiceShareApi, demoWhatsappApi } from './api-whatsapp';
import { demoNotificationsApi } from './api-comms';
import { demoInvoicesApi, demoMembershipsApi, demoPaymentsApi, demoPlansApi } from './api-finance';
import { demoHealthApi, demoMembersApi } from './api-members';
import { demoAttendanceApi, demoDashboardApi, demoStaffApi, demoTasksApi } from './api-ops';
import { demoReportsApi } from './api-reports';
import { demoMemberPortalApi, demoSettingsApi } from './api-settings';
import {
  demoAttendanceExtras,
  demoHealthExtras,
  demoInvoiceExtras,
  demoMemberExtras,
  demoNotificationExtras,
  demoPaymentExtras,
  demoPortalPrivacy,
  demoPrivacyApi,
  demoSettingsExtras,
  demoStaffExtras,
} from './api-extras';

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
  members: { ...demoMembersApi, ...demoMemberExtras },
  health: { ...demoHealthApi, ...demoHealthExtras },
  privacy: demoPrivacyApi,
  plans: demoPlansApi,
  memberships: demoMembershipsApi,
  payments: { ...demoPaymentsApi, ...demoPaymentExtras(demoPaymentsApi.reverse) },
  invoices: { ...demoInvoicesApi, ...demoInvoiceExtras(demoInvoicesApi.cancel) },
  staff: { ...demoStaffApi, ...demoStaffExtras },
  attendance: { ...demoAttendanceApi, ...demoAttendanceExtras },
  tasks: demoTasksApi,
  notifications: { ...demoNotificationsApi, ...demoNotificationExtras },
  reports: demoReportsApi,
  settings: { ...demoSettingsApi, ...demoSettingsExtras },
  memberPortal: { ...demoMemberPortalApi, ...demoPortalPrivacy },
  coupons: demoCouponsApi,
  upi: createDemoUpiApi({ quoteCoupon: (request) => demoCouponsApi.quote(request) }),
  publicSite: demoPublicSiteApi,
  whatsapp: demoWhatsappApi,
  invoiceShare: demoInvoiceShareApi,
  imports: demoImportsApi,
  payroll: demoPayrollApi,
  timetable: demoTimetableApi,
  body: demoBodyApi,
  goals: demoGoalsApi,
  activity: demoActivityApi,
  photos: demoPhotosApi,
};

export { DEMO_CREDENTIALS, resetDemoDb } from './store';
