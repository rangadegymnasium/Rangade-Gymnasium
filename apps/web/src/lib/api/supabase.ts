import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { supabaseSessionStorage } from '@/app/session-storage';
import { formatINRPlain } from '@/lib/money';
import { ApiError, type ApiErrorCode } from '@/lib/api/errors';
import { toAuthApiError } from '@/lib/api/auth-errors';
import { toFunctionApiError, toMemberSignInError } from '@/lib/api/function-errors';
import { createSupabaseCouponsApi } from '@/lib/api/modules/coupons';
import { createSupabaseImportsApi } from '@/lib/api/modules/imports';
import { createSupabaseUpiApi } from '@/lib/api/modules/upi';
import { createSupabasePayrollApi } from '@/lib/api/modules/payroll';
import { createSupabaseTimetableApi } from '@/lib/api/modules/timetable';
import { createSupabaseBodyApi } from '@/lib/api/modules/body';
import { createSupabaseActivityApi } from '@/lib/api/modules/activity';
import { createSupabaseGoalsApi } from '@/lib/api/modules/goals';
import { createSupabasePublicSiteApi } from '@/lib/api/modules/public-site';
import { createSupabasePhotosApi } from '@/lib/api/modules/photos';
import { createSupabaseInvoiceShareApi, createSupabaseWhatsappApi } from '@/lib/api/modules/whatsapp';
import type { AdjustmentFilters, AppApi, DispatchResult, PrivacyRequestFilters, SecurityEventFilters, GymUpdateInput, MemberProfileUpdate, NotificationPreferenceInput, PdfResult, ReportFilters, SchedulerResult, TaskInput } from '@/lib/api/types';
import type {
  AccountStatusResult,
  AttendanceManualInput,
  AttendanceSettings,
  AttendanceToday,
  HealthAccessLogEntry,
  InvoiceAdjustment,
  InvoiceAdjustmentInput,
  MemberNote,
  PaymentReviewItem,
  PrivacyRequest,
  RolePermissions,
  SecurityEvent,
  StaffMemberSummary,
  StatusRefreshResult,
  AttendanceCorrectionInput,
  AttendanceMonthSummary,
  AttendanceRecord,
  AuthSessionState,
  CreateMemberInput,
  DashboardData,
  Gym,
  HealthDeclaration,
  HealthDeclarationInput,
  IntegrationStatus,
  Invoice,
  InvoiceFilters,
  Member,
  MemberDetail,
  MemberDuplicate,
  MemberFilters,
  MemberListItem,
  MemberPortalSummary,
  MemberStatus,
  Membership,
  MembershipDatesInput,
  MembershipInput,
  MembershipPlan,
  NotificationAttempt,
  NotificationFilters,
  NotificationOutboxItem,
  NotificationPreferences,
  NotificationTemplate,
  Paged,
  Payment,
  PaymentFilters,
  PaymentInput,
  PlanInput,
  ReminderRule,
  ReportResult,
  ReportType,
  StaffInput,
  StaffProfile,
  Task,
  TaskStatus,
  AttendanceCorrectionEntry,
  PausedMember,
} from '@/types/domain';
import { authEmailFromIdentifier, isNameIdentifier, normaliseMobile, passwordProblem } from '@/lib/login-id';

const API_ERROR_CODES: ApiErrorCode[] = [
  'UNAUTHENTICATED', 'FORBIDDEN', 'NOT_FOUND', 'VALIDATION', 'DUPLICATE_MEMBER',
  'CONFLICT', 'PROVIDER_ERROR', 'NOT_CONFIGURED', 'RATE_LIMITED', 'UNKNOWN',
];

let client: SupabaseClient | null = null;

function getClient(): SupabaseClient {
  if (client) return client;
  const url = import.meta.env.VITE_SUPABASE_URL?.trim();
  const publishableKey = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY?.trim();
  if (!url || !publishableKey) {
    throw new ApiError('NOT_CONFIGURED', 'Supabase is not configured. Set VITE_SUPABASE_URL and VITE_SUPABASE_PUBLISHABLE_KEY.');
  }
  try {
    client = createClient(url, publishableKey, {
      // Native builds keep the session in Keychain/Keystore; web uses localStorage.
      auth: { autoRefreshToken: true, detectSessionInUrl: true, persistSession: true, storage: supabaseSessionStorage },
      global: { headers: { 'X-Client-Info': 'rangade-gymnasium-web' } },
    });
    return client;
  } catch (error) {
    throw new ApiError('NOT_CONFIGURED', 'The Supabase URL or publishable key is invalid.', { details: error });
  }
}

