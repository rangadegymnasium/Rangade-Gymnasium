import { ApiError } from '@/lib/api/errors';
import type { AppApi, MemberProfileUpdate, NotificationPreferenceInput } from '@/lib/api/types';
import { addDaysToDate, gymToday } from '@/lib/dates';
import { normaliseIndianPhone } from '@/lib/phone';
import type {
  Gym,
  MemberPortalSummary,
  NotificationPreferences,
  Task,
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
  requireMember,
} from './helpers';
import { queueNotification, recordCommunicationConsent } from './notifications';
import type { DemoDb } from './types';

const GSTIN_PATTERN = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;
const PAYMENT_MODES = ['cash', 'upi', 'card', 'bank_transfer', 'other'];

function ensurePreferences(database: DemoDb, memberId: string): NotificationPreferences {
  let preferences = database.preferences.find((candidate) => candidate.member_id === memberId);
  if (!preferences) {
    preferences = {
      member_id: memberId,
      whatsapp_enabled: false,
      email_enabled: false,
      service_updates: false,
      payment_reminders: false,
      rejoining_marketing: false,
      paused_until: null,
      pause_reason: null,
    };
    database.preferences.push(preferences);
  }
  return preferences;
}

function validEmail(value: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(value);
}

export const demoSettingsApi: Omit<AppApi['settings'], 'securityEvents'> = {
  async gym() {
    const database = db();
    requireAdmin(database);
    return database.gym;
  },

  async updateGym(input) {
    const database = db();
    const profile = requireAdmin(database);
    const before = JSON.parse(JSON.stringify(database.gym)) as Gym;
    if (input.legal_name.trim().length < 2) throw new ApiError('VALIDATION', 'Enter the gym’s legal name.');
    if (input.display_name.trim().length < 2) throw new ApiError('VALIDATION', 'Enter a display name.');
    if (!/^[A-Z0-9]{2,6}$/.test(input.invoice_prefix)) {
      throw new ApiError('VALIDATION', 'Invoice prefix must be 2–6 letters or digits.');
    }
    const mergedSettings = { ...database.gym.settings, ...input.settings } as unknown as Record<string, unknown>;
    if (input.gst_enabled) {
      if (!input.gstin?.trim()) throw new ApiError('VALIDATION', 'Enter the GSTIN before enabling GST.');
      if (!GSTIN_PATTERN.test(input.gstin.trim().toUpperCase())) {
        throw new ApiError('VALIDATION', 'Enter a valid 15-character GSTIN before enabling GST.');
      }
      if (!database.gym.gst_enabled && mergedSettings.gst_ca_confirmed !== true) {
        throw new ApiError('VALIDATION', 'Confirm with your CA that GST registration applies before enabling GST invoices.');
      }
      if (input.gst_rate_bps <= 0) throw new ApiError('VALIDATION', 'Enter a GST rate greater than zero.');
    }
    if (input.gst_rate_bps < 0 || input.gst_rate_bps > 5000) {
      throw new ApiError('VALIDATION', 'GST rate must be between 0% and 50%.');
    }
    if (mergedSettings.payment_modes !== undefined) {
      const modes = mergedSettings.payment_modes;
      if (!Array.isArray(modes) || modes.length === 0) throw new ApiError('VALIDATION', 'Keep at least one payment mode enabled.');
      if (modes.some((mode) => !PAYMENT_MODES.includes(mode as string))) throw new ApiError('VALIDATION', 'Unknown payment mode in settings.');
    }
    const phone = normaliseIndianPhone(input.phone);
    if (!phone.valid) throw new ApiError('VALIDATION', 'Enter a valid Indian gym phone number.');
    if (!validEmail(input.email)) throw new ApiError('VALIDATION', 'Enter a valid gym email address.');
    if (input.settings.expiring_soon_days !== undefined) {
      if (input.settings.expiring_soon_days < 1 || input.settings.expiring_soon_days > 60) {
        throw new ApiError('VALIDATION', 'Expiring-soon window must be between 1 and 60 days.');
      }
    }
    if (input.settings.attendance_half_day_hours !== undefined) {
      if (input.settings.attendance_half_day_hours < 1 || input.settings.attendance_half_day_hours > 12) {
        throw new ApiError('VALIDATION', 'Half-day threshold must be between 1 and 12 hours.');
      }
    }
    const gym = database.gym;
    gym.legal_name = input.legal_name.trim();
    gym.display_name = input.display_name.trim();
    gym.address_line1 = input.address_line1.trim();
    gym.address_line2 = input.address_line2?.trim() || null;
    gym.city = input.city.trim();
    gym.state = input.state.trim();
    gym.postal_code = input.postal_code.trim();
    gym.phone = phone.valid ? phone.e164 : input.phone.trim();
    gym.email = input.email.trim().toLowerCase();
    gym.gst_enabled = input.gst_enabled;
    gym.gstin = input.gst_enabled ? input.gstin?.trim().toUpperCase() ?? null : null;
    gym.gst_rate_bps = input.gst_enabled ? input.gst_rate_bps : 0;
    gym.invoice_prefix = input.invoice_prefix.toUpperCase();
    gym.settings = { ...gym.settings, ...input.settings };
    addAudit(database, 'settings.gym_updated', 'gym', gym.id, {
      context: { before, after: gym },
      profile,
    });
    commit(database);
    return gym;
  },

  async integrations() {
    const database = db();
    requireAdmin(database);
    // Demo mode never holds provider credentials and never sends real messages.
    return {
      whatsapp: {
        configured: false,
        enabled: false,
        provider: 'Meta WhatsApp Cloud API',
        sender: null,
        webhook_verified: false,
        mode: 'disabled',
      },
      email: {
        configured: false,
        enabled: false,
        provider: 'Resend',
        sender: null,
        webhook_verified: false,
        mode: 'disabled',
      },
      supabase: {
        configured: false,
        project_url: null,
        environment: 'demo',
      },
    };
  },

  async audit(filters) {
    const database = db();
    requireAdmin(database);
    const query = filters.search?.trim().toLowerCase() ?? '';
    let rows = [...database.audit].sort((a, b) => b.created_at.localeCompare(a.created_at));
    if (filters.action && filters.action !== 'all') {
      rows = rows.filter((log) => log.action === filters.action || log.action.startsWith(`${filters.action}.`));
    }
    if (filters.entity_type && filters.entity_type !== 'all') rows = rows.filter((log) => log.entity_type === filters.entity_type);
    if (filters.entity_id) rows = rows.filter((log) => log.entity_id === filters.entity_id);
    if (filters.actor_id) rows = rows.filter((log) => log.actor_id === filters.actor_id);
    if (filters.actor_id) rows = rows.filter((log) => log.actor_id === filters.actor_id);
    if (filters.from) rows = rows.filter((log) => log.created_at.slice(0, 10) >= filters.from!);
    if (filters.to) rows = rows.filter((log) => log.created_at.slice(0, 10) <= filters.to!);
    if (query) {
      rows = rows.filter(
        (log) =>
          log.action.toLowerCase().includes(query) ||
          log.entity_type.toLowerCase().includes(query) ||
          (log.actor_name?.toLowerCase().includes(query) ?? false) ||
          (log.reason?.toLowerCase().includes(query) ?? false) ||
          JSON.stringify(log.context ?? '').toLowerCase().includes(query),
      );
    }
    return paginate(rows, filters.page ?? 1, filters.page_size ?? 25);
  },
};

