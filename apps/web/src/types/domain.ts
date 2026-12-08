export type UserRole = 'admin' | 'staff' | 'member';

export type AccountStatus = 'invited' | 'active' | 'suspended' | 'deactivated';

export type MemberStatus =
  | 'enquiry'
  | 'active'
  | 'expiring_soon'
  | 'expired'
  | 'on_hold'
  | 'cancelled';

export type MembershipStatus =
  | 'upcoming'
  | 'active'
  | 'expiring_soon'
  | 'frozen'
  | 'on_hold'
  | 'expired'
  | 'cancelled';

export type PaymentMode = 'cash' | 'upi' | 'card' | 'bank_transfer' | 'other';

export type PaymentStatus = 'pending' | 'partially_paid' | 'paid' | 'disputed' | 'reversed' | 'adjusted';

export type InvoiceStatus = 'draft' | 'finalised' | 'cancelled' | 'adjusted';

export type AttendanceStatus = 'present' | 'late' | 'half_day' | 'absent' | 'leave' | 'weekly_off';

export type NotificationChannel = 'whatsapp' | 'email';

export type NotificationStatus =
  | 'scheduled'
  | 'processing'
  | 'sent'
  | 'delivered'
  | 'failed'
  | 'suppressed'
  | 'cancelled'
  /** Own-number WhatsApp: prepared text waiting in the WhatsApp queue (section 10.3). */
  | 'ready_manual';

export type NotificationCategory =
  | 'welcome'
  | 'membership_due_4d'
  | 'membership_due_3d'
  | 'membership_due_date'
  | 'membership_overdue'
  | 'membership_expired'
  | 'membership_rejoin_7d'
  | 'membership_rejoin_final'
  | 'payment_receipt'
  | 'invoice_ready'
  | 'renewal_confirmed'
  | 'renewal_request'
  /** Optional WhatsApp/email copy of a member's own goal reminder (section 11.11). */
  | 'goal_reminder';

export type TaskStatus = 'open' | 'in_progress' | 'completed' | 'cancelled' | 'escalated';
export type TaskType = 'renewal_follow_up' | 'support_request' | 'payment_follow_up' | 'general';
export type TaskPriority = 'low' | 'normal' | 'high';

export type PreferredChannel = 'whatsapp' | 'email' | 'sms' | 'none';

export interface Gym {
  id: string;
  legal_name: string;
  display_name: string;
  address_line1: string;
  address_line2: string | null;
  city: string;
  state: string;
  postal_code: string;
  country: string;
  phone: string;
  email: string;
  logo_url: string | null;
  timezone: string;
  currency: string;
  gst_enabled: boolean;
  gstin: string | null;
  gst_rate_bps: number;
  invoice_prefix: string;
  settings: GymSettings;
}

export interface GymSettings {
  member_id_prefix: string;
  expiring_soon_days: number;
  invoice_due_days: number;
  health_access_note: string;
  support_phone: string;
  support_email: string;
  attendance_late_after: string;
  attendance_half_day_hours: number;
  weekly_off_day: number;
  split_shifts_enabled: boolean;
  onboarding_complete: boolean;
  // Optional keys stored in gyms.settings (merged by settings_update).
  invoice_document_type?: 'receipt' | 'tax_invoice';
  financial_year_start_month?: number;
  /** Required (true) before GST can be switched on; enforced server-side. */
  gst_ca_confirmed?: boolean;
  gst_ca_confirmed_note?: string;
  /** Allowed payment modes; payment_record rejects others when set (non-empty). */
  payment_modes?: PaymentMode[];
  attendance_shift_start?: string;
  attendance_shift_end?: string;
  reminder_send_time?: string;
  inactivity_timeout_minutes?: number;
  privacy_notice_text?: string;
  /** Stamped on every consent record captured while it is current. */
  privacy_notice_version?: string;
  retention_notes?: string;
  /** Used for {{invoice_link}} in messages (e.g. https://app.example.in). */
  portal_url?: string;
  /** Used for {{renewal_contact}}; falls back to the gym phone. */
  renewal_contact?: string;
}

export interface Profile {
  id: string;
  gym_id: string;
  display_name: string;
  phone: string | null;
  email: string;
  account_status: AccountStatus;
  avatar_url: string | null;
  last_login_at: string | null;
}

