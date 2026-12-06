import type {
  GymSettings,
  NotificationCategory,
  NotificationOutboxItem,
  NotificationStatus,
} from '@/types/domain';
import { hasKey, getLanguage, translate, translateIn } from '@/lib/i18n';

/**
 * Message tokens the server-side dispatcher fills in (TSD 10.4), plus the legacy aliases it still accepts.
 * An unknown token blocks the send on the server, so the editor warns about anything else.
 */
export const SUPPORTED_TOKENS = [
  'member_name',
  'member_code',
  'gym_name',
  'gym_phone',
  'gym_email',
  'gym_address',
  'plan_name',
  'due_date',
  'expiry_date',
  'balance',
  'amount_paid',
  'payment_mode',
  'invoice_no',
  'receipt_no',
  'invoice_total',
  'invoice_link',
  'renewal_contact',
  // Legacy aliases (still filled by the dispatcher).
  'outstanding_amount',
  'payment_amount',
  'support_phone',
  'support_email',
] as const;

export type SupportedToken = (typeof SUPPORTED_TOKENS)[number];

/** Clearly fictional values used only for previews. Never real member data, never health data. */
export const SAMPLE_VALUES: Record<SupportedToken, string> = {
  member_name: 'Asha Patil',
  member_code: 'RG-0001',
  gym_name: 'Rangade Gymnasium',
  gym_phone: '+91 90000 00000',
  gym_email: 'help@example.com',
  gym_address: 'Main Road, Pune',
  plan_name: 'Monthly',
  due_date: '07 Dec 2026',
  expiry_date: '07 Dec 2026',
  balance: '₹1,200.00',
  amount_paid: '₹1,200.00',
  payment_mode: 'UPI',
  invoice_no: 'RG/2026-27/00012',
  receipt_no: 'RG/RC/2026-27/00012',
  invoice_total: '₹1,200.00',
  invoice_link: 'https://example.com/member/invoices',
  renewal_contact: '+91 90000 00000',
  outstanding_amount: '₹1,200.00',
  payment_amount: '₹1,200.00',
  support_phone: '+91 90000 00000',
  support_email: 'help@example.com',
};

export interface TemplateKeyInfo {
  /** Template key as named in TSD 10.4. */
  specKey: string;
  /** Category stored by the app. */
  category: NotificationCategory;
  label: string;
  purpose: string;
  suggested: SupportedToken[];
  /** Marketing / rejoining messages need separate permission (SOP 12.2, TSD 10.3). */
  marketing: boolean;
}

export const TEMPLATE_KEYS: TemplateKeyInfo[] = [
  { specKey: 'membership_due_4d', category: 'membership_due_4d', label: 'First reminder (4 days before)', purpose: 'First due / expiry reminder', suggested: ['member_name', 'due_date', 'balance', 'renewal_contact'], marketing: false },
  { specKey: 'membership_due_3d', category: 'membership_due_3d', label: 'Second reminder (3 days before)', purpose: 'Second due / expiry reminder', suggested: ['member_name', 'due_date', 'balance', 'renewal_contact'], marketing: false },
  { specKey: 'membership_due_date', category: 'membership_due_date', label: 'Due date notice', purpose: 'Fee due today', suggested: ['member_name', 'due_date', 'balance', 'renewal_contact'], marketing: false },
  { specKey: 'membership_overdue', category: 'membership_overdue', label: 'Overdue reminder', purpose: 'Outstanding balance after the due date', suggested: ['member_name', 'balance', 'renewal_contact'], marketing: false },
  { specKey: 'membership_expired', category: 'membership_expired', label: 'Expiry notice', purpose: 'Membership has expired', suggested: ['member_name', 'expiry_date', 'renewal_contact'], marketing: false },
  { specKey: 'membership_rejoin_7d', category: 'membership_rejoin_7d', label: 'Rejoining follow-up (7 days after)', purpose: 'Ask whether the member wishes to restart', suggested: ['member_name', 'gym_name', 'renewal_contact'], marketing: true },
  { specKey: 'membership_rejoin_final', category: 'membership_rejoin_final', label: 'Final rejoining follow-up (optional)', purpose: 'Optional last follow-up 15–30 days after expiry', suggested: ['member_name', 'gym_name', 'renewal_contact'], marketing: true },
  { specKey: 'payment_received', category: 'payment_receipt', label: 'Payment received', purpose: 'Payment acknowledgement', suggested: ['member_name', 'amount_paid', 'receipt_no'], marketing: false },
  { specKey: 'invoice_ready', category: 'invoice_ready', label: 'Invoice ready', purpose: 'Invoice available to download', suggested: ['member_name', 'invoice_no', 'invoice_link'], marketing: false },
  { specKey: 'welcome', category: 'welcome', label: 'Welcome', purpose: 'Account activated', suggested: ['member_name', 'member_code', 'gym_name'], marketing: false },
  { specKey: 'renewal_confirmed', category: 'renewal_confirmed', label: 'Renewal confirmed', purpose: 'Renewal recorded', suggested: ['member_name', 'plan_name', 'expiry_date'], marketing: false },
  { specKey: 'renewal_request', category: 'renewal_request', label: 'Renewal request received', purpose: 'Acknowledge a renewal request', suggested: ['member_name', 'renewal_contact'], marketing: false },
  { specKey: 'goal_reminder', category: 'goal_reminder', label: 'Goal reminder', purpose: 'Copy of a reminder the member set on their own fitness goal (sent only if the member chose WhatsApp/email for it)', suggested: ['member_name', 'gym_name'], marketing: false },
];

