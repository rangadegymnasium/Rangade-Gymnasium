import { gymToday } from '@/lib/dates';
import { translate } from '@/lib/i18n/store';
import type { TKey } from '@/lib/i18n/types';
import type { RolePermissions, UserRole } from '@/types/domain';
import type { TimetableEntry, TimetableExercise, TimetableFilters, TimetableInput } from '@/types/timetable';

/**
 * Exercise timetable helpers shared by the member, staff and admin pages and the demo adapter (SQL section 11.9).
 * One gym-wide timetable: the same for everyone.
 */

export const DAY_LABELS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'] as const;
const DAY_LABEL_KEY = [
  'shared.days.sun', 'shared.days.mon', 'shared.days.tue', 'shared.days.wed', 'shared.days.thu', 'shared.days.fri', 'shared.days.sat',
] as const satisfies readonly TKey[];
/** Full day name in the current language (0 = Sunday); DAY_LABELS stays English. */
export function dayLabel(day: number): string {
  const key = DAY_LABEL_KEY[day];
  return key ? translate(key) : String(day);
}
export const DAY_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;
/** Week as the gym reads it: Monday first. */
export const WEEK_ORDER = [1, 2, 3, 4, 5, 6, 0] as const;

export const MAX_EXERCISES = 30;
export const MAX_URL_LENGTH = 500;
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const URL_RE = /^https?:\/\/\S+$/i;

/** Day of week (0 = Sunday) of a YYYY-MM-DD date, or of today in Asia/Kolkata. */
export function gymDayOfWeek(date: string = gymToday()): number {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(Date.UTC(y!, (m ?? 1) - 1, d ?? 1)).getUTCDay();
}

/** '07:00' → '7:00 am', '18:30' → '6:30 pm'. */
export function formatClock(value: string | null | undefined): string {
  if (!value || !/^\d{2}:\d{2}/.test(value)) return value ?? '';
  const [h, m] = value.split(':').map(Number);
  const hour = h! % 12 === 0 ? 12 : h! % 12;
  return `${hour}:${String(m).padStart(2, '0')} ${h! < 12 ? 'am' : 'pm'}`;
}

export function timeRange(entry: Pick<TimetableEntry, 'start_time' | 'end_time'>): string {
  return `${formatClock(entry.start_time)} – ${formatClock(entry.end_time)}`;
}

export function compareEntries(a: TimetableEntry, b: TimetableEntry): number {
  const dayA = WEEK_ORDER.indexOf(a.day_of_week as (typeof WEEK_ORDER)[number]);
  const dayB = WEEK_ORDER.indexOf(b.day_of_week as (typeof WEEK_ORDER)[number]);
  return dayA - dayB || a.start_time.localeCompare(b.start_time) || a.sort_order - b.sort_order || a.title.localeCompare(b.title);
}

/** Same filters as timetable_list() in SQL (members: active entries only, include_inactive ignored). */
export function filterEntries(entries: TimetableEntry[], filters: TimetableFilters = {}, isMember = false): TimetableEntry[] {
  return entries
    .filter((e) => (filters.day_of_week === undefined || e.day_of_week === filters.day_of_week)
      && (e.is_active || (!isMember && Boolean(filters.include_inactive))))
    .sort(compareEntries);
}

/** Entries per day of week (index 0 = Sunday). */
export function countByDay(entries: TimetableEntry[]): number[] {
  const counts = [0, 0, 0, 0, 0, 0, 0];
  for (const e of entries) counts[e.day_of_week] = (counts[e.day_of_week] ?? 0) + 1;
  return counts;
}

/** Trimmed reference link, or null when empty (the server rejects anything but http(s), ≤ 500 characters). */
export function cleanUrl(value: string | null | undefined): string | null {
  const v = (value ?? '').trim();
  return v === '' ? null : v;
}

/** Problem with a reference link, or null when it is empty or valid. */
export function urlProblem(value: string | null | undefined): string | null {
  const v = cleanUrl(value);
  if (v === null) return null;
  if (v.length > MAX_URL_LENGTH) return translate('shared.timetable.linkTooLong', { max: MAX_URL_LENGTH });
  if (!URL_RE.test(v)) return translate('shared.timetable.linkScheme');
  return null;
}