export interface AuthUser {
  id: string;
  email: string;
  display_name: string;
  role: UserRole;
  account_status: AccountStatus;
  gym_id: string;
  member_id: string | null;
  staff_id: string | null;
  permissions: RolePermissions;
  /** App language chosen by this user (11.12); null/absent = never chosen (English). */
  preferred_language?: 'en' | 'hi' | 'mr' | null;
  /**
   * Own photo (profiles.avatar_url, 11.14): a 'bucket/path' reference in a private bucket, an http(s) URL from an
   * import, or (demo) a data: URL. Display with useImageRef / <Avatar src>.
   */
  avatar_url?: string | null;
}

export interface RolePermissions {
  health_access: boolean;
  export_reports: boolean;
  manage_payments: boolean;
  reverse_payments: boolean;
  manage_staff: boolean;
  manage_settings: boolean;
  manage_roles: boolean;
  /** Create/edit discount coupons (admins default true). */
  manage_coupons: boolean;
  /** Work the WhatsApp queue / share invoices on WhatsApp (admins default true, grantable to staff). */
  send_whatsapp: boolean;
  /** Import legacy members/memberships/invoices/payments (admins default true, grantable to staff). */
  import_data?: boolean;
  /**
   * Verify / reject member UPI payments (upi_can_verify(): admins only, default true; the server
   * ignores it for staff, so it is never offered as a staff toggle).
   */
  verify_upi_payments?: boolean;
  /**
   * Manage the exercise timetable (SQL 11.9). Admins always may. Staff: when unset, trainers (designation contains
   * "trainer") may; the admin can switch it on for anyone or off for a trainer.
   */
  manage_timetable?: boolean;
}

export interface Member {
  id: string;
  gym_id: string;
  member_code: string;
  auth_user_id: string | null;
  full_name: string;
  phone: string;
  email: string | null;
  date_of_birth: string | null;
  address: string | null;
  emergency_contact_name: string;
  emergency_contact_phone: string;
  joined_on: string;
  photo_url: string | null;
  preferred_channel: PreferredChannel;
  status: MemberStatus;
  notes: string | null;
  deactivated_at: string | null;
  merged_into_member_id: string | null;
  created_at: string;
  updated_at: string;
  /** Registration evidence (stored by member_create). */
  privacy_notice_version?: string | null;
  consent_wording_version?: string | null;
  duplicate_override_reason?: string | null;
}

export interface MemberListItem {
  id: string;
  member_code: string;
  full_name: string;
  phone: string;
  email: string | null;
  status: MemberStatus;
  joined_on: string;
  plan_name: string | null;
  membership_status: MembershipStatus | null;
  membership_end_date: string | null;
  outstanding_minor: number;
  days_remaining: number | null;
  auth_linked: boolean;
}

export interface MemberDetail extends Member {
  memberships: Membership[];
  payments: Payment[];
  invoices: Invoice[];
  current_membership: Membership | null;
  outstanding_minor: number;
  total_paid_minor: number;
  health_declaration: HealthDeclaration | null;
  /** True when the viewer lacks health permission and health data was withheld. */
  health_restricted?: boolean;
  notification_preferences: NotificationPreferences | null;
  tasks: Task[];
}

export interface MemberDuplicate {
  id: string;
  member_code: string;
  full_name: string;
  phone: string;
  status: MemberStatus;
  joined_on: string;
  match_reason: string;
}

export interface CreateMemberInput {
  full_name: string;
  phone: string;
  email?: string;
  date_of_birth?: string;
  address?: string;
  emergency_contact_name: string;
  emergency_contact_phone: string;
  joined_on: string;
  preferred_channel: PreferredChannel;
  notes?: string;
  allow_duplicate?: boolean;
  create_login?: boolean;
  /** With create_login: the password the admin gives the member (login ID = their mobile number). */
  login_password?: string;
  whatsapp_enabled?: boolean;
  email_enabled?: boolean;
  service_updates?: boolean;
  payment_reminders?: boolean;
  rejoining_marketing?: boolean;
  /** Privacy notice shown at registration; defaults to the gym's current `settings.privacy_notice_version`. */
  privacy_notice_version?: string;
  /** Consent wording shown at registration; stored on every consent record. */
  consent_wording_version?: string;
  /** Required context when `allow_duplicate` keeps a duplicate mobile number (min 5 chars); audited. */
  duplicate_override_reason?: string;
}

