import { useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api/client';
import { formatTime } from '@/lib/dates';
import { PageTitle, Card, Empty } from '@/components/ui';

export default function AdminAttendance() {
  const qc = useQueryClient();
  const [date, setDate] = useState(new Date().toISOString().slice(0, 10));
  const [month, setMonth] = useState(new Date().toISOString().slice(0, 7));
  const { data: daily } = useQuery({ queryKey: ['attendance-daily', date], queryFn: () => api.attendance.daily(date) });
  const { data: summary } = useQuery({ queryKey: ['attendance-monthly', month], queryFn: () => api.attendance.monthly(month) });

  const correct = useMutation({
    mutationFn: (input: { attendance_id: string; check_in_at?: string; check_out_at?: string; status: 'present' | 'late' | 'half_day' | 'absent' | 'leave' | 'weekly_off'; reason: string }) =>
      api.attendance.correct(input),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['attendance-daily'] }); qc.invalidateQueries({ queryKey: ['attendance-monthly'] }); },
  });

  return (
    <div>
      <PageTitle title="Attendance" subtitle="Daily punches and monthly summary" />
      <div className="mb-4 flex gap-3">
        <input type="date" value={date} onChange={(e) => setDate(e.target.value)} className="rounded-xl border border-adminline bg-white px-3 py-2 text-sm" />
        <input type="month" value={month} onChange={(e) => setMonth(e.target.value)} className="rounded-xl border border-adminline bg-white px-3 py-2 text-sm" />
      </div>
      <Card className="mb-4">
        <h2 className="mb-2 font-display text-lg font-bold">Daily ({date})</h2>
        {!daily?.length ? <Empty message="No attendance records." /> : (
          <table className="w-full text-sm">
            <thead><tr className="border-b border-adminline text-left text-xs text-adminmuted">
              <th className="py-2">Staff</th><th className="py-2">Check-in</th><th className="py-2">Check-out</th><th className="py-2">Status</th><th className="py-2">Hours</th>
            </tr></thead>
            <tbody>
              {daily.map((r) => (
                <tr key={r.id} className="border-b border-adminline/60">
                  <td className="py-2">{r.staff_name}</td>
                  <td className="py-2">{formatTime(r.check_in_at)}</td>
                  <td className="py-2">{formatTime(r.check_out_at)}</td>
                  <td className="py-2">{r.status}</td>
                  <td className="py-2">{r.worked_minutes ? (r.worked_minutes / 60).toFixed(1) : '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>
      <Card>
        <h2 className="mb-2 font-display text-lg font-bold">Monthly summary ({month})</h2>
        {!summary?.length ? <Empty message="No summary." /> : (
          <table className="w-full text-sm">
            <thead><tr className="border-b border-adminline text-left text-xs text-adminmuted">
              <th className="py-2">Staff</th><th className="py-2">Working</th><th className="py-2">Present</th><th className="py-2">Late</th><th className="py-2">Half</th><th className="py-2">Absent</th><th className="py-2">Leave</th><th className="py-2">Hours</th>
            </tr></thead>
            <tbody>
              {summary.map((s) => (
                <tr key={s.staff_id} className="border-b border-adminline/60">
                  <td className="py-2">{s.staff_name}</td>
                  <td className="py-2">{s.working_days}</td>
                  <td className="py-2">{s.present_days}</td>
                  <td className="py-2">{s.late_marks}</td>
                  <td className="py-2">{s.half_days}</td>
                  <td className="py-2">{s.absent_days}</td>
                  <td className="py-2">{s.leave_days}</td>
                  <td className="py-2">{s.recorded_hours.toFixed(1)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>
      <div className="hidden">{String(correct.isPending)}</div>
    </div>
  );
}
