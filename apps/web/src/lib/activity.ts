import { addDaysToDate, gymToday } from '@/lib/dates';
import type { ActivityDay, ActivityGoals, StepDayInput, StepsSource } from '@/types/activity';

/**
 * Steps and water helpers (master SQL section 11.13). Limits mirror the SQL checks so the app can explain a
 * rejected value before the server does.
 */
export const ACTIVITY_LIMITS = {
  steps: { min: 0, max: 100_000 },
  /** One add/remove call. */
  waterPerEntry: { min: 1, max: 5_000 },
  waterPerDay: { min: 0, max: 10_000 },
  stepGoal: { min: 1_000, max: 50_000 },
  waterGoal: { min: 500, max: 6_000 },
  /** Oldest day that can still be logged or changed. */
  daysBack: 31,
} as const;

export const DEFAULT_GOALS: ActivityGoals = { step_goal: 8000, water_goal_ml: 2500 };

/** Quick-add sizes on the water card. */
export const WATER_GLASS_ML = 250;
export const WATER_BOTTLE_ML = 500;

/** Average adult stride (0.762 m). The km figure is an estimate and is labelled as one. */
export const KM_PER_STEP = 0.000762;

export function stepsToKm(steps: number): number {
  if (!Number.isFinite(steps) || steps <= 0) return 0;
  return Math.round(steps * KM_PER_STEP * 10) / 10;
}

/** 0–100, rounded; 0 when there is no goal. */
export function goalPercent(value: number, goal: number): number {
  if (!Number.isFinite(value) || !Number.isFinite(goal) || goal <= 0 || value <= 0) return 0;
  return Math.min(100, Math.round((value / goal) * 100));
}

/** The `count` days ending at `to` (inclusive), oldest first. */
export function lastDays(count: number, to: string = gymToday()): string[] {
  return Array.from({ length: count }, (_, i) => addDaysToDate(to, i - (count - 1)));
}

export interface ActivitySeriesDay {
  day: string;
  steps: number;
  water_ml: number;
  isToday: boolean;
  /** Steps for today come from the device (live), never from the database. */
  live: boolean;
}

/**
 * One entry per day for a chart: stored days from the server (history), with today's steps replaced by the live
 * on-device count when there is one. Days with nothing recorded are 0.
 */
export function buildSeries(days: ActivityDay[], options: { to?: string; count?: number; liveTodaySteps?: number | null } = {}): ActivitySeriesDay[] {
  const to = options.to ?? gymToday();
  const byDay = new Map(days.map((d) => [d.day, d]));
  return lastDays(options.count ?? 7, to).map((day) => {
    const stored = byDay.get(day);
    const isToday = day === to;
    const live = isToday && typeof options.liveTodaySteps === 'number';
    return {
      day,
      steps: live ? Math.max(0, Math.round(options.liveTodaySteps as number)) : stored?.steps ?? 0,
      water_ml: stored?.water_ml ?? 0,
      isToday,
      live,
    };
  });
}

export interface ParsedNumber {
  value: number | null;
  error: 'required' | 'whole' | 'range' | null;
}

/** Whole number within [min, max] from a text input. */
export function parseWholeNumber(raw: string, min: number, max: number): ParsedNumber {
  const text = raw.trim().replace(/[,\s]/g, '');
  if (!text) return { value: null, error: 'required' };
  if (!/^\d+$/.test(text)) return { value: null, error: 'whole' };
  const value = Number(text);
  if (value < min || value > max) return { value: null, error: 'range' };
  return { value, error: null };
}

/**
 * Finished days to log from on-device daily totals: only days before today (IST), within the last `windowDays`
 * days, after `lastLoggedDay` (already logged), with steps > 0, rounded and capped. Oldest first.
 */
export function completedDaysToLog(
  daily: { day: string; steps: number }[],
  source: StepsSource,
  options: { today?: string; lastLoggedDay?: string | null; windowDays?: number } = {},
): StepDayInput[] {
  const today = options.today ?? gymToday();
  const oldest = addDaysToDate(today, -(options.windowDays ?? 7));
  const seen = new Set<string>();
  return daily
    .filter((d) => d.day < today && d.day >= oldest && (!options.lastLoggedDay || d.day > options.lastLoggedDay))
    .filter((d) => Number.isFinite(d.steps) && d.steps > 0)
    .sort((a, b) => a.day.localeCompare(b.day))
    .filter((d) => (seen.has(d.day) ? false : (seen.add(d.day), true)))
    .map((d) => ({ day: d.day, steps: Math.min(ACTIVITY_LIMITS.steps.max, Math.round(d.steps)), source }));
}

// ─── Undo for water quick-adds ────────────────────────────────────────────────────────────────────────────────
// The amounts the member added today, newest last, kept for this session only. Undo removes the newest one.

const UNDO_KEY = 'rg.activity.waterUndo';

function readUndo(): { day: string; amounts: number[] } | null {
  try {
    const raw = sessionStorage.getItem(UNDO_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { day?: unknown; amounts?: unknown };
    if (typeof parsed.day !== 'string' || !Array.isArray(parsed.amounts)) return null;
    return { day: parsed.day, amounts: parsed.amounts.filter((n): n is number => typeof n === 'number' && n > 0) };
  } catch {
    return null;
  }
}

function writeUndo(value: { day: string; amounts: number[] }): void {
  try {
    sessionStorage.setItem(UNDO_KEY, JSON.stringify(value));
  } catch {
    // storage unavailable: undo simply is not offered
  }
}

export function pushWaterUndo(ml: number, day: string = gymToday()): void {
  const current = readUndo();
  const amounts = current && current.day === day ? current.amounts : [];
  writeUndo({ day, amounts: [...amounts, ml].slice(-20) });
}

/** The amount the next undo would remove, or null. */
export function peekWaterUndo(day: string = gymToday()): number | null {
  const current = readUndo();
  if (!current || current.day !== day) return null;
  return current.amounts.at(-1) ?? null;
}

export function popWaterUndo(day: string = gymToday()): number | null {
  const current = readUndo();
  if (!current || current.day !== day || current.amounts.length === 0) return null;
  const last = current.amounts[current.amounts.length - 1]!;
  writeUndo({ day, amounts: current.amounts.slice(0, -1) });
  return last;
}