export interface HealthDeclaration {
  id: string;
  member_id: string;
  version: number;
  injuries: string | null;
  physical_limitations: string | null;
  allergies: string | null;
  ongoing_conditions: string | null;
  medical_clearance_note: string | null;
  emergency_contact_name: string;
  emergency_contact_phone: string;
  privacy_acknowledged: boolean;
  acknowledgement_version: string;
  submitted_at: string;
  submitted_by: string;
  is_current: boolean;
  /** Escalation fields: present only for admin/staff with health access, never for members. */
  requires_owner_review?: boolean;
  flag_reason?: string | null;
  flagged_at?: string | null;
  reviewed_by?: string | null;
  reviewed_by_name?: string | null;
  reviewed_at?: string | null;
  review_note?: string | null;
}

export interface HealthDeclarationInput {
  injuries?: string;
  physical_limitations?: string;
  allergies?: string;
  ongoing_conditions?: string;
  medical_clearance_note?: string;
  emergency_contact_name: string;
  emergency_contact_phone: string;
  privacy_acknowledged: boolean;
}

export type PlanType = 'monthly' | 'quarterly' | 'half_yearly' | 'yearly' | 'custom';

export interface MembershipPlan {
  id: string;
  gym_id: string;
  name: string;
  description: string | null;
  plan_type: PlanType;
  duration_months: number;
  duration_days: number | null;
  price_minor: number;
  tax_rate_bps: number;
  tax_inclusive: boolean;
  freeze_allowed: boolean;
  max_freeze_days: number;
  grace_days: number;
  is_active: boolean;
  created_at: string;
  updated_at: string;
}

export interface PlanInput {
  name: string;
  description?: string;
  plan_type: PlanType;
  duration_months: number;
  duration_days?: number | null;
  price_minor: number;
  tax_rate_bps: number;
  tax_inclusive: boolean;
  freeze_allowed: boolean;
  max_freeze_days: number;
  grace_days: number;
  is_active: boolean;
}

export interface Membership {
  id: string;
  gym_id: string;
  member_id: string;
  plan_id: string;
  plan_name: string;
  start_date: string;
  end_date: string;
  due_date: string;
  price_minor: number;
  discount_minor: number;
  tax_minor: number;
  total_minor: number;
  status: MembershipStatus;
  freeze_start: string | null;
  freeze_end: string | null;
  extension_days: number;
  grace_days: number;
  renewed_from_id: string | null;
  notes: string | null;
  created_at: string;
  updated_at: string;
  member_name?: string;
  member_code?: string;
  invoice?: Invoice | null;
  paid_minor: number;
  outstanding_minor: number;
  days_remaining: number | null;
  effective_status: MembershipStatus;
}

/** Admin correction of one membership period (membership_change_dates). */
export interface MembershipDatesInput {
  start_date: string;
  /** Omit to use the plan length from start_date plus the extension days already granted. */
  end_date?: string;
  /** Audited; at least 5 characters. */
  reason: string;
}

export interface MembershipInput {
  member_id: string;
  plan_id: string;
  start_date: string;
  due_date?: string;
  discount_minor?: number;
  notes?: string;
  create_invoice?: boolean;
  /** Optional coupon; the server validates and redeems it (cannot be combined with discount_minor). */
  coupon_code?: string;
}

export interface Payment {
  id: string;
  gym_id: string;
  member_id: string;
  membership_id: string | null;
  invoice_id: string | null;
  receipt_no: string | null;
  amount_minor: number;
  mode: PaymentMode;
  reference: string | null;
  status: PaymentStatus;
  received_at: string;
  notes: string | null;
  recorded_by: string;
  recorded_by_name?: string;
  reversed_at: string | null;
  reversal_reason: string | null;
  created_at: string;
  member_name?: string;
  member_code?: string;
  membership_plan_name?: string;
  invoice_no?: string;
  /** Review flag; the payment stays `paid` until an admin resolves it. */
  dispute_status?: PaymentDisputeStatus | null;
  dispute_reason?: string | null;
  dispute_flagged_at?: string | null;
  dispute_resolved_at?: string | null;
  dispute_resolution_note?: string | null;
}

export type PaymentDisputeStatus = 'open' | 'resolved_upheld' | 'resolved_reversed';
export type PaymentDisputeResolution = 'upheld' | 'reversed';

export interface PaymentReviewItem extends Payment {
  review_kind: 'disputed' | 'reversed';
  invoice_balance_minor: number;
}

