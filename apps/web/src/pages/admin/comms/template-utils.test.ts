import { describe, expect, it } from 'vitest';
import type { NotificationOutboxItem } from '@/types/domain';
import { canRetry, extractTokens, failureKind, healthTokens, healthWordsInText, readReminderPolicy, renderPreview, unknownTokens } from './template-utils';
import { diffBeforeAfter, otherContext, redact } from '../settings/audit-utils';

const outbox = (over: Partial<NotificationOutboxItem>): NotificationOutboxItem => ({
  id: 'o1', member_id: 'm1', membership_id: null, category: 'membership_due_4d', channel: 'whatsapp', template_key: 'membership_due_4d',
  scheduled_at: '2026-12-01T04:30:00Z', status: 'failed', attempts: 1, max_attempts: 3, provider_message_id: null, last_error: null,
  sent_at: null, delivered_at: null, cancelled_at: null, cancel_reason: null, cycle_key: 'c', idempotency_key: 'k', created_at: '2026-12-01T00:00:00Z',
  ...over,
});

describe('template tokens', () => {
  it('extracts tokens and flags unknown ones', () => {
    expect(extractTokens('Hi {{member_name}}, due {{ due_date }} {{balance}}')).toEqual(['member_name', 'due_date', 'balance']);
    expect(unknownTokens('Hi {{member_name}} {{gym_phone}} {{balance}} {{support_phone}} {{bogus_token}}')).toEqual(['bogus_token']);
  });

  it('blocks health tokens and never fills them in previews', () => {
    expect(healthTokens('{{member_name}} {{health_condition}} {{allergies}}')).toEqual(['health_condition', 'allergies']);
    const preview = renderPreview('Hello {{member_name}}: {{medical_notes}}');
    expect(preview).toContain('Asha Patil');
    expect(preview).toContain('[blocked');
    expect(healthWordsInText('Your medical condition is noted')).toBe(true);
    expect(healthWordsInText('Your membership expires soon')).toBe(false);
  });
});

describe('outbox retry rules', () => {
  it('allows retry only for transient failures under the attempt cap', () => {
    expect(canRetry(outbox({ failure_kind: 'transient' }))).toBe(true);
    expect(canRetry(outbox({ failure_kind: 'permanent' }))).toBe(false);
    expect(canRetry(outbox({ failure_kind: 'transient', attempts: 3 }))).toBe(false);
    expect(canRetry(outbox({ status: 'sent' }))).toBe(false);
  });

  it('uses the recorded failure_kind and leaves unclassified rows to the server', () => {
    expect(failureKind(outbox({ failure_kind: 'ambiguous' }))).toBe('ambiguous');
    expect(canRetry(outbox({ failure_kind: 'ambiguous' }))).toBe(false);
    expect(failureKind(outbox({ last_error: 'Recipient opted out' }))).toBe('unknown');
    expect(canRetry(outbox({ failure_kind: null }))).toBe(true);
  });
});

describe('reminder policy', () => {
  it('falls back to defaults', () => {
    expect(readReminderPolicy(null).max_delivery_attempts).toBe(3);
  });
});

describe('audit helpers', () => {
  it('redacts secrets and health fields', () => {
    expect(redact({ password: 'x', nested: { medical_conditions: 'y', name: 'z' } })).toEqual({ password: '[hidden]', nested: { medical_conditions: '[hidden]', name: 'z' } });
  });

  it('diffs before/after', () => {
    const diff = diffBeforeAfter({ before: { phone: '1', city: 'Pune', updated_at: 'a' }, after: { phone: '2', city: 'Pune', updated_at: 'b' } });
    expect(diff).toEqual([{ field: 'phone', before: '1', after: '2' }]);
    expect(otherContext({ before: {}, after: {}, member_id: 'm1' })).toEqual([['member_id', 'm1']]);
  });
});
