import { describe, expect, it } from 'vitest';
import {
  buildPayrollDays,
  classifyPayrollDay,
  computePayableDays,
  countPayrollDays,
  formatDays,
  grossPayMinor,
  isValidPayableDays,
  payrollCsvRows,
  payrollMonthLabel,
  payslipTotals,
  roundToRupeeMinor,
  shiftMonth,
  workingDaysInMonth,
  type PayrollAttendanceRecord,
} from './payroll';
import type { PayrollMonth, Payslip } from '@/types/payroll';

/** Same scenario as the SQL test in rls_tests.sql (11.7): November 2026, Sundays off. */
function novemberRecords(): PayrollAttendanceRecord[] {
  const records: PayrollAttendanceRecord[] = [];
  for (let day = 2; day <= 30; day += 1) {
    const date = `2026-11-${String(day).padStart(2, '0')}`;
    const sunday = new Date(`${date}T00:00:00Z`).getUTCDay() === 0;
    if (sunday || [24, 25, 26, 27, 28].includes(day)) continue;
    records.push({ attendance_date: date, status: [3, 4, 5].includes(day) ? 'late' : 'present', worked_minutes: 480, is_corrected: false });
  }
  records.push(
    { attendance_date: '2026-11-02', status: 'present', worked_minutes: 180, is_corrected: false }, // split second shift
    { attendance_date: '2026-11-24', status: 'half_day', worked_minutes: 180, is_corrected: false },
    { attendance_date: '2026-11-25', status: 'half_day', worked_minutes: 120, is_corrected: true },
    { attendance_date: '2026-11-26', status: 'leave', worked_minutes: null, is_corrected: false },
    { attendance_date: '2026-11-29', status: 'present', worked_minutes: 480, is_corrected: false }, // worked on Sunday
  );
  return records;
}

describe('payroll day classification', () => {
  it('uses the attendance precedence and treats missing days by date', () => {
    const base = { joiningDate: '2024-01-01', today: '2026-12-05', isWeeklyOff: false };
    expect(classifyPayrollDay({ ...base, date: '2026-11-02', statuses: ['present', 'late'] })).toBe('late');
    expect(classifyPayrollDay({ ...base, date: '2026-11-02', statuses: ['late', 'half_day'] })).toBe('half_day');
    expect(classifyPayrollDay({ ...base, date: '2026-11-02', statuses: ['present', 'leave'] })).toBe('leave');
    expect(classifyPayrollDay({ ...base, date: '2026-11-02', statuses: [] })).toBe('absent');
    expect(classifyPayrollDay({ ...base, date: '2026-12-05', statuses: [] })).toBe('pending');
    expect(classifyPayrollDay({ ...base, date: '2026-11-01', statuses: [], isWeeklyOff: true })).toBe('weekly_off');
    expect(classifyPayrollDay({ ...base, date: '2026-11-01', statuses: ['present'], isWeeklyOff: true })).toBe('present');
    expect(classifyPayrollDay({ ...base, joiningDate: '2026-11-10', date: '2026-11-09', statuses: ['present'] })).toBe('not_joined');
  });

  it('counts working days excluding the weekly off', () => {
    expect(workingDaysInMonth('2026-11', 0)).toBe(25);
    expect(workingDaysInMonth('2026-12', 0)).toBe(27);
    expect(workingDaysInMonth('2026-02', -1)).toBe(28);
  });
});

