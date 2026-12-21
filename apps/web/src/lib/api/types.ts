import type { CouponsApi } from '@/lib/api/modules/coupons';
import type { ImportsApi } from '@/lib/api/modules/imports';
import type { UpiApi } from '@/types/upi';
import type { PayrollApi } from '@/types/payroll';
import type { TimetableApi } from '@/types/timetable';
import type { BodyApi } from '@/types/body';
import type { ActivityApi } from '@/types/activity';
import type { GoalsApi } from '@/types/goals';
import type { PublicSiteApi } from '@/types/public-site';
import type { PhotosApi } from '@/types/photos';
import type { InvoiceShareApi, WhatsappApi } from '@/types/whatsapp';
import type {
  AccountStatus,
  AccountStatusResult,
  AttendanceCorrectionInput,
  AttendanceManualInput,
  AttendanceSettings,
  AttendanceToday,
  HealthAccessLogEntry,
  InvoiceAdjustment,
  InvoiceAdjustmentInput,
  InvoiceAdjustmentType,
  MemberNote,
  MemberNoteCategory,
  PaymentDisputeResolution,
  PaymentReviewItem,
  PrivacyRequest,
  PrivacyRequestStatus,
  PrivacyRequestType,
  RolePermissions,
  SecurityEvent,
  SecurityEventType,
  StaffMemberSummary,
  StatusRefreshResult,
  AttendanceMonthSummary,
  AttendanceCorrectionEntry,
  AuditFilters,
  InvoiceTotals,
  MembershipFilters,
  PausedMember,
  PaymentTotals,
  AttendanceRecord,
  AuthUser,
  AuditLog,
  AuthSessionState,
  CreateMemberInput,
  DashboardData,
  Gym,
  GymSettings,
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
  TaskPriority,
  TaskStatus,
  TaskType,
} from '@/types/domain';

export interface ReportFilters {
  from?: string;
  to?: string;
  member_id?: string;
  plan_id?: string;
  status?: string;
  mode?: string;
  month?: string;
  staff_id?: string;
  /** Page the rows in the database (1-5000); totals and total_rows still cover every matching row. */
  limit?: number;
  offset?: number;
}

export interface TaskListFilters {
  /** 'active' = open, in progress or escalated. */
  status?: TaskStatus | 'all' | 'active';
  member_id?: string;
  assigned_to?: string;
  task_type?: TaskType | 'all';
  /** With status 'all': closed tasks from the last N days (server default 90). */
  closed_days?: number;
  /** Server default 500, at most 1000. */
  limit?: number;
  offset?: number;
}

export interface PdfResult {
  blob: Blob;
  filename: string;
}

export interface SchedulerResult {
  queued: number;
  cancelled: number;
  suppressed: number;
  /** 7-day rejoining follow-up tasks created in this run. */
  tasks_created?: number;
  business_date?: string;
}

export interface DispatchResult {
  sent: number;
  failed: number;
  suppressed: number;
  /** True when MESSAGING_MODE is disabled: nothing was claimed. */
  disabled?: boolean;
}

export interface AdjustmentFilters {
  invoice_id?: string;
  member_id?: string;
  type?: InvoiceAdjustmentType | 'all';
  from?: string;
  to?: string;
}

export interface PrivacyRequestFilters {
  /** 'pending' = open or in progress. */
  status?: PrivacyRequestStatus | 'pending' | 'all';
  member_id?: string;
}

export interface SecurityEventFilters {
  event_type?: SecurityEventType | 'all';
  limit?: number;
}

export interface TaskInput {
  member_id: string;
  membership_id?: string | null;
  task_type: TaskType;
  title: string;
  description?: string;
  due_date: string;
  priority?: TaskPriority;
  assigned_to?: string | null;
}

export interface NotificationPreferenceInput {
  whatsapp_enabled: boolean;
  email_enabled: boolean;
  service_updates: boolean;
  payment_reminders: boolean;
  rejoining_marketing: boolean;
}

export interface MemberProfileUpdate {
  email?: string;
  address?: string;
  emergency_contact_name: string;
  emergency_contact_phone: string;
  preferred_channel: 'whatsapp' | 'email' | 'sms' | 'none';
}

