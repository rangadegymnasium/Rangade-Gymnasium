import { describe, expect, it } from 'vitest';
import {
  DEFAULT_REMINDER,
  dueGoalReminder,
  formatGoalNumber,
  formatReminderTime,
  goalDirection,
  goalProgressPct,
  goalReached,
  goalReminderText,
  goalTargetLabel,
  goalTrend,
  istInstant,
  istParts,
  lastChangeTowardsTarget,
  nextScheduledReminder,
  normaliseGoal,
  reminderSummary,
  toQuarterHour,
  type SentGoalReminder,
} from './goals';
import type { GoalReminderSettings, MemberGoal } from '@/types/goals';

/** IST wall clock → Date. */
const ist = (date: string, time: string) => istInstant(date, time);

function goal(over: Partial<Omit<MemberGoal, 'reminder'>> & { reminder?: Partial<GoalReminderSettings>; reminders_updated_at?: string } = {}) {
  const { reminder, ...rest } = over;
  return {
    id: 'g1',
    member_id: 'm1',
    goal_type: 'weight' as const,
    title: 'Reach 70 kg',
    unit: 'kg',
    direction: 'decrease' as const,
    start_value: 80,
    target_value: 70,
    current_value: 80,
    start_date: '2027-03-01',
    target_date: null,
    note: null,
    status: 'active' as const,
    achieved_at: null,
    abandoned_at: null,
    last_checkin_date: null,
    progress_pct: 0,
    reached: false,
    days_left: null,
    checkins: [],
    checkin_count: 0,
    created_at: ist('2027-03-01', '06:00').toISOString(),
    updated_at: ist('2027-03-01', '06:00').toISOString(),
    ...rest,
    reminder: { ...DEFAULT_REMINDER, stale_after_days: 0, deadline_nudges: false, ...reminder },
  };
}

describe('goal progress', () => {
  it('measures weight loss towards a lower target', () => {
    expect(goalProgressPct('decrease', 80, 70, 75)).toBe(50);
    expect(goalProgressPct('decrease', 80, 70, 72.5)).toBe(75);
    expect(goalProgressPct('decrease', 80, 70, 69)).toBe(100);
    expect(goalProgressPct('decrease', 80, 70, 82)).toBe(0);
  });

  it('measures increasing goals and rounds down', () => {
    expect(goalProgressPct('increase', 0, 4, 3)).toBe(75);
    expect(goalProgressPct('increase', 10, 13, 12.99)).toBe(99);
    expect(goalProgressPct('increase', 2, 5, 2.9)).toBe(30);
    expect(goalProgressPct('increase', 0, 100, 150)).toBe(100);
  });

  it('knows when a target is reached', () => {
    expect(goalReached('decrease', 70, 70)).toBe(true);
    expect(goalReached('decrease', 70, 70.1)).toBe(false);
    expect(goalReached('increase', 5, 5)).toBe(true);
    expect(goalReached('increase', 13, 12.99)).toBe(false);
  });

  it('derives the direction from start and target', () => {
    expect(goalDirection('weight', 80, 70)).toBe('decrease');
    expect(goalDirection('weight', 55, 62)).toBe('increase');
    expect(goalDirection('attendance', 0, 4)).toBe('increase');
  });

  it('formats values and targets', () => {
    expect(formatGoalNumber(72.5)).toBe('72.5');
    expect(formatGoalNumber(100)).toBe('100');
    expect(goalTargetLabel({ goal_type: 'attendance', unit: 'workouts/week', target_value: 4 })).toBe('4 workouts a week');
    expect(goalTargetLabel({ goal_type: 'custom', unit: 'km', target_value: 5 })).toBe('5 km');
  });

  it('builds a trend from the start value and check-ins and reports the last change', () => {
    const g = goal({
      checkins: [
        { id: 'c2', checkin_date: '2027-03-08', value: 77, note: null, created_at: '' },
        { id: 'c1', checkin_date: '2027-03-04', value: 78.5, note: null, created_at: '' },
      ],
    });
    expect(goalTrend(g).map((p) => p.value)).toEqual([80, 78.5, 77]);
    expect(lastChangeTowardsTarget(g)).toBe(1.5);
  });

  it('normalises numeric strings from the API', () => {
    const raw = { ...goal(), start_value: '80.00', current_value: '75.50', checkins: [{ id: 'c', checkin_date: '2027-03-02', value: '75.50', note: null, created_at: '' }] };
    const g = normaliseGoal(raw as unknown as MemberGoal);
    expect(g.start_value).toBe(80);
    expect(g.current_value).toBe(75.5);
    expect(g.checkins[0]?.value).toBe(75.5);
  });
});

describe('reminder labels', () => {
  it('summarises the schedule', () => {
    expect(reminderSummary({ ...DEFAULT_REMINDER })).toBe('Reminders off');
    expect(reminderSummary({ ...DEFAULT_REMINDER, frequency: 'daily', time: '07:00' })).toBe('Daily at 7:00 am');
    expect(reminderSummary({ ...DEFAULT_REMINDER, frequency: 'weekly', weekdays: [4, 1], time: '18:30' })).toBe('Mon, Thu at 6:30 pm');
    expect(formatReminderTime('00:15')).toBe('12:15 am');
    expect(formatReminderTime('12:00')).toBe('12:00 pm');
    expect(toQuarterHour('07:44')).toBe('07:30');
  });

  it('uses Asia/Kolkata for the wall clock', () => {
    expect(istParts(new Date('2027-03-01T18:45:00Z'))).toEqual({ date: '2027-03-02', minutes: 15, weekday: 2 });
    expect(ist('2027-03-02', '07:00').toISOString()).toBe('2027-03-02T01:30:00.000Z');
  });
});

