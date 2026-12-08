import type {
  AttendanceRecord,
  AttendanceSettings,
  HealthAccessLogEntry,
  InvoiceAdjustment,
  MemberNote,
  PrivacyRequest,
  RolePermissions,
  SecurityEvent,
  AuditLog,
  ConsentRecord,
  Gym,
  HealthDeclaration,
  Invoice,
  Member,
  Membership,
  MembershipPlan,
  NotificationAttempt,
  NotificationOutboxItem,
  NotificationPreferences,
  NotificationTemplate,
  Payment,
  Receipt,
  ReminderRule,
  StaffProfile,
  Task,
  UserRole,
} from '@/types/domain';

export interface DemoProfile {
  id: string;
  gym_id: string;
  email: string;
  password: string;
  display_name: string;
  phone: string;
  role: UserRole;
  account_status: 'invited' | 'active' | 'suspended' | 'deactivated';
  member_id: string | null;
  staff_id: string | null;
  /** Overrides on top of the role defaults (e.g. a restricted admin). */
  permissions?: Partial<RolePermissions>;
  /** App language (profiles.preferred_language); absent = never chosen. */
  preferred_language?: 'en' | 'hi' | 'mr' | null;
  /** Own photo (profiles.avatar_url); the demo stores the compressed image as a data: URL. */
  avatar_url?: string | null;
}

export interface AttendanceCorrection {
  id: string;
  attendance_id: string;
  old_values: Record<string, unknown>;
  new_values: Record<string, unknown>;
  reason: string;
  corrected_by: string;
  created_at: string;
}

export interface DemoCounters {
  member_year: number;
  member_sequence: number;
  invoice: Record<string, number>;
  receipt: Record<string, number>;
  credit_note?: Record<string, number>;
  debit_note?: Record<string, number>;
}

export interface DemoDb {
  version: 2;
  seeded_on: string;
  gym: Gym;
  profiles: DemoProfile[];
  members: Member[];
  staff: StaffProfile[];
  plans: MembershipPlan[];
  memberships: Membership[];
  payments: Payment[];
  invoices: Invoice[];
  receipts: Receipt[];
  health: HealthDeclaration[];
  preferences: NotificationPreferences[];
  consent_records: ConsentRecord[];
  templates: NotificationTemplate[];
  rules: ReminderRule[];
  outbox: NotificationOutboxItem[];
  attempts: NotificationAttempt[];
  attendance: AttendanceRecord[];
  corrections: AttendanceCorrection[];
  tasks: Task[];
  audit: AuditLog[];
  counters: DemoCounters;
  session_email: string | null;
  adjustments: InvoiceAdjustment[];
  member_notes: MemberNote[];
  privacy_requests: PrivacyRequest[];
  health_access_log: HealthAccessLogEntry[];
  security_events: SecurityEvent[];
  attendance_settings: AttendanceSettings;
}