/** The six keys TSD 10.4 requires; shown first and flagged when missing. */
export const REQUIRED_SPEC_KEYS = ['membership_due_4d', 'membership_due_3d', 'membership_expired', 'membership_rejoin_7d', 'payment_received', 'invoice_ready'];

export function templateKeyInfo(category: NotificationCategory): TemplateKeyInfo {
  return TEMPLATE_KEYS.find((info) => info.category === category) ?? {
    specKey: category,
    category,
    label: category,
    purpose: '',
    suggested: [],
    marketing: false,
  };
}

/** Label in the current language (TemplateKeyInfo.label stays English: it is also the default stored template name). */
export function categoryLabel(category: string): string {
  const key = `adminComms.categories.${category}`;
  if (hasKey(key)) return translateIn(getLanguage(), key);
  return TEMPLATE_KEYS.find((info) => info.category === category)?.label ?? category.replace(/_/g, ' ');
}

export function categoryPurpose(category: string): string {
  const key = `adminComms.purposes.${category}`;
  if (hasKey(key)) return translateIn(getLanguage(), key);
  return TEMPLATE_KEYS.find((info) => info.category === category)?.purpose ?? '';
}

const TOKEN_RE = /{{\s*([a-zA-Z0-9_]+)\s*}}/g;

export function extractTokens(body: string): string[] {
  const found = new Set<string>();
  for (const match of body.matchAll(TOKEN_RE)) if (match[1]) found.add(match[1].toLowerCase());
  return [...found];
}

/** Health / medical words that must never appear in a message token (PRD 7.2, 7.5; TSD 10.3). */
const HEALTH_PATTERN = /(health|medical|medic|condition|injur|allerg|diagnos|pregnan|blood|disease|diabet|asthma|cardiac|heart|surgery|illness|disab|symptom|declaration)/i;

export function healthTokens(body: string): string[] {
  return extractTokens(body).filter((token) => HEALTH_PATTERN.test(token));
}

export function unknownTokens(body: string): string[] {
  return extractTokens(body).filter((token) => !(SUPPORTED_TOKENS as readonly string[]).includes(token));
}

/** Sentences that look like they disclose health information in fixed text. */
export function healthWordsInText(body: string): boolean {
  const withoutTokens = body.replace(TOKEN_RE, ' ');
  return /\b(health declaration|medical|injury|injuries|allergy|allergies|diagnosis|pregnan\w*|blood pressure|diabet\w*|asthma|heart condition)\b/i.test(withoutTokens);
}

