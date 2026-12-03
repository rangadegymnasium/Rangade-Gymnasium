import { ApiError } from '@/lib/api/errors';
import type { AppApi } from '@/lib/api/types';
import { addDaysToDate, gymToday } from '@/lib/dates';
import { isCategoryAllowed, planReminders } from '@/lib/reminders';
import type {
  NotificationAttempt,
  NotificationCategory,
  NotificationOutboxItem,
  NotificationPreferences,
  NotificationTemplate,
  ReminderRule,
} from '@/types/domain';
import {
  addAudit,
  commit,
  currentMembershipFor,
  db,
  newId,
  nowIso,
  paginate,
  requireAdmin,
  requireStaffOrAdmin,
} from './helpers';
import { queueNotification, recordCommunicationConsent } from './notifications';
import { sync as whatsappManualSweep } from './api-whatsapp';
import { whatsappModeOf } from '@/lib/whatsapp';
import type { DemoDb } from './types';

const FEE_CATEGORIES: NotificationCategory[] = [
  'membership_due_4d',
  'membership_due_3d',
  'membership_due_date',
  'membership_overdue',
  'membership_expired',
  'membership_rejoin_7d',
  'membership_rejoin_final',
];

function defaultPreferences(memberId: string): NotificationPreferences {
  return {
    member_id: memberId,
    whatsapp_enabled: false,
    email_enabled: false,
    service_updates: false,
    payment_reminders: false,
    rejoining_marketing: false,
    paused_until: null,
    pause_reason: null,
  };
}

function ensurePreferences(database: DemoDb, memberId: string): NotificationPreferences {
  let preferences = database.preferences.find((candidate) => candidate.member_id === memberId);
  if (!preferences) {
    preferences = defaultPreferences(memberId);
    database.preferences.push(preferences);
  }
  return preferences;
}

function addAttempt(
  database: DemoDb,
  item: NotificationOutboxItem,
  result: string,
  options?: { errorCode?: string | null; errorMessage?: string | null; providerMessageId?: string | null },
): NotificationAttempt {
  const attempt: NotificationAttempt = {
    id: newId(),
    outbox_id: item.id,
    provider: 'demo-simulator',
    attempt_number: item.attempts + 1,
    attempted_at: nowIso(),
    result,
    error_code: options?.errorCode ?? null,
    error_message: options?.errorMessage ?? null,
    provider_message_id: options?.providerMessageId ?? null,
  };
  database.attempts.push(attempt);
  return attempt;
}

function channelBlocked(database: DemoDb, item: NotificationOutboxItem): string | null {
  const member = database.members.find((candidate) => candidate.id === item.member_id);
  if (!member || member.status === 'cancelled') return 'The member record is no longer active.';
  const preferences = database.preferences.find((candidate) => candidate.member_id === item.member_id);
  if (!preferences) return 'The member has no notification preferences.';
  if (preferences.paused_until && preferences.paused_until.slice(0, 10) >= gymToday()) {
    return preferences.pause_reason || 'Notifications are paused for this member.';
  }
  if (item.channel === 'whatsapp' && (!preferences.whatsapp_enabled || !member.phone)) {
    return 'WhatsApp is disabled for this member or no phone number is on file.';
  }
  if (item.channel === 'email' && (!preferences.email_enabled || !member.email)) {
    return 'Email is disabled for this member or no email address is on file.';
  }
  if (!isCategoryAllowed(item.category, item.channel, preferences)) {
    return 'The member has opted out of this message category.';
  }
  return null;
}

function feeReminderStillRelevant(database: DemoDb, item: NotificationOutboxItem): boolean {
  if (!FEE_CATEGORIES.includes(item.category)) return true;
  if (!item.membership_id) return true;
  const membership = database.memberships.find((candidate) => candidate.id === item.membership_id);
  if (!membership) return false;
  if (['cancelled', 'frozen', 'on_hold', 'upcoming'].includes(membership.status)) return false;
  const paymentCategories: NotificationCategory[] = [
    'membership_due_4d', 'membership_due_3d', 'membership_due_date', 'membership_overdue',
  ];
  if (paymentCategories.includes(item.category) && membership.outstanding_minor <= 0) return false;
  const member = database.members.find((candidate) => candidate.id === item.member_id);
  if (!member || member.status === 'cancelled' || member.status === 'enquiry') return false;
  if (database.memberships.some((candidate) =>
    candidate.member_id === member.id && candidate.id !== membership.id &&
    candidate.status !== 'cancelled' && candidate.start_date > membership.end_date,
  )) return false;
  return true;
}

