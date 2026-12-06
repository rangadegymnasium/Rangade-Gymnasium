import { beforeEach, describe, expect, it } from 'vitest';
import { demoApi, resetDemoDb } from '@/lib/demo';
import { addDaysToDate, gymToday } from '@/lib/dates';
import { istInstant } from '@/lib/goals';
import { runDemoGoalReminders } from './api-goals';
import { loadDemoDb } from './store';

async function signIn(email: string, password: string) {
  await demoApi.auth.signOut().catch(() => undefined);
  await demoApi.auth.signIn(email, password);
}

const MEMBER = ['member@rangadegym.in', 'Member@123'] as const;
const ADMIN = ['admin@rangadegym.in', 'Admin@123'] as const;
const RESTRICTED_ADMIN = ['admin2@rangadegym.in', 'Admin@123'] as const;
const STAFF = ['staff@rangadegym.in', 'Staff@123'] as const;

describe('demo fitness goals (mirrors SQL 11.11)', () => {
  beforeEach(async () => {
    resetDemoDb();
    await signIn(...MEMBER);
  });

  it('creates goals, validates input and tracks progress with check-ins', async () => {
    await expect(demoApi.goals.save(null, { goal_type: 'weight', start_value: 80, target_value: 80 })).rejects.toMatchObject({ code: 'VALIDATION' });
    await expect(demoApi.goals.save(null, { goal_type: 'custom', target_value: 5, unit: 'km' })).rejects.toMatchObject({ code: 'VALIDATION' });
    await expect(demoApi.goals.save(null, { goal_type: 'attendance', target_value: 4, reminder: { frequency: 'daily', time: '07:10' } })).rejects.toMatchObject({ code: 'VALIDATION' });

    const weight = await demoApi.goals.save(null, { goal_type: 'weight', start_value: 80, target_value: 70, start_date: addDaysToDate(gymToday(), -10) });
    expect(weight).toMatchObject({ title: 'Reach 70 kg', unit: 'kg', direction: 'decrease', progress_pct: 0, status: 'active' });
    await demoApi.goals.saveCheckin(weight.id, { value: 78, checkin_date: addDaysToDate(gymToday(), -5) });
    const after = await demoApi.goals.saveCheckin(weight.id, { value: 75 });
    expect(after).toMatchObject({ current_value: 75, progress_pct: 50, checkin_count: 2, last_checkin_date: gymToday() });
    const replaced = await demoApi.goals.saveCheckin(weight.id, { value: 74 });
    expect(replaced).toMatchObject({ current_value: 74, checkin_count: 2 });
    const removed = await demoApi.goals.removeCheckin(replaced.checkins.at(-1)!.id);
    expect(removed.current_value).toBe(78);

    const achieved = await demoApi.goals.setStatus(weight.id, 'achieved');
    expect(achieved.achieved_at).not.toBeNull();
    await expect(demoApi.goals.saveCheckin(weight.id, { value: 70 })).rejects.toMatchObject({ code: 'CONFLICT' });
  });

  it('keeps goals private to the member; staff see them read-only and weight goals need health access', async () => {
    const weight = await demoApi.goals.save(null, { goal_type: 'weight', start_value: 80, target_value: 72 });
    await demoApi.goals.save(null, { goal_type: 'attendance', target_value: 4 });
    const memberId = weight.member_id;

    await signIn(...STAFF);
    await expect(demoApi.goals.mine()).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(demoApi.goals.save(weight.id, { title: 'Edited by staff' })).rejects.toMatchObject({ code: 'FORBIDDEN' });
    const staffView = await demoApi.goals.forMember(memberId);
    expect(staffView.goals.map((g) => g.goal_type)).toEqual(['attendance']);
    expect(staffView).toMatchObject({ health_restricted: true, hidden_count: 1 });

    await signIn(...RESTRICTED_ADMIN);
    expect((await demoApi.goals.forMember(memberId)).hidden_count).toBe(1);

    await signIn(...ADMIN);
    const before = loadDemoDb().health_access_log.length;
    const adminView = await demoApi.goals.forMember(memberId);
    expect(adminView.goals).toHaveLength(2);
    expect(adminView.health_restricted).toBe(false);
    expect(loadDemoDb().health_access_log.length).toBe(before + 1);
  });

  it('creates in-app reminders with the scheduler rules, once per goal per day', async () => {
    const goal = await demoApi.goals.save(null, { goal_type: 'attendance', target_value: 4, reminder: { frequency: 'daily', time: '07:00', stale_after_days: 0 } });
    const database = loadDemoDb();
    const tomorrow = addDaysToDate(gymToday(), 1);
    expect(runDemoGoalReminders(database, goal.member_id, istInstant(tomorrow, '06:45'))).toBe(0);
    expect(runDemoGoalReminders(database, goal.member_id, istInstant(tomorrow, '07:05'))).toBe(1);
    expect(runDemoGoalReminders(database, goal.member_id, istInstant(tomorrow, '07:20'))).toBe(0);
    const stored = (database as unknown as { member_goal_notifications: Array<{ kind: string; title: string }> }).member_goal_notifications;
    expect(stored[0]).toMatchObject({ kind: 'scheduled', title: 'Workout check-in' });
    // abandoned goals get nothing
    await demoApi.goals.setStatus(goal.id, 'abandoned');
    expect(runDemoGoalReminders(loadDemoDb(), goal.member_id, istInstant(addDaysToDate(gymToday(), 2), '07:05'))).toBe(0);
  });
});
