import { gymToday } from '@/lib/dates';
import { ApiError } from '@/lib/api/errors';
import { defaultPermissionsForRole } from '@/lib/permissions';
import type {
  AuditLog,
  AuthUser,
  Invoice,
  Member,
  MemberListItem,
  Membership,
  Paged,
  Payment,
  UserRole,
} from '@/types/domain';
import { loadDemoDb, persistDemoDb } from './store';
import type { DemoDb, DemoProfile } from './types';
import type { RolePermissions } from '@/types/domain';
import { refreshDerived } from './seed';

export function db(): DemoDb {
  return loadDemoDb();
}

export function commit(database: DemoDb): void {
  refreshDerived(database);
  persistDemoDb(database);
}

export function newId(): string {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) return crypto.randomUUID();
  return `demo-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

export function nowIso(): string {
  return new Date().toISOString();
}

export function currentProfile(database: DemoDb = db()): DemoProfile {
  const email = database.session_email;
  if (!email) throw new ApiError('UNAUTHENTICATED', 'Please sign in to continue.');
  const profile = database.profiles.find((candidate) => candidate.email.toLowerCase() === email.toLowerCase());
  if (!profile) throw new ApiError('UNAUTHENTICATED', 'Your session has ended. Please sign in again.');
  if (profile.account_status !== 'active') {
    throw new ApiError('FORBIDDEN', 'This account is not active. Contact the gym owner.');
  }
  return profile;
}

export function requireRole(database: DemoDb, roles: UserRole[]): DemoProfile {
  const profile = currentProfile(database);
  if (!roles.includes(profile.role)) {
    throw new ApiError('FORBIDDEN', 'You do not have permission to perform this action.');
  }
  return profile;
}

export function requireAdmin(database: DemoDb = db()): DemoProfile {
  return requireRole(database, ['admin']);
}

export function requireStaffOrAdmin(database: DemoDb = db()): DemoProfile {
  return requireRole(database, ['staff', 'admin']);
}

export function requireMember(database: DemoDb = db()): { profile: DemoProfile; member: Member } {
  const profile = requireRole(database, ['member']);
  const member = database.members.find((candidate) => candidate.id === profile.member_id);
  if (!member || member.status === 'cancelled') {
    throw new ApiError('FORBIDDEN', 'No active member record is linked to this account.');
  }
  return { profile, member };
}

export function toAuthUser(profile: DemoProfile): AuthUser {
  return {
    id: profile.id,
    email: profile.email,
    display_name: profile.display_name,
    role: profile.role,
    account_status: profile.account_status,
    gym_id: profile.gym_id,
    member_id: profile.member_id,
    staff_id: profile.staff_id,
    permissions: permissionsFor(profile),
    preferred_language: profile.preferred_language ?? null,
    avatar_url: profile.avatar_url ?? null,
  };
}

export function permissionsFor(profile: DemoProfile): RolePermissions {
  return { ...defaultPermissionsForRole(profile.role), ...(profile.permissions ?? {}) };
}

/** Mirrors has_health_access(): admins and staff need the health_access permission. */
export function hasHealthAccess(profile: DemoProfile): boolean {
  if (profile.role === 'member') return false;
  return permissionsFor(profile).health_access;
}

export function logHealthAccess(database: DemoDb, profile: DemoProfile, memberId: string, kind: 'profile_view' | 'history_view'): void {
  const member = database.members.find((candidate) => candidate.id === memberId);
  database.health_access_log.unshift({
    id: newId(),
    member_id: memberId,
    member_name: member?.full_name ?? '',
    member_code: member?.member_code ?? '',
    accessed_by: profile.id,
    accessed_by_name: profile.display_name,
    actor_role: profile.role,
    access_kind: kind,
    accessed_at: nowIso(),
  });
}

export function actor(database: DemoDb): { id: string; name: string; role: string } {
  const profile = currentProfile(database);
  return { id: profile.id, name: profile.display_name, role: profile.role };
}

export function addAudit(
  database: DemoDb,
  action: string,
  entityType: string,
  entityId: string | null,
  options?: { reason?: string | null; context?: Record<string, unknown> | null; profile?: DemoProfile },
): AuditLog {
  const profile = options?.profile ?? currentProfile(database);
  const log: AuditLog = {
    id: newId(),
    actor_id: profile.id,
    actor_name: profile.display_name,
    actor_role: profile.role,
    action,
    entity_type: entityType,
    entity_id: entityId,
    reason: options?.reason ?? null,
    context: options?.context ?? null,
    created_at: nowIso(),
  };
  database.audit.unshift(log);
  return log;
}

export function paginate<T>(rows: T[], page = 1, pageSize = 20): Paged<T> {
  const safePage = Math.max(1, page);
  const safeSize = Math.min(100, Math.max(1, pageSize));
  const start = (safePage - 1) * safeSize;
  return {
    rows: rows.slice(start, start + safeSize),
    total: rows.length,
    page: safePage,
    page_size: safeSize,
  };
}

export function currentMembershipFor(database: DemoDb, memberId: string): Membership | null {
  return (
    database.memberships
      .filter((membership) => membership.member_id === memberId && membership.status !== 'cancelled')
      .sort((a, b) => b.end_date.localeCompare(a.end_date))[0] ?? null
  );
}

export function activeInvoiceFor(database: DemoDb, membershipId: string): Invoice | null {
  return (
    database.invoices.find(
      (invoice) => invoice.membership_id === membershipId && invoice.status !== 'cancelled',
    ) ?? null
  );
}

export function outstandingForMember(database: DemoDb, memberId: string): number {
  return database.invoices
    .filter((invoice) => invoice.member_id === memberId && invoice.status !== 'cancelled')
    .reduce((total, invoice) => total + invoice.balance_minor, 0);
}

export function paymentsForInvoice(database: DemoDb, invoiceId: string): Payment[] {
  return database.payments.filter((payment) => payment.invoice_id === invoiceId);
}

export function mapMemberListItem(database: DemoDb, member: Member): MemberListItem {
  const membership = currentMembershipFor(database, member.id);
  return {
    id: member.id,
    member_code: member.member_code,
    full_name: member.full_name,
    phone: member.phone,
    email: member.email,
    status: member.status,
    joined_on: member.joined_on,
    plan_name: membership?.plan_name ?? null,
    membership_status: membership?.effective_status ?? null,
    membership_end_date: membership?.end_date ?? null,
    outstanding_minor: outstandingForMember(database, member.id),
    days_remaining: membership?.days_remaining ?? null,
    auth_linked: Boolean(member.auth_user_id),
  };
}

export function hydrateMemberships(database: DemoDb): void {
  refreshDerived(database);
}

export function normalizeEmail(value: string): string {
  return value.trim().toLowerCase();
}

export function assertAmount(value: number, label: string): void {
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new ApiError('VALIDATION', `${label} must be a positive amount.`);
  }
}

export function today(): string {
  return gymToday();
}

export function memberLabel(member: Pick<Member, 'full_name' | 'member_code'>): string {
  return `${member.full_name} (${member.member_code})`;
}

export function lastDayOfMonth(month: string): string {
  const [year, monthNumber] = month.split('-').map(Number);
  const date = new Date(Date.UTC(year ?? 2000, monthNumber ?? 1, 0));
  return date.toISOString().slice(0, 10);
}
