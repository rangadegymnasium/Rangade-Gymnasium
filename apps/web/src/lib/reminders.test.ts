import { describe, expect, it } from 'vitest';
import {
  buildIdempotencyKey,
  isCategoryAllowed,
  isPermanentProviderStatus,
  isTransientProviderStatus,
  planReminders,
  retryDelaySeconds,
} from './reminders';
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

// Fee due at expiry (renewal-style billing) with a balance outstanding.
const membership = {
  id: 'membership-1', start_date: '2026-11-01', end_date: '2026-11-25', due_date: '2026-11-25',
  total_minor: 500000, outstanding_minor: 100000, status: 'active', grace_days: 0,
} as const;

const base = {
  gymId: 'gym-1', memberId: 'member-1', membership, memberStatus: 'active',
  preferences, phone: '+919876543210', email: 'member@example.test',
};

describe('idempotency key (TSD 9.2)', () => {
  it('follows gym:member:membership:cycle_start:trigger:channel:version with the anchor in the trigger', () => {
    expect(buildIdempotencyKey({
      gymId: 'g', memberId: 'm', membershipId: 'ms', cycleStart: '2026-11-01',
      trigger: 'membership_due_4d', anchor: '2026-11-25', channel: 'whatsapp', templateVersion: 2,
    })).toBe('g:m:ms:2026-11-01:membership_due_4d@2026-11-25:whatsapp:v2');
  });

  it('matches the SQL format for event messages without a membership', () => {
    expect(buildIdempotencyKey({
      gymId: 'g', memberId: 'm', membershipId: null, cycleStart: null,
      trigger: 'welcome', channel: 'email', templateVersion: 'v1',
    })).toBe('g:m:none:none:welcome:email:v1');
  });

  it('differs when the expiry moves (extension) but not when the scheduler repeats', () => {
    const input = {
      gymId: 'g', memberId: 'm', membershipId: 'ms', cycleStart: '2026-11-01',
      trigger: 'membership_due_4d' as const, channel: 'whatsapp' as const, templateVersion: 1,
    };
    expect(buildIdempotencyKey({ ...input, anchor: '2026-11-25' })).toBe(buildIdempotencyKey({ ...input, anchor: '2026-11-25' }));
    expect(buildIdempotencyKey({ ...input, anchor: '2026-11-25' })).not.toBe(buildIdempotencyKey({ ...input, anchor: '2026-12-02' }));
  });
});