function toApiError(error: unknown): ApiError {
  if (error instanceof ApiError) return error;
  const candidate = error as { code?: string; message?: string; hint?: string; details?: unknown; context?: unknown } | null;
  const rawCode = candidate?.message ?? candidate?.code ?? 'UNKNOWN';
  const code = API_ERROR_CODES.includes(rawCode as ApiErrorCode) ? rawCode as ApiErrorCode : 'UNKNOWN';
  const message = candidate?.hint || candidate?.message || 'The request could not be completed.';
  return new ApiError(code, message, { details: candidate?.details ?? candidate?.context });
}

async function rpc<T>(name: string, args: Record<string, unknown> = {}): Promise<T> {
  const { data, error } = await getClient().rpc(name, args);
  if (error) throw toApiError(error);
  return data as T;
}

async function invoke<T>(name: string, body: Record<string, unknown>): Promise<T> {
  const { data, error } = await getClient().functions.invoke(name, { body });
  // supabase-js only says "Edge Function returned a non-2xx status code": read the function's own message.
  if (error) throw await toFunctionApiError(error);
  return data as T;
}

// Keeps extra keys the RPC returns with the page (payments/invoices `totals`).
function asPaged<T>(value: unknown): Paged<T> {
  const page = (value ?? {}) as Paged<T>;
  return { ...page, rows: page.rows ?? [], total: page.total ?? 0, page: page.page ?? 1, page_size: page.page_size ?? 20 };
}

const REPORT_EXPORT_CHUNK = 2000;

/** Every row of a report, fetched in database-paged chunks (one undated report can be several MB). */
async function fullReport(type: ReportType, filters: ReportFilters): Promise<ReportResult> {
  const { limit: _limit, offset: _offset, ...rest } = filters;
  const first = await rpc<ReportResult>('report_run', { p_type: type, p_filters: { ...rest, limit: REPORT_EXPORT_CHUNK, offset: 0 } });
  // A server without paging ignores limit and returns everything at once.
  if (typeof first.total_rows !== 'number') return first;
  const rows = [...first.rows];
  while (rows.length < first.total_rows) {
    const page = await rpc<ReportResult>('report_run', { p_type: type, p_filters: { ...rest, limit: REPORT_EXPORT_CHUNK, offset: rows.length } });
    if (page.rows.length === 0) break;
    rows.push(...page.rows);
  }
  return { ...first, rows, total_rows: rows.length, offset: 0, limit: null };
}

function csvCell(value: unknown): string {
  let text = value == null ? '' : String(value);
  // Prevent spreadsheet formula execution for user-controlled values.
  if (/^[\s\u0000-\u001f]*[=+@\-]/.test(text)) text = `'${text}`;
  return `"${text.replaceAll('"', '""')}"`;
}

async function bootstrapSession(): Promise<AuthSessionState> {
  const { data: sessionData, error: sessionError } = await getClient().auth.getSession();
  if (sessionError) throw toApiError(sessionError);
  if (!sessionData.session) return { user: null, gym: null, member: null, staff: null };
  const state = await rpc<AuthSessionState>('app_bootstrap');
  if (!state) return { user: null, gym: null, member: null, staff: null };
  if (state.user && state.user.avatar_url === undefined) {
    // app_bootstrap does not return the photo: read it from the user's own profile row (RLS: id = auth.uid()).
    try {
      const { data } = await getClient().from('profiles').select('avatar_url').eq('id', state.user.id).maybeSingle();
      state.user = { ...state.user, avatar_url: (data as { avatar_url?: string | null } | null)?.avatar_url ?? null };
    } catch {
      state.user = { ...state.user, avatar_url: null };
    }
  }
  return state;
}

async function membershipById(id: string): Promise<Membership> {
  return rpc<Membership>('membership_get', { p_membership_id: id });
}

