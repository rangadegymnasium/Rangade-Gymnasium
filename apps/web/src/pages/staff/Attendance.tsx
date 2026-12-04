import { useMemo } from 'react';
import { CalendarCheck2, Clock, History, PencilLine, Timer } from 'lucide-react';
import { formatDate, formatTime, gymToday, monthKey } from '@/lib/dates';
import { Card, EmptyState, ErrorState, LoadingState, MetricCard, Notice, PageHeader, SectionHeader, StatusChip } from '@/components/ui';
import type { AttendanceRecord } from '@/types/domain';
import { AttendanceHeroCard, formatMinutes, useAttendanceHistory } from './shared';

interface DayRow {
  date: string;
  records: AttendanceRecord[];
  minutes: number;
  status: AttendanceRecord['status'];
  openShift: boolean;
  corrected: boolean;
}

const STATUS_PRIORITY: AttendanceRecord['status'][] = ['leave', 'weekly_off', 'absent', 'half_day', 'late', 'present'];

function groupByDay(records: AttendanceRecord[]): DayRow[] {
  const map = new Map<string, AttendanceRecord[]>();
  for (const r of records) map.set(r.attendance_date, [...(map.get(r.attendance_date) ?? []), r]);
  return [...map.entries()]
    .sort(([a], [b]) => b.localeCompare(a))
    .map(([date, rs]) => {
      const sorted = [...rs].sort((a, b) => (a.check_in_at ?? '').localeCompare(b.check_in_at ?? ''));
      const status = STATUS_PRIORITY.find((s) => sorted.some((r) => r.status === s)) ?? sorted[0]!.status;
      return {
        date,
        records: sorted,
        minutes: sorted.reduce((t, r) => t + (r.worked_minutes ?? 0), 0),
        status,
        openShift: sorted.some((r) => r.check_in_at && !r.check_out_at),
        corrected: sorted.some((r) => r.is_corrected),
      };
    });
}

export default function StaffAttendance() {
  const history = useAttendanceHistory();
  const today = gymToday();
  const month = monthKey(today);

  const days = useMemo(() => groupByDay(history.data ?? []), [history.data]);
  const summary = useMemo(() => {
    const thisMonth = days.filter((d) => d.date.startsWith(month));
    return {
      present: thisMonth.filter((d) => ['present', 'late', 'half_day'].includes(d.status)).length,
      late: thisMonth.filter((d) => d.status === 'late').length,
      minutes: thisMonth.reduce((t, d) => t + d.minutes, 0),
    };
  }, [days, month]);
  const monthName = new Intl.DateTimeFormat('en-IN', { month: 'long', timeZone: 'Asia/Kolkata' }).format(new Date());

  return (
    <div className="space-y-6">
      <PageHeader title="Attendance" description="Check in at the start of your shift and check out when you leave." />

      {/* lg+: today and this month on the left, history on the right. */}
      <div className="space-y-6 lg:grid lg:grid-cols-2 lg:items-start lg:gap-6 lg:space-y-0">
      <div className="min-w-0 space-y-6">
      <AttendanceHeroCard />

      <section aria-labelledby="month-title">
        <SectionHeader title={<span id="month-title">This month</span>} description={monthName} />
        <div className="grid grid-cols-[repeat(auto-fit,minmax(6.5rem,1fr))] gap-3">
          <MetricCard label="Present" value={summary.present} unit="days" loading={history.isPending} tone="positive" icon={<CalendarCheck2 />} />
          <MetricCard label="Late" value={summary.late} unit="days" loading={history.isPending} tone="warn" icon={<Clock />} />
          <MetricCard label="Hours" value={(summary.minutes / 60).toFixed(1)} loading={history.isPending} tone="info" icon={<Timer />} />
        </div>
        <p className="mt-2 text-xs text-muted">Totals include only completed shifts. The admin’s monthly report is the official record.</p>
      </section>
      </div>

      <section aria-labelledby="history-title" className="min-w-0">
        <SectionHeader title={<span id="history-title">Recent history</span>} description="Last 30 days" />
        {history.isPending ? (
          <LoadingState label="Loading attendance history" />
        ) : history.isError ? (
          <ErrorState error={history.error} onRetry={() => void history.refetch()} retrying={history.isRefetching} />
        ) : days.length === 0 ? (
          <EmptyState title="No attendance yet" description="Your check-ins will appear here." icon={<History />} />
        ) : (
          <Card padding="none" className="overflow-hidden rounded-3xl">
            <ul className="divide-y divide-line">
              {days.map((d) => (
                <li key={d.date} className="px-4 py-3">
                  <div className="flex items-center justify-between gap-3">
                    <div className="min-w-0">
                      <p className="font-semibold tabular">
                        {formatDate(d.date, 'EEE, dd MMM')}
                        {d.date === today && <span className="ml-2 text-xs font-medium text-muted">Today</span>}
                      </p>
                      <p className="mt-0.5 text-xs text-muted tabular">
                        {d.records
                          .filter((r) => r.check_in_at)
                          .map((r) => `${formatTime(r.check_in_at)} – ${r.check_out_at ? formatTime(r.check_out_at) : '…'}`)
                          .join('  ·  ') || 'No punches'}
                      </p>
                    </div>
                    <div className="flex shrink-0 flex-col items-end gap-1">
                      <StatusChip status={d.status} kind="attendance" />
                      <span className="text-xs font-semibold tabular text-muted">{d.minutes > 0 ? formatMinutes(d.minutes) : '—'}</span>
                    </div>
                  </div>
                  {(d.corrected || (d.openShift && d.date < today)) && (
                    <div className="mt-2 flex flex-wrap gap-2">
                      {d.corrected && (
                        <span className="inline-flex items-center gap-1 text-xs text-info-fg">
                          <PencilLine aria-hidden className="size-3.5" /> Corrected by admin
                        </span>
                      )}
                      {d.openShift && d.date < today && <StatusChip status="missed_checkout" label="Missed check-out" tone="warn" />}
                    </div>
                  )}
                </li>
              ))}
            </ul>
          </Card>
        )}
      </section>

      </div>

      <Notice tone="info" title="Something wrong?">
        You can’t edit attendance yourself. Ask the gym owner to correct it — they record a reason and the original entry stays in the history.
      </Notice>
    </div>
  );
}
