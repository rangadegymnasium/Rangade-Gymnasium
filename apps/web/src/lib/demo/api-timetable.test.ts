import { beforeEach, describe, expect, it } from 'vitest';
import { demoApi, resetDemoDb } from '@/lib/demo';
import { loadDemoDb } from './store';

async function signIn(email: string, password: string) {
  await demoApi.auth.signOut().catch(() => undefined);
  await demoApi.auth.signIn(email, password);
}

const session = { day_of_week: 1, start_time: '07:00', end_time: '08:00', title: 'Chest & triceps' };

describe('demo exercise timetable', () => {
  beforeEach(async () => {
    resetDemoDb();
    await signIn('admin@rangadegym.in', 'Admin@123');
  });

  it('starts empty and lets the admin add, duplicate and delete gym-wide entries with reference links', async () => {
    expect(await demoApi.timetable.list()).toEqual({ entries: [], can_manage: true });
    const saved = await demoApi.timetable.save({
      ...session, reference_url: ' https://youtu.be/abc ',
      exercises: [{ name: 'Bench press', sets: 4, reps: '10', notes: null, url: 'https://www.youtube.com/watch?v=x' }, { name: ' ', sets: null, reps: null, notes: null, url: null }],
    });
    expect(saved).toMatchObject({ reference_url: 'https://youtu.be/abc', exercises: [{ name: 'Bench press', url: 'https://www.youtube.com/watch?v=x' }] });
    await expect(demoApi.timetable.save({ ...session, reference_url: 'javascript:alert(1)' })).rejects.toMatchObject({ code: 'VALIDATION' });
    const copy = await demoApi.timetable.duplicate(saved.id, 3);
    expect(copy.day_of_week).toBe(3);
    await demoApi.timetable.remove(copy.id);
    expect((await demoApi.timetable.list()).entries.map((e) => e.id)).toEqual([saved.id]);
  });

  it('members read the same timetable (active entries only) and cannot change it', async () => {
    await demoApi.timetable.save(session);
    await demoApi.timetable.save({ ...session, title: 'Hidden class', is_active: false });
    await signIn('member@rangadegym.in', 'Member@123');
    const list = await demoApi.timetable.list({ include_inactive: true });
    expect(list.can_manage).toBe(false);
    expect(list.entries.map((e) => e.title)).toEqual(['Chest & triceps']);
    await expect(demoApi.timetable.save(session)).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });

  it('staff manage only as trainers or with manage_timetable', async () => {
    // staff@ is the Gym Manager: view only by default
    await signIn('staff@rangadegym.in', 'Staff@123');
    expect((await demoApi.timetable.list()).can_manage).toBe(false);
    await expect(demoApi.timetable.save(session)).rejects.toMatchObject({ code: 'FORBIDDEN' });
    // a trainer designation is enough
    const database = loadDemoDb();
    const profile = database.profiles.find((p) => p.email === 'staff@rangadegym.in')!;
    database.staff.find((s) => s.id === profile.staff_id)!.designation = 'Head Trainer';
    expect((await demoApi.timetable.list()).can_manage).toBe(true);
    // ...unless the owner switched it off
    profile.permissions = { ...(profile.permissions ?? {}), manage_timetable: false };
    expect((await demoApi.timetable.list()).can_manage).toBe(false);
  });
});