export type InvoiceAdjustmentType = 'credit_note' | 'debit_note' | 'cancellation';

export interface InvoiceAdjustment {
  id: string;
  gym_id: string;
  invoice_id: string;
  invoice_no?: string;
  member_id: string | null;
  member_name?: string;
  member_code?: string;
  adjustment_type: InvoiceAdjustmentType;
  /** RG/CN/2026-27/00001 for credit notes, RG/DN/... for debit notes; null for cancellations. */
  adjustment_no: string | null;
  amount_minor: number;
  reason: string;
  balance_before_minor: number | null;
  balance_after_minor: number | null;
  refund_due_minor?: number;
  created_by: string | null;
  created_by_name?: string | null;
  created_at: string;
}

export interface InvoiceAdjustmentInput {
  invoice_id: string;
  adjustment_type: InvoiceAdjustmentType;
  /** Ignored for cancellations. */
  amount_minor: number;
  reason: string;
}

export interface PaymentInput {
  member_id: string;
  membership_id: string;
  invoice_id?: string;
  amount_minor: number;
  mode: PaymentMode;
  reference?: string;
  received_at: string;
  notes?: string;
}

export interface InvoiceLine {
  description: string;
  period_start: string;
  period_end: string;
  amount_minor: number;
}

export interface Invoice {
  id: string;
  gym_id: string;
  member_id: string;
  membership_id: string;
  invoice_no: string;
  financial_year: string;
  invoice_date: string;
  status: InvoiceStatus;
  member_name_snapshot: string;
  member_phone_snapshot: string;
  member_address_snapshot: string | null;
  plan_name_snapshot: string;
  service_period_start: string;
  service_period_end: string;
  taxable_minor: number;
  discount_minor: number;
  tax_rate_bps: number;
  tax_minor: number;
  total_minor: number;
  amount_paid_minor: number;
  balance_minor: number;
  due_date: string;
  pdf_path: string | null;
  finalised_at: string | null;
  cancelled_at: string | null;
  cancellation_reason: string | null;
  created_at: string;
  member_code?: string;
  /** Sum of credit notes issued against this invoice. */
  credit_minor?: number;
  /** Sum of debit notes issued against this invoice. */
  debit_minor?: number;
  /** Amount paid beyond the adjusted invoice value (to be refunded). */
  refund_due_minor?: number;
}

export interface Receipt {
  id: string;
  receipt_no: string;
  payment_id: string;
  member_id: string;
  invoice_id: string | null;
  amount_minor: number;
  issued_at: string;
  member_name?: string;
  pdf_path: string | null;
}

export interface StaffProfile {
  id: string;
  gym_id: string;
  user_id: string;
  staff_code: string;
  full_name: string;
  phone: string;
  email: string;
  designation: string;
  joining_date: string;
  employment_status: 'active' | 'suspended' | 'deactivated';
  account_status: AccountStatus;
  created_at: string;
  today_attendance?: AttendanceRecord | null;
  role?: 'admin' | 'staff' | null;
  permissions?: Partial<RolePermissions>;
  /** Effective health access (admins default to true unless removed). */
  health_access?: boolean;
}

export interface StaffInput {
  full_name: string;
  phone: string;
  email: string;
  designation: string;
  joining_date: string;
  create_login: boolean;
  /** Login password the admin gives the staff member (login ID = their mobile number). Required when creating. */
  password?: string;
}

export interface AttendanceRecord {
  id: string;
  gym_id: string;
  staff_id: string;
  staff_name?: string;
  staff_code?: string;
  attendance_date: string;
  check_in_at: string | null;
  check_out_at: string | null;
  status: AttendanceStatus;
  worked_minutes: number | null;
  is_corrected: boolean;
  correction_note: string | null;
  notes: string | null;
  /** 1 for the first shift of the day, 2 for a split second shift. */
  shift_no?: number;
  late_minutes?: number;
}

export interface AttendanceToday {
  record: AttendanceRecord | null;
  staff: StaffProfile | null;
  shifts?: AttendanceRecord[];
  can_check_in?: boolean;
  settings?: AttendanceSettings;
}

export interface AttendanceSettings {
  shift_start: string;
  /** HH:MM (IST); a first-shift check-in after this is late. */
  late_after: string;
  split_shifts_enabled: boolean;
  second_shift_start: string | null;
  second_shift_late_after: string | null;
  half_day_hours: number;
  /** 0 = Sunday ... 6 = Saturday, -1 = none. */
  weekly_off_day: number;
}

