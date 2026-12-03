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
}

/**
 * Idempotency key format from the TSD:
 * gym:member:membership:cycle_start:trigger:channel:template_version
 */
export function buildIdempotencyKey(input: {
  gymId: string;
  memberId: string;
  membershipId: string;
  cycleKey: string;
  trigger: NotificationCategory;
  channel: NotificationChannel;
  templateVersion: number | string;
}): string {
  return [
    input.gymId,
    input.memberId,
    input.membershipId,
    input.cycleKey,
    input.trigger,
    input.channel,
    String(input.templateVersion),
  ].join(':');
}

export function planReminders(input: ReminderPlanInput): PlannedReminder[] {
  const today = input.today ?? gymToday();
  const preferences = input.preferences;
  const existing = new Set(input.existingKeys ?? []);
  const settled = input.membership.outstanding_minor <= 0;
  const membershipClosed = input.membership.status === 'cancelled' || input.memberStatus === 'cancelled' || input.memberStatus === 'enquiry';
  if (membershipClosed) return [];

  const paused =
    preferences?.paused_until != null && preferences.paused_until.slice(0, 10) >= today;

  const plans: PlannedReminder[] = [];
  const expiryRuleEnabled = input.rules.some((rule) => rule.trigger_key === 'membership_expired' && rule.enabled);

  for (const rule of input.rules) {
    if (!rule.enabled) continue;
    const anchor =
      rule.trigger_key === 'membership_expired' ||
      rule.trigger_key === 'membership_rejoin_7d' ||
      rule.trigger_key === 'membership_rejoin_final'
        ? input.membership.end_date
        : input.membership.due_date;
    const targetDate = addDaysToDate(anchor, rule.offset_days);
    if (targetDate !== today) continue;

    // On the expiry day, the expiry notice replaces a generic due-date message.
    if (
      rule.trigger_key === 'membership_due_date' &&
      expiryRuleEnabled &&
      input.membership.due_date === input.membership.end_date
    ) {
      continue;
    }

    const paymentCategory: NotificationCategory[] = [
      'membership_due_4d', 'membership_due_3d', 'membership_due_date', 'membership_overdue',
    ];
    // Payment reminders stop when the invoice is paid. Expiry and rejoining
    // messages follow the membership lifecycle and do not depend on balance.
    if (settled && paymentCategory.includes(rule.trigger_key)) continue;

    // Overdue reminders only apply when money is genuinely outstanding.
    if (rule.trigger_key === 'membership_overdue' && input.membership.outstanding_minor <= 0) continue;

    // Pre-expiry reminders are irrelevant once a membership has expired.
    if (rule.offset_days < 0 && today > input.membership.end_date) continue;

    if (rule.is_marketing && !preferences?.rejoining_marketing) continue;
    if (paused) continue;

    const channels: NotificationChannel[] = [];
    if (rule.channel_whatsapp && preferences?.whatsapp_enabled !== false && input.phone) channels.push('whatsapp');
    if (rule.channel_email && preferences?.email_enabled !== false && input.email) channels.push('email');

    for (const channel of channels) {
      if (!isCategoryAllowed(rule.trigger_key, channel, preferences)) continue;
      const cycleKey = `${input.membership.id}:${input.membership.end_date}`;
      const key = buildIdempotencyKey({
        gymId: input.gymId,
        memberId: input.memberId,
        membershipId: input.membership.id,
        cycleKey,
        trigger: rule.trigger_key,
        channel,
        templateVersion: 1,
      });
      if (existing.has(key)) continue;
      plans.push({
        category: rule.trigger_key,
        channel,
        scheduled_for: `${today}T${rule.send_time}:00+05:30`,
        cycle_key: cycleKey,
        idempotency_key: key,
        is_marketing: rule.is_marketing,
      });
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
  const service: NotificationCategory[] = ['welcome', 'payment_receipt', 'invoice_ready', 'renewal_confirmed', 'renewal_request', 'membership_expired'];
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
