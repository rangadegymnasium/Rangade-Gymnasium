import {
  addDays,
  addMonths,
  differenceInCalendarDays,
  format,
  isValid,
  parseISO,
  startOfMonth,
  subMonths,
} from 'date-fns';

export const GYM_TIMEZONE = 'Asia/Kolkata';

const istDateFormatter = new Intl.DateTimeFormat('en-CA', {
  timeZone: GYM_TIMEZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

/** Returns YYYY-MM-DD for the current date in the gym's business timezone. */
export function gymToday(now: Date = new Date()): string {
  const parts = istDateFormatter.formatToParts(now);
  const get = (type: Intl.DateTimeFormatPartTypes) => parts.find((part) => part.type === type)?.value ?? '';
  return `${get('year')}-${get('month')}-${get('day')}`;
}

export function gymNowIso(now: Date = new Date()): string {
  return now.toISOString();
}

export function parseGymDate(value: string): Date {
  return parseISO(`${value.slice(0, 10)}T00:00:00`);
}

export function isValidDateString(value: string | null | undefined): value is string {
  if (!value) return false;
  return isValid(parseISO(value.slice(0, 10)));
}

export function formatDate(value: string | null | undefined, pattern = 'dd MMM yyyy'): string {
  if (!value) return '—';
  if (value.length <= 10) {
    const date = parseISO(`${value}T00:00:00`);
    return isValid(date) ? format(date, pattern) : '—';
  }
  // A timestamp: show its calendar date in the gym's timezone, not the device's (a 01:30 IST payment showed as the
  // previous day on a browser set to a US/UTC timezone).
  const instant = new Date(value);
  return isValid(instant) ? format(parseISO(`${gymToday(instant)}T00:00:00`), pattern) : '—';
}

export function formatDateShort(value: string | null | undefined): string {
  return formatDate(value, 'dd MMM');
}

export function formatDateTime(value: string | null | undefined): string {
  if (!value) return '—';
  const date = new Date(value);
  if (!isValid(date)) return '—';
  return new Intl.DateTimeFormat('en-IN', {
    timeZone: GYM_TIMEZONE,
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  }).format(date);
}

export function formatTime(value: string | null | undefined): string {
  if (!value) return '—';
  const date = new Date(value);
  if (!isValid(date)) return '—';
  return new Intl.DateTimeFormat('en-IN', {
    timeZone: GYM_TIMEZONE,
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  }).format(date);
}

export function daysBetween(from: string, to: string): number {
  return differenceInCalendarDays(parseGymDate(to), parseGymDate(from));
}

/** Inclusive remaining days: expiry today = 0, tomorrow = 1. */
export function daysUntil(date: string | null | undefined, today = gymToday()): number | null {
  if (!date) return null;
  return daysBetween(today, date);
}

export function addDaysToDate(date: string, days: number): string {
  return format(addDays(parseGymDate(date), days), 'yyyy-MM-dd');
}

export function addMonthsToDate(date: string, months: number): string {
  return format(addMonths(parseGymDate(date), months), 'yyyy-MM-dd');
}

export function subtractDaysFromDate(date: string, days: number): string {
  return format(addDays(parseGymDate(date), -days), 'yyyy-MM-dd');
}

export function monthKey(value: string | Date): string {
  const date = typeof value === 'string' ? parseISO(value.length <= 10 ? `${value}T00:00:00` : value) : value;
  return format(date, 'yyyy-MM');
}

export function monthLabel(value: string): string {
  return format(parseISO(`${value}-01T00:00:00`), 'MMM yy');
}

export function startOfMonthString(value: string = gymToday()): string {
  return format(startOfMonth(parseGymDate(value)), 'yyyy-MM-dd');
}

export function previousMonths(count: number, from: string = gymToday()): string[] {
  const base = parseGymDate(from);
  return Array.from({ length: count }, (_, index) => monthKey(subMonths(base, count - 1 - index)));
}

/** Indian financial year label, e.g. 2026-11-21 => 26-27. */
export function financialYearFor(value: string = gymToday()): string {
  const date = parseGymDate(value);
  const year = date.getFullYear();
  const startYear = date.getMonth() + 1 >= 4 ? year : year - 1;
  return `${String(startYear % 100).padStart(2, '0')}-${String((startYear + 1) % 100).padStart(2, '0')}`;
}

export function financialYearStart(value: string = gymToday()): string {
  const date = parseGymDate(value);
  const year = date.getMonth() + 1 >= 4 ? date.getFullYear() : date.getFullYear() - 1;
  return `${year}-04-01`;
}

export function relativeDaysLabel(days: number | null): string {
  if (days === null) return '—';
  if (days === 0) return 'Today';
  if (days === 1) return 'Tomorrow';
  if (days === -1) return 'Yesterday';
  if (days > 0) return `In ${days} days`;
  return `${Math.abs(days)} days ago`;
}

export function timeAgo(value: string): string {
  const date = new Date(value);
  const seconds = Math.floor((Date.now() - date.getTime()) / 1000);
  if (seconds < 60) return 'just now';
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `${days}d ago`;
  return formatDate(value);
}

export function monthBounds(month: string): { from: string; to: string } {
  const start = `${month}-01`;
  const end = format(addMonths(parseGymDate(start), 1), 'yyyy-MM-dd');
  return { from: start, to: subtractDaysFromDate(end, 1) };
}

export function isSameGymDay(iso: string, date: string = gymToday()): boolean {
  return gymToday(new Date(iso)) === date;
}
