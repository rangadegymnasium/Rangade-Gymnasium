import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api } from '@/lib/api/client';
import { PageTitle, Card, Button, Select, Empty } from '@/components/ui';
import type { ReportType } from '@/types/domain';

const reportTypes: ReportType[] = [
  'member_register', 'active_members', 'expiring_members', 'expired_members', 'plans',
  'fee_collection', 'outstanding_fees', 'payment_history', 'invoice_register',
  'refunds_adjustments', 'staff_attendance', 'notification_history', 'audit_logs',
];

export default function AdminReports() {
  const [type, setType] = useState<ReportType>('member_register');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const { data, refetch, isFetching } = useQuery({
    queryKey: ['report', type, from, to],
    queryFn: () => api.reports.run(type, { from: from || undefined, to: to || undefined }),
    enabled: false,
  });

  async function exportCsv() {
    const res = await api.reports.exportCsv(type, { from: from || undefined, to: to || undefined });
    const blob = new Blob([res.content], { type: 'text/csv' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = res.filename;
    a.click();
    URL.revokeObjectURL(url);
  }

  async function exportPdf() {
    const res = await api.reports.exportPdf(type, { from: from || undefined, to: to || undefined });
    const url = URL.createObjectURL(res.blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = res.filename;
    a.click();
    URL.revokeObjectURL(url);
  }

  return (
    <div>
      <PageTitle title="Reports" subtitle="Operational reports and exports" />
      <Card className="mb-4">
        <div className="flex flex-wrap items-end gap-3">
          <div>
            <label className="mb-1 block text-xs text-adminmuted">Report</label>
            <Select value={type} onChange={(e) => setType(e.target.value as ReportType)}>
              {reportTypes.map((r) => <option key={r} value={r}>{r}</option>)}
            </Select>
          </div>
          <div>
            <label className="mb-1 block text-xs text-adminmuted">From</label>
            <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} className="rounded-xl border border-adminline bg-white px-3 py-2 text-sm" />
          </div>
          <div>
            <label className="mb-1 block text-xs text-adminmuted">To</label>
            <input type="date" value={to} onChange={(e) => setTo(e.target.value)} className="rounded-xl border border-adminline bg-white px-3 py-2 text-sm" />
          </div>
          <Button onClick={() => refetch()} disabled={isFetching}>Run</Button>
          <Button variant="secondary" onClick={exportCsv}>Export CSV</Button>
          <Button variant="secondary" onClick={exportPdf}>Export PDF</Button>
        </div>
      </Card>
      <Card>
        {!data ? <Empty message="Run a report to see results." /> : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead><tr className="border-b border-adminline text-left text-xs text-adminmuted">
                {data.columns.map((c) => <th key={c.key} className="py-2">{c.label}</th>)}
              </tr></thead>
              <tbody>
                {data.rows.map((row, i) => (
                  <tr key={i} className="border-b border-adminline/60">
                    {data.columns.map((c) => <td key={c.key} className="py-2">{String(row[c.key] ?? '—')}</td>)}
                  </tr>
                ))}
              </tbody>
            </table>
            {data.totals && (
              <div className="mt-3 space-y-1 text-sm font-semibold">
                {data.totals.map((t) => <div key={t.label}>{t.label}: {t.value}</div>)}
              </div>
            )}
          </div>
        )}
      </Card>
    </div>
  );
}
