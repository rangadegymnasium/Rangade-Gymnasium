/** Helpers for the audit log viewer. Kept framework-free so they can be unit tested. */
import { displayLoginId, isMobileLoginEmail } from '@/lib/login-id';

/** Keys whose values are never shown in the audit viewer (credentials and health data). */
const REDACT_KEY = /(password|secret|token|api_?key|otp|authorization|health|medical|condition|injur|allerg|medication|pregnan|declaration_answers|answers|symptom|diagnos)/i;

export const REDACTED = '[hidden]';

export function redact(value: unknown, depth = 0): unknown {
  if (depth > 6) return '…';
  if (Array.isArray(value)) return value.map((v) => redact(v, depth + 1));
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) out[k] = REDACT_KEY.test(k) ? REDACTED : redact(v, depth + 1);
    return out;
  }
  return value;
}

export interface FieldChange {
  field: string;
  before: unknown;
  after: unknown;
}

function isObject(v: unknown): v is Record<string, unknown> {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
}

/** Flat list of changed fields between context.before and context.after (one level deep, nested objects compared as JSON). */
export function diffBeforeAfter(context: Record<string, unknown> | null | undefined): FieldChange[] | null {
  if (!context) return null;
  const before = context.before;
  const after = context.after;
  if (!isObject(before) && !isObject(after)) return null;
  const b = isObject(before) ? (redact(before) as Record<string, unknown>) : {};
  const a = isObject(after) ? (redact(after) as Record<string, unknown>) : {};
  const keys = [...new Set([...Object.keys(b), ...Object.keys(a)])].filter((k) => !['updated_at', 'created_at'].includes(k));
  return keys
    .filter((k) => JSON.stringify(b[k]) !== JSON.stringify(a[k]))
    .map((k) => ({ field: k, before: b[k], after: a[k] }));
}

export function displayValue(value: unknown): string {
  if (value === null || value === undefined || value === '') return '—';
  // Internal mobile-login addresses are shown as the mobile number people actually use.
  if (typeof value === 'string') return isMobileLoginEmail(value) ? displayLoginId(value) : value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return JSON.stringify(value);
}

/** Context entries other than before/after, redacted. */
export function otherContext(context: Record<string, unknown> | null | undefined): Array<[string, string]> {
  if (!context) return [];
  const safe = redact(context) as Record<string, unknown>;
  return Object.entries(safe)
    .filter(([k]) => k !== 'before' && k !== 'after')
    .map(([k, v]) => [k, displayValue(v)]);
}

/** Human labels for actions whose generic wording would mislead (logins are mobile number + admin-set password). */
const ACTION_LABELS: Record<string, string> = {
  'account.login_created': 'Account — login created (mobile number + password)',
  'account.password_set_by_admin': 'Account — password reset by admin',
  'auth.password_changed': 'Account — password changed by the user',
  'member.login_invited': 'Member — login created',
  'account.invite_resent': 'Account — invite resent (old email invitations)',
  'membership.dates_changed': 'Membership — dates changed',
  'member.joined_on_changed': 'Member — joining date changed',
};

export function humaniseAction(action: string): string {
  const label = ACTION_LABELS[action];
  if (label) return label;
  const [entity, verb] = action.split('.');
  const words = (s: string | undefined) => (s ?? '').replace(/_/g, ' ');
  if (!verb) return words(entity).replace(/^\w/, (c) => c.toUpperCase());
  return `${words(entity).replace(/^\w/, (c) => c.toUpperCase())} — ${words(verb)}`;
}

/** Actions known from the backend migrations, for the filter list. */
export const KNOWN_AUDIT_ACTIONS = [
  'auth.login_failed',
  'auth.password_changed',
  'account.status_changed', 'account.permissions_updated', 'account.invite_resent', 'account.sessions_revoked',
  'account.login_created', 'account.password_set_by_admin',
  'member.created', 'member.updated', 'member.joined_on_changed', 'member.deactivated', 'member.merged', 'member.duplicate_override', 'member.login_invited',
  'member.note_added', 'member.note_archived',
  'health_declaration.submitted', 'health_declaration.viewed', 'health_declaration.flagged', 'health_declaration.reviewed',
  'privacy.request_submitted',
  'plan.created', 'plan.updated', 'plan.deactivated',
  'membership.created', 'membership.renewed', 'membership.frozen', 'membership.extended', 'membership.dates_changed', 'membership.held', 'membership.hold_released',
  'membership.status_refresh',
  'payment.recorded', 'payment.reversed', 'payment.dispute_flagged', 'payment.dispute_resolved',
  'invoice.finalised', 'invoice.cancelled', 'invoice.adjusted',
  'attendance.corrected', 'attendance.manual_entry',
  'staff.created', 'staff.updated', 'staff.deactivated', 'role.assigned', 'role.changed', 'role.removed',
  'task.created', 'task.status_changed', 'task.rescheduled', 'task.escalated',
  'settings.gym_updated', 'settings.attendance_updated',
  'notification.cancelled', 'notification.retry_queued', 'notification.member_paused', 'notification.member_resumed',
  'notification.preferences_updated', 'notification.scheduler_run',
  'notification.rule_created', 'notification.rule_updated', 'notification.template_created', 'notification.template_updated',
  'notification.template_provider_approved',
  'report.exported',
];

export const ENTITY_TYPES = [
  'member', 'health_declaration', 'membership', 'membership_plan', 'payment', 'invoice', 'attendance_record', 'staff_profile',
  'profile', 'user_role', 'gym', 'task', 'privacy_request', 'notification_outbox', 'notification_template',
  'notification_preference', 'reminder_rule', 'report',
];
