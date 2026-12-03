/** Helpers for the audit log viewer. Kept framework-free so they can be unit tested. */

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
  if (typeof value === 'string') return value;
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

export function humaniseAction(action: string): string {
  const [entity, verb] = action.split('.');
  const words = (s: string | undefined) => (s ?? '').replace(/_/g, ' ');
  if (!verb) return words(entity).replace(/^\w/, (c) => c.toUpperCase());
  return `${words(entity).replace(/^\w/, (c) => c.toUpperCase())} — ${words(verb)}`;
}

/** Actions known from the backend migrations, for the filter list. */
export const KNOWN_AUDIT_ACTIONS = [
  'auth.login_failed',
  'member.created', 'member.updated', 'member.deactivated', 'member.merged',
  'health_declaration.submitted', 'health_declaration.viewed',
  'membership.created', 'membership.renewed', 'membership.frozen', 'membership.extended', 'membership.hold_changed',
  'payment.recorded', 'payment.reversed', 'payment.disputed',
  'invoice.finalised', 'invoice.cancelled', 'invoice.adjusted',
  'attendance.corrected',
  'staff.created', 'staff.updated', 'staff.deactivated', 'role.changed',
  'settings.gym_updated',
  'notification.cancelled', 'notification.retry_queued', 'notification.member_paused', 'notification.member_resumed',
  'notification.rule_created', 'notification.rule_updated', 'notification.template_created', 'notification.template_updated',
  'notification.template_provider_approved',
  'report.exported',
];

export const ENTITY_TYPES = [
  'member', 'health_declaration', 'membership', 'payment', 'invoice', 'attendance', 'staff', 'profile', 'gym',
  'notification_outbox', 'notification_template', 'notification_preference', 'reminder_rule', 'report',
];