export interface AttendanceManualInput {
  staff_id: string;
  attendance_date: string;
  status: AttendanceStatus;
  check_in_at?: string;
  check_out_at?: string;
  reason: string;
}

export interface AttendanceCorrectionInput {
  attendance_id: string;
  check_in_at?: string;
  check_out_at?: string;
  status: AttendanceStatus;
  reason: string;
}

export interface AttendanceMonthSummary {
  staff_id: string;
  staff_name: string;
  staff_code: string;
  working_days: number;
  present_days: number;
  late_marks: number;
  half_days: number;
  absent_days: number;
  leave_days: number;
  weekly_offs: number;
  recorded_hours: number;
  month?: string;
  recorded_minutes?: number;
  open_shifts?: number;
  corrected_records?: number;
}

export interface NotificationPreferences {
  member_id: string;
  whatsapp_enabled: boolean;
  email_enabled: boolean;
  service_updates: boolean;
  payment_reminders: boolean;
  rejoining_marketing: boolean;
  paused_until: string | null;
  pause_reason: string | null;
}

export interface ConsentRecord {
  id: string;
  gym_id: string;
  subject_id: string;
  purpose: string;
  channel: string;
  choice: boolean;
  wording_version: string;
  /** Gym privacy notice version in force when consent was captured. */
  privacy_notice_version?: string | null;
  captured_at: string;
  source: string;
}

export interface NotificationTemplate {
  id: string;
  channel: NotificationChannel;
  template_key: NotificationCategory;
  name: string;
  provider_template_name: string | null;
  language: string;
  subject: string | null;
  body: string;
  version: number;
  is_active: boolean;
  approved_at: string | null;
}

export interface NotificationOutboxItem {
  id: string;
  member_id: string;
  member_name?: string;
  member_code?: string;
  membership_id: string | null;
  category: NotificationCategory;
  channel: NotificationChannel;
  template_key: string;
  scheduled_at: string;
  status: NotificationStatus;
  attempts: number;
  max_attempts: number;
  provider_message_id: string | null;
  last_error: string | null;
  sent_at: string | null;
  delivered_at: string | null;
  cancelled_at: string | null;
  cancel_reason: string | null;
  cycle_key: string;
  idempotency_key: string;
  created_at: string;
  next_attempt_at?: string | null;
  last_error_code?: string | null;
  failure_kind?: 'transient' | 'permanent' | 'ambiguous' | 'suppressed' | null;
  anchor_kind?: 'due' | 'expiry' | 'event' | null;
  anchor_date?: string | null;
}

export interface NotificationAttempt {
  id: string;
  outbox_id: string;
  provider: string;
  attempt_number: number;
  attempted_at: string;
  result: string;
  error_code: string | null;
  error_message: string | null;
  provider_message_id: string | null;
}

export interface ReminderRule {
  id: string;
  trigger_key: NotificationCategory;
  label: string;
  offset_days: number;
  channel_whatsapp: boolean;
  channel_email: boolean;
  enabled: boolean;
  send_time: string;
  is_marketing: boolean;
  sort_order: number;
}

export interface Task {
  id: string;
  gym_id: string;
  member_id: string;
  member_name?: string;
  member_code?: string;
  membership_id: string | null;
  assigned_to: string | null;
  assignee_name?: string;
  task_type: TaskType;
  title: string;
  description: string | null;
  due_date: string;
  status: TaskStatus;
  priority: TaskPriority;
  created_at: string;
  completed_at: string | null;
}

export interface AuditLog {
  id: string;
  actor_id: string | null;
  actor_name?: string;
  actor_role: string | null;
  action: string;
  entity_type: string;
  entity_id: string | null;
  reason: string | null;
  context: Record<string, unknown> | null;
  created_at: string;
}

export interface DashboardData {
  totals: {
    total_members: number;
    active_members: number;
    expiring_memberships: number;
    expired_memberships: number;
    fees_due_minor: number;
    outstanding_minor: number;
    collected_this_month_minor: number;
    new_registrations_this_month: number;
    staff_present_today: number;
    staff_total: number;
    payments_under_review?: number;
    open_privacy_requests?: number;
    failed_notifications?: number;
  };
  collection_trend: Array<{ month: string; label: string; collected_minor: number; outstanding_minor: number }>;
  expiry_breakdown: Array<{ bucket: string; count: number }>;
  overdue_members: Array<{
    member_id: string;
    member_code: string;
    member_name: string;
    phone: string;
    plan_name: string;
    end_date: string;
    outstanding_minor: number;
    days_overdue: number;
  }>;
  recent_registrations: MemberListItem[];
  recent_payments: Payment[];
  failed_notifications: NotificationOutboxItem[];
  pending_follow_ups: Task[];
  attendance_exceptions: AttendanceRecord[];
}

