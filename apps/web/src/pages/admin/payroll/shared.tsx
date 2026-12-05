import type { QueryClient } from '@tanstack/react-query';
import { Trash2 } from 'lucide-react';
import { Button, StatusChip, cn } from '@/components/ui';
import { formatINR } from '@/lib/money';
import { DAY_STATUS_LABEL, ITEM_KIND_LABEL, PAYSLIP_STATUS_LABEL, PAY_TYPE_LABEL, formatDays, isAddition, weekdayOf } from '@/lib/payroll';
import type { PayrollDay, PayrollDayStatus, Payslip, PayslipItem, PayslipStatus } from '@/types/payroll';

export function invalidatePayroll(qc: QueryClient) {
  void qc.invalidateQueries({ queryKey: ['payroll'] });
}

const STATUS_TONE: Record<PayslipStatus, 'neutral' | 'info' | 'positive'> = { draft: 'neutral', finalised: 'info', paid: 'positive' };

export function PayslipStatusChip({ status }: { status: PayslipStatus }) {
  return <StatusChip status={status} label={PAYSLIP_STATUS_LABEL[status]} tone={STATUS_TONE[status]} />;
}

const DAY_STYLE: Record<PayrollDayStatus, string> = {
  present: 'bg-positive/15 text-positive-fg border-positive/30',
  late: 'bg-warn/15 text-warn-fg border-warn/30',
  half_day: 'bg-info/15 text-info-fg border-info/30',
  leave: 'bg-brand/15 text-fg border-brand/40',
  absent: 'bg-danger/15 text-danger-fg border-danger/30',
  weekly_off: 'bg-surface-2 text-muted border-line',
  pending: 'bg-transparent text-muted border-dashed border-line',
  not_joined: 'bg-transparent text-muted/60 border-transparent',
};
const DAY_SHORT: Record<PayrollDayStatus, string> = {
  present: 'P', late: 'L', half_day: '½', leave: 'Lv', absent: 'A', weekly_off: 'Off', pending: '·', not_joined: '–',
};
const WEEK = ['S', 'M', 'T', 'W', 'T', 'F', 'S'];

/** Month grid of payroll day statuses (used in the admin payslip and the staff payslip view). */
export function AttendanceCalendar({ days, className }: { days: PayrollDay[]; className?: string }) {
  if (!days.length) return <p className="text-sm text-muted">No attendance calculated yet.</p>;
  const lead = weekdayOf(days[0]!.date);
  const legend = (['present', 'late', 'half_day', 'leave', 'absent', 'weekly_off'] as PayrollDayStatus[]);
  return (
    <div className={className}>
      <div role="grid" aria-label="Attendance for the month" className="grid grid-cols-7 gap-1 text-center">
        {WEEK.map((d, i) => <div key={i} role="columnheader" className="text-[11px] font-semibold uppercase text-muted">{d}</div>)}
        {Array.from({ length: lead }, (_, i) => <div key={`lead-${i}`} aria-hidden />)}
        {days.map((day) => (
          <div
            key={day.date}
            role="gridcell"
            aria-label={`${day.date}: ${DAY_STATUS_LABEL[day.status]}${day.corrected ? ' (corrected)' : ''}`}
            title={`${DAY_STATUS_LABEL[day.status]}${day.minutes ? ` · ${Math.floor(day.minutes / 60)}h ${day.minutes % 60}m` : ''}${day.late_minutes ? ` · ${day.late_minutes} min late` : ''}`}
            className={cn('flex min-h-11 flex-col items-center justify-center rounded-lg border text-xs tabular', DAY_STYLE[day.status])}
          >
            <span className="font-semibold">{Number(day.date.slice(8))}</span>
            <span className="text-[10px] leading-none">{DAY_SHORT[day.status]}{day.corrected ? '*' : ''}</span>
          </div>
        ))}
      </div>
      <p className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-[11px] text-muted">
        {legend.map((s) => <span key={s}><span className="font-semibold">{DAY_SHORT[s]}</span> {DAY_STATUS_LABEL[s]}</span>)}
        <span><span className="font-semibold">*</span> corrected</span>
      </p>
    </div>
  );
}

