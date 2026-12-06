/**
 * Fitness goal rules shared by the member UI, the demo adapter and tests. They mirror master SQL
 * section 11.11 (goal_progress_internal, goal_reminders_due) — keep both in step.
 * All reminder times are Asia/Kolkata (UTC+05:30, no daylight saving).
 */
import type {
  GoalCheckin,
  GoalDirection,
  GoalReminderKind,
  GoalReminderSettings,
  GoalType,
  MemberGoal,
} from '@/types/goals';
import { translate } from '@/lib/i18n/store';
import type { TKey } from '@/lib/i18n/types';

export const MAX_ACTIVE_GOALS = 10;
export const SCHEDULED_WINDOW_HOURS = 6;
const IST_OFFSET_MS = 330 * 60_000;

export const GOAL_TYPE_LABEL: Record<GoalType, string> = {
  weight: 'Weight',
  attendance: 'Workouts per week',
  custom: 'Custom',
};

export const WEEKDAY_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;
const WEEKDAY_SHORT_KEY = [
  'shared.weekdayShort.sun', 'shared.weekdayShort.mon', 'shared.weekdayShort.tue', 'shared.weekdayShort.wed',
  'shared.weekdayShort.thu', 'shared.weekdayShort.fri', 'shared.weekdayShort.sat',
] as const satisfies readonly TKey[];

export const DEFAULT_REMINDER: GoalReminderSettings = {
  frequency: 'off',
  weekdays: [],
  time: '07:00',
  whatsapp: false,
  email: false,
  deadline_nudges: true,
  stale_after_days: 7,
};

/** Progress 0–100, rounded down so 99.6 % never shows as done. Same rule as SQL goal_progress_internal. */
export function goalProgressPct(direction: GoalDirection, start: number, target: number, current: number): number {
  if (![start, target, current].every(Number.isFinite)) return 0;
  if (target === start) return goalReached(direction, target, current) ? 100 : 0;
  const ratio = direction === 'decrease' ? (start - current) / (start - target) : (current - start) / (target - start);
  // Round to 6 places first so float noise (e.g. 0.29999999) doesn't drop a whole percent.
  return Math.max(0, Math.min(100, Math.floor(Math.round(ratio * 100 * 1e6) / 1e6)));
}

export function goalReached(direction: GoalDirection, target: number, current: number): boolean {
  return direction === 'decrease' ? current <= target : current >= target;
}

/** Direction a new goal moves in (attendance always increases). */
export function goalDirection(type: GoalType, start: number, target: number): GoalDirection {
  if (type === 'attendance') return 'increase';
  return target < start ? 'decrease' : 'increase';
}

/** 72.5 → "72.5", 100 → "100", 3.25 → "3.25". */
export function formatGoalNumber(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '';
  return String(Math.round(value * 100) / 100);
}

export function formatGoalValue(goal: Pick<MemberGoal, 'goal_type' | 'unit'>, value: number): string {
  if (goal.goal_type === 'attendance') return translate('shared.goals.workouts', { count: Math.round(value * 100) / 100 });
  return `${formatGoalNumber(value)} ${goal.unit}`;
}

export function goalTargetLabel(goal: Pick<MemberGoal, 'goal_type' | 'unit' | 'target_value'>): string {
  if (goal.goal_type === 'attendance') return translate('shared.goals.workoutsAWeek', { n: formatGoalNumber(goal.target_value) });
  return `${formatGoalNumber(goal.target_value)} ${goal.unit}`;
}

/** "7:00 am" style label for an 'HH:MM' time. */
export function formatReminderTime(time: string): string {
  const [h = 0, m = 0] = time.split(':').map(Number);
  const suffix = h < 12 ? 'am' : 'pm';
  const hour = h % 12 === 0 ? 12 : h % 12;
  return `${hour}:${String(m).padStart(2, '0')} ${suffix}`;
}

export function reminderSummary(reminder: GoalReminderSettings): string {
  if (reminder.frequency === 'off') return translate('shared.goals.remindersOff');
  const at = formatReminderTime(reminder.time);
  if (reminder.frequency === 'daily') return translate('shared.goals.dailyAt', { time: at });
  const days = [...reminder.weekdays].sort((a, b) => a - b);
  if (days.length === 7) return translate('shared.goals.dailyAt', { time: at });
  const names = days.map((d) => (WEEKDAY_SHORT_KEY[d] ? translate(WEEKDAY_SHORT_KEY[d]) : String(d))).join(', ');
  return translate('shared.goals.daysAt', { days: names, time: at });
}

/** Quarter-hour times for the reminder picker ('00:00' … '23:45'). */
export function quarterHourTimes(): string[] {
  const out: string[] = [];
  for (let h = 0; h < 24; h += 1) for (const m of [0, 15, 30, 45]) out.push(`${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`);
  return out;
}

