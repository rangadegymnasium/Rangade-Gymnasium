import { addDaysToDate, gymToday } from '@/lib/dates';
import type {
  Membership,
  NotificationCategory,
  NotificationChannel,
  NotificationPreferences,
  ReminderRule,
} from '@/types/domain';

export interface ReminderRuleSeed {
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

/**
 * Development defaults only. The gym owner must confirm the final schedule,
 * channels and message wording before live messaging is enabled.
 */
export const DEFAULT_REMINDER_RULES: ReminderRuleSeed[] = [
  {
    trigger_key: 'membership_due_4d',
    label: '4 days before expiry',
    offset_days: -4,
    channel_whatsapp: true,
    channel_email: true,
    enabled: true,
    send_time: '10:00',
    is_marketing: false,
    sort_order: 1,
  },
  {
    trigger_key: 'membership_due_3d',
    label: '3 days before expiry',
    offset_days: -3,
    channel_whatsapp: true,
    channel_email: true,
    enabled: true,
    send_time: '10:00',
    is_marketing: false,
    sort_order: 2,
  },
  {
    trigger_key: 'membership_due_date',
    label: 'Fee due date',
    offset_days: 0,
    channel_whatsapp: true,
    channel_email: true,
    enabled: true,
    send_time: '10:00',
    is_marketing: false,
    sort_order: 3,
  },
  {
    trigger_key: 'membership_overdue',
    label: 'Overdue balance reminder',
    offset_days: 3,
    channel_whatsapp: true,
    channel_email: true,
    enabled: true,
    send_time: '11:00',
    is_marketing: false,
    sort_order: 4,
  },
  {
    trigger_key: 'membership_expired',
    label: 'Membership expiry notice',
    offset_days: 0,
    channel_whatsapp: true,
    channel_email: true,
    enabled: true,
    send_time: '10:00',
    is_marketing: false,
    sort_order: 5,
  },
  {
    trigger_key: 'membership_rejoin_7d',
    label: 'Rejoining follow-up (7 days)',
    offset_days: 7,
    channel_whatsapp: true,
    channel_email: true,
    enabled: true,
    send_time: '11:00',
    is_marketing: true,
    sort_order: 6,
  },
  {
    trigger_key: 'membership_rejoin_final',
    label: 'Final rejoining follow-up (21 days)',
    offset_days: 21,
    channel_whatsapp: false,
    channel_email: true,
    enabled: false,
    send_time: '11:00',
    is_marketing: true,
    sort_order: 7,
  },
];

export interface ReminderPlanInput {
  gymId: string;
  memberId: string;
  membership: Pick<
    Membership,
    | 'id'
    | 'start_date'
    | 'end_date'
    | 'due_date'
    | 'total_minor'
    | 'outstanding_minor'
    | 'status'
    | 'grace_days'
  >;
  memberStatus: string;
  preferences: NotificationPreferences | null;
  phone: string | null;
  email: string | null;
  rules: ReminderRule[];
  today?: string;
  existingKeys?: string[];
}

export interface PlannedReminder {
  category: NotificationCategory;
  channel: NotificationChannel;
  scheduled_for: string;
  cycle_key: string;
  idempotency_key: string;
  is_marketing: boolean;
  /** 'due' = anchored on the unpaid invoice due date; 'expiry' = on the membership end date. */
  anchor_kind: ReminderAnchorKind;
  anchor_date: string;
}

export type ReminderAnchorKind = 'due' | 'expiry';

const PAYMENT_CATEGORIES: NotificationCategory[] = [
  'membership_due_4d', 'membership_due_3d', 'membership_due_date', 'membership_overdue',
];
const MARKETING_CATEGORIES: NotificationCategory[] = ['membership_rejoin_7d', 'membership_rejoin_final'];

/**
 * Idempotency key from TSD 9.2, identical to notification_idempotency_key() in SQL:
 *   gym_id:member_id:membership_id:cycle_start:trigger:channel:template_version
 * The trigger segment carries the anchor (trigger@YYYY-MM-DD, or an event
 * reference such as a payment id) so a moved expiry yields a new reminder while
 * repeated scheduler runs for the same anchor collide.
 */
export function buildIdempotencyKey(input: {
  gymId: string;
  memberId: string;
  membershipId: string | null;
  cycleStart: string | null;
  trigger: NotificationCategory;
  anchor?: string | null;
  channel: NotificationChannel;
  templateVersion: number | string;
}): string {
  const version = String(input.templateVersion).replace(/^v/i, '');
  return [
    input.gymId,
    input.memberId,
    input.membershipId ?? 'none',
    input.cycleStart ?? 'none',
    input.anchor ? `${input.trigger}@${input.anchor}` : input.trigger,
    input.channel,
    `v${version || '1'}`,
  ].join(':');
}

export interface ReminderPlanInputExtras {
  /** Effective (date-derived) membership status; defaults to membership.status. */
  effectiveStatus?: string;
  /** A later, non-cancelled membership exists: this cycle no longer gets lifecycle reminders. */
  hasNewerMembership?: boolean;
  templateVersions?: Partial<Record<NotificationCategory, number>>;
}

/**
 * Mirrors reminder_schedule() in SQL:
 * - fee reminders (4d/3d/due date) anchor on the invoice due date while a
 *   balance is outstanding, and on the expiry date as renewal reminders;
 * - overdue reminders need an outstanding balance;
 * - expiry and rejoining notices anchor on the end date; rejoining needs the
 *   membership to be expired and separate marketing consent;
 * - a paused member, a newer membership, or a frozen/upcoming/cancelled cycle
 *   gets nothing.
 */
export function planReminders(input: ReminderPlanInput & ReminderPlanInputExtras): PlannedReminder[] {
  const today = input.today ?? gymToday();
  const preferences = input.preferences;
  if (!preferences) return [];
  const existing = new Set(input.existingKeys ?? []);
  const effective = input.effectiveStatus ?? input.membership.status;
  if (input.membership.status === 'cancelled' || input.membership.status === 'on_hold') return [];
  if (['frozen', 'upcoming', 'cancelled', 'on_hold'].includes(effective)) return [];
  if (input.memberStatus === 'cancelled' || input.memberStatus === 'enquiry') return [];
  if (input.hasNewerMembership) return [];
  const paused = preferences.paused_until != null && preferences.paused_until.slice(0, 10) >= today;
  if (paused) return [];

  const outstanding = input.membership.outstanding_minor > 0;
  const { due_date: dueDate, end_date: endDate, start_date: startDate } = input.membership;
  const expiryRuleEnabled = input.rules.some((rule) => rule.trigger_key === 'membership_expired' && rule.enabled);
  const plans: PlannedReminder[] = [];

  for (const rule of [...input.rules].sort((a, b) => a.sort_order - b.sort_order)) {
    if (!rule.enabled) continue;
    const anchors: Array<{ kind: ReminderAnchorKind; date: string }> = [];
    if (['membership_due_4d', 'membership_due_3d', 'membership_due_date'].includes(rule.trigger_key)) {
      if (outstanding) anchors.push({ kind: 'due', date: dueDate });
      if (!(outstanding && dueDate === endDate)) anchors.push({ kind: 'expiry', date: endDate });
    } else if (rule.trigger_key === 'membership_overdue') {
      if (outstanding) anchors.push({ kind: 'due', date: dueDate });
    } else if (['membership_expired', 'membership_rejoin_7d', 'membership_rejoin_final'].includes(rule.trigger_key)) {
      anchors.push({ kind: 'expiry', date: endDate });
    }

    for (const anchor of anchors) {
      if (addDaysToDate(anchor.date, rule.offset_days) !== today) continue;
      if (rule.trigger_key === 'membership_due_date' && anchor.kind === 'expiry' && expiryRuleEnabled) continue;
      if (rule.offset_days < 0 && today > endDate) continue;
      if (MARKETING_CATEGORIES.includes(rule.trigger_key) && effective !== 'expired') continue;
      if (PAYMENT_CATEGORIES.includes(rule.trigger_key) && !preferences.payment_reminders) continue;
      if (rule.trigger_key === 'membership_expired' && !preferences.service_updates) continue;
      // Rejoining messages are marketing and need their own permission.
      if (MARKETING_CATEGORIES.includes(rule.trigger_key) && !preferences.rejoining_marketing) continue;

      const channels: NotificationChannel[] = [];
      if (rule.channel_whatsapp && preferences.whatsapp_enabled && input.phone) channels.push('whatsapp');
      if (rule.channel_email && preferences.email_enabled && input.email) channels.push('email');
      for (const channel of channels) {
        const key = buildIdempotencyKey({
          gymId: input.gymId,
          memberId: input.memberId,
          membershipId: input.membership.id,
          cycleStart: startDate,
          trigger: rule.trigger_key,
          anchor: anchor.date,
          channel,
          templateVersion: input.templateVersions?.[rule.trigger_key] ?? 1,
        });
        if (existing.has(key)) continue;
        // Secondary guard (ignores template version), as in queue_membership_notice().
        const versionless = key.replace(/:v\d+$/, ':');
        if ([...existing].some((candidate) => candidate.startsWith(versionless))) continue;
        existing.add(key);
        plans.push({
          category: rule.trigger_key,
          channel,
          scheduled_for: `${today}T${rule.send_time.slice(0, 5)}:00+05:30`,
          cycle_key: `${input.membership.id}:${startDate}`,
          idempotency_key: key,
          is_marketing: rule.is_marketing,
          anchor_kind: anchor.kind,
          anchor_date: anchor.date,
        });
      }
    }
  }
  return plans;
}

export function isCategoryAllowed(
  category: NotificationCategory,
  channel: NotificationChannel,
  preferences: NotificationPreferences | null,
): boolean {
  if (!preferences) return false;
  if (channel === 'whatsapp' && !preferences.whatsapp_enabled) return false;
  if (channel === 'email' && !preferences.email_enabled) return false;
  const marketing: NotificationCategory[] = ['membership_rejoin_7d', 'membership_rejoin_final'];
  if (marketing.includes(category)) return preferences.rejoining_marketing;
  const service: NotificationCategory[] = ['welcome', 'payment_receipt', 'invoice_ready', 'renewal_confirmed', 'renewal_request', 'membership_expired', 'goal_reminder'];
  if (service.includes(category)) return preferences.service_updates;
  return preferences.payment_reminders;
}

export function retryDelaySeconds(attempt: number, options?: { baseSeconds?: number; maxSeconds?: number; jitterKey?: string }): number {
  const base = options?.baseSeconds ?? 60;
  const max = options?.maxSeconds ?? 3600;
  const exponential = Math.min(max, base * 2 ** Math.max(0, attempt - 1));
  if (!options?.jitterKey) return exponential;
  const jitter = hashString(options.jitterKey) % Math.max(1, Math.floor(exponential * 0.2));
  return Math.min(max, exponential + jitter);
}

export function hashString(value: string): number {
  let hash = 0;
  for (let index = 0; index < value.length; index += 1) {
    hash = (hash * 31 + value.charCodeAt(index)) >>> 0;
  }
  return hash;
}

export function isTransientProviderStatus(status: number): boolean {
  return status === 408 || status === 409 || status === 425 || status === 429 || status >= 500;
}

export function isPermanentProviderStatus(status: number): boolean {
  return status >= 400 && status < 500 && !isTransientProviderStatus(status);
}

export function renderTemplate(body: string, variables: Record<string, string | number | null | undefined>): string {
  return body.replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (_match, key: string) => {
    const value = variables[key];
    return value === null || value === undefined ? '' : String(value);
  });
}

export const TEMPLATE_VARIABLES = [
  'member_name',
  'member_code',
  'gym_name',
  'gym_phone',
  'gym_email',
  'plan_name',
  'due_date',
  'expiry_date',
  'balance',
  'amount_paid',
  'invoice_no',
  'receipt_no',
  'invoice_link',
  'renewal_contact',
] as const;