export function PayslipFigures({ payslip }: { payslip: Payslip }) {
  const p = payslip;
  const stats: Array<[string, string]> = [
    ['Working days', String(p.working_days)],
    ['Present', formatDays(p.present_days)],
    ['Half days', String(p.half_days)],
    ['Leave', String(p.leave_days)],
    ['Absent', String(p.absent_days)],
    ['Late marks', String(p.late_count)],
    ['Paid leave used', `${formatDays(p.paid_leave_applied)} of ${p.paid_leave_allowance}`],
    ['Payable days', formatDays(p.payable_days)],
  ];
  if (p.comp_off_days > 0) stats.splice(6, 0, ['Paid days off', String(p.comp_off_days)]);
  if (p.not_joined_days > 0) stats.push(['Before joining', String(p.not_joined_days)]);
  return (
    <dl className="grid grid-cols-2 gap-2 sm:grid-cols-4">
      {stats.map(([label, value]) => (
        <div key={label} className="rounded-xl border border-line bg-surface px-3 py-2">
          <dt className="text-[11px] font-medium uppercase tracking-wide text-muted">{label}</dt>
          <dd className="font-display text-lg font-bold tabular">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

/** Gross line, additions, deductions and net. `onRemove` shows a remove button per line (drafts). */
export function PayslipLines({ payslip, items, onRemove, removingId }: {
  payslip: Payslip;
  items: PayslipItem[];
  onRemove?: (item: PayslipItem) => void;
  removingId?: string | null;
}) {
  const p = payslip;
  const basis = p.pay_type === 'monthly'
    ? `${PAY_TYPE_LABEL.monthly} ${formatINR(p.salary_amount_minor)} × ${formatDays(p.payable_days)} / ${p.working_days} days`
    : `${formatDays(p.payable_days)} days × ${formatINR(p.salary_amount_minor)}`;
  const line = (item: PayslipItem) => (
    <li key={item.id} className="flex items-center justify-between gap-3 py-2">
      <div className="min-w-0">
        <div className="truncate text-sm font-medium">{item.label}</div>
        <div className="text-xs text-muted">
          {ITEM_KIND_LABEL[item.kind]}{item.is_suggested ? ' · suggested' : ''}{item.note ? ` · ${item.note}` : ''}
        </div>
      </div>
      <div className="flex items-center gap-1">
        <span className={cn('tabular text-sm font-semibold', isAddition(item.kind) ? 'text-positive-fg' : 'text-danger-fg')}>
          {isAddition(item.kind) ? '+' : '−'}{formatINR(item.amount_minor)}
        </span>
        {onRemove && (
          <Button size="sm" variant="ghost" aria-label={`Remove ${item.label}`} loading={removingId === item.id} onClick={() => onRemove(item)}>
            <Trash2 aria-hidden className="size-4" />
          </Button>
        )}
      </div>
    </li>
  );
  return (
    <div>
      <ul className="divide-y divide-line">
        <li className="flex items-center justify-between gap-3 py-2">
          <div className="min-w-0">
            <div className="text-sm font-medium">Gross pay</div>
            <div className="text-xs text-muted">{basis}{p.payable_days_override !== null ? ' · days adjusted' : ''}</div>
          </div>
          <span className="tabular text-sm font-semibold">{formatINR(p.gross_minor)}</span>
        </li>
        {items.filter((i) => isAddition(i.kind)).map(line)}
        {items.filter((i) => !isAddition(i.kind)).map(line)}
      </ul>
      <div className="mt-2 flex items-center justify-between rounded-xl bg-surface-2 px-3 py-3">
        <span className="font-semibold">Net pay</span>
        <span className={cn('font-display text-xl font-bold tabular', p.net_minor < 0 && 'text-danger-fg')}>{formatINR(p.net_minor)}</span>
      </div>
    </div>
  );
}