function renewalTask(
  database: DemoDb,
  memberId: string,
  membershipId: string | null,
  title: string,
  description: string,
): Task {
  const member = database.members.find((candidate) => candidate.id === memberId);
  if (!member) throw new ApiError('NOT_FOUND', 'Member record not found.');
  const staff = database.staff.find((candidate) => candidate.employment_status === 'active');
  const assigneeProfile = database.profiles.find((candidate) => candidate.id === staff?.user_id);
  const task: Task = {
    id: newId(),
    gym_id: database.gym.id,
    member_id: member.id,
    member_name: member.full_name,
    member_code: member.member_code,
    membership_id: membershipId,
    assigned_to: assigneeProfile?.id ?? null,
    assignee_name: assigneeProfile?.display_name,
    task_type: 'renewal_follow_up',
    title,
    description,
    due_date: addDaysToDate(gymToday(), 1),
    status: 'open',
    priority: 'normal',
    created_at: nowIso(),
    completed_at: null,
  };
  database.tasks.push(task);
  return task;
}

export const demoMemberPortalApi: Omit<AppApi['memberPortal'], 'privacyRequests' | 'submitPrivacyRequest'> = {
  async summary(): Promise<MemberPortalSummary> {
    const database = db();
    const { member } = requireMember(database);
    const membership = currentMembershipFor(database, member.id);
    const outstanding = database.invoices
      .filter((invoice) => invoice.member_id === member.id && invoice.status === 'finalised')
      .reduce((total, invoice) => total + invoice.balance_minor, 0);
    const recentPayment = database.payments
      .filter((payment) => payment.member_id === member.id && payment.status === 'paid')
      .sort((a, b) => b.received_at.localeCompare(a.received_at))[0] ?? null;
    return {
      member,
      membership,
      outstanding_minor: outstanding,
      next_due_date: outstanding > 0 ? membership?.due_date ?? null : null,
      days_remaining: membership?.days_remaining ?? null,
      recent_notifications: database.outbox
        .filter((item) => item.member_id === member.id)
        .sort((a, b) => b.scheduled_at.localeCompare(a.scheduled_at))
        .slice(0, 6),
      recent_payment: recentPayment,
      preferences: ensurePreferences(database, member.id),
    };
  },

  async membershipHistory() {
    const database = db();
    const { member } = requireMember(database);
    return database.memberships
      .filter((membership) => membership.member_id === member.id)
      .sort((a, b) => b.start_date.localeCompare(a.start_date));
  },

  async payments() {
    const database = db();
    const { member } = requireMember(database);
    return database.payments
      .filter((payment) => payment.member_id === member.id)
      .sort((a, b) => b.received_at.localeCompare(a.received_at));
  },

  async invoices() {
    const database = db();
    const { member } = requireMember(database);
    return database.invoices
      .filter((invoice) => invoice.member_id === member.id)
      .sort((a, b) => b.invoice_date.localeCompare(a.invoice_date));
  },

  async notifications() {
    const database = db();
    const { member } = requireMember(database);
    return database.outbox
      .filter((item) => item.member_id === member.id)
      .sort((a, b) => b.scheduled_at.localeCompare(a.scheduled_at));
  },

  async updateProfile(input: MemberProfileUpdate) {
    const database = db();
    const { member } = requireMember(database);
    const phone = normaliseIndianPhone(input.emergency_contact_phone);
    if (!phone.valid) throw new ApiError('VALIDATION', 'Enter a valid emergency contact number.');
    if (input.email?.trim() && !validEmail(input.email.trim())) {
      throw new ApiError('VALIDATION', 'Enter a valid email address.');
    }
    if (!input.emergency_contact_name.trim()) {
      throw new ApiError('VALIDATION', 'Enter an emergency contact name.');
    }
    const before = { ...member };
    member.email = input.email?.trim().toLowerCase() || null;
    member.address = input.address?.trim() || null;
    member.emergency_contact_name = input.emergency_contact_name.trim();
    member.emergency_contact_phone = phone.valid ? phone.e164 : input.emergency_contact_phone.trim();
    member.preferred_channel = input.preferred_channel;
    member.updated_at = nowIso();
    addAudit(database, 'member.profile_updated', 'member', member.id, {
      context: { before, after: member },
    });
    commit(database);
  },

  async updatePreferences(input: NotificationPreferenceInput) {
    const database = db();
    const { member } = requireMember(database);
    const preferences = ensurePreferences(database, member.id);
    Object.assign(preferences, input);
    recordCommunicationConsent(database, member.id, preferences, 'member_portal');
    addAudit(database, 'notification.preferences_updated', 'notification_preference', member.id, {
      context: { ...input },
    });
    commit(database);
  },

  async requestRenewal(message) {
    const database = db();
    const { member } = requireMember(database);
    if (message.trim().length < 3) throw new ApiError('VALIDATION', 'Tell us which plan you are interested in.');
    const membership = currentMembershipFor(database, member.id);
    const task = renewalTask(
      database,
      member.id,
      membership?.id ?? null,
      `Renewal request from ${member.full_name}`,
      message.trim(),
    );
    const timestamp = nowIso();
    for (const channel of ['whatsapp', 'email'] as const) {
      queueNotification(database, {
        memberId: member.id,
        membershipId: membership?.id ?? null,
        category: 'renewal_request',
        channel,
        scheduledAt: timestamp,
        cycleKey: `${member.id}:${task.id}`,
      });
    }
    addAudit(database, 'member.renewal_requested', 'task', task.id, {
      context: { membership_id: membership?.id ?? null, message: message.trim() },
    });
    commit(database);
    return task;
  },

  async supportRequest(subject, message) {
    const database = db();
    const { member } = requireMember(database);
    if (subject.trim().length < 3) throw new ApiError('VALIDATION', 'Add a short subject.');
    if (message.trim().length < 10) throw new ApiError('VALIDATION', 'Add a little more detail so we can help.');
    const membership = currentMembershipFor(database, member.id);
    const staff = database.staff.find((candidate) => candidate.employment_status === 'active');
    const assigneeProfile = database.profiles.find((candidate) => candidate.id === staff?.user_id);
    const task: Task = {
      id: newId(),
      gym_id: database.gym.id,
      member_id: member.id,
      member_name: member.full_name,
      member_code: member.member_code,
      membership_id: membership?.id ?? null,
      assigned_to: assigneeProfile?.id ?? null,
      assignee_name: assigneeProfile?.display_name,
      task_type: 'support_request',
      title: subject.trim(),
      description: message.trim(),
      due_date: addDaysToDate(gymToday(), 1),
      status: 'open',
      priority: 'normal',
      created_at: nowIso(),
      completed_at: null,
    };
    database.tasks.push(task);
    addAudit(database, 'member.support_requested', 'task', task.id, {
      context: { subject: subject.trim() },
    });
    commit(database);
    return task;
  },
};