export interface Paged<T> {
  rows: T[];
  total: number;
  page: number;
  page_size: number;
}

/** Filter-wide totals (all pages) returned by payments.list. */
export interface PaymentTotals {
  count: number;
  sum_minor: number;
  paid_minor: number;
  reversed_minor: number;
  under_review_count: number;
  by_mode: Partial<Record<PaymentMode, number>>;
}

/** Filter-wide totals (all pages, cancelled invoices excluded from sums) returned by invoices.list. */
export interface InvoiceTotals {
  count: number;
  total_minor: number;
  tax_minor: number;
  paid_minor: number;
  balance_minor: number;
  credit_minor: number;
  cancelled_count: number;
}

export interface MembershipFilters {
  search?: string;
  status?: string;
  member_id?: string;
  plan_id?: string;
  end_date_from?: string;
  end_date_to?: string;
  page?: number;
  page_size?: number;
}

export interface AuditFilters {
  search?: string;
  actor_id?: string;
  /** Exact action, or a prefix such as `payment` (matches `payment.*`). */
  action?: string;
  entity_type?: string;
  entity_id?: string;
  from?: string;
  to?: string;
  page?: number;
  page_size?: number;
}

export interface AttendanceCorrectionEntry {
  id: string;
  attendance_id: string;
  old_values: Partial<AttendanceRecord>;
  new_values: Partial<AttendanceRecord>;
  reason: string;
  corrected_by: string | null;
  corrected_by_name: string | null;
  approved_by: string | null;
  created_at: string;
}

export interface PausedMember {
  member_id: string;
  member_name: string;
  member_code: string;
  paused_until: string;
  pause_reason: string | null;
  paused_by: string | null;
  paused_by_name: string | null;
  paused_at: string;
}

export interface MemberFilters {
  search?: string;
  status?: MemberStatus | 'all';
  plan_id?: string;
  membership_state?: 'active' | 'expiring' | 'expired' | 'none';
  joined_from?: string;
  joined_to?: string;
  expiry_from?: string;
  expiry_to?: string;
  /** Admin only: members with (true) or without (false) an outstanding balance. */
  has_outstanding?: boolean;
  page?: number;
  page_size?: number;
  sort?: 'newest' | 'name' | 'expiry' | 'outstanding';
}

export interface PaymentFilters {
  search?: string;
  mode?: PaymentMode | 'all';
  status?: PaymentStatus | 'all';
  /** `under_review` = open dispute or disputed status; `clear` = everything else. */
  review_status?: 'all' | 'under_review' | 'clear';
  member_id?: string;
  from?: string;
  to?: string;
  page?: number;
  page_size?: number;
}

export interface InvoiceFilters {
  search?: string;
  status?: InvoiceStatus | 'all';
  member_id?: string;
  from?: string;
  to?: string;
  page?: number;
  page_size?: number;
}

export interface NotificationFilters {
  search?: string;
  channel?: NotificationChannel | 'all';
  status?: NotificationStatus | 'all';
  category?: NotificationCategory | 'all';
  member_id?: string;
  failure_kind?: 'transient' | 'permanent' | 'ambiguous' | 'suppressed' | 'all';
  from?: string;
  to?: string;
  page?: number;
  page_size?: number;
}

export type ReportType =
  | 'member_register'
  | 'active_members'
  | 'expiring_members'
  | 'expired_members'
  | 'plans'
  | 'fee_collection'
  | 'outstanding_fees'
  | 'payment_history'
  | 'invoice_register'
  | 'refunds_adjustments'
  | 'payment_disputes'
  | 'staff_attendance'
  | 'notification_history'
  | 'audit_logs';

export interface ReportColumn {
  key: string;
  label: string;
  format?: 'text' | 'date' | 'money' | 'datetime' | 'status';
}

