import { beforeEach, describe, expect, it } from 'vitest';
import { demoApi, resetDemoDb } from '@/lib/demo';
import { addDaysToDate, gymToday } from '@/lib/dates';

async function signIn(email: string, password: string) {
  await demoApi.auth.signOut().catch(() => undefined);
  await demoApi.auth.signIn(email, password);
}

const MEMBER = ['member@rangadegym.in', 'Member@123'] as const;
const STAFF = ['staff@rangadegym.in', 'Staff@123'] as const;
const ADMIN = ['admin@rangadegym.in', 'Admin@123'] as const;

describe('demo activity (mirrors SQL 11.13)', () => {
  const today = gymToday();
  const yesterday = addDaysToDate(today, -1);

  beforeEach(async () => {
    resetDemoDb();
    await signIn(...MEMBER);
  });

  it('starts empty with default goals', async () => {
    const range = await demoApi.activity.range();
    expect(range).toMatchObject({ from: addDaysToDate(today, -6), to: today, today, days: [], goals: { step_goal: 8000, water_goal_ml: 2500 } });
  });

  it('logs finished days once, lets a manual entry correct them and never stores today', async () => {
    await expect(demoApi.activity.logSteps([{ day: today, steps: 10, source: 'health_connect' }])).rejects.toMatchObject({ code: 'VALIDATION' });
    await expect(demoApi.activity.logSteps([{ day: addDaysToDate(today, -32), steps: 10, source: 'manual' }])).rejects.toMatchObject({ code: 'VALIDATION' });
    await expect(demoApi.activity.logSteps([{ day: yesterday, steps: 100001, source: 'manual' }])).rejects.toMatchObject({ code: 'VALIDATION' });
    await expect(demoApi.activity.logSteps([{ day: yesterday, steps: 1.5, source: 'manual' }])).rejects.toMatchObject({ code: 'VALIDATION' });
    await expect(demoApi.activity.logSteps([
      { day: yesterday, steps: 1, source: 'manual' }, { day: yesterday, steps: 2, source: 'manual' },
    ])).rejects.toMatchObject({ code: 'VALIDATION' });

    expect(await demoApi.activity.logSteps([{ day: yesterday, steps: 9000, source: 'health_connect' }])).toEqual({ logged: 1, ignored: 0 });
    expect(await demoApi.activity.logSteps([{ day: yesterday, steps: 4000, source: 'health_connect' }])).toEqual({ logged: 0, ignored: 1 });
    expect((await demoApi.activity.range()).days[0]).toMatchObject({ day: yesterday, steps: 9000, steps_source: 'health_connect' });
    expect(await demoApi.activity.logSteps([{ day: yesterday, steps: 7000, source: 'manual' }])).toEqual({ logged: 1, ignored: 0 });
    expect((await demoApi.activity.range()).days[0]).toMatchObject({ steps: 7000, steps_source: 'manual' });
  });

  it('adds and removes water within the daily limits', async () => {
    expect((await demoApi.activity.addWater(250)).water_ml).toBe(250);
    expect((await demoApi.activity.addWater(500, today)).water_ml).toBe(750);
    expect((await demoApi.activity.addWater(-500)).water_ml).toBe(250);
    expect((await demoApi.activity.addWater(-1000)).water_ml).toBe(0);
    await expect(demoApi.activity.addWater(0)).rejects.toMatchObject({ code: 'VALIDATION' });
    await expect(demoApi.activity.addWater(5001)).rejects.toMatchObject({ code: 'VALIDATION' });
    await expect(demoApi.activity.addWater(250, addDaysToDate(today, 1))).rejects.toMatchObject({ code: 'VALIDATION' });
    await demoApi.activity.addWater(5000);
    await demoApi.activity.addWater(5000);
    await expect(demoApi.activity.addWater(1)).rejects.toMatchObject({ code: 'VALIDATION' });
    const todayRow = (await demoApi.activity.range()).days.find((d) => d.day === today);
    expect(todayRow).toMatchObject({ water_ml: 10000, steps: 0, steps_source: null });
  });

  it('validates and keeps goals', async () => {
    await expect(demoApi.activity.setGoals({ step_goal: 999 })).rejects.toMatchObject({ code: 'VALIDATION' });
    await expect(demoApi.activity.setGoals({ water_goal_ml: 7000 })).rejects.toMatchObject({ code: 'VALIDATION' });
    expect(await demoApi.activity.setGoals({ step_goal: 10000 })).toEqual({ step_goal: 10000, water_goal_ml: 2500 });
    expect(await demoApi.activity.setGoals({ water_goal_ml: 3000 })).toEqual({ step_goal: 10000, water_goal_ml: 3000 });
    expect((await demoApi.activity.range()).goals).toEqual({ step_goal: 10000, water_goal_ml: 3000 });
  });

  it('is for members only', async () => {
    await demoApi.activity.addWater(250);
    for (const who of [STAFF, ADMIN]) {
      await signIn(who[0], who[1]);
      await expect(demoApi.activity.range()).rejects.toMatchObject({ code: 'FORBIDDEN' });
      await expect(demoApi.activity.addWater(250)).rejects.toMatchObject({ code: 'FORBIDDEN' });
    }
  });
});
