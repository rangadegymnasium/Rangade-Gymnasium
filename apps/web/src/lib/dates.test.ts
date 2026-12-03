import { describe, expect, it } from 'vitest';
import { addDaysToDate, financialYearFor, gymToday, monthBounds } from './dates';

describe('Asia/Kolkata business dates', () => {
  it('rolls the business day at IST midnight, not UTC midnight', () => {
    // 18:29 UTC = 23:59 IST on the same day; 18:30 UTC = 00:00 IST next day.
    expect(gymToday(new Date('2026-03-31T18:29:59Z'))).toBe('2026-03-31');
    expect(gymToday(new Date('2026-03-31T18:30:00Z'))).toBe('2026-04-01');
    // Early-morning IST is still the previous UTC date.
    expect(gymToday(new Date('2026-12-02T20:00:00Z'))).toBe('2026-12-03');
  });

  it('assigns the Indian financial year on 1 April boundaries', () => {
    expect(financialYearFor('2026-03-31')).toBe('25-26');
    expect(financialYearFor('2026-04-01')).toBe('26-27');
    expect(financialYearFor(gymToday(new Date('2026-03-31T18:30:00Z')))).toBe('26-27');
  });

  it('adds days across month, year and leap-day boundaries', () => {
    expect(addDaysToDate('2026-01-31', 1)).toBe('2026-02-01');
    expect(addDaysToDate('2026-12-31', 1)).toBe('2027-01-01');
    expect(addDaysToDate('2028-02-28', 1)).toBe('2028-02-29');
    expect(addDaysToDate('2026-03-01', -1)).toBe('2026-02-28');
  });

  it('returns inclusive month bounds', () => {
    expect(monthBounds('2028-02')).toEqual({ from: '2028-02-01', to: '2028-02-29' });
  });
});
