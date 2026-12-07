import { ApiError } from '@/lib/api/errors';
import { addDaysToDate, gymToday } from '@/lib/dates';
import { ACTIVITY_LIMITS, DEFAULT_GOALS } from '@/lib/activity';
import type { ActivityApi, ActivityDay, ActivityGoals, StepsSource } from '@/types/activity';
import { commit, db, nowIso, requireMember } from './helpers';
import type { DemoDb } from './types';

/**
 * Demo steps and water (mirrors master section 11.13). Stored on the demo database under extra keys; nothing is
 * seeded. Members only, own data only. Steps: finished days only, logged once (manual corrects); water: +/- totals.
 */
type StoredDay = ActivityDay & { member_id: string };
type ActivityDb = DemoDb & { daily_activity?: StoredDay[]; activity_goals?: Record<string, ActivityGoals> };

function days(database: DemoDb): StoredDay[] {
  const d = database as ActivityDb;
  if (!Array.isArray(d.daily_activity)) d.daily_activity = [];
  return d.daily_activity;
}

function goalsTable(database: DemoDb): Record<string, ActivityGoals> {
  const d = database as ActivityDb;
  if (!d.activity_goals || typeof d.activity_goals !== 'object') d.activity_goals = {};
  return d.activity_goals;
}

function goalsFor(database: DemoDb, memberId: string): ActivityGoals {
  return { ...(goalsTable(database)[memberId] ?? DEFAULT_GOALS) };
}

function publicDay({ member_id: _member, ...day }: StoredDay): ActivityDay {
  return { ...day };
}

function emptyDay(day: string): ActivityDay {
  return { day, steps: 0, steps_source: null, steps_synced_at: null, water_ml: 0, updated_at: null };
}

/** Mirrors activity_day_internal(): YYYY-MM-DD, not in the future, at most 31 days back. */
function checkDay(value: string | undefined | null): string {
  const today = gymToday();
  const text = (value ?? '').trim();
  if (!text) return today;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) throw new ApiError('VALIDATION', 'Enter the date as YYYY-MM-DD.', { details: { field: 'day' } });
  const parsed = new Date(`${text}T00:00:00Z`);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== text) {
    throw new ApiError('VALIDATION', 'Enter a valid date.', { details: { field: 'day' } });
  }
  if (text > today) throw new ApiError('VALIDATION', 'The date cannot be in the future.', { details: { field: 'day' } });
  if (text < addDaysToDate(today, -ACTIVITY_LIMITS.daysBack)) {
    throw new ApiError('VALIDATION', 'Only the last 31 days can be changed.', { details: { field: 'day' } });
  }
  return text;
}

