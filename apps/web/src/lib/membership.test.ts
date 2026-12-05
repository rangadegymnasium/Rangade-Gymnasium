import { describe, expect, it } from 'vitest';
import {
  calculateExtension,
  calculateFreeze,
  changeDatesProblem,
  computeMembershipEndDate,
  deriveMembershipStatus,
  planEndDateForStart,
  shiftedDueDate,
} from './membership';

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

describe('expiry boundaries', () => {
  const base = { startDate: '2026-11-01', endDate: '2026-11-30', graceDays: 0, expiringSoonDays: 7 };

  it('is still active on the expiry date and expired the next day without grace', () => {
    expect(deriveMembershipStatus({ ...base, today: '2026-11-30' }).status).toBe('expiring_soon');
    expect(deriveMembershipStatus({ ...base, today: '2026-12-01' }).status).toBe('expired');
  });

  it('switches to expiring soon exactly at the configured window', () => {
    expect(deriveMembershipStatus({ ...base, today: '2026-11-22' }).status).toBe('active');
    expect(deriveMembershipStatus({ ...base, today: '2026-11-23' }).status).toBe('expiring_soon');
  });

  it('keeps the grace window inclusive of its last day', () => {
    const graced = { ...base, graceDays: 3 };
    expect(deriveMembershipStatus({ ...graced, today: '2026-12-03' })).toMatchObject({ status: 'active', inGrace: true });
    expect(deriveMembershipStatus({ ...graced, today: '2026-12-04' }).status).toBe('expired');
  });

  it('is frozen only inside the freeze window and upcoming before the start', () => {
    const frozen = { ...base, freezeStart: '2026-11-10', freezeEnd: '2026-11-12' };
    expect(deriveMembershipStatus({ ...frozen, today: '2026-11-09' }).status).toBe('active');
    expect(deriveMembershipStatus({ ...frozen, today: '2026-11-10' }).status).toBe('frozen');
    expect(deriveMembershipStatus({ ...frozen, today: '2026-11-12' }).status).toBe('frozen');
    expect(deriveMembershipStatus({ ...frozen, today: '2026-11-13' }).status).toBe('active');
    expect(deriveMembershipStatus({ ...base, today: '2026-10-31' }).status).toBe('upcoming');
  });

  it('lets on-hold and cancelled override dates', () => {
    expect(deriveMembershipStatus({ ...base, today: '2026-12-20', onHold: true }).status).toBe('on_hold');
    expect(deriveMembershipStatus({ ...base, today: '2026-11-15', cancelled: true }).status).toBe('cancelled');
  });

  it('extends a freeze that crosses the year end and month-end extensions', () => {
    const membership = { end_date: '2026-12-31', freeze_start: null, freeze_end: null };
    expect(calculateFreeze(membership, { freeze_allowed: true, max_freeze_days: 30 }, '2026-12-30', '2027-01-02'))
      .toMatchObject({ end_date: '2027-01-04', freeze_days: 4 });
    expect(calculateExtension('2028-02-28', 1)).toBe('2028-02-29');
    // Matches SQL membership_end_date(): (start + 1 month) - 1 day. A 31 Jan
    // start therefore ends 27 Feb (owner to confirm month-end policy).
    expect(computeMembershipEndDate('2026-01-31', { duration_months: 1, duration_days: null })).toBe('2026-02-27');
  });
});

describe('membership date corrections (11.6)', () => {
  const yearly = { duration_months: 12, duration_days: null };
  const ms = { start_date: '2026-12-05', end_date: '2027-12-04', due_date: '2026-12-07', status: 'active' as const, freeze_start: null, freeze_end: null };

  it('fills the end date from the plan length plus extension days', () => {
    expect(planEndDateForStart('2026-11-05', yearly)).toBe('2027-11-04');
    expect(planEndDateForStart('2026-11-05', yearly, 5)).toBe('2027-11-09');
    expect(planEndDateForStart('2026-11-05', { duration_months: 0, duration_days: 30 })).toBe('2026-12-04');
  });

  it('keeps the due-date offset from the start, clamped into the period', () => {
    expect(shiftedDueDate(ms, '2026-11-05', '2027-11-04')).toBe('2026-11-07');
    expect(shiftedDueDate({ start_date: '2026-12-05', due_date: '2027-03-01' }, '2026-11-05', '2026-11-30')).toBe('2026-11-30');
    expect(shiftedDueDate({ start_date: '2026-12-05', due_date: '2026-12-05' }, '2026-11-05', '2027-11-04')).toBe('2026-11-05');
  });

  it('explains what the server refuses', () => {
    const today = '2026-12-05';
    expect(changeDatesProblem(ms, '2026-11-05', '2027-11-04', today)).toBeNull();
    expect(changeDatesProblem(ms, '2026-12-05', '2027-12-04', today)).toMatch(/same as the current/);
    expect(changeDatesProblem(ms, '2026-11-05', '2026-11-04', today)).toMatch(/on or after the start/);
    expect(changeDatesProblem(ms, '2024-11-01', '2025-10-31', today)).toMatch(/last 2 years/);
    expect(changeDatesProblem(ms, '2028-01-01', '2028-12-31', today)).toMatch(/next 12 months/);
    expect(changeDatesProblem(ms, '2026-11-05', '2032-11-05', today)).toMatch(/5 years/);
    expect(changeDatesProblem({ ...ms, freeze_start: '2027-01-01', freeze_end: '2027-01-05' }, '2026-11-05', '2027-11-04', today)).toMatch(/freeze/);
    expect(changeDatesProblem({ ...ms, status: 'cancelled' }, '2026-11-05', '2027-11-04', today)).toMatch(/cancelled/);
  });
});