/** Rounds 'HH:MM' down to the quarter hour (the server only accepts quarter-hour reminder times). */
export function toQuarterHour(time: string): string {
  const [h = 0, m = 0] = time.split(':').map(Number);
  return `${String(h).padStart(2, '0')}:${String(Math.floor(m / 15) * 15).padStart(2, '0')}`;
}

/* ------------------------------------------------------------------ */
/* IST clock helpers                                                   */
/* ------------------------------------------------------------------ */

export function istParts(now: Date): { date: string; minutes: number; weekday: number } {
  const shifted = new Date(now.getTime() + IST_OFFSET_MS);
  return {
    date: shifted.toISOString().slice(0, 10),
    minutes: shifted.getUTCHours() * 60 + shifted.getUTCMinutes(),
    weekday: shifted.getUTCDay(),
  };
}

/** The instant of an IST wall-clock date + 'HH:MM'. */
export function istInstant(date: string, time: string): Date {
  return new Date(Date.parse(`${date}T${time.length === 5 ? `${time}:00` : time}Z`) - IST_OFFSET_MS);
}

function timeMinutes(time: string): number {
  const [h = 0, m = 0] = time.split(':').map(Number);
  return h * 60 + m;
}

function addDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

function dayDiff(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
}

function weekdayOf(date: string): number {
  return new Date(`${date}T00:00:00Z`).getUTCDay();
}

/* ------------------------------------------------------------------ */
/* Reminder rules (mirror of SQL goal_reminders_due)                   */
/* ------------------------------------------------------------------ */

export interface SentGoalReminder {
  kind: GoalReminderKind;
  slot_key: string;
  local_date: string;
}

export interface DueGoalReminder {
  kind: GoalReminderKind;
  slot_key: string;
  local_date: string;
  /** Days without a check-in (stale nudges). */
  gap?: number;
}

type ReminderGoal = Pick<
  MemberGoal,
  'status' | 'start_date' | 'target_date' | 'last_checkin_date' | 'created_at' | 'reminder'
> & { reminders_updated_at?: string };

/**
 * Which reminder (if any) a goal is due at `now`. Priority: deadline (7 days / 1 day before the target date)
 * > no check-in for N days > the member's own schedule. At most one per goal per IST day; each
 * (kind, slot) only once. A scheduled reminder may go out up to 6 hours late, never for a slot before the
 * reminder settings were saved, and not after the target date.
 */
export function dueGoalReminder(goal: ReminderGoal, now: Date, sent: SentGoalReminder[]): DueGoalReminder | null {
  const { date: today, minutes } = istParts(now);
  const r = goal.reminder;
  if (goal.status !== 'active' || goal.start_date > today) return null;
  if (r.frequency === 'off' && !r.deadline_nudges && r.stale_after_days <= 0) return null;
  if (minutes < timeMinutes(r.time)) return null;
  if (sent.some((s) => s.local_date === today)) return null;
  const used = (kind: GoalReminderKind, slot: string) => sent.some((s) => s.kind === kind && s.slot_key === slot);
  const withinTarget = !goal.target_date || today <= goal.target_date;

  if (r.deadline_nudges && goal.target_date) {
    const kind: GoalReminderKind | null =
      today === addDays(goal.target_date, -1) ? 'deadline_1d' : today === addDays(goal.target_date, -7) ? 'deadline_7d' : null;
    if (kind && !used(kind, goal.target_date)) return { kind, slot_key: goal.target_date, local_date: today };
  }

  if (r.stale_after_days > 0 && withinTarget) {
    const created = istParts(new Date(goal.created_at)).date;
    const last = [goal.last_checkin_date ?? goal.start_date, goal.start_date, created].sort().at(-1) as string;
    const gap = dayDiff(last, today);
    if (gap >= r.stale_after_days) {
      const slot = `${last}:${Math.floor(gap / r.stale_after_days)}`;
      if (!used('stale', slot)) return { kind: 'stale', slot_key: slot, local_date: today, gap };
    }
  }

  if (r.frequency !== 'off' && withinTarget && (r.frequency === 'daily' || r.weekdays.includes(weekdayOf(today)))) {
    const due = istInstant(today, r.time);
    const since = new Date(goal.reminders_updated_at ?? goal.created_at);
    if (now.getTime() < due.getTime() + SCHEDULED_WINDOW_HOURS * 3_600_000 && due.getTime() >= since.getTime()) {
      return { kind: 'scheduled', slot_key: today, local_date: today };
    }
  }
  return null;
}