export const demoActivityApi: ActivityApi = {
  async range(from, to) {
    const database = db();
    const { member } = requireMember(database);
    const today = gymToday();
    const end = to ?? today;
    const start = from ?? addDaysToDate(end, -6);
    if (start > end) throw new ApiError('VALIDATION', 'The start date must be on or before the end date.');
    if (addDaysToDate(start, 366) < end) throw new ApiError('VALIDATION', 'Choose at most one year at a time.');
    const rows = days(database)
      .filter((d) => d.member_id === member.id && d.day >= start && d.day <= end)
      .sort((a, b) => a.day.localeCompare(b.day))
      .map(publicDay);
    return { from: start, to: end, today, goals: goalsFor(database, member.id), days: rows };
  },

  async logSteps(input) {
    const database = db();
    const { member } = requireMember(database);
    if (!Array.isArray(input)) throw new ApiError('VALIDATION', 'Send the step counts as a list of days.');
    if (input.length > 40) throw new ApiError('VALIDATION', 'Send at most 40 days at a time.');
    const today = gymToday();
    const seen = new Set<string>();
    const checked = input.map((item) => {
      if (!item || typeof item !== 'object') throw new ApiError('VALIDATION', 'Each day must be an object.');
      if (!item.day?.trim()) throw new ApiError('VALIDATION', 'Each day needs a date.', { details: { field: 'day' } });
      const day = checkDay(item.day);
      if (day >= today) {
        throw new ApiError('VALIDATION', "Steps are logged once a day is over. Today's count stays on your phone.", { details: { field: 'day' } });
      }
      if (seen.has(day)) throw new ApiError('VALIDATION', 'A day appears twice.', { details: { field: 'day' } });
      seen.add(day);
      const steps = item.steps;
      if (typeof steps !== 'number' || !Number.isInteger(steps) || steps < 0) {
        throw new ApiError('VALIDATION', 'Steps must be a whole number.', { details: { field: 'steps' } });
      }
      if (steps > ACTIVITY_LIMITS.steps.max) throw new ApiError('VALIDATION', 'Steps must be between 0 and 100,000 a day.', { details: { field: 'steps' } });
      const source = (item.source ?? 'manual') as StepsSource;
      if (!['health_connect', 'healthkit', 'manual'].includes(source)) throw new ApiError('VALIDATION', 'Unknown step source.', { details: { field: 'source' } });
      return { day, steps, source };
    });
    const all = days(database);
    let logged = 0;
    let ignored = 0;
    const now = nowIso();
    for (const item of checked) {
      const existing = all.find((d) => d.member_id === member.id && d.day === item.day);
      if (existing) {
        if (existing.steps_source !== null && item.source !== 'manual') {
          ignored += 1;
          continue;
        }
        Object.assign(existing, { steps: item.steps, steps_source: item.source, steps_synced_at: now, updated_at: now });
      } else {
        all.push({ ...emptyDay(item.day), member_id: member.id, steps: item.steps, steps_source: item.source, steps_synced_at: now, updated_at: now });
      }
      logged += 1;
    }
    commit(database);
    return { logged, ignored };
  },

  async addWater(ml, day) {
    const database = db();
    const { member } = requireMember(database);
    const date = checkDay(day);
    if (!Number.isInteger(ml) || ml === 0 || Math.abs(ml) > ACTIVITY_LIMITS.waterPerEntry.max) {
      throw new ApiError('VALIDATION', 'Enter an amount between 1 and 5,000 ml.', { details: { field: 'ml' } });
    }
    const all = days(database);
    const existing = all.find((d) => d.member_id === member.id && d.day === date);
    if ((existing?.water_ml ?? 0) + ml > ACTIVITY_LIMITS.waterPerDay.max) {
      throw new ApiError('VALIDATION', 'That is more than 10,000 ml for one day. Please check the amount.', { details: { field: 'ml' } });
    }
    const now = nowIso();
    let row: StoredDay;
    if (existing) {
      existing.water_ml = Math.max(0, existing.water_ml + ml);
      existing.updated_at = now;
      row = existing;
    } else {
      row = { ...emptyDay(date), member_id: member.id, water_ml: Math.max(0, ml), updated_at: now };
      all.push(row);
    }
    commit(database);
    return publicDay(row);
  },

  async setGoals(input) {
    const database = db();
    const { member } = requireMember(database);
    const current = goalsFor(database, member.id);
    const step_goal = input.step_goal ?? current.step_goal;
    const water_goal_ml = input.water_goal_ml ?? current.water_goal_ml;
    const { stepGoal, waterGoal } = ACTIVITY_LIMITS;
    if (!Number.isInteger(step_goal) || step_goal < stepGoal.min || step_goal > stepGoal.max) {
      throw new ApiError('VALIDATION', 'Choose a step goal between 1,000 and 50,000.', { details: { field: 'step_goal' } });
    }
    if (!Number.isInteger(water_goal_ml) || water_goal_ml < waterGoal.min || water_goal_ml > waterGoal.max) {
      throw new ApiError('VALIDATION', 'Choose a water goal between 500 and 6,000 ml.', { details: { field: 'water_goal_ml' } });
    }
    goalsTable(database)[member.id] = { step_goal, water_goal_ml };
    commit(database);
    return { step_goal, water_goal_ml };
  },
};
