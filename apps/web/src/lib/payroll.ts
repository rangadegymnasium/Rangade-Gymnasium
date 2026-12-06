/**
 * Payroll calculation helpers. They mirror the SQL in master section 11.7 (payroll_attendance_internal,
 * payslip_compute_internal, payroll_gross_internal) so the demo adapter and the UI agree with the server.
 * Money is integer paise.
 */
import type { AttendanceStatus } from '@/types/domain';
import type {
  PayType,
  PayrollDay,
  PayrollDayStatus,
  PayrollMonth,
  PayslipItem,
  PayslipItemKind,
  PayslipStatus,
  SalaryPaymentMode,
} from '@/types/payroll';
import { translate } from '@/lib/i18n/store';
import type { TKey } from '@/lib/i18n/types';

export const PAY_TYPE_LABEL: Record<PayType, string> = { monthly: 'Monthly salary', per_day: 'Per day' };
export const SALARY_MODE_LABEL: Record<SalaryPaymentMode, string> = { cash: 'Cash', upi: 'UPI', bank_transfer: 'Bank transfer' };
const SALARY_MODE_KEY = {
  cash: 'shared.payroll.mode.cash',
  upi: 'shared.payroll.mode.upi',
  bank_transfer: 'shared.payroll.mode.bank_transfer',
} as const satisfies Record<SalaryPaymentMode, TKey>;
/** Salary payment mode in the current language (the *_LABEL tables stay English for the payslip PDF and CSV). */
export function salaryModeLabel(mode: SalaryPaymentMode): string {
  return translate(SALARY_MODE_KEY[mode]);
}
export const PAYSLIP_STATUS_LABEL: Record<PayslipStatus, string> = { draft: 'Draft', finalised: 'Finalised', paid: 'Paid' };
export const ITEM_KIND_LABEL: Record<PayslipItemKind, string> = {
  bonus: 'Bonus',
  allowance: 'Allowance',
  deduction: 'Deduction',
  penalty: 'Penalty',
  advance_recovery: 'Advance recovery',
};
export const DAY_STATUS_LABEL: Record<PayrollDayStatus, string> = {
  present: 'Present',
  late: 'Late',
  half_day: 'Half day',
  leave: 'Leave',
  absent: 'Absent',
  weekly_off: 'Off',
  pending: 'Not yet',
  not_joined: 'Before joining',
};

const ADDITIONS: PayslipItemKind[] = ['bonus', 'allowance'];

export function isAddition(kind: PayslipItemKind): boolean {
  return ADDITIONS.includes(kind);
}

/** Same precedence as attendance_month_summary(): leave > weekly_off > absent > half_day > late > present. */
export function classifyPayrollDay(input: {
  date: string;
  statuses: AttendanceStatus[];
  isWeeklyOff: boolean;
  joiningDate: string;
  today: string;
}): PayrollDayStatus {
  const { date, statuses, isWeeklyOff, joiningDate, today } = input;
  if (date < joiningDate) return 'not_joined';
  if (statuses.length === 0) return isWeeklyOff ? 'weekly_off' : date < today ? 'absent' : 'pending';
  for (const status of ['leave', 'weekly_off', 'absent', 'half_day', 'late'] as const) {
    if (statuses.includes(status)) return status;
  }
  return 'present';
}

export function daysInMonth(month: string): string[] {
  const [year, monthNumber] = month.split('-').map(Number);
  const total = new Date(Date.UTC(year ?? 2000, monthNumber ?? 1, 0)).getUTCDate();
  return Array.from({ length: total }, (_, index) => `${month}-${String(index + 1).padStart(2, '0')}`);
}

export function weekdayOf(date: string): number {
  return new Date(`${date}T00:00:00Z`).getUTCDay();
}

/** Working days in a month: every day that is not the weekly off (-1 = no weekly off). */
export function workingDaysInMonth(month: string, weeklyOffDay: number): number {
  return daysInMonth(month).filter((day) => weekdayOf(day) !== weeklyOffDay).length;
}

