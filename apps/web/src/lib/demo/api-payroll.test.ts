import { beforeEach, describe, expect, it } from 'vitest';
import { demoApi, resetDemoDb } from '@/lib/demo';
import { loadDemoDb } from './store';
import type { AttendanceRecord } from '@/types/domain';

const MONTH = '2025-02'; // 28 days, Sundays 2, 9, 16, 23 -> 24 working days

async function signIn(email: string, password: string) {
  await demoApi.auth.signOut().catch(() => undefined);
  await demoApi.auth.signIn(email, password);
}

/** Suresh (staff@…) worked every working day of Feb 2025 except: half day on the 3rd, leave on the 4th, absent 5th and 6th. */
function seedFebruary() {
  const database = loadDemoDb();
  database.attendance_settings.weekly_off_day = 0;
  const suresh = database.staff.find((s) => s.email === 'staff@rangadegym.in')!;
  suresh.joining_date = '2024-01-01';
  for (let day = 1; day <= 28; day += 1) {
    const date = `${MONTH}-${String(day).padStart(2, '0')}`;
    if (new Date(`${date}T00:00:00Z`).getUTCDay() === 0 || day === 5 || day === 6) continue;
    const status: AttendanceRecord['status'] = day === 3 ? 'half_day' : day === 4 ? 'leave' : day === 7 ? 'late' : 'present';
    database.attendance.push({
      id: `feb-${day}`, gym_id: database.gym.id, staff_id: suresh.id, attendance_date: date,
      check_in_at: status === 'leave' ? null : `${date}T03:30:00Z`, check_out_at: status === 'leave' ? null : `${date}T11:30:00Z`,
      status, worked_minutes: status === 'leave' ? null : status === 'half_day' ? 150 : 480, is_corrected: false, correction_note: null, notes: null,
    });
  }
  return suresh;
}

