import { ApiError } from '@/lib/api/errors';
import { gymToday } from '@/lib/dates';
import {
  DEFAULT_REMINDER,
  MAX_ACTIVE_GOALS,
  dueGoalReminder,
  formatGoalNumber,
  goalDirection,
  goalProgressPct,
  goalReached,
  goalReminderText,
  istInstant,
} from '@/lib/goals';
import type { Member } from '@/types/domain';
import type {
  GoalCheckin,
  GoalCheckinInput,
  GoalInput,
  GoalNotification,
  GoalReminderSettings,
  GoalStatus,
  GoalType,
  GoalsApi,
  MemberGoal,
} from '@/types/goals';
import { addAudit, commit, currentProfile, db, hasHealthAccess, logHealthAccess, newId, nowIso, requireMember } from './helpers';
import type { DemoDb } from './types';

/**
 * Demo fitness goals (mirrors master section 11.11). Stored on the demo database under extra keys; nothing
 * is seeded. Reminders are evaluated with the same rules as the SQL scheduler (lib/goals dueGoalReminder),
 * lazily for the signed-in member when goals or notifications are read — in-app only (no WhatsApp/email
 * copies in demo mode).
 */
type StoredGoal = Omit<MemberGoal, 'progress_pct' | 'reached' | 'days_left' | 'checkins' | 'checkin_count'> & { reminders_updated_at: string };
type StoredCheckin = GoalCheckin & { goal_id: string; member_id: string };
type StoredNotification = GoalNotification & { member_id: string; slot_key: string; local_date: string };
type GoalsDb = DemoDb & {
  member_goals?: StoredGoal[];
  member_goal_checkins?: StoredCheckin[];
  member_goal_notifications?: StoredNotification[];
  body_measurements?: Array<{ member_id: string; measured_on: string; updated_at: string; weight_kg: number }>;
};

function store(database: DemoDb) {
  const d = database as GoalsDb;
  if (!Array.isArray(d.member_goals)) d.member_goals = [];
  if (!Array.isArray(d.member_goal_checkins)) d.member_goal_checkins = [];
  if (!Array.isArray(d.member_goal_notifications)) d.member_goal_notifications = [];
  return d as Required<Pick<GoalsDb, 'member_goals' | 'member_goal_checkins' | 'member_goal_notifications'>> & GoalsDb;
}

const STATUS_ORDER: Record<GoalStatus, number> = { active: 0, achieved: 1, abandoned: 2 };

function toGoal(database: DemoDb, goal: StoredGoal, limit = 60): MemberGoal {
  const s = store(database);
  const all = s.member_goal_checkins.filter((c) => c.goal_id === goal.id).sort((a, b) => a.checkin_date.localeCompare(b.checkin_date));
  const { reminders_updated_at: _r, ...rest } = goal;
  return {
    ...rest,
    progress_pct: goalProgressPct(goal.direction, goal.start_value, goal.target_value, goal.current_value),
    reached: goalReached(goal.direction, goal.target_value, goal.current_value),
    days_left: goal.target_date ? Math.round((Date.parse(`${goal.target_date}T00:00:00Z`) - Date.parse(`${gymToday()}T00:00:00Z`)) / 86_400_000) : null,
    checkins: all.slice(-limit).map(({ goal_id: _g, member_id: _m, ...c }) => c),
    checkin_count: all.length,
    reminder: { ...goal.reminder, weekdays: [...goal.reminder.weekdays] },
  };
}

function ownGoal(database: DemoDb, member: Member, id: string): StoredGoal {
  const goal = store(database).member_goals.find((g) => g.id === id && g.member_id === member.id);
  if (!goal) throw new ApiError('NOT_FOUND', 'Goal not found.');
  return goal;
}

function refreshCurrent(database: DemoDb, goal: StoredGoal): void {
  const latest = store(database).member_goal_checkins
    .filter((c) => c.goal_id === goal.id)
    .sort((a, b) => b.checkin_date.localeCompare(a.checkin_date) || b.created_at.localeCompare(a.created_at))[0];
  goal.current_value = latest?.value ?? goal.start_value;
  goal.last_checkin_date = latest?.checkin_date ?? null;
  goal.updated_at = nowIso();
}