export interface PayrollAttendanceRecord {
  attendance_date: string;
  status: AttendanceStatus;
  worked_minutes: number | null;
  late_minutes?: number;
  is_corrected: boolean;
}

export function buildPayrollDays(input: {
  month: string;
  records: PayrollAttendanceRecord[];
  joiningDate: string;
  weeklyOffDay: number;
  today: string;
}): PayrollDay[] {
  return daysInMonth(input.month).map((date) => {
    const records = input.records.filter((record) => record.attendance_date === date);
    const weeklyOff = weekdayOf(date) === input.weeklyOffDay;
    return {
      date,
      weekly_off: weeklyOff,
      status: classifyPayrollDay({ date, statuses: records.map((r) => r.status), isWeeklyOff: weeklyOff, joiningDate: input.joiningDate, today: input.today }),
      minutes: records.reduce((sum, r) => sum + (r.worked_minutes ?? 0), 0),
      late_minutes: records.reduce((sum, r) => sum + (r.late_minutes ?? 0), 0),
      corrected: records.some((r) => r.is_corrected),
    };
  });
}

export interface PayrollDayCounts {
  working_days: number;
  full_days: number;
  half_days: number;
  leave_days: number;
  absent_days: number;
  /** Admin-marked weekly off on a working day (paid day off). */
  comp_off_days: number;
  late_count: number;
  weekly_offs: number;
  pending_days: number;
  not_joined_days: number;
}

export function countPayrollDays(days: PayrollDay[]): PayrollDayCounts {
  const count = (test: (day: PayrollDay) => boolean) => days.filter(test).length;
  return {
    working_days: count((d) => !d.weekly_off),
    full_days: count((d) => d.status === 'present' || d.status === 'late'),
    half_days: count((d) => d.status === 'half_day'),
    leave_days: count((d) => d.status === 'leave'),
    absent_days: count((d) => d.status === 'absent'),
    comp_off_days: count((d) => d.status === 'weekly_off' && !d.weekly_off),
    late_count: count((d) => d.status === 'late'),
    weekly_offs: count((d) => d.status === 'weekly_off' && d.weekly_off),
    pending_days: count((d) => d.status === 'pending'),
    not_joined_days: count((d) => d.status === 'not_joined'),
  };
}

export interface PayableDays {
  present_days: number;
  paid_leave_applied: number;
  computed_payable_days: number;
  payable_days: number;
}

/**
 * present = full + 0.5 x half; shortfall = absent + leave + 0.5 x half; paid leave = min(allowance, shortfall);
 * payable = present + comp offs + paid leave (or the override).
 */
export function computePayableDays(counts: Pick<PayrollDayCounts, 'full_days' | 'half_days' | 'leave_days' | 'absent_days' | 'comp_off_days'>,
  paidLeaveAllowance: number, override: number | null = null): PayableDays {
  const present = counts.full_days + counts.half_days * 0.5;
  const shortfall = counts.leave_days + counts.absent_days + counts.half_days * 0.5;
  const paidLeave = Math.min(Math.max(0, paidLeaveAllowance), shortfall);
  const computed = present + counts.comp_off_days + paidLeave;
  return { present_days: present, paid_leave_applied: paidLeave, computed_payable_days: computed, payable_days: override ?? computed };
}

/** Rounds paise half-up to the whole rupee. Inputs are non-negative. */
export function roundToRupeeMinor(minor: number): number {
  return Math.floor(minor / 100 + 0.5) * 100;
}

/** monthly: salary x payable / working days; per day: rate x payable; rounded half-up to the rupee. */
export function grossPayMinor(payType: PayType, amountMinor: number, workingDays: number, payableDays: number): number {
  if (payableDays <= 0 || amountMinor <= 0) return 0;
  if (payType === 'monthly') {
    if (workingDays <= 0) return 0;
    // Work in integers (payable days are in halves) so 14400.96 does not become 14400.9599999.
    return roundToRupeeMinor((amountMinor * Math.round(payableDays * 2)) / (workingDays * 2));
  }
  return roundToRupeeMinor((amountMinor * Math.round(payableDays * 2)) / 2);
}