describe('payroll calculation', () => {
  it('matches the server for half days, paid leave, Sunday work and rupee rounding', () => {
    const days = buildPayrollDays({ month: '2026-11', records: novemberRecords(), joiningDate: '2024-01-01', weeklyOffDay: 0, today: '2026-12-05' });
    expect(days).toHaveLength(30);
    expect(days.find((d) => d.date === '2026-11-02')?.minutes).toBe(660);
    expect(days.find((d) => d.date === '2026-11-25')?.corrected).toBe(true);
    const counts = countPayrollDays(days);
    expect(counts).toMatchObject({ working_days: 25, full_days: 21, half_days: 2, leave_days: 1, absent_days: 2, late_count: 3, weekly_offs: 4, pending_days: 0 });
    const payable = computePayableDays(counts, 2);
    expect(payable).toEqual({ present_days: 22, paid_leave_applied: 2, computed_payable_days: 24, payable_days: 24 });
    // 15,001 x 24 / 25 = 14,400.96 -> 14,401
    expect(grossPayMinor('monthly', 1_500_100, counts.working_days, payable.payable_days)).toBe(1_440_100);
    // override wins
    expect(computePayableDays(counts, 2, 25).payable_days).toBe(25);
    expect(grossPayMinor('monthly', 1_500_100, 25, 25)).toBe(1_500_100);
  });

  it('caps paid leave at the shortfall and counts admin-marked days off on working days', () => {
    expect(computePayableDays({ full_days: 25, half_days: 0, leave_days: 0, absent_days: 0, comp_off_days: 0 }, 2).paid_leave_applied).toBe(0);
    expect(computePayableDays({ full_days: 20, half_days: 1, leave_days: 0, absent_days: 0, comp_off_days: 0 }, 2).payable_days).toBe(21);
    expect(computePayableDays({ full_days: 20, half_days: 0, leave_days: 0, absent_days: 0, comp_off_days: 2 }, 0).payable_days).toBe(22);
  });

  it('pays per day for days worked by a mid-month joiner', () => {
    const records: PayrollAttendanceRecord[] = ['10', '11', '12', '13', '14'].map((d) => ({ attendance_date: `2026-11-${d}`, status: 'present', worked_minutes: 480, is_corrected: false }));
    records.push({ attendance_date: '2026-11-16', status: 'half_day', worked_minutes: 120, is_corrected: false });
    const counts = countPayrollDays(buildPayrollDays({ month: '2026-11', records, joiningDate: '2026-11-10', weeklyOffDay: 0, today: '2026-12-05' }));
    expect(counts.not_joined_days).toBe(9);
    expect(counts.absent_days).toBe(12);
    const payable = computePayableDays(counts, 0);
    expect(payable.payable_days).toBe(5.5);
    expect(grossPayMinor('per_day', 60_000, counts.working_days, payable.payable_days)).toBe(330_000);
    // monthly salary for the same joiner is prorated over the whole month's working days
    expect(grossPayMinor('monthly', 1_000_000, counts.working_days, payable.payable_days)).toBe(220_000);
  });

  it('rounds half-up to the rupee and never pays for zero days', () => {
    expect(roundToRupeeMinor(1_440_096)).toBe(1_440_100);
    expect(roundToRupeeMinor(1_440_049)).toBe(1_440_000);
    expect(roundToRupeeMinor(1_440_050)).toBe(1_440_100);
    expect(grossPayMinor('monthly', 1_000_000, 0, 10)).toBe(0);
    expect(grossPayMinor('monthly', 1_000_000, 26, 0)).toBe(0);
    // 25,000 x 22.5 / 24 = 23,437.5 -> 23,438
    expect(grossPayMinor('monthly', 2_500_000, 24, 22.5)).toBe(2_343_800);
  });

  it('adds bonuses and allowances, subtracts deductions, penalties and advance recovery', () => {
    expect(payslipTotals(1_440_100, [
      { kind: 'bonus', amount_minor: 50_000 },
      { kind: 'advance_recovery', amount_minor: 100_000 },
      { kind: 'penalty', amount_minor: 15_000 },
      { kind: 'allowance', amount_minor: 10_000 },
      { kind: 'deduction', amount_minor: 5_000 },
    ])).toEqual({ additions_minor: 60_000, deductions_minor: 120_000, net_minor: 1_380_100 });
  });

  it('validates override days in half-day steps', () => {
    expect(isValidPayableDays(24.5)).toBe(true);
    expect(isValidPayableDays(0)).toBe(true);
    expect(isValidPayableDays(24.3)).toBe(false);
    expect(isValidPayableDays(32)).toBe(false);
    expect(isValidPayableDays(-1)).toBe(false);
  });
});

describe('payroll formatting and export', () => {
  it('formats days and months', () => {
    expect(formatDays(24)).toBe('24');
    expect(formatDays(5.5)).toBe('5.5');
    expect(formatDays(null)).toBe('—');
    expect(payrollMonthLabel('2026-11')).toBe('November 2026');
    expect(shiftMonth('2026-01', -1)).toBe('2025-12');
    expect(shiftMonth('2026-12', 1)).toBe('2027-01');
  });

  it('builds CSV rows for generated and missing payslips', () => {
    const payslip = {
      id: 'p1', pay_type: 'monthly', salary_amount_minor: 1_500_100, working_days: 25, present_days: 22, half_days: 2, leave_days: 1,
      absent_days: 2, late_count: 3, paid_leave_applied: 2, payable_days: 24, payable_days_override: null, gross_minor: 1_440_100,
      additions_minor: 50_000, deductions_minor: 115_000, net_minor: 1_375_100, status: 'paid', paid_on: '2026-12-01', payment_mode: 'upi',
      payment_reference: 'UPI-123',
    } as unknown as Payslip;
    const month = {
      month: '2026-11',
      rows: [
        { staff_id: 's1', staff_name: 'Asha', staff_code: 'PG-01', designation: 'Trainer', salary: null, payslip },
        { staff_id: 's2', staff_name: 'Chetan', staff_code: 'PG-03', designation: 'Cleaner', salary: null, payslip: null },
      ],
    } as unknown as PayrollMonth;
    const { headers, rows } = payrollCsvRows(month);
    expect(rows[0]).toHaveLength(headers.length);
    const at = (row: number, header: string) => rows[row]![headers.indexOf(header)];
    expect(at(0, 'Net (INR)')).toBe('13751.00');
    expect(at(0, 'Payable days')).toBe('24');
    expect(at(0, 'Status')).toBe('Paid');
    expect(at(0, 'Payment mode')).toBe('UPI');
    expect(at(1, 'Pay type')).toBe('No salary set');
    expect(at(1, 'Status')).toBe('Not generated');
  });
});
