import type { QueryClient } from '@tanstack/react-query';
import { Trash2 } from 'lucide-react';
import { Button, StatusChip, cn } from '@/components/ui';
import { formatINR } from '@/lib/money';
import { formatDays, isAddition, weekdayOf } from '@/lib/payroll';
import { intlLocale, translate, useT } from '@/lib/i18n';
import type { PayType, PayrollDay, PayrollDayStatus, Payslip, PayslipItem, PayslipItemKind, PayslipStatus, SalaryPaymentMode } from '@/types/payroll';

/** Payroll labels in the current language (same English text as the tables in lib/payroll). */
export const payTypeLabel = (v: PayType) => translate(`adminFinance.payroll.payType.${v}`);
export const salaryModeLabel = (v: SalaryPaymentMode) => translate(`adminFinance.payroll.salaryMode.${v}`);
export const itemKindLabel = (v: PayslipItemKind) => translate(`adminFinance.payroll.itemKind.${v}`);
export const dayStatusLabel = (v: PayrollDayStatus) => translate(`adminFinance.payroll.dayStatus.${v}`);

/** '2026-11' -> 'November 2026' (month name in the current language). */
export function monthLabel(month: string): string {
  const [year, monthNumber] = month.split('-').map(Number);
  if (!year || !monthNumber) return month;
  return new Intl.DateTimeFormat(intlLocale(), { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(Date.UTC(year, monthNumber - 1, 1)));
}

export function invalidatePayroll(qc: QueryClient) {
  void qc.invalidateQueries({ queryKey: ['payroll'] });
}

const STATUS_TONE: Record<PayslipStatus, 'neutral' | 'info' | 'positive'> = { draft: 'neutral', finalised: 'info', paid: 'positive' };

export function PayslipStatusChip({ status }: { status: PayslipStatus }) {
  const t = useT();
  return <StatusChip status={status} label={t(`adminFinance.payroll.payslipStatus.${status}`)} tone={STATUS_TONE[status]} />;
}

const DAY_STYLE: Record<PayrollDayStatus, string> = {
  present: 'bg-mint/15 text-positive-fg border-mint/30',
  late: 'bg-warn/15 text-warn-fg border-warn/30',
  half_day: 'bg-teal/15 text-info-fg border-teal/30',
  leave: 'bg-brand/15 text-fg border-brand/40',
  absent: 'bg-danger/15 text-danger-fg border-danger/30',
  weekly_off: 'bg-surface-raised text-muted border-line',
  pending: 'bg-transparent text-muted border-dashed border-line',
  not_joined: 'bg-transparent text-muted border-transparent',
};
const WEEK = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'] as const;

/** Month grid of payroll day statuses (used in the admin payslip and the staff payslip view). */
export function AttendanceCalendar({ days, className }: { days: PayrollDay[]; className?: string }) {
  const t = useT();
  if (!days.length) return <p className="text-sm text-muted">{t('adminFinance.payroll.noAttendance')}</p>;
  const short = (s: PayrollDayStatus) => t(`adminFinance.payroll.dayShort.${s}`);
  const lead = weekdayOf(days[0]!.date);
  const legend = (['present', 'late', 'half_day', 'leave', 'absent', 'weekly_off'] as PayrollDayStatus[]);
  return (
    <div className={className}>
      <div role="grid" aria-label={t('adminFinance.payroll.gridLabel')} className="grid grid-cols-7 gap-1 text-center">
        {WEEK.map((d, i) => <div key={i} role="columnheader" className="text-[11px] font-semibold uppercase text-muted">{t(`adminFinance.payroll.weekShort.${d}`)}</div>)}
        {Array.from({ length: lead }, (_, i) => <div key={`lead-${i}`} aria-hidden />)}
        {days.map((day) => (
          <div
            key={day.date}
            role="gridcell"
            aria-label={t(day.corrected ? 'adminFinance.payroll.cellLabelCorrected' : 'adminFinance.payroll.cellLabel', { date: day.date, status: dayStatusLabel(day.status) })}
            title={`${dayStatusLabel(day.status)}${day.minutes ? ` · ${t('adminFinance.payroll.hoursMinutes', { hours: Math.floor(day.minutes / 60), minutes: day.minutes % 60 })}` : ''}${day.late_minutes ? ` · ${t('adminFinance.payroll.minutesLate', { count: day.late_minutes })}` : ''}`}
            className={cn('flex min-h-11 flex-col items-center justify-center rounded-lg border text-xs tabular', DAY_STYLE[day.status])}
          >
            <span className="font-semibold">{Number(day.date.slice(8))}</span>
            <span className="text-[10px] leading-none">{short(day.status)}{day.corrected ? '*' : ''}</span>
          </div>
        ))}
      </div>
      <p className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-[11px] text-muted">
        {legend.map((s) => <span key={s}><span className="font-semibold">{short(s)}</span> {dayStatusLabel(s)}</span>)}
        <span><span className="font-semibold">*</span> {t('adminFinance.payroll.corrected')}</span>
      </p>
    </div>
  );
}

export function PayslipFigures({ payslip }: { payslip: Payslip }) {
  const t = useT();
  const p = payslip;
  const stats: Array<[string, string]> = [
    [t('adminFinance.payroll.workingDays'), String(p.working_days)],
    [t('adminFinance.payroll.present'), formatDays(p.present_days)],
    [t('adminFinance.payroll.halfDays'), String(p.half_days)],
    [t('adminFinance.payroll.leave'), String(p.leave_days)],
    [t('adminFinance.payroll.absent'), String(p.absent_days)],
    [t('adminFinance.payroll.lateMarks'), String(p.late_count)],
    [t('adminFinance.payroll.paidLeaveUsed'), t('adminFinance.payroll.paidLeaveOf', { used: formatDays(p.paid_leave_applied), allowance: p.paid_leave_allowance })],
    [t('adminFinance.payroll.payableDays'), formatDays(p.payable_days)],
  ];
  if (p.comp_off_days > 0) stats.splice(6, 0, [t('adminFinance.payroll.paidDaysOff'), String(p.comp_off_days)]);
  if (p.not_joined_days > 0) stats.push([t('adminFinance.payroll.beforeJoining'), String(p.not_joined_days)]);
  return (
    <dl className="grid grid-cols-2 gap-2 sm:grid-cols-4">
      {stats.map(([label, value]) => (
        <div key={label} className="rounded-2xl border border-line bg-surface px-3 py-2">
          <dt className="text-[11px] font-medium uppercase tracking-wide text-muted">{label}</dt>
          <dd className="font-display text-lg font-semibold tabular">{value}</dd>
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
  const t = useT();
  const p = payslip;
  const basis = p.pay_type === 'monthly'
    ? t('adminFinance.payroll.basisMonthly', { amount: formatINR(p.salary_amount_minor), days: formatDays(p.payable_days), working: p.working_days })
    : t('adminFinance.payroll.basisDaily', { days: formatDays(p.payable_days), amount: formatINR(p.salary_amount_minor) });
  const line = (item: PayslipItem) => (
    <li key={item.id} className="flex items-center justify-between gap-3 py-2">
      <div className="min-w-0">
        <div className="truncate text-sm font-medium">{item.label}</div>
        <div className="text-xs text-muted">
          {itemKindLabel(item.kind)}{item.is_suggested ? ` · ${t('adminFinance.payroll.suggested')}` : ''}{item.note ? ` · ${item.note}` : ''}
        </div>
      </div>
      <div className="flex items-center gap-1">
        <span className={cn('tabular text-sm font-semibold', isAddition(item.kind) ? 'text-positive-fg' : 'text-danger-fg')}>
          {isAddition(item.kind) ? '+' : '−'}{formatINR(item.amount_minor)}
        </span>
        {onRemove && (
          <Button size="sm" variant="ghost" aria-label={t('adminFinance.payroll.removeOf', { label: item.label })} loading={removingId === item.id} onClick={() => onRemove(item)}>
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
            <div className="text-sm font-medium">{t('adminFinance.payroll.grossPay')}</div>
            <div className="text-xs text-muted">{basis}{p.payable_days_override !== null ? ` · ${t('adminFinance.payroll.daysAdjusted')}` : ''}</div>
          </div>
          <span className="tabular text-sm font-semibold">{formatINR(p.gross_minor)}</span>
        </li>
        {items.filter((i) => isAddition(i.kind)).map(line)}
        {items.filter((i) => !isAddition(i.kind)).map(line)}
      </ul>
      <div className="mt-2 flex items-center justify-between rounded-2xl bg-surface-raised px-3 py-3">
        <span className="font-semibold">{t('adminFinance.payroll.netPay')}</span>
        <span className={cn('font-display text-xl font-semibold tabular', p.net_minor < 0 && 'text-danger-fg')}>{formatINR(p.net_minor)}</span>
      </div>
    </div>
  );
}