export interface GymUpdateInput {
  legal_name: string;
  display_name: string;
  address_line1: string;
  address_line2?: string;
  city: string;
  state: string;
  postal_code: string;
  phone: string;
  email: string;
  gst_enabled: boolean;
  gstin?: string;
  gst_rate_bps: number;
  invoice_prefix: string;
  settings: Partial<GymSettings>;
}

export interface AppApi {
  mode: 'supabase' | 'demo';
  auth: {
    signIn(email: string, password: string): Promise<AuthUser>;
    signOut(): Promise<void>;
    getCurrentUser(): Promise<AuthUser | null>;
    requestPasswordReset(email: string): Promise<void>;
    updatePassword(password: string): Promise<void>;
    /** Members (and the admin) change their own password after confirming the current one. Staff passwords are set only by the admin. */
    changePassword(currentPassword: string, newPassword: string): Promise<void>;
    /** Saves the signed-in user's app language to their own profile (profile_set_language, 11.12). */
    setPreferredLanguage(language: 'en' | 'hi' | 'mr'): Promise<void>;
    refreshSession(): Promise<void>;
    onAuthStateChange(callback: () => void): () => void;
  };
  bootstrap(): Promise<AuthSessionState>;
  dashboard(): Promise<DashboardData>;
  members: {
    list(filters: MemberFilters): Promise<Paged<MemberListItem>>;
    get(id: string): Promise<MemberDetail>;
    create(input: CreateMemberInput): Promise<{ member: Member; duplicates: MemberDuplicate[] }>;
    update(id: string, input: Partial<CreateMemberInput> & { status?: MemberStatus }): Promise<Member>;
    deactivate(id: string, reason: string): Promise<void>;
    duplicates(phone: string, excludeId?: string): Promise<MemberDuplicate[]>;
    merge(sourceId: string, targetId: string, reason: string): Promise<void>;
    /** Operational notes (admin + staff). */
    notes(memberId: string, includeArchived?: boolean): Promise<MemberNote[]>;
    addNote(memberId: string, body: string, category?: MemberNoteCategory): Promise<MemberNote>;
    archiveNote(noteId: string, reason?: string): Promise<MemberNote>;
    /** Staff-safe member view: no health, payment or balance data. */
    staffSummary(memberId: string): Promise<StaffMemberSummary>;
    /**
     * Admin: creates a login for an existing member. Members sign in with their full name; the password
     * defaults to their registered mobile number when omitted (owner decision 2026-12-05).
     */
    createLogin(memberId: string, password?: string): Promise<{ member_id: string; user_id: string }>;
    /** Admin: sets a new password for a member login (signs it out everywhere). Omit it to reset to their mobile number. */
    setLoginPassword(userId: string, password?: string): Promise<void>;
  };
  health: {
    list(memberId: string): Promise<HealthDeclaration[]>;
    submit(memberId: string, input: HealthDeclarationInput): Promise<HealthDeclaration>;
    /** Who viewed health declarations (admins with health access only). */
    accessLog(memberId?: string): Promise<HealthAccessLogEntry[]>;
    /** Admin/staff with health access: escalate a declaration for owner review. */
    flagForReview(declarationId: string, reason: string): Promise<void>;
    /** Admin with health access: clear the owner-review flag. */
    markReviewed(declarationId: string, note?: string): Promise<void>;
  };
  privacy: {
    list(filters?: PrivacyRequestFilters): Promise<PrivacyRequest[]>;
    create(memberId: string, type: PrivacyRequestType, details: string): Promise<PrivacyRequest>;
    resolve(id: string, status: Exclude<PrivacyRequestStatus, 'open'>, note: string): Promise<PrivacyRequest>;
  };
  plans: {
    list(includeInactive?: boolean): Promise<MembershipPlan[]>;
    save(input: PlanInput, id?: string): Promise<MembershipPlan>;
    deactivate(id: string): Promise<void>;
  };
  memberships: {
    list(filters: MembershipFilters): Promise<Paged<Membership>>;
    forMember(memberId: string): Promise<Membership[]>;
    create(input: MembershipInput): Promise<Membership>;
    renew(id: string, input: Omit<MembershipInput, 'member_id'>): Promise<Membership>;
    freeze(id: string, freezeStart: string, freezeEnd: string, reason: string): Promise<Membership>;
    extend(id: string, days: number, reason: string, amountMinor: number, discountMinor?: number): Promise<Membership>;
    setHold(id: string, onHold: boolean, reason: string): Promise<Membership>;
    /** Admin: corrects the start/end dates of one period (due date follows; issued invoices are not edited). */
    changeDates(id: string, input: MembershipDatesInput): Promise<Membership>;
  };
  payments: {
    list(filters: PaymentFilters): Promise<Paged<Payment> & { totals?: PaymentTotals }>;
    record(input: PaymentInput): Promise<Payment>;
    reverse(id: string, reason: string): Promise<Payment>;
    receiptPdf(id: string): Promise<PdfResult>;
    /** Flags a payment for review. Payment stays `paid`; membership is untouched. */
    flagDispute(id: string, reason: string): Promise<Payment>;
    resolveDispute(id: string, resolution: PaymentDisputeResolution, note: string): Promise<Payment>;
    /** Open disputes plus recent reversals that left a balance. */
    reviewQueue(): Promise<PaymentReviewItem[]>;
  };
  invoices: {
    list(filters: InvoiceFilters): Promise<Paged<Invoice> & { totals?: InvoiceTotals }>;
    get(id: string): Promise<Invoice>;
    pdf(id: string): Promise<PdfResult>;
    cancel(id: string, reason: string): Promise<Invoice>;
    adjustments(invoiceId: string): Promise<InvoiceAdjustment[]>;
    /** Credit note, debit note or cancellation; the original invoice is never edited. */
    createAdjustment(input: InvoiceAdjustmentInput): Promise<InvoiceAdjustment>;
    adjustmentsList(filters?: AdjustmentFilters): Promise<InvoiceAdjustment[]>;
  };
  staff: {
    list(): Promise<StaffProfile[]>;
    create(input: StaffInput): Promise<StaffProfile>;
    update(id: string, input: Omit<StaffInput, 'create_login'>): Promise<StaffProfile>;
    deactivate(id: string, reason: string): Promise<void>;
    /** Suspend / deactivate / reactivate a login; revokes sessions when blocking. */
    setAccountStatus(userId: string, status: Exclude<AccountStatus, 'invited'>, reason: string): Promise<AccountStatusResult>;
    /** `reason` (min 5 chars) is stored in the audit log when given; the Supabase RPC requires it. */
    updatePermissions(userId: string, permissions: Partial<RolePermissions>, reason?: string): Promise<{ user_id: string; permissions: Partial<RolePermissions> }>;
    /** Admin: sets a new password for a staff login (staff cannot change their own; signs it out everywhere). */
    setLoginPassword(userId: string, password: string): Promise<void>;
    revokeSessions(userId: string): Promise<{ user_id: string; sessions_revoked: boolean }>;
  };
  attendance: {
    today(): Promise<AttendanceToday>;
    checkIn(): Promise<AttendanceRecord>;
    checkOut(): Promise<AttendanceRecord>;
    history(staffId?: string, from?: string, to?: string): Promise<AttendanceRecord[]>;
    daily(date: string): Promise<AttendanceRecord[]>;
    monthly(month: string, staffId?: string): Promise<AttendanceMonthSummary[]>;
    /** Signed-in staff member's own month (YYYY-MM); null if no staff profile data. */
    mySummary(month: string): Promise<AttendanceMonthSummary | null>;
    correct(input: AttendanceCorrectionInput): Promise<AttendanceRecord>;
    exceptions(date?: string): Promise<AttendanceRecord[]>;
    settings(): Promise<AttendanceSettings>;
    saveSettings(input: Partial<AttendanceSettings>): Promise<AttendanceSettings>;
    /** Admin entry for leave/absence/off day or a missed check-in; reason required. */
    createManual(input: AttendanceManualInput): Promise<AttendanceRecord>;
    /** Original vs corrected values, reason, actor and time (admin, or staff for own records). */
    corrections(attendanceId: string): Promise<AttendanceCorrectionEntry[]>;
  };
  tasks: {
    /** Bounded: open work plus recently closed tasks, at most `limit` rows (see TaskListFilters). */
    list(filters?: TaskListFilters): Promise<Task[]>;
    create(input: TaskInput): Promise<Task>;
    updateStatus(id: string, status: TaskStatus): Promise<Task>;
    /** Staff (assigned/unassigned tasks) or admin; reason required, audited. */
    reschedule(id: string, dueDate: string, reason: string): Promise<Task>;
    /** Marks escalated, high priority, hands to an active admin; reason required. */
    escalate(id: string, reason: string): Promise<Task>;
  };
  notifications: {
    list(filters: NotificationFilters): Promise<Paged<NotificationOutboxItem>>;
    attempts(outboxId: string): Promise<NotificationAttempt[]>;
    templates(): Promise<NotificationTemplate[]>;
    saveTemplate(template: NotificationTemplate): Promise<NotificationTemplate>;
    verifyWhatsappTemplate(id: string): Promise<void>;
    preferences(memberId: string): Promise<NotificationPreferences>;
    savePreferences(memberId: string, input: NotificationPreferenceInput): Promise<NotificationPreferences>;
    pauseMember(memberId: string, until: string, reason: string): Promise<void>;
    resumeMember(memberId: string): Promise<void>;
    rules(): Promise<ReminderRule[]>;
    saveRule(rule: ReminderRule): Promise<ReminderRule>;
    runScheduler(): Promise<SchedulerResult>;
    dispatchDue(): Promise<DispatchResult>;
    retry(id: string): Promise<void>;
    cancel(id: string, reason: string): Promise<void>;
    /** Re-derives stored membership/member statuses (also runs daily via cron). */
    refreshStatuses(): Promise<StatusRefreshResult>;
    /** Members whose reminders are paused today or later. */
    pausedMembers(): Promise<PausedMember[]>;
  };
  reports: {
    run(type: ReportType, filters: ReportFilters): Promise<ReportResult>;
    exportCsv(type: ReportType, filters: ReportFilters): Promise<{ filename: string; content: string }>;
    exportPdf(type: ReportType, filters: ReportFilters): Promise<PdfResult>;
  };
  settings: {
    gym(): Promise<Gym>;
    updateGym(input: GymUpdateInput): Promise<Gym>;
    integrations(): Promise<IntegrationStatus>;
    audit(filters: AuditFilters): Promise<Paged<AuditLog>>;
    securityEvents(filters?: SecurityEventFilters): Promise<SecurityEvent[]>;
  };
  memberPortal: {
    summary(): Promise<MemberPortalSummary>;
    membershipHistory(): Promise<Membership[]>;
    payments(): Promise<Payment[]>;
    invoices(): Promise<Invoice[]>;
    notifications(): Promise<NotificationOutboxItem[]>;
    updateProfile(input: MemberProfileUpdate): Promise<void>;
    updatePreferences(input: NotificationPreferenceInput): Promise<void>;
    requestRenewal(message: string): Promise<Task>;
    supportRequest(subject: string, message: string): Promise<Task>;
    privacyRequests(): Promise<PrivacyRequest[]>;
    submitPrivacyRequest(type: PrivacyRequestType, details: string): Promise<PrivacyRequest>;
  };
  /** Discount coupons (admin management with manage_coupons; quotes for admin/staff/member). */
  coupons: CouponsApi;
  /** UPI payment orders: dynamic QR, UTR entry, admin verification (no gateway). */
  upi: UpiApi;
  /** Public website profile (anon) + admin website/app-link settings. */
  publicSite: PublicSiteApi;
  /** Own-number WhatsApp queue (admin + staff with send_whatsapp) and invoice messages. */
  whatsapp: WhatsappApi;
  /** Secure invoice share links (/i/:token); publicGet works without a session. */
  invoiceShare: InvoiceShareApi;
  /** Legacy data import: CSV dry-run/commit in 500-row batches, batch history and undo (import_data). */
  imports: ImportsApi;
  /** Staff salary, advances and monthly payroll (admins with manage_staff); staff read their own finalised payslips. */
  payroll: PayrollApi;
  /** Exercise timetable: members read (everyone + own personal plans); admins and trainers manage. */
  timetable: TimetableApi;
  /** BMI and body measurements (health-type data): own member, or admin/staff with health access (logged). */
  body: BodyApi;
  /** Fitness goals with reminders: a member manages their own; admin/staff read-only (weight goals need health access). */
  goals: GoalsApi;
  /** Daily steps (finished days logged once; today stays on the phone) and water intake: a member's own data only. */
  activity: ActivityApi;
  /** Gym logo and profile/member photos: compressed images in Supabase Storage, references in rows (11.14). */
  photos: PhotosApi;
}
