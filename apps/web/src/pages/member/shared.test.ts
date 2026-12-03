import { describe, expect, it } from 'vitest';
import { categoryGroup, countUnread, firstName, notificationLink, requestStatusLabel } from './shared';

describe('member shared helpers', () => {
  const past = '2026-01-02T10:00:00.000Z';
  const later = '2026-01-05T10:00:00.000Z';

  it('counts unread notifications after the last-seen marker, ignoring cancelled/suppressed and future ones', () => {
    const items = [
      { scheduled_at: past, sent_at: past, status: 'sent' as const },
      { scheduled_at: later, sent_at: later, status: 'delivered' as const },
      { scheduled_at: later, sent_at: null, status: 'cancelled' as const },
      { scheduled_at: '2999-01-01T00:00:00.000Z', sent_at: null, status: 'scheduled' as const },
    ];
    expect(countUnread(items, null)).toBe(2);
    expect(countUnread(items, '2026-01-03T00:00:00.000Z')).toBe(1);
    expect(countUnread(items, later)).toBe(0);
  });

  it('routes notifications to the related screen', () => {
    expect(notificationLink({ category: 'payment_receipt' })).toBe('/member/payments');
    expect(notificationLink({ category: 'membership_due_3d' })).toBe('/member/membership');
    expect(notificationLink({ category: 'renewal_request' })).toBe('/member/support');
    expect(categoryGroup('membership_rejoin_7d')).toBe('expiry');
  });

  it('formats names and request statuses politely', () => {
    expect(firstName('Asha Patil')).toBe('Asha');
    expect(firstName('')).toBe('there');
    expect(requestStatusLabel('completed')).toBe('Resolved');
  });
});