/** Members sign in with their registered full name: the server finds (or first creates) their login's Auth email. */
async function resolveMemberLoginEmail(fullName: string, password: string): Promise<string> {
  const { data, error } = await getClient().functions.invoke('member-sign-in', {
    body: { action: 'resolve', full_name: fullName.trim().replace(/\s+/g, ' '), password },
  });
  if (error) throw await toMemberSignInError(error);
  const email = (data as { email?: unknown } | null)?.email;
  if (typeof email !== 'string' || !email.includes('@')) throw new ApiError('UNAUTHENTICATED', 'The name or password is incorrect.');
  return email;
}

export const supabaseApi: AppApi = {
  mode: 'supabase',

  auth: {
    async signIn(identifier, password) {
      // Members sign in with their registered full name (resolved by the member-sign-in edge function); staff with
      // their mobile number; the owner/admin with email (lib/login-id.ts).
      const byName = isNameIdentifier(identifier);
      // A member's first password is their mobile number, stored as the bare 10 digits: "+91 98765 43210" or
      // "98765-43210" typed on the name sign-in means the same password.
      if (byName && /^[\d\s+()-]+$/.test(password)) password = normaliseMobile(password) ?? password;
      const email = byName
        ? await resolveMemberLoginEmail(identifier, password)
        : authEmailFromIdentifier(identifier);
      if (!email) throw new ApiError('VALIDATION', 'Enter your full name, 10-digit mobile number or email address.');
      const { error } = await getClient().auth.signInWithPassword({ email, password });
      if (error) {
        // Server-side audit of the failure (hashed address, rate-capped). Never
        // blocks or changes the user-facing error.
        void getClient().rpc('auth_login_failure_record', {
          p_email: email, p_reason: error.code ?? error.status?.toString() ?? 'invalid_credentials',
        }).then(() => undefined, () => undefined);
        throw toAuthApiError(error);
      }
      try {
        const state = await bootstrapSession();
        if (!state.user) throw new ApiError('FORBIDDEN', 'This account is not linked to an active Rangade Gymnasium profile.');
        return state.user;
      } catch (error) {
        await getClient().auth.signOut();
        throw toApiError(error);
      }
    },
    async signOut() {
      const { error } = await getClient().auth.signOut();
      if (error) throw toAuthApiError(error);
    },
    async getCurrentUser() {
      return (await bootstrapSession()).user;
    },
    async requestPasswordReset(email) {
      if (!email.includes('@')) {
        throw new ApiError('VALIDATION', 'Mobile-number logins are reset by the gym. Ask the front desk for a new password.');
      }
      // Members may reset with the email they gave the gym: the member-sign-in function prepares that member's login
      // for an email reset first. It always answers ok (no account-existence signal); its failure never blocks the reset.
      await getClient().functions.invoke('member-sign-in', { body: { action: 'reset', email: email.trim() } }).catch(() => undefined);
      const redirectTo = `${window.location.origin}/reset-password`;
      const { error } = await getClient().auth.resetPasswordForEmail(email.trim(), { redirectTo });
      if (error) throw toAuthApiError(error);
    },
    async updatePassword(password) {
      const { error } = await getClient().auth.updateUser({ password });
      if (error) throw toAuthApiError(error);
      // End sessions on other devices after a password change.
      await getClient().auth.signOut({ scope: 'others' }).catch(() => undefined);
    },
    async changePassword(currentPassword, newPassword) {
      const problem = passwordProblem(newPassword);
      if (problem) throw new ApiError('VALIDATION', problem);
      const { data } = await getClient().auth.getUser();
      const email = data.user?.email;
      if (!email) throw new ApiError('UNAUTHENTICATED', 'Sign in again to change your password.');
      const state = await bootstrapSession();
      if (state.user?.role === 'staff') throw new ApiError('FORBIDDEN', 'Staff passwords are set by the gym admin.');
      // Confirm the current password (also makes the session "recent" for Auth's secure password change).
      const { error: verifyError } = await getClient().auth.signInWithPassword({ email, password: currentPassword });
      if (verifyError) throw new ApiError('VALIDATION', 'Your current password is incorrect.');
      const { error } = await getClient().auth.updateUser({ password: newPassword });
      if (error) throw toAuthApiError(error);
      await getClient().auth.signOut({ scope: 'others' }).catch(() => undefined);
    },
    async setPreferredLanguage(language) {
      await rpc('profile_set_language', { p_language: language });
    },
    async refreshSession() {
      const { error } = await getClient().auth.refreshSession();
      if (error) throw toAuthApiError(error);
    },
    onAuthStateChange(callback) {
      try {
        const { data } = getClient().auth.onAuthStateChange(() => {
          // Defer network work until after Supabase releases its auth lock.
          window.setTimeout(callback, 0);
        });
        return () => data.subscription.unsubscribe();
      } catch {
        return () => undefined;
      }
    },
  },

  bootstrap: bootstrapSession,
  dashboard: () => rpc<DashboardData>('dashboard_data'),

  members: {
    async list(filters: MemberFilters) { return asPaged<MemberListItem>(await rpc('members_list', { p_filters: filters })); },
    get(id: string) { return rpc<MemberDetail>('member_get', { p_member_id: id }); },
    async create(input: CreateMemberInput) {
      let authUserId: string | undefined;
      const { login_password: loginPassword, ...memberInput } = input;
      if (input.create_login) {
        // No password: the server uses the member's mobile number (owner decision 2026-12-05).
        const account = await invoke<{ user_id: string }>('admin-user', {
          action: 'create_login', role: 'member', mobile: input.phone, phone: input.phone, display_name: input.full_name,
          ...(loginPassword ? { password: loginPassword } : {}),
        });
        authUserId = account.user_id;
      }
      try {
        const payload = await rpc<{ member: Member; duplicates: MemberDuplicate[] }>('member_create', {
          p_payload: { ...memberInput, ...(authUserId ? { auth_user_id: authUserId } : {}) },
        });
        if (authUserId) await invoke('admin-user', { action: 'activate', user_id: authUserId, role: 'member' });
        return payload;
      } catch (error) {
        if (authUserId) await invoke('admin-user', { action: 'delete_unlinked', user_id: authUserId }).catch(() => undefined);
        throw error;
      }
    },
    update(id: string, input: Partial<CreateMemberInput> & { status?: MemberStatus }) {
      return rpc<Member>('member_update', { p_member_id: id, p_payload: input });
    },
    async deactivate(id: string, reason: string) { await rpc('member_deactivate', { p_member_id: id, p_reason: reason }); },
    duplicates(phone: string, excludeId?: string) { return rpc<MemberDuplicate[]>('members_duplicates', { p_phone: phone, p_exclude: excludeId ?? null }); },
    async merge(sourceId: string, targetId: string, reason: string) { await rpc('member_merge', { p_source_id: sourceId, p_target_id: targetId, p_reason: reason }); },
    notes: (memberId: string, includeArchived = false) => rpc<MemberNote[]>('member_notes_list', { p_member_id: memberId, p_include_archived: includeArchived }),
    addNote: (memberId: string, body: string, category = 'general') => rpc<MemberNote>('member_note_add', { p_member_id: memberId, p_body: body, p_category: category }),
    archiveNote: (noteId: string, reason?: string) => rpc<MemberNote>('member_note_archive', { p_note_id: noteId, p_reason: reason ?? null }),
    staffSummary: (memberId: string) => rpc<StaffMemberSummary>('staff_member_summary', { p_member_id: memberId }),
    createLogin: (memberId: string, password?: string) =>
      invoke<{ member_id: string; user_id: string }>('admin-user', { action: 'create_member_login', member_id: memberId, ...(password ? { password } : {}) }),
    async setLoginPassword(userId: string, password?: string) {
      await invoke('admin-user', { action: 'set_password', user_id: userId, ...(password ? { password } : { reset_to_mobile: true }) });
    },
  },

  health: {
    list(memberId: string) { return rpc<HealthDeclaration[]>('health_list', { p_member_id: memberId }); },
    submit(memberId: string, input: HealthDeclarationInput) { return rpc<HealthDeclaration>('health_declaration_submit', { p_member_id: memberId, p_payload: input }); },
    accessLog: (memberId?: string) => rpc<HealthAccessLogEntry[]>('health_access_log_list', { p_member_id: memberId ?? null }),
    flagForReview: async (declarationId: string, reason: string) => {
      await rpc('health_declaration_flag', { p_declaration_id: declarationId, p_reason: reason });
    },
    markReviewed: async (declarationId: string, note?: string) => {
      await rpc('health_declaration_mark_reviewed', { p_declaration_id: declarationId, p_note: note ?? null });
    },
  },

  privacy: {
    list: (filters: PrivacyRequestFilters = {}) => rpc<PrivacyRequest[]>('privacy_requests_list', { p_filters: filters }),
    create: (memberId, type, details) => rpc<PrivacyRequest>('privacy_request_create', { p_member_id: memberId, p_type: type, p_details: details }),
    resolve: (id, status, note) => rpc<PrivacyRequest>('privacy_request_resolve', { p_request_id: id, p_status: status, p_note: note }),
  },

  plans: {
    async list(includeInactive = false) {
      let query = getClient().from('membership_plans').select('*').order('price_minor', { ascending: true });
      if (!includeInactive) query = query.eq('is_active', true);
      const { data, error } = await query;
      if (error) throw toApiError(error);
      return (data ?? []) as MembershipPlan[];
    },
    save(input: PlanInput, id?: string) { return rpc<MembershipPlan>('plan_save', { p_payload: { ...input, ...(id ? { id } : {}) } }); },
    async deactivate(id: string) { await rpc('plan_deactivate', { p_plan_id: id, p_reason: 'Plan deactivated from membership settings.' }); },
  },

  memberships: {
    async list(filters) { return asPaged<Membership>(await rpc('membership_list', { p_filters: filters })); },
    forMember(memberId: string) { return rpc<Membership[]>('memberships_for_member', { p_member_id: memberId }); },
    async create(input: MembershipInput) {
      const created = await rpc<{ id: string }>('membership_create', { p_payload: input });
      return membershipById(created.id);
    },
    async renew(id: string, input: Omit<MembershipInput, 'member_id'>) {
      const created = await rpc<{ id: string }>('membership_renew', { p_membership_id: id, p_payload: input });
      return membershipById(created.id);
    },
    async freeze(id: string, freezeStart: string, freezeEnd: string, reason: string) {
      await rpc('membership_freeze', { p_membership_id: id, p_start: freezeStart, p_end: freezeEnd, p_reason: reason });
      return membershipById(id);
    },
    async extend(id: string, days: number, reason: string, amountMinor: number, discountMinor = 0) {
      await rpc('membership_extend', { p_membership_id: id, p_days: days, p_reason: reason, p_amount_minor: amountMinor, p_discount_minor: discountMinor });
      return membershipById(id);
    },
    async setHold(id: string, onHold: boolean, reason: string) {
      await rpc('membership_set_hold', { p_membership_id: id, p_on_hold: onHold, p_reason: reason });
      return membershipById(id);
    },
    changeDates(id: string, input: MembershipDatesInput) {
      return rpc<Membership>('membership_change_dates', { p_membership_id: id, p_payload: input });
    },
  },

  payments: {
    async list(filters: PaymentFilters) { return asPaged<Payment>(await rpc('payments_list', { p_filters: filters })); },
    record(input: PaymentInput) { return rpc<Payment>('payment_record', { p_payload: input }); },
    reverse(id: string, reason: string) { return rpc<Payment>('payment_reverse', { p_payment_id: id, p_reason: reason }); },
    async receiptPdf(id: string): Promise<PdfResult> {
      const receipt = await rpc<{
        gym: Gym;
        payment: Payment;
        invoice: Invoice | null;
        member: Pick<Member, 'full_name' | 'member_code' | 'phone' | 'email' | 'address'>;
      }>('receipt_get', { p_payment_id: id });
      const { buildReceiptPdf } = await import('@/lib/pdf/receipt-pdf');
      const bytes = await buildReceiptPdf(receipt);
      const receiptNumber = receipt.payment.receipt_no?.replaceAll('/', '-') ?? id;
      return { blob: new Blob([bytes as unknown as BlobPart], { type: 'application/pdf' }), filename: `${receiptNumber}.pdf` };
    },
    flagDispute: (id: string, reason: string) => rpc<Payment>('payment_flag_dispute', { p_payment_id: id, p_reason: reason }),
    resolveDispute: (id, resolution, note) => rpc<Payment>('payment_dispute_resolve', { p_payment_id: id, p_resolution: resolution, p_note: note }),
    reviewQueue: () => rpc<PaymentReviewItem[]>('payments_review_queue'),
  },

  invoices: {
    async list(filters: InvoiceFilters) { return asPaged<Invoice>(await rpc('invoices_list', { p_filters: filters })); },
    get(id: string) { return rpc<Invoice>('invoice_get', { p_invoice_id: id }); },
    async pdf(id: string): Promise<PdfResult> {
      const [invoice, payments, session] = await Promise.all([
        rpc<Invoice>('invoice_get', { p_invoice_id: id }),
        rpc<Payment[]>('invoice_payments', { p_invoice_id: id }),
        bootstrapSession(),
      ]);
      if (!session.gym) throw new ApiError('NOT_FOUND', 'Gym details are unavailable for this invoice.');
      const { buildInvoicePdf } = await import('@/lib/pdf/invoice-pdf');
      const bytes = await buildInvoicePdf({ gym: session.gym, invoice, payments });
      return { blob: new Blob([bytes as unknown as BlobPart], { type: 'application/pdf' }), filename: `${invoice.invoice_no.replaceAll('/', '-')}.pdf` };
    },
    cancel(id: string, reason: string) { return rpc<Invoice>('invoice_cancel', { p_invoice_id: id, p_reason: reason }); },
    adjustments: (invoiceId: string) => rpc<InvoiceAdjustment[]>('invoice_adjustments_list', { p_filters: { invoice_id: invoiceId } }),
    createAdjustment: (input: InvoiceAdjustmentInput) => rpc<InvoiceAdjustment>('invoice_adjustment_create', {
      p_invoice_id: input.invoice_id, p_type: input.adjustment_type, p_amount_minor: input.amount_minor, p_reason: input.reason,
    }),
    adjustmentsList: (filters: AdjustmentFilters = {}) => rpc<InvoiceAdjustment[]>('invoice_adjustments_list', { p_filters: filters }),
  },

  staff: {
    list: () => rpc<StaffProfile[]>('staff_list'),
    async create(input: StaffInput) {
      const { password, ...staffInput } = input;
      if (!password) throw new ApiError('VALIDATION', 'Set a password for the staff login.');
      const account = await invoke<{ user_id: string }>('admin-user', {
        action: 'create_login', role: 'staff', mobile: input.phone, phone: input.phone, password, display_name: input.full_name,
      });
      try {
        const staff = await rpc<StaffProfile>('staff_create', { p_payload: { ...staffInput, create_login: true, user_id: account.user_id } });
        await invoke('admin-user', { action: 'activate', user_id: account.user_id, role: 'staff' });
        return staff;
      } catch (error) {
        await invoke('admin-user', { action: 'delete_unlinked', user_id: account.user_id }).catch(() => undefined);
        throw error;
      }
    },
    update(id: string, input: Omit<StaffInput, 'create_login'>) { return rpc<StaffProfile>('staff_update', { p_staff_id: id, p_payload: input }); },
    async deactivate(id: string, reason: string) { await rpc('staff_deactivate', { p_staff_id: id, p_reason: reason }); },
    // Goes through the admin-user function so Auth bans the login and live
    // sessions are revoked, not only the database status.
    setAccountStatus: (userId, status, reason) => invoke<AccountStatusResult>('admin-user', { action: 'set_status', user_id: userId, status, reason }),
    updatePermissions: (userId: string, permissions: Partial<RolePermissions>, reason?: string) =>
      rpc<{ user_id: string; permissions: Partial<RolePermissions> }>('user_role_update_permissions',
        reason === undefined
          ? { p_user_id: userId, p_permissions: permissions }
          : { p_user_id: userId, p_permissions: permissions, p_reason: reason }),
    async setLoginPassword(userId: string, password: string) { await invoke('admin-user', { action: 'set_password', user_id: userId, password }); },
    revokeSessions: (userId: string) => invoke<{ user_id: string; sessions_revoked: boolean }>('admin-user', { action: 'revoke_sessions', user_id: userId }),
  },

  attendance: {
    today: () => rpc<AttendanceToday>('attendance_today'),
    checkIn: () => rpc<AttendanceRecord>('attendance_check_in'),
    checkOut: () => rpc<AttendanceRecord>('attendance_check_out'),
    history: (staffId?: string, from?: string, to?: string) => rpc<AttendanceRecord[]>('attendance_history', { p_staff_id: staffId ?? null, p_from: from ?? null, p_to: to ?? null }),
    daily: (date: string) => rpc<AttendanceRecord[]>('attendance_daily', { p_date: date }),
    monthly: (month: string, staffId?: string) => rpc<AttendanceMonthSummary[]>('attendance_monthly', { p_month: month, p_staff_id: staffId ?? null }),
    mySummary: (month: string) => rpc<AttendanceMonthSummary | null>('attendance_my_summary', { p_month: month }),
    correct(input: AttendanceCorrectionInput) {
      return rpc<AttendanceRecord>('attendance_correct', {
        p_attendance_id: input.attendance_id,
        p_check_in: input.check_in_at ?? null,
        p_check_out: input.check_out_at ?? null,
        p_status: input.status,
        p_reason: input.reason,
      });
    },
    exceptions: (date?: string) => rpc<AttendanceRecord[]>('attendance_exceptions', date ? { p_date: date } : {}),
    settings: () => rpc<AttendanceSettings>('attendance_settings_get'),
    saveSettings: (input: Partial<AttendanceSettings>) => rpc<AttendanceSettings>('attendance_settings_save', { p_settings: input }),
    createManual: (input: AttendanceManualInput) => rpc<AttendanceRecord>('attendance_record_create_manual', {
      p_staff_id: input.staff_id, p_date: input.attendance_date, p_status: input.status,
      p_check_in: input.check_in_at ?? null, p_check_out: input.check_out_at ?? null, p_reason: input.reason,
    }),
    corrections: (attendanceId: string) => rpc<AttendanceCorrectionEntry[]>('attendance_corrections_list', { p_attendance_id: attendanceId }),
  },

  tasks: {
    list: (filters = {}) => rpc<Task[]>('task_list', { p_filters: filters }),
    create: (input: TaskInput) => rpc<Task>('task_create', { p_payload: input }),
    updateStatus: (id: string, status: TaskStatus) => rpc<Task>('task_update_status', { p_task_id: id, p_status: status }),
    reschedule: (id: string, dueDate: string, reason: string) => rpc<Task>('task_reschedule', { p_task_id: id, p_due_date: dueDate, p_reason: reason }),
    escalate: (id: string, reason: string) => rpc<Task>('task_escalate', { p_task_id: id, p_reason: reason }),
  },

  notifications: {
    async list(filters: NotificationFilters) { return asPaged<NotificationOutboxItem>(await rpc('notifications_list', { p_filters: filters })); },
    attempts: (outboxId: string) => rpc<NotificationAttempt[]>('notification_attempts', { p_outbox_id: outboxId }),
    templates: () => rpc<NotificationTemplate[]>('notification_templates_list'),
    saveTemplate: (template: NotificationTemplate) => rpc<NotificationTemplate>('notification_template_save', { p_payload: template }),
    async verifyWhatsappTemplate(id: string) { await invoke('verify-whatsapp-template', { template_id: id }); },
    preferences: (memberId: string) => rpc<NotificationPreferences>('notification_preferences_get', { p_member_id: memberId }),
    savePreferences: (memberId: string, input: NotificationPreferenceInput) => rpc<NotificationPreferences>('notification_preferences_save', { p_member_id: memberId, p_payload: input }),
    async pauseMember(memberId: string, until: string, reason: string) { await rpc('notification_pause', { p_member_id: memberId, p_until: until, p_reason: reason }); },
    async resumeMember(memberId: string) { await rpc('notification_resume', { p_member_id: memberId }); },
    rules: () => rpc<ReminderRule[]>('reminder_rules_list'),
    saveRule: (rule: ReminderRule) => rpc<ReminderRule>('reminder_rule_save', { p_payload: rule }),
    async runScheduler() { return rpc<SchedulerResult>('reminder_schedule', { p_today: null }); },
    async dispatchDue() { return invoke<DispatchResult>('dispatch-notifications', { action: 'dispatch' }); },
    async retry(id: string) { await rpc('notification_retry', { p_outbox_id: id }); },
    async cancel(id: string, reason: string) { await rpc('notification_cancel', { p_outbox_id: id, p_reason: reason }); },
    refreshStatuses: () => rpc<StatusRefreshResult>('membership_status_refresh', { p_today: null }),
    pausedMembers: () => rpc<PausedMember[]>('notification_paused_members'),
  },

  reports: {
    run: (type: ReportType, filters: ReportFilters) => rpc<ReportResult>('report_run', { p_type: type, p_filters: filters }),
    async exportCsv(type: ReportType, filters: ReportFilters) {
      const result = await fullReport(type, filters);
      await rpc('report_export_log', { p_type: type, p_filters: filters, p_rows: result.rows.length, p_format: 'csv' });
      const headers = result.columns.map((column) => column.label);
      const rows = result.rows.map((row) => result.columns.map((column) => {
        const value = row[column.key];
        return csvCell(value !== null && value !== undefined && value !== '' && column.format === 'money' ? formatINRPlain(Number(value)) : value);
      }));
      return {
        filename: `${type.replaceAll('_', '-')}-${new Date().toISOString().slice(0, 10)}.csv`,
        content: `\ufeff${[headers.map(csvCell), ...rows].map((row) => row.join(',')).join('\r\n')}`,
      };
    },
    async exportPdf(type: ReportType, filters: ReportFilters) {
      const result = await fullReport(type, filters);
      if (result.columns.length === 0) throw new ApiError('VALIDATION', 'This report has no columns to export.');
      await rpc('report_export_log', { p_type: type, p_filters: filters, p_rows: result.rows.length, p_format: 'pdf' });
      const { buildReportPdf } = await import('@/lib/pdf/report-pdf');
      const bytes = await buildReportPdf(result);
      return {
        filename: `${type.replaceAll('_', '-')}-${new Date().toISOString().slice(0, 10)}.pdf`,
        blob: new Blob([bytes as unknown as BlobPart], { type: 'application/pdf' }),
      };
    },
  },

  settings: {
    gym: () => rpc<Gym>('settings_gym'),
    updateGym: (input: GymUpdateInput) => rpc<Gym>('settings_update', { p_payload: input }),
    integrations: () => invoke<IntegrationStatus>('integration-status', {}),
    async audit(filters) { return asPaged<import('@/types/domain').AuditLog>(await rpc('settings_audit', { p_filters: filters })); },
    securityEvents: (filters: SecurityEventFilters = {}) => rpc<SecurityEvent[]>('security_events_list', { p_filters: filters }),
  },

  memberPortal: {
    summary: () => rpc<MemberPortalSummary>('member_portal_summary'),
    membershipHistory: () => rpc<Membership[]>('member_portal_history'),
    payments: () => rpc<Payment[]>('member_portal_payments'),
    invoices: () => rpc<Invoice[]>('member_portal_invoices'),
    notifications: () => rpc<NotificationOutboxItem[]>('member_portal_notifications'),
    async updateProfile(input: MemberProfileUpdate) { await rpc('member_portal_update_profile', { p_payload: input }); },
    async updatePreferences(input: NotificationPreferenceInput) { await rpc('member_portal_update_preferences', { p_payload: input }); },
    requestRenewal: (message: string) => rpc<Task>('member_portal_request_renewal', { p_message: message }),
    supportRequest: (subject: string, message: string) => rpc<Task>('member_portal_support_request', { p_subject: subject, p_message: message }),
    privacyRequests: () => rpc<PrivacyRequest[]>('member_portal_privacy_requests'),
    submitPrivacyRequest: (type, details) => rpc<PrivacyRequest>('member_portal_privacy_submit', { p_type: type, p_details: details }),
  },

  coupons: createSupabaseCouponsApi(rpc),
  upi: createSupabaseUpiApi(rpc),
  publicSite: createSupabasePublicSiteApi(rpc),
  whatsapp: createSupabaseWhatsappApi(rpc),
  invoiceShare: createSupabaseInvoiceShareApi(rpc),
  imports: createSupabaseImportsApi(rpc),
  payroll: createSupabasePayrollApi(rpc, async () => (await bootstrapSession()).gym),
  timetable: createSupabaseTimetableApi(rpc),
  body: createSupabaseBodyApi(rpc),
  goals: createSupabaseGoalsApi(rpc),
  activity: createSupabaseActivityApi(rpc),
  photos: createSupabasePhotosApi(rpc, getClient),
};