describe('demo payroll', () => {
  beforeEach(async () => {
    resetDemoDb();
    await signIn('admin@rangadegym.in', 'Admin@123');
  });

  it('generates a draft from attendance with half days, paid leave and rupee rounding', async () => {
    const suresh = seedFebruary();
    // salary seeded on first use: Rs 25,000 a month, 2 paid leave days
    const salary = await demoApi.payroll.salary(suresh.id);
    expect(salary.current).toMatchObject({ pay_type: 'monthly', amount_minor: 2_500_000, paid_leave_days: 2 });

    const result = await demoApi.payroll.generate(MONTH);
    expect(result.created).toBe(1);
    const row = result.payroll.rows.find((r) => r.staff_id === suresh.id)!;
    // full 20 (incl. 1 late) + half 1 = 20.5 present; shortfall 1 leave + 2 absent + 0.5 = 3.5; paid leave 2 -> 22.5 payable
    expect(row.payslip).toMatchObject({ working_days: 24, full_days: 20, half_days: 1, leave_days: 1, absent_days: 2, late_count: 1,
      present_days: 20.5, paid_leave_applied: 2, payable_days: 22.5, gross_minor: 2_343_800, net_minor: 2_343_800, status: 'draft' });
    await expect(demoApi.payroll.generate('2999-01')).rejects.toMatchObject({ code: 'VALIDATION' });
  });

  it('runs draft -> finalised -> paid with line items, override, re-open and staff-only-own visibility', async () => {
    const suresh = seedFebruary();
    const { payroll } = await demoApi.payroll.generate(MONTH);
    const id = payroll.rows.find((r) => r.staff_id === suresh.id)!.payslip!.id;

    let p = await demoApi.payroll.addItem(id, { kind: 'bonus', label: 'Festival bonus', amount_minor: 100_000 });
    p = await demoApi.payroll.addItem(id, { kind: 'penalty', amount_minor: 20_000 });
    expect(p).toMatchObject({ additions_minor: 100_000, deductions_minor: 20_000, net_minor: 2_423_800 });
    await expect(demoApi.payroll.setOverride(id, 23.3, 'Odd number')).rejects.toMatchObject({ code: 'VALIDATION' });
    await expect(demoApi.payroll.setOverride(id, 24)).rejects.toMatchObject({ code: 'VALIDATION' });
    p = await demoApi.payroll.setOverride(id, 24, 'Approved leave on the 5th and 6th');
    expect(p).toMatchObject({ payable_days: 24, computed_payable_days: 22.5, gross_minor: 2_500_000 });
    p = await demoApi.payroll.setOverride(id, null);
    expect(p.gross_minor).toBe(2_343_800);

    // staff cannot see drafts or manage payroll
    await signIn('staff@rangadegym.in', 'Staff@123');
    expect(await demoApi.payroll.myPayslips()).toHaveLength(0);
    await expect(demoApi.payroll.get(id)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(demoApi.payroll.month(MONTH)).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(demoApi.payroll.salary(suresh.id)).rejects.toMatchObject({ code: 'FORBIDDEN' });

    await signIn('admin@rangadegym.in', 'Admin@123');
    p = await demoApi.payroll.finalise(id);
    expect(p.status).toBe('finalised');
    await expect(demoApi.payroll.addItem(id, { kind: 'bonus', amount_minor: 100 })).rejects.toMatchObject({ code: 'CONFLICT' });
    await expect(demoApi.payroll.recalculate(id)).rejects.toMatchObject({ code: 'CONFLICT' });

    await signIn('staff@rangadegym.in', 'Staff@123');
    const mine = await demoApi.payroll.myPayslips();
    expect(mine).toHaveLength(1);
    expect(mine[0]).toMatchObject({ id, net_minor: 2_423_800 });
    expect((await demoApi.payroll.get(id)).items).toHaveLength(2);
    await signIn('nikita@rangadegym.in', 'Staff@123');
    await expect(demoApi.payroll.get(id)).rejects.toMatchObject({ code: 'NOT_FOUND' });

    await signIn('admin@rangadegym.in', 'Admin@123');
    await expect(demoApi.payroll.unfinalise(id, 'no')).rejects.toMatchObject({ code: 'VALIDATION' });
    p = await demoApi.payroll.unfinalise(id, 'Bonus amount was wrong');
    expect(p.status).toBe('draft');
    await demoApi.payroll.finalise(id);
    p = await demoApi.payroll.markPaid(id, { paid_on: '2025-03-01', payment_mode: 'bank_transfer', reference: 'NEFT-1' });
    expect(p).toMatchObject({ status: 'paid', payment_mode: 'bank_transfer', payment_reference: 'NEFT-1' });
    await expect(demoApi.payroll.unfinalise(id, 'After payment')).rejects.toMatchObject({ code: 'CONFLICT' });
    const month = await demoApi.payroll.month(MONTH);
    expect(month.totals).toMatchObject({ paid: 1, paid_minor: 2_423_800 });
  });

  it('suggests an outstanding advance as a deduction and counts it recovered only once finalised', async () => {
    const suresh = seedFebruary();
    const advance = await demoApi.payroll.createAdvance({ staff_id: suresh.id, amount_minor: 500_000, advance_date: '2025-02-10', payment_mode: 'cash' });
    expect(advance).toMatchObject({ status: 'open', outstanding_minor: 500_000 });
    const { payroll } = await demoApi.payroll.generate(MONTH);
    const id = payroll.rows.find((r) => r.staff_id === suresh.id)!.payslip!.id;
    let p = await demoApi.payroll.get(id);
    const suggestion = p.items.find((i) => i.kind === 'advance_recovery')!;
    expect(suggestion).toMatchObject({ amount_minor: 500_000, is_suggested: true, advance_id: advance.id });
    expect(p.net_minor).toBe(2_343_800 - 500_000);

    // removing the suggestion keeps it out after recalculation; a manual partial recovery is allowed
    p = await demoApi.payroll.removeItem(suggestion.id);
    p = await demoApi.payroll.recalculate(id);
    expect(p.items.some((i) => i.kind === 'advance_recovery')).toBe(false);
    await expect(demoApi.payroll.addItem(id, { kind: 'advance_recovery', amount_minor: 500_001, advance_id: advance.id })).rejects.toMatchObject({ code: 'VALIDATION' });
    await demoApi.payroll.addItem(id, { kind: 'advance_recovery', amount_minor: 200_000, advance_id: advance.id });
    expect((await demoApi.payroll.advances(suresh.id))[0]).toMatchObject({ outstanding_minor: 500_000, pending_minor: 200_000 });
    await demoApi.payroll.finalise(id);
    expect((await demoApi.payroll.advances(suresh.id))[0]).toMatchObject({ outstanding_minor: 300_000, recovered_minor: 200_000, status: 'open' });
    await expect(demoApi.payroll.cancelAdvance(advance.id, 'Entered twice')).rejects.toMatchObject({ code: 'CONFLICT' });
  });
});
