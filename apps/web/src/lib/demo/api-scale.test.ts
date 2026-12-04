import { beforeEach, describe, expect, it } from 'vitest';
import { demoApi, resetDemoDb } from '@/lib/demo';
import { commit, db } from '@/lib/demo/helpers';
import type { Task } from '@/types/domain';

/** Demo adapter mirrors the bounded task_list / paged report_run contracts (master 11.3.3 / 11.3.4). */
describe('demo adapter bounds (11.3)', () => {
  beforeEach(async () => {
    resetDemoDb();
    await demoApi.auth.signIn('admin@rangadegym.in', 'Admin@123');
  });

  it('task list leaves out long-closed tasks, caps rows and supports the active group', async () => {
    const database = db();
    const template = database.tasks[0]!;
    const old = new Date(Date.now() - 400 * 86_400_000).toISOString();
    for (let i = 0; i < 600; i += 1) {
      database.tasks.push({ ...template, id: `old-${i}`, status: 'completed', created_at: old, completed_at: old } as Task);
    }
    commit(database);
    const all = await demoApi.tasks.list({ status: 'all' });
    expect(all.some((t) => t.id.startsWith('old-'))).toBe(false);
    const history = await demoApi.tasks.list({ status: 'all', closed_days: 3650 });
    expect(history).toHaveLength(500);
    const active = await demoApi.tasks.list({ status: 'active' });
    expect(active.every((t) => ['open', 'in_progress', 'escalated'].includes(t.status))).toBe(true);
    const page2 = await demoApi.tasks.list({ status: 'completed', limit: 5, offset: 5 });
    const page1 = await demoApi.tasks.list({ status: 'completed', limit: 5 });
    expect(page2).toHaveLength(5);
    expect(page2[0]!.id).not.toBe(page1[0]!.id);
  });

  it('report run pages rows but keeps totals and total_rows for every row', async () => {
    const full = await demoApi.reports.run('member_register', {});
    expect(full.total_rows).toBe(full.rows.length);
    const page = await demoApi.reports.run('member_register', { limit: 2, offset: 1 });
    expect(page.rows).toEqual(full.rows.slice(1, 3));
    expect(page.total_rows).toBe(full.rows.length);
    expect(page.totals).toEqual(full.totals);
  });
});
