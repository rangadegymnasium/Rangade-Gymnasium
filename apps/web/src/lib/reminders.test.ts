import { describe, expect, it } from 'vitest';
import { buildIdempotencyKey, isCategoryAllowed, planReminders } from './reminders';
import type { NotificationPreferences, ReminderRule } from '@/types/domain';

const preferences: NotificationPreferences = {
  member_id: 'member-1', whatsapp_enabled: true, email_enabled: true,
  service_updates: true, payment_reminders: true, rejoining_marketing: false,
  paused_until: null, pause_reason: null,
};

const dueRule: ReminderRule = {
  id: 'rule-1', trigger_key: 'membership_due_4d', label: 'Due reminder', offset_days: -4,
  channel_whatsapp: true, channel_email: true, enabled: true,
  send_time: '10:00', is_marketing: false, sort_order: 1,
};

const membership = {
  id: 'membership-1', start_date: '2026-11-01', end_date: '2026-11-25', due_date: '2026-11-25',
  total_minor: 500000, outstanding_minor: 100000, status: 'active', grace_days: 0,
} as const;

describe('reminder planning', () => {
  it('uses the configured offset, Asia/Kolkata send time and idempotency key', () => {
    const planned = planReminders({
      gymId: 'gym-1', memberId: 'member-1', membership, memberStatus: 'active',
      preferences, phone: '+919876543210', email: 'member@example.test',
      rules: [dueRule], today: '2026-11-21',
    });
    expect(planned).toHaveLength(2);
    expect(planned[0]?.scheduled_for).toBe('2026-11-21T10:00:00+05:30');
    expect(planned[0]?.idempotency_key).toBe(buildIdempotencyKey({
      gymId: 'gym-1', memberId: 'member-1', membershipId: 'membership-1',
      cycleKey: 'membership-1:2026-11-25', trigger: 'membership_due_4d',
      channel: 'whatsapp', templateVersion: 1,
    }));
  });

  it('does not queue a previously planned reminder or reminders for a settled balance', () => {
    const key = buildIdempotencyKey({
      gymId: 'gym-1', memberId: 'member-1', membershipId: 'membership-1',
      cycleKey: 'membership-1:2026-11-25', trigger: 'membership_due_4d',
      channel: 'whatsapp', templateVersion: 1,
    });
    const input = {
      gymId: 'gym-1', memberId: 'member-1', membership, memberStatus: 'active',
      preferences, phone: '+919876543210', email: null, rules: [dueRule], today: '2026-11-21',
    };
    expect(planReminders({ ...input, existingKeys: [key] })).toHaveLength(0);
    expect(planReminders({ ...input, membership: { ...membership, outstanding_minor: 0 } })).toHaveLength(0);
  });

  it('requires payment reminder consent for dues and service consent for receipts', () => {
    expect(isCategoryAllowed('membership_due_4d', 'whatsapp', { ...preferences, payment_reminders: false })).toBe(false);
    expect(isCategoryAllowed('payment_receipt', 'email', preferences)).toBe(true);
    expect(isCategoryAllowed('membership_expired', 'email', { ...preferences, service_updates: true, payment_reminders: false })).toBe(true);
    expect(isCategoryAllowed('payment_receipt', 'email', { ...preferences, service_updates: false })).toBe(false);
    expect(isCategoryAllowed('membership_rejoin_7d', 'email', preferences)).toBe(false);
  });

  it('keeps lifecycle notices after settlement but suppresses balance reminders', () => {
    const expiryRule: ReminderRule = {
      ...dueRule, id: 'expiry', trigger_key: 'membership_expired', offset_days: 0,
    };
    const dueDateRule: ReminderRule = {
      ...dueRule, id: 'due-date', trigger_key: 'membership_due_date', offset_days: 0,
    };
    const settledMembership = { ...membership, outstanding_minor: 0 };
    const input = {
      gymId: 'gym-1', memberId: 'member-1', membership: settledMembership,
      memberStatus: 'active', preferences: { ...preferences, service_updates: true },
      phone: '+919876543210', email: 'member@example.test', today: '2026-11-25',
    };
    expect(planReminders({ ...input, rules: [dueDateRule] })).toHaveLength(0);
    expect(planReminders({ ...input, rules: [expiryRule] })).toHaveLength(2);
  });

  it('requires distinct opt-in for rejoining messages', () => {
    const rejoinRule: ReminderRule = {
      ...dueRule, trigger_key: 'membership_rejoin_7d', offset_days: 7, is_marketing: true,
    };
    const planned = planReminders({
      gymId: 'gym-1', memberId: 'member-1', membership: { ...membership, outstanding_minor: 0 },
      memberStatus: 'active', preferences: { ...preferences, service_updates: true, rejoining_marketing: true },
      phone: '+919876543210', email: null, rules: [rejoinRule], today: '2026-12-02',
    });
    expect(planned).toHaveLength(1);
  });
});