/** Next time the member's own schedule fires (for display). Null when off, finished or past the target date. */
export function nextScheduledReminder(goal: ReminderGoal, now: Date): Date | null {
  const r = goal.reminder;
  if (goal.status !== 'active' || r.frequency === 'off') return null;
  const { date: today } = istParts(now);
  for (let i = 0; i < 8; i += 1) {
    const day = addDays(today, i);
    if (day < goal.start_date) continue;
    if (goal.target_date && day > goal.target_date) return null;
    if (r.frequency === 'weekly' && !r.weekdays.includes(weekdayOf(day))) continue;
    const at = istInstant(day, r.time);
    if (at.getTime() > now.getTime()) return at;
  }
  return null;
}

/** In-app text for a reminder (same wording as the SQL scheduler). */
export function goalReminderText(
  goal: Pick<MemberGoal, 'goal_type' | 'title' | 'unit' | 'target_value' | 'target_date' | 'progress_pct'>,
  due: Pick<DueGoalReminder, 'kind' | 'gap'>,
): { title: string; body: string } {
  // Stored notification text: English, like the SQL scheduler (not the viewer's language).
  const target = goal.goal_type === 'attendance' ? `${formatGoalNumber(goal.target_value)} workouts a week` : `${formatGoalNumber(goal.target_value)} ${goal.unit}`;
  const date = goal.target_date ? formatLongDate(goal.target_date) : '';
  switch (due.kind) {
    case 'deadline_7d':
      return { title: 'One week to go', body: `${goal.title}: your target date is ${date} and you are ${goal.progress_pct}% of the way there. Keep going!` };
    case 'deadline_1d':
      return { title: 'Target date tomorrow', body: `${goal.title}: your target date is tomorrow (${date}). You are ${goal.progress_pct}% of the way there. Log your latest progress.` };
    case 'stale':
      return { title: 'Keep your goal on track', body: `${goal.title}: nothing logged for ${due.gap ?? 0} days. Add a quick check-in to stay on track.` };
    default:
      if (goal.goal_type === 'weight') return { title: 'Time to log your weight', body: `${goal.title}: log today's weight to track your progress towards ${target}.` };
      if (goal.goal_type === 'attendance') return { title: 'Workout check-in', body: `${goal.title}: how many workouts have you done this week? Your target is ${target}.` };
      return { title: 'Goal reminder', body: `${goal.title}: log your progress towards ${target}.` };
  }
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
function formatLongDate(date: string): string {
  const [y, m, d] = date.split('-');
  return `${d} ${MONTHS[Number(m) - 1]} ${y}`;
}

/* ------------------------------------------------------------------ */
/* Trend + normalisation                                               */
/* ------------------------------------------------------------------ */

export interface TrendPoint {
  date: string;
  value: number;
}

/** Start value on the start date, then each check-in in date order. */
export function goalTrend(goal: Pick<MemberGoal, 'start_date' | 'start_value' | 'checkins'>): TrendPoint[] {
  const points = [...goal.checkins]
    .sort((a, b) => a.checkin_date.localeCompare(b.checkin_date))
    .map((c) => ({ date: c.checkin_date, value: c.value }));
  if (!points.some((p) => p.date === goal.start_date)) points.unshift({ date: goal.start_date, value: goal.start_value });
  return points;
}

/** Change since the previous check-in (positive = towards the target). Null with fewer than two points. */
export function lastChangeTowardsTarget(goal: Pick<MemberGoal, 'direction' | 'start_date' | 'start_value' | 'checkins'>): number | null {
  const trend = goalTrend(goal);
  if (trend.length < 2) return null;
  const delta = (trend.at(-1) as TrendPoint).value - (trend.at(-2) as TrendPoint).value;
  return Math.round((goal.direction === 'decrease' ? -delta : delta) * 100) / 100;
}

const NUMERIC_KEYS = ['start_value', 'target_value', 'current_value', 'progress_pct'] as const;

/** Postgres numerics can arrive as strings; normalise a goal from the API. */
export function normaliseGoal(goal: MemberGoal): MemberGoal {
  const copy = { ...goal } as MemberGoal & Record<string, unknown>;
  for (const key of NUMERIC_KEYS) copy[key] = Number(copy[key]);
  copy.checkins = (goal.checkins ?? []).map((c: GoalCheckin) => ({ ...c, value: Number(c.value) }));
  copy.reminder = { ...DEFAULT_REMINDER, ...goal.reminder, weekdays: (goal.reminder?.weekdays ?? []).map(Number) };
  copy.days_left = goal.days_left === null || goal.days_left === undefined ? null : Number(goal.days_left);
  copy.checkin_count = Number(goal.checkin_count ?? copy.checkins.length);
  return copy;
}
