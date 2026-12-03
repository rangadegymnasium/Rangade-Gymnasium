import { describe, expect, it } from 'vitest';
import type { AttendanceRecord, AttendanceToday } from '@/types/domain';
import { formatMinutes, normaliseToday } from './shared';

const rec = (over: Partial<AttendanceRecord>): AttendanceRecord => ({
  id: 'r1', gym_id: 'g', staff_id: 's', attendance_date: '2026-12-03', check_in_at: '2026-12-03T03:00:00Z', check_out_at: null,
  status: 'present', worked_minutes: null, is_corrected: false, correction_note: null, notes: null, ...over,
});
const settings = (split: boolean) => ({ shift_start: '06:00', late_after: '09:15', split_shifts_enabled: split, second_shift_start: null, second_shift_late_after: null, half_day_hours: 4, weekly_off_day: 0 });

describe('normaliseToday', () => {
  it('allows check-in when nothing is recorded', () => {
    const t = normaliseToday({ record: null, staff: null });
    expect(t.canCheckIn).toBe(true);
    expect(t.active).toBeNull();
  });

  it('blocks a second check-in while a shift is open', () => {
    const open = rec({});
    const t = normaliseToday({ record: open, staff: null, settings: settings(true) } as AttendanceToday);
    expect(t.active?.id).toBe('r1');
    expect(t.canCheckIn).toBe(false);
  });

  it('allows a second shift only when split shifts are enabled', () => {
    const done = rec({ check_out_at: '2026-12-03T07:00:00Z', worked_minutes: 240 });
    expect(normaliseToday({ record: done, staff: null, shifts: [done], settings: settings(false) }).canCheckIn).toBe(false);
    const split = normaliseToday({ record: done, staff: null, shifts: [done], settings: settings(true) });
    expect(split.canCheckIn).toBe(true);
    expect(split.recordedMinutes).toBe(240);
  });

  it('prefers the server can_check_in flag', () => {
    expect(normaliseToday({ record: null, staff: null, can_check_in: false }).canCheckIn).toBe(false);
  });

  it('treats leave / weekly off as blocked', () => {
    const t = normaliseToday({ record: rec({ check_in_at: null, status: 'leave' }), staff: null });
    expect(t.blockedStatus).toBe('leave');
    expect(t.canCheckIn).toBe(false);
  });
});

describe('formatMinutes', () => {
  it('formats durations', () => {
    expect(formatMinutes(45)).toBe('45m');
    expect(formatMinutes(185)).toBe('3h 05m');
    expect(formatMinutes(null)).toBe('—');
  });
});
