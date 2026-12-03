import type {
  AttendanceCorrectionInput,
  AttendanceMonthSummary,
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
}

export interface PdfResult {
  blob: Blob;
  filename: string;
}

export interface SchedulerResult {
  queued: number;
  cancelled: number;
  suppressed: number;
}

export interface DispatchResult {
  sent: number;
  failed: number;
  suppressed: number;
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
  };
  health: {
    list(memberId: string): Promise<HealthDeclaration[]>;
    submit(memberId: string, input: HealthDeclarationInput): Promise<HealthDeclaration>;
  };
  plans: {
    list(includeInactive?: boolean): Promise<MembershipPlan[]>;
    save(input: PlanInput, id?: string): Promise<MembershipPlan>;
    deactivate(id: string): Promise<void>;
  };
  memberships: {
    list(filters: {
      search?: string;
      status?: string;
      member_id?: string;
      page?: number;
      page_size?: number;
    }): Promise<Paged<Membership>>;
    forMember(memberId: string): Promise<Membership[]>;
    create(input: MembershipInput): Promise<Membership>;
    renew(id: string, input: Omit<MembershipInput, 'member_id'>): Promise<Membership>;
    freeze(id: string, freezeStart: string, freezeEnd: string, reason: string): Promise<Membership>;
    extend(id: string, days: number, reason: string): Promise<Membership>;
    setHold(id: string, onHold: boolean, reason: string): Promise<Membership>;
  };
  payments: {
    list(filters: PaymentFilters): Promise<Paged<Payment>>;
    record(input: PaymentInput): Promise<Payment>;
    reverse(id: string, reason: string): Promise<Payment>;
    receiptPdf(id: string): Promise<PdfResult>;
  };
  invoices: {
    list(filters: InvoiceFilters): Promise<Paged<Invoice>>;
    get(id: string): Promise<Invoice>;
    pdf(id: string): Promise<PdfResult>;
    cancel(id: string, reason: string): Promise<Invoice>;
  };
  staff: {
    list(): Promise<StaffProfile[]>;
    create(input: StaffInput): Promise<StaffProfile>;
    update(id: string, input: Omit<StaffInput, 'create_login'>): Promise<StaffProfile>;
    deactivate(id: string, reason: string): Promise<void>;
  };
  attendance: {
    today(): Promise<{ record: AttendanceRecord | null; staff: StaffProfile | null }>;
    checkIn(): Promise<AttendanceRecord>;
    checkOut(): Promise<AttendanceRecord>;
    history(staffId?: string, from?: string, to?: string): Promise<AttendanceRecord[]>;
    daily(date: string): Promise<AttendanceRecord[]>;
    monthly(month: string, staffId?: string): Promise<AttendanceMonthSummary[]>;
    correct(input: AttendanceCorrectionInput): Promise<AttendanceRecord>;
    exceptions(date?: string): Promise<AttendanceRecord[]>;
  };
  tasks: {
    list(filters?: {
      status?: TaskStatus | 'all';
      member_id?: string;
      assigned_to?: string;
      task_type?: TaskType | 'all';
    }): Promise<Task[]>;
    create(input: TaskInput): Promise<Task>;
    updateStatus(id: string, status: TaskStatus): Promise<Task>;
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
    audit(filters: {
      search?: string;
      action?: string;
      from?: string;
      to?: string;
      page?: number;
      page_size?: number;
    }): Promise<Paged<AuditLog>>;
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
  };
}