export function payslipTotals(grossMinor: number, items: Array<Pick<PayslipItem, 'kind' | 'amount_minor'>>) {
  const additions = items.filter((i) => isAddition(i.kind)).reduce((sum, i) => sum + i.amount_minor, 0);
  const deductions = items.filter((i) => !isAddition(i.kind)).reduce((sum, i) => sum + i.amount_minor, 0);
  return { additions_minor: additions, deductions_minor: deductions, net_minor: grossMinor + additions - deductions };
}

/** True for 0-31 in steps of half a day. */
export function isValidPayableDays(value: number): boolean {
  return Number.isFinite(value) && value >= 0 && value <= 31 && Number.isInteger(value * 2);
}

/** 24 -> "24", 5.5 -> "5.5". */
export function formatDays(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(Number(value))) return '—';
  const n = Number(value);
  return Number.isInteger(n) ? String(n) : n.toFixed(1);
}

/** Rows for a month's payroll CSV export (amounts in rupees with paise). */
export function payrollCsvRows(payroll: PayrollMonth): { headers: string[]; rows: Array<Array<string | number | null>> } {
  const rupees = (minor: number | null | undefined) => (minor === null || minor === undefined ? '' : (minor / 100).toFixed(2));
  const headers = ['Month', 'Staff ID', 'Name', 'Designation', 'Pay type', 'Salary / rate (INR)', 'Working days', 'Present days',
    'Half days', 'Leave', 'Absent', 'Late marks', 'Paid leave applied', 'Payable days', 'Override reason', 'Gross (INR)',
    'Additions (INR)', 'Deductions (INR)', 'Net (INR)', 'Status', 'Paid on', 'Payment mode', 'Reference'];
  const rows = payroll.rows.map((row) => {
    const p = row.payslip;
    const salary = p ? { pay_type: p.pay_type, amount_minor: p.salary_amount_minor } : row.salary;
    return [
      payroll.month, row.staff_code, row.staff_name, row.designation,
      salary ? PAY_TYPE_LABEL[salary.pay_type] : 'No salary set', salary ? rupees(salary.amount_minor) : '',
      p?.working_days ?? '', p ? formatDays(p.present_days) : '', p?.half_days ?? '', p?.leave_days ?? '', p?.absent_days ?? '',
      p?.late_count ?? '', p ? formatDays(p.paid_leave_applied) : '', p ? formatDays(p.payable_days) : '',
      p?.payable_days_override !== null && p?.payable_days_override !== undefined ? (p.override_reason ?? '') : '',
      rupees(p?.gross_minor), rupees(p?.additions_minor), rupees(p?.deductions_minor), rupees(p?.net_minor),
      p ? PAYSLIP_STATUS_LABEL[p.status] : 'Not generated', p?.paid_on ?? '', p?.payment_mode ? SALARY_MODE_LABEL[p.payment_mode] : '',
      p?.payment_reference ?? '',
    ];
  });
  return { headers, rows };
}

/** '2026-11' -> 'November 2026'. English by default (payslip PDF); pass intlLocale() for on-screen text. */
export function payrollMonthLabel(month: string, locale = 'en-IN'): string {
  const [year, monthNumber] = month.split('-').map(Number);
  if (!year || !monthNumber) return month;
  return new Intl.DateTimeFormat(locale, { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(Date.UTC(year, monthNumber - 1, 1)));
}

/** '2026-11' -> '2026-10'. */
export function shiftMonth(month: string, delta: number): string {
  const [year, monthNumber] = month.split('-').map(Number);
  const date = new Date(Date.UTC(year ?? 2000, (monthNumber ?? 1) - 1 + delta, 1));
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}`;
}