/** Preview with fictional sample values. Health-related or unknown tokens are shown as a blocked marker, never filled. */
export function renderPreview(body: string, overrides: Partial<Record<SupportedToken, string>> = {}): string {
  const values: Record<string, string> = { ...SAMPLE_VALUES, ...overrides };
  return body.replace(TOKEN_RE, (_match, raw: string) => {
    const key = raw.toLowerCase();
    if (HEALTH_PATTERN.test(key)) return '[blocked: health data is never sent]';
    return values[key] ?? `[unknown: ${key}]`;
  });
}

/* Outbox ------------------------------------------------------------- */

export type FailureKind = 'transient' | 'permanent' | 'ambiguous' | 'suppressed' | 'unknown';

export type OutboxRow = NotificationOutboxItem;

/** Failure class recorded by the dispatcher (`failure_kind`); 'unknown' when a failed row has none. */
export function failureKind(item: OutboxRow): FailureKind {
  return item.failure_kind ?? 'unknown';
}

/**
 * Only transient failures below the attempt cap may be retried from the UI (PRD 7.4, TSD 9.3). Rows without a
 * recorded failure class are left to the server, which refuses permanent failures.
 */
export function canRetry(item: OutboxRow): boolean {
  if (item.status !== 'failed' || item.attempts >= item.max_attempts) return false;
  const kind = failureKind(item);
  return kind === 'transient' || kind === 'unknown';
}

export function retryBlockedReason(item: OutboxRow): string | null {
  if (item.status !== 'failed') return null;
  if (item.attempts >= item.max_attempts) return translate('adminComms.retryBlocked.maxAttempts');
  const kind = failureKind(item);
  if (kind === 'permanent') return translate('adminComms.retryBlocked.permanent');
  if (kind === 'ambiguous') return translate('adminComms.retryBlocked.ambiguous');
  if (kind === 'suppressed') return translate('adminComms.retryBlocked.suppressed');
  return null;
}

export function failureKindLabel(kind: FailureKind): string {
  return translateIn(getLanguage(), `adminComms.failure.${kind}`);
}

export function canCancel(item: OutboxRow): boolean {
  return item.status === 'scheduled' || item.status === 'processing';
}

/** Outbox statuses shown in the filter ("suppressed" is shown as "Skipped" to staff). */
export const OUTBOX_STATUSES: NotificationStatus[] = ['scheduled', 'processing', 'sent', 'delivered', 'failed', 'cancelled', 'suppressed', 'ready_manual'];

export function outboxStatusLabel(status: NotificationStatus): string {
  const key = `adminComms.outboxStatus.${status}`;
  return hasKey(key) ? translateIn(getLanguage(), key) : status;
}

/* Reminder policy stored in gym.settings (jsonb merge in settings_update) -- */

export interface ReminderPolicy {
  /** Days between overdue reminders. */
  overdue_repeat_days: number;
  /** Maximum overdue reminders per billing cycle. */
  overdue_max_reminders: number;
  /** When overdue reminders stop. */
  overdue_stop: 'paid' | 'paid_or_expired_30d' | 'paid_or_max';
  /** Max delivery attempts per message for transient failures. */
  max_delivery_attempts: number;
  /** Default send time for reminders (Asia/Kolkata, HH:mm). */
  reminder_send_time: string;
}

export const DEFAULT_REMINDER_POLICY: ReminderPolicy = {
  overdue_repeat_days: 3,
  overdue_max_reminders: 3,
  overdue_stop: 'paid_or_max',
  max_delivery_attempts: 3,
  reminder_send_time: '10:00',
};

export function readReminderPolicy(settings: GymSettings | null | undefined): ReminderPolicy {
  const raw = (settings ?? {}) as unknown as Record<string, unknown>;
  const policy = (raw.reminder_policy ?? {}) as Partial<ReminderPolicy>;
  return { ...DEFAULT_REMINDER_POLICY, ...policy, reminder_send_time: (raw.reminder_send_time as string | undefined) ?? policy.reminder_send_time ?? DEFAULT_REMINDER_POLICY.reminder_send_time };
}