function number(value: unknown, label: string): number | null {
  if (value === null || value === undefined || value === '') return null;
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n) || n < 0 || Math.round(n * 100) / 100 !== n || n >= 10_000_000) {
    throw new ApiError('VALIDATION', `${label} must be a number of zero or more, with up to 2 decimals.`);
  }
  return n;
}

function validDate(value: unknown, label: string): string | null {
  if (value === null || value === undefined || value === '') return null;
  const text = String(value).trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text) || Number.isNaN(Date.parse(`${text}T00:00:00Z`))) throw new ApiError('VALIDATION', `${label} must be a date (YYYY-MM-DD).`);
  return text;
}

function addDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

function reminderFrom(input: Partial<GoalReminderSettings> | undefined, current: GoalReminderSettings): GoalReminderSettings {
  const r = input ?? {};
  const frequency = r.frequency ?? current.frequency;
  if (!['off', 'daily', 'weekly'].includes(frequency)) throw new ApiError('VALIDATION', 'Choose how often to be reminded: off, daily or on chosen days.');
  let weekdays = r.weekdays !== undefined ? [...new Set(r.weekdays ?? [])].sort((a, b) => a - b) : current.weekdays;
  if (weekdays.some((d) => !Number.isInteger(d) || d < 0 || d > 6)) throw new ApiError('VALIDATION', 'Reminder days must be numbers from 0 (Sunday) to 6 (Saturday).');
  if (frequency === 'weekly' && weekdays.length === 0) throw new ApiError('VALIDATION', 'Pick at least one day for the reminder.');
  if (frequency !== 'weekly') weekdays = [];
  const time = r.time ?? current.time;
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) throw new ApiError('VALIDATION', 'Reminder time must look like 07:00.');
  if (Number(time.slice(3)) % 15 !== 0) throw new ApiError('VALIDATION', 'Pick a reminder time on the quarter hour, e.g. 07:00, 07:15, 07:30 or 07:45.');
  const stale = r.stale_after_days ?? current.stale_after_days;
  if (!Number.isInteger(stale) || stale < 0 || stale > 60) throw new ApiError('VALIDATION', 'The "no check-in" nudge must be 0 (off) to 60 days.');
  return {
    frequency,
    weekdays,
    time,
    whatsapp: r.whatsapp ?? current.whatsapp,
    email: r.email ?? current.email,
    deadline_nudges: r.deadline_nudges ?? current.deadline_nudges,
    stale_after_days: stale,
  };
}

/** Evaluates due reminders for the member's goals at `now` (demo stand-in for the 15-minute job). */
export function runDemoGoalReminders(database: DemoDb, memberId: string, now: Date = new Date()): number {
  const s = store(database);
  let created = 0;
  for (const goal of s.member_goals.filter((g) => g.member_id === memberId && g.status === 'active')) {
    const sent = s.member_goal_notifications.filter((n) => n.goal_id === goal.id);
    const due = dueGoalReminder(goal, now, sent);
    if (!due) continue;
    const view = toGoal(database, goal);
    const text = goalReminderText(view, due);
    const slotAt = istInstant(due.local_date, goal.reminder.time).getTime();
    s.member_goal_notifications.unshift({
      id: newId(),
      member_id: memberId,
      goal_id: goal.id,
      kind: due.kind,
      slot_key: due.slot_key,
      local_date: due.local_date,
      goal_title: goal.title,
      title: text.title,
      body: text.body,
      due_at: new Date(Math.min(now.getTime(), Math.max(slotAt, now.getTime() - 6 * 3_600_000))).toISOString(),
      channels: {
        in_app: true,
        ...(goal.reminder.whatsapp ? { whatsapp: 'not_in_demo' } : {}),
        ...(goal.reminder.email ? { email: 'not_in_demo' } : {}),
      },
    });
    created += 1;
  }
  return created;
}