describe('dueGoalReminder (mirror of SQL goal_reminders_due)', () => {
  const daily = goal({ reminder: { frequency: 'daily', time: '07:00' } });

  it('fires the daily reminder at its time, once per day', () => {
    expect(dueGoalReminder(daily, ist('2027-03-02', '06:45'), [])).toBeNull();
    const due = dueGoalReminder(daily, ist('2027-03-02', '07:05'), []);
    expect(due).toEqual({ kind: 'scheduled', slot_key: '2027-03-02', local_date: '2027-03-02' });
    const sent: SentGoalReminder[] = [due as SentGoalReminder];
    expect(dueGoalReminder(daily, ist('2027-03-02', '07:20'), sent)).toBeNull();
    expect(dueGoalReminder(daily, ist('2027-03-03', '07:00'), sent)?.kind).toBe('scheduled');
  });

  it('allows a late run up to 6 hours, and never for a slot before the settings were saved', () => {
    expect(dueGoalReminder(daily, ist('2027-03-02', '12:59'), [])?.kind).toBe('scheduled');
    expect(dueGoalReminder(daily, ist('2027-03-02', '13:00'), [])).toBeNull();
    const savedLate = goal({ reminder: { frequency: 'daily', time: '07:00' }, reminders_updated_at: ist('2027-03-02', '09:00').toISOString() });
    expect(dueGoalReminder(savedLate, ist('2027-03-02', '09:15'), [])).toBeNull();
    expect(dueGoalReminder(savedLate, ist('2027-03-03', '07:00'), [])?.kind).toBe('scheduled');
  });

  it('fires weekly reminders only on chosen weekdays', () => {
    // 2027-03-02 is a Tuesday (2), 2027-03-04 a Thursday (4)
    const weekly = goal({ reminder: { frequency: 'weekly', weekdays: [4], time: '18:00' } });
    expect(dueGoalReminder(weekly, ist('2027-03-02', '18:00'), [])).toBeNull();
    expect(dueGoalReminder(weekly, ist('2027-03-04', '18:00'), [])?.kind).toBe('scheduled');
  });

  it('nudges 7 days and 1 day before the target date, ahead of other reminders', () => {
    const g = goal({ target_date: '2027-03-21', reminder: { frequency: 'daily', time: '07:00', deadline_nudges: true } });
    expect(dueGoalReminder(g, ist('2027-03-14', '07:30'), [])).toEqual({ kind: 'deadline_7d', slot_key: '2027-03-21', local_date: '2027-03-14' });
    expect(dueGoalReminder(g, ist('2027-03-20', '07:30'), [])?.kind).toBe('deadline_1d');
    expect(dueGoalReminder(g, ist('2027-03-22', '07:30'), [])).toBeNull(); // past the target date
  });

  it('nudges after N days without a check-in, once per gap', () => {
    const g = goal({ reminder: { stale_after_days: 3, time: '07:00' } });
    expect(dueGoalReminder(g, ist('2027-03-03', '08:00'), [])).toBeNull();
    const first = dueGoalReminder(g, ist('2027-03-04', '08:00'), []);
    expect(first).toEqual({ kind: 'stale', slot_key: '2027-03-01:1', local_date: '2027-03-04', gap: 3 });
    const sent = [first as SentGoalReminder];
    expect(dueGoalReminder(g, ist('2027-03-05', '08:00'), sent)).toBeNull();
    expect(dueGoalReminder(g, ist('2027-03-07', '08:00'), sent)?.slot_key).toBe('2027-03-01:2');
    expect(dueGoalReminder({ ...g, last_checkin_date: '2027-03-06' }, ist('2027-03-07', '08:00'), sent)).toBeNull();
  });

  it('sends nothing for finished goals or goals with every reminder off', () => {
    expect(dueGoalReminder({ ...daily, status: 'achieved' }, ist('2027-03-02', '07:05'), [])).toBeNull();
    expect(dueGoalReminder(goal(), ist('2027-03-02', '07:05'), [])).toBeNull();
  });

  it('finds the next scheduled reminder', () => {
    const weekly = goal({ reminder: { frequency: 'weekly', weekdays: [1, 4], time: '07:00' } });
    expect(nextScheduledReminder(weekly, ist('2027-03-02', '10:00'))?.toISOString()).toBe(ist('2027-03-04', '07:00').toISOString());
    expect(nextScheduledReminder(goal(), ist('2027-03-02', '10:00'))).toBeNull();
  });

  it('writes the same reminder text as the server', () => {
    expect(goalReminderText({ ...daily }, { kind: 'scheduled' })).toEqual({
      title: 'Time to log your weight',
      body: "Reach 70 kg: log today's weight to track your progress towards 70 kg.",
    });
    expect(goalReminderText({ ...daily, target_date: '2027-03-21', progress_pct: 40 }, { kind: 'deadline_7d' }).body).toBe(
      'Reach 70 kg: your target date is 21 Mar 2027 and you are 40% of the way there. Keep going!',
    );
  });
});
