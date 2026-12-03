import { formatDate } from '@/lib/dates';
import { formatINR } from '@/lib/money';
import { buildIdempotencyKey, isCategoryAllowed, renderTemplate } from '@/lib/reminders';
import type { NotificationCategory, NotificationChannel, NotificationOutboxItem } from '@/types/domain';
import type { DemoDb } from './types';

export interface QueueNotificationInput {
  memberId: string;
  membershipId: string | null;
  category: NotificationCategory;
  channel: NotificationChannel;
  templateKey?: string;
  scheduledAt: string;
  cycleKey: string;
  providerTemplateVersion?: number;
  /** Anchor date (or event reference) for the idempotency key's trigger segment. */
  anchor?: string | null;
  anchorKind?: 'due' | 'expiry' | 'event';
}

export function recordCommunicationConsent(
  database: DemoDb,
  memberId: string,
  choices: { whatsapp_enabled: boolean; email_enabled: boolean; service_updates: boolean; payment_reminders: boolean; rejoining_marketing: boolean },
  source: string,
  versions: { wording?: string | null; privacyNotice?: string | null } = {},
): void {
  const privacyNotice = versions.privacyNotice
    ?? ((database.gym.settings as unknown as Record<string, unknown>).privacy_notice_version as string | undefined) ?? null;
  const capturedAt = new Date().toISOString();
  const records = [
    ['notification_channel', 'whatsapp', choices.whatsapp_enabled],
    ['notification_channel', 'email', choices.email_enabled],
    ['service_updates', 'all', choices.service_updates],
    ['payment_reminders', 'all', choices.payment_reminders],
    ['rejoining_marketing', 'all', choices.rejoining_marketing],
  ] as const;
  for (const [purpose, channel, choice] of records) {
    database.consent_records.push({
      id: crypto.randomUUID(), gym_id: database.gym.id, subject_id: memberId,
      purpose, channel, choice, wording_version: versions.wording || 'registration-consent-v1',
      privacy_notice_version: privacyNotice, captured_at: capturedAt, source,
    });
  }
}

export function queueNotification(database: DemoDb, input: QueueNotificationInput): NotificationOutboxItem | null {
  const member = database.members.find((candidate) => candidate.id === input.memberId);
  if (!member) return null;
  const prefs = database.preferences.find((pref) => pref.member_id === input.memberId);
  if (!prefs) return null;
  if (!isCategoryAllowed(input.category, input.channel, prefs)) return null;
  if (input.channel === 'whatsapp' && (!prefs.whatsapp_enabled || !member.phone)) return null;
  if (input.channel === 'email' && (!prefs.email_enabled || !member.email)) return null;
  const templateKey = input.templateKey ?? `${input.channel}_${input.category}`;
  const template = database.templates.find(
    (candidate) => candidate.channel === input.channel && candidate.template_key === input.category && candidate.is_active,
  );
  if (!template) return null;
  const version = input.providerTemplateVersion ?? template.version;
  const membership = input.membershipId ? database.memberships.find((candidate) => candidate.id === input.membershipId) : undefined;
  const anchor = input.anchor ?? (input.cycleKey.split(':')[1] || null);
  const idempotencyKey = buildIdempotencyKey({
    gymId: database.gym.id,
    memberId: input.memberId,
    membershipId: input.membershipId,
    cycleStart: membership?.start_date ?? null,
    trigger: input.category,
    anchor,
    channel: input.channel,
    templateVersion: version,
  });
  const existing = database.outbox.find((item) => item.idempotency_key === idempotencyKey);
  if (existing) return existing;
  const item: NotificationOutboxItem = {
    id: crypto.randomUUID(),
    member_id: member.id,
    member_name: member.full_name,
    member_code: member.member_code,
    membership_id: input.membershipId,
    category: input.category,
    channel: input.channel,
    template_key: templateKey,
    scheduled_at: input.scheduledAt,
    status: 'scheduled',
    attempts: 0,
    max_attempts: 3,
    provider_message_id: null,
    last_error: null,
    sent_at: null,
    delivered_at: null,
    cancelled_at: null,
    cancel_reason: null,
    cycle_key: input.cycleKey,
    created_at: new Date().toISOString(),
    idempotency_key: idempotencyKey,
    anchor_kind: input.anchorKind ?? (input.anchor ? 'expiry' : 'event'),
    anchor_date: input.anchor && /^\d{4}-\d{2}-\d{2}$/.test(input.anchor) ? input.anchor : null,
  };
  database.outbox.push(item);
  return item;
}

export function cancelPendingFeeReminders(database: DemoDb, membershipId: string, reason: string, paymentOnly = false): number {
  let count = 0;
  const feeCategories: NotificationCategory[] = [
    'membership_due_4d',
    'membership_due_3d',
    'membership_due_date',
    'membership_overdue',
    ...(paymentOnly ? [] : ['membership_expired', 'membership_rejoin_7d', 'membership_rejoin_final'] as NotificationCategory[]),
  ];
  for (const item of database.outbox) {
    if (
      item.membership_id === membershipId &&
      item.status === 'scheduled' &&
      feeCategories.includes(item.category)
    ) {
      item.status = 'cancelled';
      item.cancelled_at = new Date().toISOString();
      item.cancel_reason = reason;
      count += 1;
    }
  }
  return count;
}

export function notificationVariables(database: DemoDb, item: NotificationOutboxItem): Record<string, string> {
  const member = database.members.find((candidate) => candidate.id === item.member_id);
  const membership = database.memberships.find((candidate) => candidate.id === item.membership_id);
  const invoice = database.invoices.find(
    (candidate) => candidate.membership_id === item.membership_id && candidate.status !== 'cancelled',
  );
  const payment = database.payments
    .filter((candidate) => candidate.member_id === item.member_id && candidate.status === 'paid')
    .sort((a, b) => b.received_at.localeCompare(a.received_at))[0];
  return {
    member_name: member?.full_name ?? 'Member',
    member_code: member?.member_code ?? '',
    gym_name: database.gym.display_name,
    gym_phone: database.gym.phone,
    gym_email: database.gym.email,
    plan_name: membership?.plan_name ?? '',
    due_date: formatDate(membership?.due_date),
    expiry_date: formatDate(membership?.end_date),
    balance: formatINR(membership?.outstanding_minor ?? 0),
    amount_paid: formatINR(payment?.amount_minor ?? 0),
    invoice_no: invoice?.invoice_no ?? '',
    receipt_no: payment?.receipt_no ?? '',
    invoice_link: invoice ? 'Sign in to your member account to view the invoice.' : '',
    renewal_contact: `${database.gym.phone} · ${database.gym.email}`,
  };
}

export function renderedMessage(database: DemoDb, item: NotificationOutboxItem): { subject: string; body: string } {
  const template = database.templates.find(
    (candidate) => candidate.channel === item.channel && candidate.template_key === item.category,
  );
  const variables = notificationVariables(database, item);
  return {
    subject: renderTemplate(template?.subject ?? `${database.gym.display_name} update`, variables),
    body: renderTemplate(template?.body ?? '', variables),
  };
}