function listMine(database: DemoDb, member: Member): MemberGoal[] {
  return store(database).member_goals
    .filter((g) => g.member_id === member.id)
    .sort((a, b) => STATUS_ORDER[a.status] - STATUS_ORDER[b.status] || b.created_at.localeCompare(a.created_at))
    .map((g) => toGoal(database, g));
}

export const demoGoalsApi: GoalsApi = {
  async mine() {
    const database = db();
    const { member } = requireMember(database);
    if (runDemoGoalReminders(database, member.id) > 0) commit(database);
    return listMine(database, member);
  },

  async save(id, input: GoalInput) {
    const database = db();
    const { member } = requireMember(database);
    const s = store(database);
    const today = gymToday();
    const existing = id ? ownGoal(database, member, id) : null;
    if (!existing && s.member_goals.filter((g) => g.member_id === member.id && g.status === 'active').length >= MAX_ACTIVE_GOALS) {
      throw new ApiError('CONFLICT', 'You can have up to 10 active goals. Mark one achieved or abandoned first.');
    }
    const type = (existing?.goal_type ?? input.goal_type) as GoalType | undefined;
    if (existing && input.goal_type && input.goal_type !== existing.goal_type) {
      throw new ApiError('VALIDATION', "A goal's type cannot be changed. Create a new goal instead.");
    }
    if (!type || !['weight', 'attendance', 'custom'].includes(type)) throw new ApiError('VALIDATION', 'Choose a goal type: weight, workouts per week or custom.');

    let start = 'start_value' in input ? number(input.start_value, 'The start value') : existing?.start_value ?? null;
    const target = 'target_value' in input ? number(input.target_value, 'The target') : existing?.target_value ?? null;
    if (target === null) throw new ApiError('VALIDATION', 'Enter a target.');
    let unit: string;
    if (type === 'weight') {
      unit = 'kg';
      if (start === null && !existing) {
        const latest = ((database as GoalsDb).body_measurements ?? [])
          .filter((b) => b.member_id === member.id)
          .sort((a, b) => b.measured_on.localeCompare(a.measured_on) || b.updated_at.localeCompare(a.updated_at))[0];
        start = latest?.weight_kg ?? null;
      }
      if (start === null) throw new ApiError('VALIDATION', 'Enter your current weight as the start value.');
      if (start < 20 || start > 300 || target < 20 || target > 300) throw new ApiError('VALIDATION', 'Weights must be between 20 and 300 kg.');
    } else if (type === 'attendance') {
      unit = 'workouts/week';
      start = 0;
      if (!Number.isInteger(target) || target < 1 || target > 14) throw new ApiError('VALIDATION', 'Choose between 1 and 14 workouts a week.');
    } else {
      unit = ('unit' in input ? (input.unit ?? '').trim() : existing?.unit) ?? '';
      if (!unit || unit.length > 20) throw new ApiError('VALIDATION', 'Give a unit of up to 20 characters, e.g. km, push-ups or minutes.');
      start = start ?? 0;
      if (target > 1_000_000 || start > 1_000_000) throw new ApiError('VALIDATION', 'Values can be at most 1,000,000.');
    }
    if (target <= 0) throw new ApiError('VALIDATION', 'The target must be more than zero.');
    if (start === target) throw new ApiError('VALIDATION', 'The target must be different from where you start.');

    let title = 'title' in input ? (input.title ?? '').replace(/\s+/g, ' ').trim() : existing?.title ?? '';
    if (!title && type === 'weight') title = `Reach ${formatGoalNumber(target)} kg`;
    if (!title && type === 'attendance') title = `Work out ${formatGoalNumber(target)} times a week`;
    if (!title) throw new ApiError('VALIDATION', 'Give the goal a name, e.g. "Run 5 km".');
    if (title.length > 80) throw new ApiError('VALIDATION', 'The goal name can be at most 80 characters.');

    const startDate = ('start_date' in input ? validDate(input.start_date, 'The start date') : existing?.start_date) ?? today;
    if (startDate > today) throw new ApiError('VALIDATION', 'The start date cannot be in the future.');
    if (!existing && startDate < addDays(today, -365)) throw new ApiError('VALIDATION', 'The start date can be at most a year ago.');
    const targetDate = 'target_date' in input ? validDate(input.target_date, 'The target date') : existing?.target_date ?? null;
    if (targetDate) {
      if (targetDate !== existing?.target_date && targetDate < today) throw new ApiError('VALIDATION', 'The target date cannot be in the past.');
      if (targetDate <= startDate) throw new ApiError('VALIDATION', 'The target date must be after the start date.');
      if (targetDate > addDays(startDate, 1095)) throw new ApiError('VALIDATION', 'The target date can be at most 3 years after the start.');
    }
    const note = 'note' in input ? (input.note ?? '').trim() || null : existing?.note ?? null;
    if (note && note.length > 500) throw new ApiError('VALIDATION', 'The note can be at most 500 characters.');
    const reminder = reminderFrom(input.reminder, existing?.reminder ?? DEFAULT_REMINDER);
    const now = nowIso();

    let goal: StoredGoal;
    if (existing) {
      const remindersChanged = (['frequency', 'time', 'deadline_nudges', 'stale_after_days'] as const).some((k) => existing.reminder[k] !== reminder[k])
        || existing.reminder.weekdays.join() !== reminder.weekdays.join();
      Object.assign(existing, {
        title, unit, direction: goalDirection(type, start, target), start_value: start, target_value: target,
        start_date: startDate, target_date: targetDate, note, reminder, updated_at: now,
        reminders_updated_at: remindersChanged ? now : existing.reminders_updated_at,
      });
      refreshCurrent(database, existing);
      goal = existing;
      addAudit(database, 'goal.updated', 'member_goal', goal.id, { context: { member_id: member.id, title, reminder_frequency: reminder.frequency } });
    } else {
      goal = {
        id: newId(), member_id: member.id, goal_type: type, title, unit, direction: goalDirection(type, start, target),
        start_value: start, target_value: target, current_value: start, start_date: startDate, target_date: targetDate, note,
        status: 'active', achieved_at: null, abandoned_at: null, last_checkin_date: null, reminder,
        reminders_updated_at: now, created_at: now, updated_at: now,
      };
      s.member_goals.push(goal);
      addAudit(database, 'goal.created', 'member_goal', goal.id, { context: { member_id: member.id, goal_type: type, title, reminder_frequency: reminder.frequency } });
    }
    commit(database);
    return toGoal(database, goal);
  },

  async setStatus(id, status) {
    const database = db();
    const { member } = requireMember(database);
    if (!['active', 'achieved', 'abandoned'].includes(status)) throw new ApiError('VALIDATION', 'Choose active, achieved or abandoned.');
    const goal = ownGoal(database, member, id);
    if (goal.status === status) return toGoal(database, goal);
    if (status === 'active' && store(database).member_goals.filter((g) => g.member_id === member.id && g.status === 'active').length >= MAX_ACTIVE_GOALS) {
      throw new ApiError('CONFLICT', 'You can have up to 10 active goals. Mark one achieved or abandoned first.');
    }
    const from = goal.status;
    const now = nowIso();
    goal.status = status;
    goal.achieved_at = status === 'achieved' ? now : null;
    goal.abandoned_at = status === 'abandoned' ? now : null;
    if (status === 'active') goal.reminders_updated_at = now;
    goal.updated_at = now;
    addAudit(database, 'goal.status_changed', 'member_goal', goal.id, { context: { member_id: member.id, from, to: status } });
    commit(database);
    return toGoal(database, goal);
  },

  async remove(id) {
    const database = db();
    const { member } = requireMember(database);
    const goal = ownGoal(database, member, id);
    const s = store(database);
    s.member_goals = s.member_goals.filter((g) => g.id !== id);
    s.member_goal_checkins = s.member_goal_checkins.filter((c) => c.goal_id !== id);
    s.member_goal_notifications = s.member_goal_notifications.filter((n) => n.goal_id !== id);
    addAudit(database, 'goal.deleted', 'member_goal', id, { context: { member_id: member.id, goal_type: goal.goal_type, title: goal.title } });
    commit(database);
  },

  async saveCheckin(goalId, input: GoalCheckinInput) {
    const database = db();
    const { member } = requireMember(database);
    const goal = ownGoal(database, member, goalId);
    if (goal.status !== 'active') throw new ApiError('CONFLICT', 'Reopen this goal to log progress.');
    const today = gymToday();
    const date = validDate(input.checkin_date, 'The check-in date') ?? today;
    if (date > today) throw new ApiError('VALIDATION', 'The check-in date cannot be in the future.');
    if (date < goal.start_date) throw new ApiError('VALIDATION', 'The check-in date cannot be before the goal started.');
    const value = number(input.value, 'The value');
    if (value === null) throw new ApiError('VALIDATION', 'Enter a value.');
    if (goal.goal_type === 'weight' && (value < 20 || value > 300)) throw new ApiError('VALIDATION', 'Weight must be between 20 and 300 kg.');
    if (goal.goal_type === 'attendance' && (!Number.isInteger(value) || value > 14)) throw new ApiError('VALIDATION', 'Enter the number of workouts this week (0 to 14).');
    if (value > 1_000_000) throw new ApiError('VALIDATION', 'The value can be at most 1,000,000.');
    const note = (input.note ?? '').trim() || null;
    if (note && note.length > 300) throw new ApiError('VALIDATION', 'The note can be at most 300 characters.');
    const s = store(database);
    const same = s.member_goal_checkins.find((c) => c.goal_id === goalId && c.checkin_date === date);
    if (same) Object.assign(same, { value, note });
    else s.member_goal_checkins.push({ id: newId(), goal_id: goalId, member_id: member.id, checkin_date: date, value, note, created_at: nowIso() });
    refreshCurrent(database, goal);
    commit(database);
    return toGoal(database, goal);
  },

  async removeCheckin(checkinId) {
    const database = db();
    const { member } = requireMember(database);
    const s = store(database);
    const checkin = s.member_goal_checkins.find((c) => c.id === checkinId && c.member_id === member.id);
    if (!checkin) throw new ApiError('NOT_FOUND', 'Check-in not found.');
    const goal = ownGoal(database, member, checkin.goal_id);
    s.member_goal_checkins = s.member_goal_checkins.filter((c) => c.id !== checkinId);
    refreshCurrent(database, goal);
    commit(database);
    return toGoal(database, goal);
  },

  async notifications() {
    const database = db();
    const { member } = requireMember(database);
    if (runDemoGoalReminders(database, member.id) > 0) commit(database);
    const now = nowIso();
    const since = new Date(Date.now() - 90 * 86_400_000).toISOString();
    return store(database).member_goal_notifications
      .filter((n) => n.member_id === member.id && n.due_at <= now && n.due_at > since)
      .sort((a, b) => b.due_at.localeCompare(a.due_at))
      .slice(0, 100)
      .map(({ member_id: _m, slot_key: _s, local_date: _l, ...n }) => n);
  },

  async forMember(memberId) {
    const database = db();
    const profile = currentProfile(database);
    if (profile.role !== 'admin' && profile.role !== 'staff') throw new ApiError('FORBIDDEN', 'You do not have permission to perform this action.');
    const member = database.members.find((m) => m.id === memberId && !m.merged_into_member_id);
    if (!member) throw new ApiError('NOT_FOUND', 'Member record not found.');
    const health = hasHealthAccess(profile);
    const all = listMine(database, member).map((g) => ({ ...g, checkins: g.checkins.slice(-30) }));
    const goals = all.filter((g) => g.goal_type !== 'weight' || health);
    const hidden = all.length - goals.length;
    if (health && all.some((g) => g.goal_type === 'weight')) {
      logHealthAccess(database, profile, memberId, 'history_view');
      commit(database);
    }
    return { goals, health_restricted: hidden > 0, hidden_count: hidden };
  },
};
