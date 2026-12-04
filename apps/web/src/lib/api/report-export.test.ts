import { beforeEach, describe, expect, it, vi } from 'vitest';

const rpc = vi.fn();
vi.mock('@supabase/supabase-js', () => ({ createClient: () => ({ rpc, auth: {}, functions: {} }) }));

/** 5,000 fake rows served by a paging report_run (master 11.3.4). */
const ALL = Array.from({ length: 5000 }, (_, i) => ({ receipt_no: `R${i}`, amount_minor: 100 }));
function reportRun(_name: string, args: { p_type: string; p_filters: { limit?: number; offset?: number } }) {
  const { limit, offset = 0 } = args.p_filters;
  const rows = limit === undefined ? ALL.slice(offset) : ALL.slice(offset, offset + limit);
  return {
    data: {
      title: 'Payment history',
      columns: [{ key: 'receipt_no', label: 'Receipt', format: 'text' }, { key: 'amount_minor', label: 'Amount', format: 'money' }],
      rows, totals: [{ label: 'Payments', value: '5000' }], generated_at: '2026-12-04T00:00:00Z',
      total_rows: ALL.length, offset, limit: limit ?? null,
    },
    error: null,
  };
}

describe('report exports (supabase adapter)', () => {
  beforeEach(() => {
    vi.stubEnv('VITE_SUPABASE_URL', 'https://example.supabase.co');
    vi.stubEnv('VITE_SUPABASE_PUBLISHABLE_KEY', 'sb_publishable_test');
    rpc.mockReset();
    rpc.mockImplementation((name: string, args: never) => (name === 'report_run' ? reportRun(name, args) : { data: null, error: null }));
  });

  it('CSV export fetches every row in database-paged chunks and logs the real row count', async () => {
    const { supabaseApi } = await import('@/lib/api/supabase');
    const csv = await supabaseApi.reports.exportCsv('payment_history', { from: '2026-01-01' });
    const runs = rpc.mock.calls.filter(([name]) => name === 'report_run');
    expect(runs.length).toBe(3);
    expect(runs.map(([, a]) => (a as { p_filters: { offset: number } }).p_filters.offset)).toEqual([0, 2000, 4000]);
    expect(runs.every(([, a]) => (a as { p_filters: { limit: number; from: string } }).p_filters.limit === 2000
      && (a as { p_filters: { from: string } }).p_filters.from === '2026-01-01')).toBe(true);
    expect(csv.content.split('\r\n')).toHaveLength(5001);
    const log = rpc.mock.calls.find(([name]) => name === 'report_export_log')!;
    expect(log[1]).toMatchObject({ p_rows: 5000, p_filters: { from: '2026-01-01' } });
  });
});
