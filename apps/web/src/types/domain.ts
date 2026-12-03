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
  | 'cancelled';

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
  | 'renewal_request';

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
}

export interface RolePermissions {
  health_access: boolean;
  export_reports: boolean;
  manage_payments: boolean;
  reverse_payments: boolean;
  manage_staff: boolean;
  manage_settings: boolean;
  manage_roles: boolean;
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
  whatsapp_enabled?: boolean;
  email_enabled?: boolean;
  service_updates?: boolean;
  payment_reminders?: boolean;
  rejoining_marketing?: boolean;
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

export interface MembershipInput {
  member_id: string;
  plan_id: string;
  start_date: string;
  due_date?: string;
  discount_minor?: number;
  notes?: string;
  create_invoice?: boolean;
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
}

export interface StaffInput {
  full_name: string;
  phone: string;
  email: string;
  designation: string;
  joining_date: string;
  create_login: boolean;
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

export interface MemberFilters {
  search?: string;
  status?: MemberStatus | 'all';
  plan_id?: string;
  membership_state?: 'active' | 'expiring' | 'expired' | 'none';
  joined_from?: string;
  joined_to?: string;
  expiry_from?: string;
  expiry_to?: string;
  page?: number;
  page_size?: number;
  sort?: 'newest' | 'name' | 'expiry' | 'outstanding';
}

export interface PaymentFilters {
  search?: string;
  mode?: PaymentMode | 'all';
  status?: PaymentStatus | 'all';
  from?: string;
  to?: string;
  page?: number;
  page_size?: number;
}

export interface InvoiceFilters {
  search?: string;
  status?: InvoiceStatus | 'all';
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
}

export interface IntegrationStatus {
  whatsapp: {
    configured: boolean;
    enabled: boolean;
    provider: string;
    sender: string | null;
    webhook_verified: boolean;
    mode: 'live' | 'test' | 'disabled';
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
  current_declaration: HealthDeclaration | null;
}