export const demoNotificationsApi: Omit<AppApi['notifications'], 'refreshStatuses' | 'pausedMembers'> = {
  async list(filters) {
    const database = db();
    requireAdmin(database);
    const query = filters.search?.trim().toLowerCase() ?? '';
    let rows = [...database.outbox].sort((a, b) => b.scheduled_at.localeCompare(a.scheduled_at));
    if (filters.channel && filters.channel !== 'all') rows = rows.filter((item) => item.channel === filters.channel);
    if (filters.status && filters.status !== 'all') rows = rows.filter((item) => item.status === filters.status);
    if (filters.category && filters.category !== 'all') rows = rows.filter((item) => item.category === filters.category);
    if (filters.member_id) rows = rows.filter((item) => item.member_id === filters.member_id);
    if (filters.failure_kind && filters.failure_kind !== 'all') rows = rows.filter((item) => item.failure_kind === filters.failure_kind);
    if (filters.from) rows = rows.filter((item) => item.scheduled_at.slice(0, 10) >= filters.from!);
    if (filters.to) rows = rows.filter((item) => item.scheduled_at.slice(0, 10) <= filters.to!);
    if (query) {
      rows = rows.filter((item) => {
        const member = database.members.find((candidate) => candidate.id === item.member_id);
        return (
          item.member_name?.toLowerCase().includes(query) ||
          item.member_code?.toLowerCase().includes(query) ||
          item.category.includes(query) ||
          (member?.phone.toLowerCase().includes(query) ?? false) ||
          (item.last_error?.toLowerCase().includes(query) ?? false)
        );
      });
    }
    return paginate(rows, filters.page ?? 1, filters.page_size ?? 20);
  },

  async attempts(outboxId) {
    const database = db();
    requireAdmin(database);
    return database.attempts
      .filter((attempt) => attempt.outbox_id === outboxId)
      .sort((a, b) => a.attempt_number - b.attempt_number);
  },

  async templates() {
    const database = db();
    requireAdmin(database);
    return [...database.templates].sort(
      (a, b) => a.template_key.localeCompare(b.template_key) || a.channel.localeCompare(b.channel),
    );
  },

  async saveTemplate(template) {
    const database = db();
    const profile = requireAdmin(database);
    if (template.name.trim().length < 2) throw new ApiError('VALIDATION', 'Enter a template name.');
    if (template.body.trim().length < 10) throw new ApiError('VALIDATION', 'Template body is too short.');
    if (template.channel === 'email' && !template.subject?.trim()) {
      throw new ApiError('VALIDATION', 'Email templates need a subject line.');
    }
    const existing = template.id ? database.templates.find((candidate) => candidate.id === template.id) : undefined;
    if (template.id && !existing) throw new ApiError('NOT_FOUND', 'Notification template not found.');
    if (!existing && database.templates.some((candidate) => candidate.channel === template.channel && candidate.template_key === template.template_key)) {
      throw new ApiError('CONFLICT', 'A template already exists for this channel and message category. Edit the existing template.');
    }
    if (!existing) {
      const created: NotificationTemplate = {
        ...template,
        id: newId(),
        name: template.name.trim(),
        provider_template_name: template.provider_template_name?.trim() || null,
        language: template.language.trim() || 'en_US',
        subject: template.channel === 'email' ? template.subject?.trim() || null : null,
        body: template.body.trim(),
        version: 1,
        approved_at: null,
      };
      database.templates.push(created);
      addAudit(database, 'notification.template_created', 'notification_template', created.id, {
        context: { channel: created.channel, template_key: created.template_key, version: created.version },
        profile,
      });
      commit(database);
      return created;
    }
    if (existing.channel !== template.channel || existing.template_key !== template.template_key) {
      throw new ApiError('VALIDATION', 'Channel and category are fixed when editing a template.');
    }
    const before = { ...existing };
    existing.name = template.name.trim();
    existing.provider_template_name = template.provider_template_name?.trim() || null;
    existing.language = template.language.trim() || 'en';
    existing.subject = template.channel === 'email' ? template.subject?.trim() || null : null;
    existing.body = template.body.trim();
    existing.is_active = template.is_active;
    existing.version = before.version + 1;
    if (existing.channel === 'whatsapp' && (
      before.body !== existing.body ||
      before.provider_template_name !== existing.provider_template_name ||
      before.language !== existing.language
    )) {
      // Editing the body of a WhatsApp template invalidates provider approval.
      existing.approved_at = null;
    }
    addAudit(database, 'notification.template_updated', 'notification_template', existing.id, {
      context: {
        channel: existing.channel,
        template_key: existing.template_key,
        before_version: before.version,
        after_version: existing.version,
        whatsapp_reapproval_required: existing.channel === 'whatsapp' && existing.approved_at === null,
      },
      profile,
    });
    commit(database);
    return existing;
  },

  async verifyWhatsappTemplate(id) {
    const database = db();
    const profile = requireAdmin(database);
    const existing = database.templates.find((candidate) => candidate.id === id && candidate.channel === 'whatsapp');
    if (!existing) throw new ApiError('NOT_FOUND', 'WhatsApp template not found.');
    if (!existing.provider_template_name) throw new ApiError('VALIDATION', 'Enter the provider template name first.');
    existing.approved_at = nowIso();
    addAudit(database, 'notification.template_approval_simulated', 'notification_template', id, {
      reason: 'Local demo mode only; no provider approval was checked.',
      profile,
    });
    commit(database);
  },

  async preferences(memberId) {
    const database = db();
    const profile = requireStaffOrAdmin(database);
    if (profile.role === 'staff') {
      // Staff can see contact preferences but not pause or marketing details.
      const preferences = database.preferences.find((candidate) => candidate.member_id === memberId);
      if (!preferences) throw new ApiError('NOT_FOUND', 'Notification preferences not found.');
      return { ...preferences, pause_reason: null, rejoining_marketing: false };
    }
    const member = database.members.find((candidate) => candidate.id === memberId);
    if (!member) throw new ApiError('NOT_FOUND', 'Member record not found.');
    return ensurePreferences(database, memberId);
  },

  async savePreferences(memberId, input) {
    const database = db();
    const profile = requireAdmin(database);
    const member = database.members.find((candidate) => candidate.id === memberId);
    if (!member) throw new ApiError('NOT_FOUND', 'Member record not found.');
    const preferences = ensurePreferences(database, memberId);
    Object.assign(preferences, input);
    recordCommunicationConsent(database, memberId, preferences, 'admin_console');
    addAudit(database, 'notification.preferences_updated', 'notification_preference', memberId, {
      context: { ...input },
      profile,
    });
    commit(database);
    return preferences;
  },

  async pauseMember(memberId, until, reason) {
    const database = db();
    const profile = requireAdmin(database);
    if (until < gymToday()) throw new ApiError('VALIDATION', 'The pause end date must be today or later.');
    if (reason.trim().length < 5) throw new ApiError('VALIDATION', 'Add a short reason for pausing notifications.');
    const member = database.members.find((candidate) => candidate.id === memberId);
    if (!member) throw new ApiError('NOT_FOUND', 'Member record not found.');
    const preferences = ensurePreferences(database, memberId);
    preferences.paused_until = until;
    preferences.pause_reason = reason.trim();
    let cancelledCount = 0;
    for (const item of database.outbox) {
      if (
        item.member_id === memberId &&
        item.status === 'scheduled' &&
        FEE_CATEGORIES.includes(item.category)
      ) {
        item.status = 'cancelled';
        item.cancelled_at = nowIso();
        item.cancel_reason = `Notifications paused: ${reason.trim()}`;
        cancelledCount += 1;
      }
    }
    addAudit(database, 'notification.member_paused', 'notification_preference', memberId, {
      reason: reason.trim(),
      context: { paused_until: until, cancelled_reminders: cancelledCount },
      profile,
    });
    commit(database);
  },

  async resumeMember(memberId) {
    const database = db();
    const profile = requireAdmin(database);
    const preferences = ensurePreferences(database, memberId);
    preferences.paused_until = null;
    preferences.pause_reason = null;
    addAudit(database, 'notification.member_resumed', 'notification_preference', memberId, {
      profile,
    });
    commit(database);
  },

  async rules() {
    const database = db();
    requireAdmin(database);
    return [...database.rules].sort((a, b) => a.sort_order - b.sort_order);
  },

  async saveRule(rule: ReminderRule) {
    const database = db();
    const profile = requireAdmin(database);
    if (rule.offset_days < -60 || rule.offset_days > 90) {
      throw new ApiError('VALIDATION', 'Reminder offsets must be between 60 days before and 90 days after the anchor date.');
    }
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(rule.send_time)) {
      throw new ApiError('VALIDATION', 'Send time must use 24-hour HH:MM format.');
    }
    if (!rule.channel_whatsapp && !rule.channel_email) {
      throw new ApiError('VALIDATION', 'Enable at least one delivery channel for the reminder.');
    }
    if (rule.label.trim().length < 2) throw new ApiError('VALIDATION', 'Enter a reminder rule name.');
    if (['membership_rejoin_7d', 'membership_rejoin_final'].includes(rule.trigger_key) && !rule.is_marketing) {
      throw new ApiError('VALIDATION', 'Rejoining follow-ups must be marked as marketing communications.');
    }
    const existing = rule.id ? database.rules.find((candidate) => candidate.id === rule.id) : undefined;
    if (rule.id && !existing) throw new ApiError('NOT_FOUND', 'Reminder rule not found.');
    if (!existing && database.rules.some((candidate) => candidate.trigger_key === rule.trigger_key)) {
      throw new ApiError('CONFLICT', 'A reminder rule already exists for this message category. Edit the existing rule.');
    }
    if (!existing) {
      const created: ReminderRule = { ...rule, id: newId(), label: rule.label.trim() };
      database.rules.push(created);
      addAudit(database, 'notification.rule_created', 'reminder_rule', created.id, {
        context: { trigger_key: created.trigger_key, enabled: created.enabled, offset_days: created.offset_days },
        profile,
      });
      commit(database);
      return created;
    }
    if (existing.trigger_key !== rule.trigger_key) throw new ApiError('VALIDATION', 'The message category cannot be changed for an existing rule.');
    const before = { ...existing };
    existing.label = rule.label.trim();
    existing.offset_days = rule.offset_days;
    existing.channel_whatsapp = rule.channel_whatsapp;
    existing.channel_email = rule.channel_email;
    existing.enabled = rule.enabled;
    existing.send_time = rule.send_time;
    existing.is_marketing = rule.is_marketing;
    existing.sort_order = rule.sort_order;
    addAudit(database, 'notification.rule_updated', 'reminder_rule', existing.id, {
      context: { before, after: existing },
      profile,
    });
    commit(database);
    return existing;
  },

  async runScheduler() {
    const database = db();
    const profile = requireAdmin(database);
    const today = gymToday();
    let queued = 0;
    let cancelled = 0;
    let suppressed = 0;
    let tasksCreated = 0;

    for (const item of database.outbox) {
      if (item.status !== 'scheduled' || !FEE_CATEGORIES.includes(item.category)) continue;
      if (feeReminderStillRelevant(database, item)) continue;
      item.status = 'cancelled';
      item.cancelled_at = nowIso();
      item.cancel_reason = 'Billing cycle settled, cancelled or no longer active.';
      cancelled += 1;
    }

    for (const member of database.members) {
      if (member.merged_into_member_id || member.status === 'cancelled' || member.status === 'enquiry') continue;
      const membership = currentMembershipFor(database, member.id);
      if (!membership) continue;
      if (['cancelled', 'upcoming', 'frozen', 'on_hold'].includes(membership.effective_status)) continue;
      const preferences = database.preferences.find((candidate) => candidate.member_id === member.id) ?? null;
      const planned = planReminders({
        gymId: database.gym.id,
        memberId: member.id,
        membership,
        memberStatus: member.status,
        preferences,
        phone: member.phone,
        email: member.email,
        rules: database.rules,
        today,
        existingKeys: database.outbox.map((item) => item.idempotency_key),
        effectiveStatus: membership.effective_status,
      });
      // SOP 4: an internal 7-day rejoining follow-up task, independent of
      // marketing consent (it is not a message).
      const rejoinOffset = database.rules.find((rule) => rule.trigger_key === 'membership_rejoin_7d')?.offset_days ?? 7;
      if (membership.effective_status === 'expired'
          && today >= addDaysToDate(membership.end_date, rejoinOffset)
          && today <= addDaysToDate(membership.end_date, 30)
          && !database.tasks.some((task) => task.membership_id === membership.id && task.task_type === 'renewal_follow_up')) {
        database.tasks.unshift({
          id: newId(), gym_id: database.gym.id, member_id: member.id, member_name: member.full_name, member_code: member.member_code,
          membership_id: membership.id, assigned_to: null, task_type: 'renewal_follow_up',
          title: `Rejoining follow-up: ${member.full_name}`,
          description: `Membership ended on ${membership.end_date}. Contact only through permitted channels${preferences?.rejoining_marketing ? '.' : ' (member has not opted in to rejoining messages).'}`,
          due_date: today, status: 'open', priority: 'normal', created_at: nowIso(), completed_at: null,
        });
        tasksCreated += 1;
      }
      for (const plan of planned) {
        if (!isCategoryAllowed(plan.category, plan.channel, preferences)) {
          suppressed += 1;
          continue;
        }
        const idsBefore = new Set(database.outbox.map((item) => item.id));
        const item = queueNotification(database, {
          memberId: member.id,
          membershipId: membership.id,
          category: plan.category,
          channel: plan.channel,
          scheduledAt: plan.scheduled_for,
          cycleKey: plan.cycle_key,
          anchor: plan.anchor_date,
          anchorKind: plan.anchor_kind,
        });
        if (item && !idsBefore.has(item.id)) queued += 1;
        else if (!item) suppressed += 1;
      }
    }

    addAudit(database, 'notification.scheduler_run', 'notification_outbox', null, {
      context: { queued, cancelled, suppressed, tasks_created: tasksCreated, business_date: today },
      profile,
    });
    commit(database);
    return { queued, cancelled, suppressed, tasks_created: tasksCreated, business_date: today };
  },

  async dispatchDue() {
    const database = db();
    const profile = requireAdmin(database);
    const now = nowIso();
    let sent = 0;
    let failed = 0;
    let suppressed = 0;

    // Like notification_claim_due: own-number (own_click) WhatsApp rows move to the WhatsApp queue
    // (ready_manual) first, and only cloud_api gyms ever "send" WhatsApp from the dispatcher. Rows in
    // ready_manual are sent by a person from the queue and are never touched here.
    whatsappManualSweep(database);
    const cloudApi = whatsappModeOf(database.gym.settings) === 'cloud_api';
    const due = database.outbox
      .filter((item) => item.status === 'scheduled' && item.scheduled_at <= now)
      .filter((item) => item.channel !== 'whatsapp' || cloudApi)
      .sort((a, b) => a.scheduled_at.localeCompare(b.scheduled_at));

    for (const item of due) {
      if (!feeReminderStillRelevant(database, item)) {
        item.status = 'cancelled';
        item.cancelled_at = now;
        item.cancel_reason = 'Billing cycle settled before dispatch.';
        suppressed += 1;
        addAttempt(database, item, 'suppressed', {
          errorMessage: 'Billing cycle settled before dispatch.',
        });
        continue;
      }
      const blocked = channelBlocked(database, item);
      if (blocked) {
        item.status = 'suppressed';
        item.last_error = blocked;
        suppressed += 1;
        addAttempt(database, item, 'suppressed', { errorMessage: blocked });
        continue;
      }
      // Demo mode uses a local simulator. It does not contact WhatsApp or Resend.
      // Live delivery is only possible through the deployed Supabase Edge Functions.
      const messageId = `demo-${item.channel}-${item.id.slice(0, 8)}`;
      item.attempts += 1;
      item.status = 'sent';
      item.sent_at = now;
      item.provider_message_id = messageId;
      item.last_error = null;
      addAttempt(database, item, 'accepted', { providerMessageId: messageId });
      sent += 1;
    }

    addAudit(database, 'notification.dispatch_run', 'notification_outbox', null, {
      context: { sent, failed, suppressed, provider: 'demo-simulator' },
      profile,
    });
    commit(database);
    return { sent, failed, suppressed };
  },

  async retry(id) {
    const database = db();
    const profile = requireAdmin(database);
    const item = database.outbox.find((candidate) => candidate.id === id);
    if (!item) throw new ApiError('NOT_FOUND', 'Notification not found.');
    if (item.status !== 'failed') throw new ApiError('CONFLICT', 'Only a failed notification can be retried.');
    if (item.attempts >= item.max_attempts) {
      throw new ApiError('CONFLICT', 'This notification has reached its maximum retry count. Contact the member another way.');
    }
    item.status = 'scheduled';
    item.scheduled_at = nowIso();
    item.last_error = null;
    item.cancel_reason = null;
    addAudit(database, 'notification.retry_queued', 'notification_outbox', item.id, {
      context: { attempts: item.attempts, max_attempts: item.max_attempts },
      profile,
    });
    commit(database);
  },

  async cancel(id, reason) {
    const database = db();
    const profile = requireAdmin(database);
    if (reason.trim().length < 5) throw new ApiError('VALIDATION', 'Add a short reason for cancelling this notification.');
    const item = database.outbox.find((candidate) => candidate.id === id);
    if (!item) throw new ApiError('NOT_FOUND', 'Notification not found.');
    if (item.status !== 'scheduled') throw new ApiError('CONFLICT', 'Only a scheduled notification can be cancelled.');
    item.status = 'cancelled';
    item.cancelled_at = nowIso();
    item.cancel_reason = reason.trim();
    addAudit(database, 'notification.cancelled', 'notification_outbox', item.id, {
      reason: reason.trim(),
      context: { channel: item.channel, category: item.category, member_id: item.member_id },
      profile,
    });
    commit(database);
  },
};


