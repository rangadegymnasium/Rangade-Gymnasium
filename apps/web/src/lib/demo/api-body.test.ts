import { beforeEach, describe, expect, it } from 'vitest';
import { demoApi, resetDemoDb } from '@/lib/demo';
import { gymToday } from '@/lib/dates';
import { loadDemoDb } from './store';

async function signIn(email: string, password: string) {
  await demoApi.auth.signOut().catch(() => undefined);
  await demoApi.auth.signIn(email, password);
}

const MEMBER = ['member@rangadegym.in', 'Member@123'] as const;
const ADMIN = ['admin@rangadegym.in', 'Admin@123'] as const;
const RESTRICTED_ADMIN = ['admin2@rangadegym.in', 'Admin@123'] as const;
const STAFF = ['staff@rangadegym.in', 'Staff@123'] as const;

describe('demo body measurements (mirrors SQL 11.10)', () => {
  beforeEach(async () => {
    resetDemoDb();
    await signIn(...MEMBER);
  });

  it('records, remembers height, replaces the same day and computes BMI', async () => {
    expect(await demoApi.body.latest()).toBeNull();
    await expect(demoApi.body.save(undefined, { weight_kg: 70 })).rejects.toMatchObject({ code: 'VALIDATION' });
    const first = await demoApi.body.save(undefined, { height_cm: 170, weight_kg: 70, measured_on: '2026-01-10' });
    expect(first.bmi).toBe(24.2);
    const second = await demoApi.body.save(undefined, { weight_kg: 68.44 });
    expect(second).toMatchObject({ height_cm: 170, weight_kg: 68.4, bmi: 23.7, measured_on: gymToday() });
    await demoApi.body.save(undefined, { weight_kg: 68 });
    const list = await demoApi.body.list();
    expect(list.entries).toHaveLength(2);
    expect(list.last_height_cm).toBe(170);
    expect((await demoApi.body.latest())?.bmi).toBe(23.5);
    await expect(demoApi.body.save(undefined, { id: first.id, weight_kg: 70, measured_on: gymToday() })).rejects.toMatchObject({ code: 'CONFLICT' });
    await expect(demoApi.body.save(undefined, { height_cm: 100, weight_kg: 290 })).rejects.toMatchObject({ code: 'VALIDATION' });
    // own access is never logged
    expect(loadDemoDb().health_access_log.some((e) => e.access_kind.startsWith('body_'))).toBe(false);
  });

  it('keeps members to their own record and gates staff/admin on health access (logged)', async () => {
    const own = await demoApi.body.save(undefined, { height_cm: 165, weight_kg: 60 });
    const other = loadDemoDb().members.find((m) => m.id !== own.member_id)!;
    await expect(demoApi.body.list(other.id)).rejects.toMatchObject({ code: 'FORBIDDEN' });

    await signIn(...STAFF);
    await expect(demoApi.body.list(own.member_id)).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(demoApi.body.remove(own.id)).rejects.toMatchObject({ code: 'FORBIDDEN' });

    await signIn(...RESTRICTED_ADMIN);
    await expect(demoApi.body.list(own.member_id)).rejects.toMatchObject({ code: 'FORBIDDEN' });

    await signIn(...ADMIN);
    const list = await demoApi.body.list(own.member_id);
    expect(list.entries.map((e) => e.id)).toEqual([own.id]);
    const recorded = await demoApi.body.save(own.member_id, { weight_kg: 61, measured_on: '2026-01-01' });
    expect(recorded.recorded_role).toBe('admin');
    const kinds = loadDemoDb().health_access_log.filter((e) => e.member_id === own.member_id).map((e) => e.access_kind);
    expect(kinds).toEqual(expect.arrayContaining(['body_view', 'body_record']));
    await demoApi.body.remove(recorded.id);
    expect((await demoApi.body.list(own.member_id)).entries).toHaveLength(1);
  });
});