/** Only http(s) links are ever rendered as links (defence in depth against stored javascript:/data: URLs). */
export function safeHref(value: string | null | undefined): string | null {
  const v = cleanUrl(value);
  return v && URL_RE.test(v) && v.length <= MAX_URL_LENGTH ? v : null;
}

export function isYouTubeUrl(value: string | null | undefined): boolean {
  const v = safeHref(value);
  if (!v) return false;
  try {
    const host = new URL(v).hostname.toLowerCase().replace(/^www\.|^m\./, '');
    return host === 'youtube.com' || host === 'youtu.be' || host === 'music.youtube.com' || host.endsWith('.youtube.com');
  } catch {
    return false;
  }
}

/** Trims exercises and drops rows without a name (the server does the same). */
export function cleanExercises(list: Array<Partial<TimetableExercise>> | undefined | null): TimetableExercise[] {
  return (list ?? [])
    .map((x) => ({
      name: (x.name ?? '').trim(),
      sets: x.sets === null || x.sets === undefined || String(x.sets).trim() === '' || Number.isNaN(Number(x.sets)) ? null : Number(x.sets),
      reps: (x.reps ?? '').trim() || null,
      notes: (x.notes ?? '').trim() || null,
      url: cleanUrl(x.url),
    }))
    .filter((x) => x.name !== '');
}

/** First problem with an entry (same rules and wording as timetable_clean_internal), or null when valid. */
export function timetableInputProblem(input: TimetableInput): string | null {
  if (!Number.isInteger(input.day_of_week) || input.day_of_week < 0 || input.day_of_week > 6) return translate('shared.timetable.chooseDay');
  if (!TIME_RE.test(input.start_time ?? '') || !TIME_RE.test(input.end_time ?? '')) return translate('shared.timetable.enterTimes');
  if (input.end_time <= input.start_time) return translate('shared.timetable.endAfterStart');
  const title = (input.title ?? '').trim();
  if (title.length < 2 || title.length > 80) return translate('shared.timetable.titleLength');
  if ((input.focus ?? '').trim().length > 80) return translate('shared.timetable.focusLength');
  if ((input.notes ?? '').trim().length > 500) return translate('shared.timetable.notesLength');
  const link = urlProblem(input.reference_url);
  if (link) return link;
  const sortOrder = input.sort_order ?? 0;
  if (!Number.isInteger(sortOrder) || sortOrder < -1000 || sortOrder > 1000) return translate('shared.timetable.sortOrder');
  const exercises = input.exercises ?? [];
  if (exercises.length > MAX_EXERCISES) return translate('shared.timetable.tooManyExercises', { max: MAX_EXERCISES });
  for (const x of cleanExercises(exercises)) {
    if (x.name.length > 80) return translate('shared.timetable.exerciseNameLength');
    if (x.sets !== null && (!Number.isInteger(x.sets) || x.sets < 1 || x.sets > 50)) return translate('shared.timetable.setsRange');
    if ((x.reps ?? '').length > 40) return translate('shared.timetable.repsLength');
    if ((x.notes ?? '').length > 200) return translate('shared.timetable.exerciseNotesLength');
    const exerciseLink = urlProblem(x.url);
    if (exerciseLink) return exerciseLink;
  }
  return null;
}

/**
 * Who may manage the timetable (mirrors timetable_can_manage_internal): any admin; staff with manage_timetable
 * switched on, or — when the admin has not set it either way — staff whose designation contains "trainer".
 */
export function canManageTimetable(role: UserRole | null | undefined, permissions?: Partial<RolePermissions> | null, designation?: string | null): boolean {
  if (role === 'admin') return true;
  if (role !== 'staff') return false;
  const explicit = permissions?.manage_timetable;
  if (typeof explicit === 'boolean') return explicit;
  return /trainer/i.test(designation ?? '');
}

export function exerciseLine(x: TimetableExercise): string {
  return [x.sets ? translate('shared.timetable.sets', { count: x.sets }) : null, x.reps].filter(Boolean).join(' × ');
}
