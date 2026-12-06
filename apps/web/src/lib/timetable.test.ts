import { describe, expect, it } from 'vitest';
import {
  canManageTimetable,
  cleanExercises,
  countByDay,
  filterEntries,
  formatClock,
  gymDayOfWeek,
  isYouTubeUrl,
  safeHref,
  timetableInputProblem,
  urlProblem,
} from './timetable';
import type { TimetableEntry, TimetableInput } from '@/types/timetable';

const entry = (over: Partial<TimetableEntry>): TimetableEntry => ({
  id: 'e', gym_id: 'g', day_of_week: 1, start_time: '07:00', end_time: '08:00', title: 'Chest', focus: null, reference_url: null,
  exercises: [], trainer_id: null, trainer_name: null, is_active: true, sort_order: 0, notes: null,
  created_at: '', updated_at: '', updated_by_name: null, ...over,
});
const input = (over: Partial<TimetableInput> = {}): TimetableInput => ({ day_of_week: 1, start_time: '07:00', end_time: '08:00', title: 'Chest day', ...over });

describe('timetable helpers', () => {
  it('formats times and finds the gym day of week', () => {
    expect(formatClock('07:05')).toBe('7:05 am');
    expect(formatClock('00:30')).toBe('12:30 am');
    expect(formatClock('18:00')).toBe('6:00 pm');
    expect(gymDayOfWeek('2026-12-06')).toBe(0); // a Sunday
    expect(gymDayOfWeek('2026-12-07')).toBe(1);
  });

  it('applies the trainer rule: admins always, staff by permission or a "trainer" designation, members never', () => {
    expect(canManageTimetable('admin', {}, null)).toBe(true);
    expect(canManageTimetable('staff', {}, 'Floor Trainer')).toBe(true);
    expect(canManageTimetable('staff', {}, 'Front Desk')).toBe(false);
    expect(canManageTimetable('staff', { manage_timetable: true }, 'Front Desk')).toBe(true);
    expect(canManageTimetable('staff', { manage_timetable: false }, 'Fitness Trainer')).toBe(false);
    expect(canManageTimetable('member', { manage_timetable: true }, 'Trainer')).toBe(false);
  });

  it('validates entries like the server', () => {
    expect(timetableInputProblem(input())).toBeNull();
    expect(timetableInputProblem(input({ end_time: '06:00' }))).toMatch(/after the start/);
    expect(timetableInputProblem(input({ day_of_week: 7 }))).toMatch(/day of the week/);
    expect(timetableInputProblem(input({ title: 'C' }))).toMatch(/2 to 80/);
    expect(timetableInputProblem(input({ exercises: [{ name: 'Squat', sets: 99, reps: null, notes: null, url: null }] }))).toMatch(/Sets/);
    expect(timetableInputProblem(input({ reference_url: 'javascript:alert(1)' }))).toMatch(/http/);
    expect(timetableInputProblem(input({ exercises: [{ name: 'Squat', sets: 3, reps: '10', notes: null, url: 'ftp://x' }] }))).toMatch(/http/);
  });

  it('checks reference links: http(s) only, trimmed, empty is fine, at most 500 characters', () => {
    expect(urlProblem('')).toBeNull();
    expect(urlProblem('  https://youtu.be/abc  ')).toBeNull();
    expect(urlProblem('www.youtube.com')).toMatch(/http/);
    expect(urlProblem(`https://example.test/${'a'.repeat(500)}`)).toMatch(/500/);
    expect(safeHref('javascript:alert(1)')).toBeNull();
    expect(safeHref(' https://example.test/x ')).toBe('https://example.test/x');
    expect(isYouTubeUrl('https://www.youtube.com/watch?v=x')).toBe(true);
    expect(isYouTubeUrl('https://youtu.be/x')).toBe(true);
    expect(isYouTubeUrl('https://m.youtube.com/watch?v=x')).toBe(true);
    expect(isYouTubeUrl('https://notyoutube.com/x')).toBe(false);
  });

  it('cleans exercises: drops nameless rows, trims, empty link becomes null', () => {
    expect(cleanExercises([{ name: ' Squat ', sets: 3, reps: ' 10 ', notes: '', url: ' ' }, { name: '  ', sets: 2 }])).toEqual([
      { name: 'Squat', sets: 3, reps: '10', notes: null, url: null },
    ]);
  });

  it('filters like timetable_list: members never see hidden entries', () => {
    const list = [entry({ id: 'a', day_of_week: 2 }), entry({ id: 'b', is_active: false }), entry({ id: 'c', day_of_week: 0, start_time: '06:00' })];
    expect(filterEntries(list).map((e) => e.id)).toEqual(['a', 'c']); // Monday-first week: Tue before Sun
    expect(filterEntries(list, { include_inactive: true }).map((e) => e.id)).toEqual(['b', 'a', 'c']);
    expect(filterEntries(list, { include_inactive: true }, true).map((e) => e.id)).toEqual(['a', 'c']);
    expect(filterEntries(list, { day_of_week: 2 }).map((e) => e.id)).toEqual(['a']);
    expect(countByDay(list)).toEqual([1, 1, 1, 0, 0, 0, 0]);
  });
});