describe('reminder planning', () => {
  it('uses the configured offset, Asia/Kolkata send time and idempotency key', () => {
    const planned = planReminders({ ...base, rules: [dueRule], today: '2026-11-21' });
    expect(planned).toHaveLength(2);
    expect(planned[0]?.scheduled_for).toBe('2026-11-21T10:00:00+05:30');
    expect(planned[0]?.anchor_kind).toBe('due');
    expect(planned[0]?.idempotency_key).toBe(buildIdempotencyKey({
      gymId: 'gym-1', memberId: 'member-1', membershipId: 'membership-1', cycleStart: '2026-11-01',
      trigger: 'membership_due_4d', anchor: '2026-11-25', channel: 'whatsapp', templateVersion: 1,
    }));
  });

  it('does not re-queue an existing reminder, even under a newer template version', () => {
    const first = planReminders({ ...base, email: null, rules: [dueRule], today: '2026-11-21' });
    expect(first).toHaveLength(1);
    const keys = first.map((plan) => plan.idempotency_key);
    expect(planReminders({ ...base, email: null, rules: [dueRule], today: '2026-11-21', existingKeys: keys })).toHaveLength(0);
    expect(planReminders({
      ...base, email: null, rules: [dueRule], today: '2026-11-21', existingKeys: keys,
      templateVersions: { membership_due_4d: 2 },
    })).toHaveLength(0);
  });

  it('sends the 4-day renewal reminder to a paid-up member (expiry anchored)', () => {
    const paidUp = { ...membership, due_date: '2026-11-01', outstanding_minor: 0 };
    const planned = planReminders({ ...base, membership: paidUp, email: null, rules: [dueRule], today: '2026-11-21' });
    expect(planned).toHaveLength(1);
    expect(planned[0]?.anchor_kind).toBe('expiry');
  });

  it('stops balance reminders once paid; overdue needs an outstanding balance', () => {
    const overdueRule: ReminderRule = { ...dueRule, id: 'od', trigger_key: 'membership_overdue', offset_days: 3 };
    const unpaidEarlyDue = { ...membership, due_date: '2026-11-01' };
    expect(planReminders({ ...base, membership: unpaidEarlyDue, email: null, rules: [overdueRule], today: '2026-11-04' })).toHaveLength(1);
    expect(planReminders({
      ...base, membership: { ...unpaidEarlyDue, outstanding_minor: 0 }, email: null, rules: [overdueRule], today: '2026-11-04',
    })).toHaveLength(0);
  });

  it('suppresses everything once a newer membership exists, or while frozen/paused', () => {
    expect(planReminders({ ...base, rules: [dueRule], today: '2026-11-21', hasNewerMembership: true })).toHaveLength(0);
    expect(planReminders({ ...base, rules: [dueRule], today: '2026-11-21', effectiveStatus: 'frozen' })).toHaveLength(0);
    expect(planReminders({
      ...base, preferences: { ...preferences, paused_until: '2026-11-30' }, rules: [dueRule], today: '2026-11-21',
    })).toHaveLength(0);
  });

  it('requires payment reminder consent for dues and service consent for receipts', () => {
    expect(isCategoryAllowed('membership_due_4d', 'whatsapp', { ...preferences, payment_reminders: false })).toBe(false);
    expect(isCategoryAllowed('payment_receipt', 'email', preferences)).toBe(true);
    expect(isCategoryAllowed('membership_expired', 'email', { ...preferences, service_updates: true, payment_reminders: false })).toBe(true);
    expect(isCategoryAllowed('payment_receipt', 'email', { ...preferences, service_updates: false })).toBe(false);
    expect(isCategoryAllowed('membership_rejoin_7d', 'email', preferences)).toBe(false);
  });

  it('replaces the due-date message with the expiry notice on expiry day', () => {
    const expiryRule: ReminderRule = { ...dueRule, id: 'expiry', trigger_key: 'membership_expired', offset_days: 0 };
    const dueDateRule: ReminderRule = { ...dueRule, id: 'due-date', trigger_key: 'membership_due_date', offset_days: 0 };
    const settledMembership = { ...membership, due_date: '2026-11-01', outstanding_minor: 0 };
    const input = { ...base, membership: settledMembership, today: '2026-11-25' };
    expect(planReminders({ ...input, rules: [dueDateRule, expiryRule] }).map((plan) => plan.category))
      .toEqual(['membership_expired', 'membership_expired']);
    expect(planReminders({ ...input, rules: [dueDateRule] })).toHaveLength(2);
  });

  it('treats rejoining as marketing: separate opt-in and only once expired', () => {
    const rejoinRule: ReminderRule = {
      ...dueRule, trigger_key: 'membership_rejoin_7d', offset_days: 7, is_marketing: true,
    };
    const input = {
      ...base, membership: { ...membership, outstanding_minor: 0 }, email: null,
      rules: [rejoinRule], today: '2026-12-02', effectiveStatus: 'expired',
    };
    expect(planReminders(input)).toHaveLength(0);
    expect(planReminders({ ...input, preferences: { ...preferences, rejoining_marketing: true } })).toHaveLength(1);
    expect(planReminders({ ...input, preferences: { ...preferences, rejoining_marketing: true }, effectiveStatus: 'active' })).toHaveLength(0);
  });
});

describe('retry policy (TSD 9.3)', () => {
  it('backs off exponentially, caps at an hour and adds bounded deterministic jitter', () => {
    expect(retryDelaySeconds(1)).toBe(60);
    expect(retryDelaySeconds(2)).toBe(120);
    expect(retryDelaySeconds(10)).toBe(3600);
    const jittered = retryDelaySeconds(2, { jitterKey: 'outbox-1' });
    expect(jittered).toBeGreaterThanOrEqual(120);
    expect(jittered).toBeLessThan(120 + 24);
    expect(retryDelaySeconds(2, { jitterKey: 'outbox-1' })).toBe(jittered);
  });

  it('retries only transient provider statuses', () => {
    expect(isTransientProviderStatus(429)).toBe(true);
    expect(isTransientProviderStatus(503)).toBe(true);
    expect(isPermanentProviderStatus(400)).toBe(true);
    expect(isPermanentProviderStatus(429)).toBe(false);
  });
});