export interface ReportResult {
  title: string;
  columns: ReportColumn[];
  rows: Array<Record<string, string | number | null>>;
  totals?: Array<{ label: string; value: string }>;
  generated_at: string;
  /** Rows matching the filters (totals cover all of them); `rows` may be one page when `limit` was sent. */
  total_rows?: number;
  offset?: number;
  limit?: number | null;
}

export interface IntegrationStatus {
  whatsapp: {
    configured: boolean;
    enabled: boolean;
    provider: string;
    sender: string | null;
    webhook_verified: boolean;
    mode: 'live' | 'test' | 'disabled';
    /** gyms.settings.whatsapp_mode (own_click = gym's own WhatsApp via the queue). */
    app_mode?: 'own_click' | 'cloud_api' | 'disabled';
    own_number?: string | null;
    /** Messages waiting in the own-number WhatsApp queue. */
    manual_queue?: number;
  };
  email: {
    configured: boolean;
    enabled: boolean;
    provider: string;
    sender: string | null;
    webhook_verified: boolean;
    mode: 'live' | 'test' | 'disabled';
  };
  supabase: {
    configured: boolean;
    project_url: string | null;
    environment: string;
  };
}

export interface AuthSessionState {
  user: AuthUser | null;
  gym: Gym | null;
  member: Member | null;
  staff: StaffProfile | null;
}

export interface MemberPortalSummary {
  member: Member;
  membership: Membership | null;
  outstanding_minor: number;
  next_due_date: string | null;
  days_remaining: number | null;
  recent_notifications: NotificationOutboxItem[];
  recent_payment: Payment | null;
  preferences: NotificationPreferences | null;
}

export type MemberNoteCategory = 'general' | 'front_desk' | 'follow_up' | 'locker' | 'other';

/** Operational note only: never health or payment information. */
export interface MemberNote {
  id: string;
  gym_id: string;
  member_id: string;
  category: MemberNoteCategory;
  body: string;
  created_by: string | null;
  created_by_name?: string | null;
  created_at: string;
  archived_at: string | null;
  archived_by: string | null;
  archive_reason: string | null;
}

/** Front-desk member view. Never contains health or finance data. */
export interface StaffMemberSummary {
  id: string;
  member_code: string;
  full_name: string;
  phone: string;
  email: string | null;
  photo_url: string | null;
  status: MemberStatus;
  joined_on: string;
  emergency_contact_name: string;
  emergency_contact_phone: string;
  preferred_channel: PreferredChannel;
  current_membership: {
    id: string;
    plan_name: string;
    start_date: string;
    end_date: string;
    status: MembershipStatus;
    freeze_start: string | null;
    freeze_end: string | null;
  } | null;
  open_tasks: number;
  notes: MemberNote[];
}

export type PrivacyRequestType = 'access' | 'correction' | 'deletion' | 'consent_withdrawal' | 'grievance' | 'other';
export type PrivacyRequestStatus = 'open' | 'in_progress' | 'completed' | 'rejected';

export interface PrivacyRequest {
  id: string;
  gym_id?: string;
  member_id?: string;
  member_name?: string;
  member_code?: string;
  request_type: PrivacyRequestType;
  details: string;
  status: PrivacyRequestStatus;
  source?: 'member_portal' | 'admin' | 'front_desk';
  submitted_at: string;
  /** Response deadline (30 days from submission). */
  due_by: string;
  resolved_at: string | null;
  resolved_by_name?: string | null;
  resolution_note: string | null;
}

export interface HealthAccessLogEntry {
  id: string;
  member_id: string;
  member_name: string;
  member_code: string;
  accessed_by: string | null;
  accessed_by_name: string | null;
  actor_role: UserRole | null;
  access_kind: 'profile_view' | 'history_view' | 'export' | 'flag' | 'review' | 'body_view' | 'body_record';
  accessed_at: string;
}

export type SecurityEventType = 'login_failed' | 'login_rate_limited' | 'sessions_revoked' | 'account_status_changed' | 'password_changed';

export interface SecurityEvent {
  id: string;
  event_type: SecurityEventType;
  user_id: string | null;
  display_name: string | null;
  email: string | null;
  reason: string | null;
  context: Record<string, unknown> | null;
  created_at: string;
}

export interface AccountStatusResult {
  user_id: string;
  account_status: AccountStatus;
  role: UserRole | null;
  sessions_revoked?: boolean;
}

export interface StatusRefreshResult {
  memberships_updated: number;
  members_updated: number;
  business_date: string;
}
