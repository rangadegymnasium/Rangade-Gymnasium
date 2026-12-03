import { describe, expect, it } from 'vitest';
import { calculateExtension, calculateFreeze, computeMembershipEndDate, deriveMembershipStatus } from './membership';

describe('membership calculations', () => {
  it('calculates inclusive calendar-month and custom-day periods', () => {
    expect(computeMembershipEndDate('2026-01-01', { duration_months: 1, duration_days: null })).toBe('2026-01-31');
    expect(computeMembershipEndDate('2026-02-27', { duration_months: 0, duration_days: 10 })).toBe('2026-03-08');
  });

  it('keeps membership usable during the configured grace period', () => {
    expect(deriveMembershipStatus({
      startDate: '2026-01-01', endDate: '2026-11-20', graceDays: 3,
      expiringSoonDays: 7, today: '2026-11-22',
    })).toMatchObject({ status: 'active', daysRemaining: -2, inGrace: true, graceDaysRemaining: 1 });
  });

  it('extends a frozen membership by inclusive freeze days and enforces the cap', () => {
    const membership = { end_date: '2026-12-31', freeze_start: null, freeze_end: null };
    const plan = { freeze_allowed: true, max_freeze_days: 10 };
    expect(calculateFreeze(membership, plan, '2026-12-10', '2026-12-12')).toMatchObject({
      end_date: '2027-01-03', freeze_days: 3,
    });
    expect(() => calculateFreeze(membership, { ...plan, max_freeze_days: 2 }, '2026-12-10', '2026-12-12')).toThrow(/cannot exceed/);
  });

  it('rejects invalid extensions', () => {
    expect(calculateExtension('2026-12-31', 1)).toBe('2027-01-01');
    expect(() => calculateExtension('2026-12-31', 0)).toThrow(/at least one day/);
  });
});
