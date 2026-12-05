import { ApiError } from '@/lib/api/errors';
import { gymToday } from '@/lib/dates';
import { normalisePayslip, payslipFilename } from '@/lib/api/modules/payroll';
import {
  buildPayrollDays,
  computePayableDays,
  countPayrollDays,
  grossPayMinor,
  isValidPayableDays,
  payslipTotals,
  shiftMonth,
  workingDaysInMonth,
} from '@/lib/payroll';
import type {
  PayrollApi,
  PayrollMonth,
  Payslip,
  PayslipDetail,
  PayslipItem,
  PayslipItemKind,
  SalaryAdvance,
  SalaryPaymentMode,
  StaffSalary,
} from '@/types/payroll';
import type { StaffProfile } from '@/types/domain';
import { addAudit, commit, currentProfile, db, newId, nowIso, permissionsFor } from './helpers';
import type { DemoDb, DemoProfile } from './types';

/**
 * Demo payroll (mirrors master section 11.7). Stored on the demo database under extra keys, seeded on
 * first use with salaries for the demo staff and one open advance.
 */
type StoredAdvance = Omit<SalaryAdvance, 'staff_name' | 'staff_code' | 'recovered_minor' | 'pending_minor' | 'outstanding_minor' | 'status'>;
type StoredPayslip = Payslip & { override_reason: string | null; attendance_days: PayslipDetail['attendance_days']; dismissed_advance_ids: string[] };
type StoredItem = PayslipItem;
type PayrollDb = DemoDb & {
  staff_salaries?: StaffSalary[];
  salary_advances?: StoredAdvance[];
  payslips?: StoredPayslip[];
  payslip_items?: StoredItem[];
};

const MAX_MINOR = 100_000_000;
const MODES: SalaryPaymentMode[] = ['cash', 'upi', 'bank_transfer'];
const KINDS: PayslipItemKind[] = ['bonus', 'allowance', 'deduction', 'penalty', 'advance_recovery'];

function seed(database: DemoDb): Pick<Required<PayrollDb>, 'staff_salaries' | 'salary_advances'> {
  const owner = database.profiles.find((p) => p.role === 'admin')?.id ?? null;
  const now = nowIso();
  const salary = (staff: StaffProfile | undefined, pay_type: StaffSalary['pay_type'], amount_minor: number, paid_leave_days: number, payment_mode: SalaryPaymentMode): StaffSalary[] =>
    staff ? [{ id: newId(), gym_id: database.gym.id, staff_id: staff.id, pay_type, amount_minor, effective_from: staff.joining_date,
      paid_leave_days, payment_mode, notes: null, created_by: owner, created_at: now, updated_at: now }] : [];
  const [manager, trainer, desk, floor] = database.staff;
  const salaries = [
    ...salary(manager, 'monthly', 2_500_000, 2, 'bank_transfer'),
    ...salary(trainer, 'monthly', 1_800_000, 2, 'upi'),
    ...salary(desk, 'per_day', 60_000, 0, 'cash'),
    ...salary(floor, 'monthly', 1_500_000, 1, 'cash'),
  ];
  const advances: StoredAdvance[] = trainer ? [{
    id: newId(), gym_id: database.gym.id, staff_id: trainer.id, advance_date: `${shiftMonth(gymToday().slice(0, 7), -1)}-20`,
    amount_minor: 300_000, payment_mode: 'cash', note: 'Festival advance', created_at: now, cancelled_at: null, cancel_reason: null,
  }] : [];
  return { staff_salaries: salaries, salary_advances: advances };
}

function store(database: DemoDb) {
  const extended = database as PayrollDb;
  if (!Array.isArray(extended.staff_salaries) || !Array.isArray(extended.salary_advances)) {
    const seeded = seed(database);
    extended.staff_salaries = seeded.staff_salaries;
    extended.salary_advances = seeded.salary_advances;
  }
  if (!Array.isArray(extended.payslips)) extended.payslips = [];
  if (!Array.isArray(extended.payslip_items)) extended.payslip_items = [];
  return extended as Required<Pick<PayrollDb, 'staff_salaries' | 'salary_advances' | 'payslips' | 'payslip_items'>> & DemoDb;
}

function canManage(profile: DemoProfile): boolean {
  return profile.role === 'admin' && permissionsFor(profile).manage_staff;
}

function requireManager(database: DemoDb): DemoProfile {
  const profile = currentProfile(database);
  if (!canManage(profile)) throw new ApiError('FORBIDDEN', 'Only the gym owner can manage salaries and payroll.');
  return profile;
}

function monthEnd(month: string): string {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw new ApiError('VALIDATION', 'Month must be in YYYY-MM format.');
  const [year, m] = month.split('-').map(Number);
  const last = new Date(Date.UTC(year!, m!, 0)).getUTCDate();
  return `${month}-${String(last).padStart(2, '0')}`;
}

function salaryFor(database: DemoDb, staffId: string, on: string): StaffSalary | null {
  return store(database).staff_salaries
    .filter((s) => s.staff_id === staffId && s.effective_from <= on)
    .sort((a, b) => b.effective_from.localeCompare(a.effective_from) || b.created_at.localeCompare(a.created_at))[0] ?? null;
}

function payslipStatusOf(database: DemoDb, payslipId: string) {
  return store(database).payslips.find((p) => p.id === payslipId)?.status;
}

function recoveredMinor(database: DemoDb, advanceId: string, statuses: Payslip['status'][]): number {
  const s = store(database);
  return s.payslip_items.filter((i) => i.advance_id === advanceId && statuses.includes(payslipStatusOf(database, i.payslip_id) ?? 'draft'))
    .reduce((sum, i) => sum + i.amount_minor, 0);
}

function outstanding(database: DemoDb, advance: StoredAdvance): number {
  if (advance.cancelled_at) return 0;
  return Math.max(0, advance.amount_minor - recoveredMinor(database, advance.id, ['finalised', 'paid']));
}

function available(database: DemoDb, advance: StoredAdvance): number {
  return Math.max(0, outstanding(database, advance) - recoveredMinor(database, advance.id, ['draft']));
}

function advanceJson(database: DemoDb, advance: StoredAdvance): SalaryAdvance {
  const staff = database.staff.find((s) => s.id === advance.staff_id);
  const out = outstanding(database, advance);
  return {
    ...advance,
    staff_name: staff?.full_name ?? '',
    staff_code: staff?.staff_code ?? '',
    recovered_minor: recoveredMinor(database, advance.id, ['finalised', 'paid']),
    pending_minor: recoveredMinor(database, advance.id, ['draft']),
    outstanding_minor: out,
    status: advance.cancelled_at ? 'cancelled' : out === 0 ? 'recovered' : 'open',
  };
}

function summary(payslip: StoredPayslip): Payslip {
  const { attendance_days: _days, dismissed_advance_ids: _dismissed, ...rest } = payslip;
  return { ...rest };
}

function detail(database: DemoDb, payslip: StoredPayslip, profile: DemoProfile): PayslipDetail {
  const s = store(database);
  const manager = canManage(profile);
  const base = summary(payslip);
  if (!manager) delete base.override_reason;
  return {
    ...base,
    attendance_days: payslip.attendance_days,
    items: s.payslip_items.filter((i) => i.payslip_id === payslip.id)
      .sort((a, b) => Number(b.is_suggested) - Number(a.is_suggested) || a.created_at.localeCompare(b.created_at)),
    advances: manager
      ? s.salary_advances.filter((a) => a.staff_id === payslip.staff_id && !a.cancelled_at && outstanding(database, a) > 0)
        .sort((a, b) => a.advance_date.localeCompare(b.advance_date)).map((a) => advanceJson(database, a))
      : [],
    can_reopen: manager && permissionsFor(profile).manage_roles,
  };
}

function applyTotals(database: DemoDb, payslip: StoredPayslip): void {
  const items = store(database).payslip_items.filter((i) => i.payslip_id === payslip.id);
  Object.assign(payslip, payslipTotals(payslip.gross_minor, items), { updated_at: nowIso() });
}

/** Same as payslip_compute_internal(). */
function compute(database: DemoDb, payslip: StoredPayslip): void {
  if (payslip.status !== 'draft') throw new ApiError('CONFLICT', 'This payslip is finalised. Re-open it before recalculating.');
  const s = store(database);
  const staff = database.staff.find((p) => p.id === payslip.staff_id);
  if (!staff) throw new ApiError('NOT_FOUND', 'Staff profile not found.');
  const end = monthEnd(payslip.month);
  const salary = salaryFor(database, staff.id, end);
  if (!salary) throw new ApiError('CONFLICT', `Set a salary for ${staff.full_name} before running payroll for ${payslip.month}.`);
  const days = buildPayrollDays({
    month: payslip.month,
    records: database.attendance.filter((r) => r.staff_id === staff.id && r.attendance_date.startsWith(payslip.month)),
    joiningDate: staff.joining_date,
    weeklyOffDay: database.attendance_settings.weekly_off_day,
    today: gymToday(),
  });
  const counts = countPayrollDays(days);
  const payable = computePayableDays(counts, salary.paid_leave_days, payslip.payable_days_override);
  Object.assign(payslip, counts, payable, {
    staff_name: staff.full_name, staff_code: staff.staff_code, designation: staff.designation,
    salary_id: salary.id, pay_type: salary.pay_type, salary_amount_minor: salary.amount_minor, paid_leave_allowance: salary.paid_leave_days,
    gross_minor: grossPayMinor(salary.pay_type, salary.amount_minor, counts.working_days, payable.payable_days),
    attendance_days: days, calculated_at: nowIso(),
  });
  s.payslip_items = s.payslip_items.filter((i) => !(i.payslip_id === payslip.id && i.is_suggested));
  applyTotals(database, payslip);
  let room = payslip.net_minor;
  const advances = s.salary_advances
    .filter((a) => a.staff_id === staff.id && !a.cancelled_at && a.advance_date <= end && !payslip.dismissed_advance_ids.includes(a.id))
    .sort((a, b) => a.advance_date.localeCompare(b.advance_date) || a.created_at.localeCompare(b.created_at));
  for (const advance of advances) {
    if (room <= 0) break;
    const amount = Math.min(available(database, advance), room);
    if (amount > 0) {
      s.payslip_items.push({
        id: newId(), payslip_id: payslip.id, kind: 'advance_recovery', label: `Advance recovery (${advance.advance_date})`,
        amount_minor: amount, advance_id: advance.id, is_suggested: true, note: null, created_at: nowIso(),
      });
      room -= amount;
    }
  }
  applyTotals(database, payslip);
}

function eligibleStaff(database: DemoDb, month: string): StaffProfile[] {
  const end = monthEnd(month);
  const s = store(database);
  return database.staff
    .filter((p) => p.joining_date <= end && (p.employment_status !== 'deactivated'
      || database.attendance.some((r) => r.staff_id === p.id && r.attendance_date.startsWith(month))
      || s.payslips.some((x) => x.staff_id === p.id && x.month === month)))
    .sort((a, b) => a.full_name.localeCompare(b.full_name));
}

function monthJson(database: DemoDb, month: string): PayrollMonth {
  const end = monthEnd(month);
  const s = store(database);
  const payslips = s.payslips.filter((p) => p.month === month);
  const sum = (rows: StoredPayslip[], key: 'gross_minor' | 'additions_minor' | 'deductions_minor' | 'net_minor') => rows.reduce((t, p) => t + p[key], 0);
  return {
    month,
    period_start: `${month}-01`,
    period_end: end,
    working_days: workingDaysInMonth(month, database.attendance_settings.weekly_off_day),
    weekly_off_day: database.attendance_settings.weekly_off_day,
    month_complete: end < gymToday(),
    rows: eligibleStaff(database, month).map((staff) => {
      const payslip = payslips.find((p) => p.staff_id === staff.id);
      return {
        staff_id: staff.id, staff_name: staff.full_name, staff_code: staff.staff_code, designation: staff.designation,
        employment_status: staff.employment_status, joining_date: staff.joining_date,
        salary: salaryFor(database, staff.id, end), payslip: payslip ? summary(payslip) : null,
      };
    }),
    totals: {
      payslips: payslips.length,
      draft: payslips.filter((p) => p.status === 'draft').length,
      finalised: payslips.filter((p) => p.status === 'finalised').length,
      paid: payslips.filter((p) => p.status === 'paid').length,
      gross_minor: sum(payslips, 'gross_minor'),
      additions_minor: sum(payslips, 'additions_minor'),
      deductions_minor: sum(payslips, 'deductions_minor'),
      net_minor: sum(payslips, 'net_minor'),
      paid_minor: sum(payslips.filter((p) => p.status === 'paid'), 'net_minor'),
    },
  };
}

function findPayslip(database: DemoDb, id: string): StoredPayslip {
  const payslip = store(database).payslips.find((p) => p.id === id);
  if (!payslip) throw new ApiError('NOT_FOUND', 'Payslip not found.');
  return payslip;
}

function requireDraft(payslip: StoredPayslip): void {
  if (payslip.status !== 'draft') throw new ApiError('CONFLICT', 'This payslip is finalised. Re-open it before changing it.');
}

function reasonOf(reason: string | undefined | null, what = 'Give a reason of at least 5 characters.'): string {
  const trimmed = (reason ?? '').trim();
  if (trimmed.length < 5) throw new ApiError('VALIDATION', what);
  return trimmed;
}

function checkAmount(amount: number, message: string): void {
  if (!Number.isSafeInteger(amount) || amount <= 0 || amount > MAX_MINOR) throw new ApiError('VALIDATION', message);
}

function recomputeDraftsFrom(database: DemoDb, staffId: string, from: string): void {
  for (const payslip of store(database).payslips) {
    if (payslip.staff_id === staffId && payslip.status === 'draft' && monthEnd(payslip.month) >= from) compute(database, payslip);
  }
}

function getFor(database: DemoDb, id: string): PayslipDetail {
  const profile = currentProfile(database);
  const payslip = store(database).payslips.find((p) => p.id === id);
  if (canManage(profile)) {
    if (!payslip) throw new ApiError('NOT_FOUND', 'Payslip not found.');
    return normalisePayslip(detail(database, payslip, profile));
  }
  if (profile.role === 'staff') {
    if (!payslip || payslip.staff_id !== profile.staff_id || payslip.status === 'draft') throw new ApiError('NOT_FOUND', 'Payslip not found.');
    return detail(database, payslip, profile);
  }
  throw new ApiError('FORBIDDEN', 'Only the gym owner can view payroll.');
}

export const demoPayrollApi: PayrollApi = {
  async salary(staffId) {
    const database = db();
    requireManager(database);
    if (!database.staff.some((s) => s.id === staffId)) throw new ApiError('NOT_FOUND', 'Staff profile not found.');
    const history = store(database).staff_salaries.filter((s) => s.staff_id === staffId)
      .sort((a, b) => b.effective_from.localeCompare(a.effective_from) || b.created_at.localeCompare(a.created_at));
    const current = salaryFor(database, staffId, gymToday()) ?? history[history.length - 1] ?? null;
    return { staff_id: staffId, current, history };
  },

  async saveSalary(staffId, input) {
    const database = db();
    const profile = requireManager(database);
    const staff = database.staff.find((s) => s.id === staffId);
    if (!staff) throw new ApiError('NOT_FOUND', 'Staff profile not found.');
    if (input.pay_type !== 'monthly' && input.pay_type !== 'per_day') throw new ApiError('VALIDATION', 'Choose monthly salary or per-day pay.');
    checkAmount(input.amount_minor, 'Enter a salary between ₹1 and ₹10,00,000.');
    if (!Number.isInteger(input.paid_leave_days) || input.paid_leave_days < 0 || input.paid_leave_days > 31) {
      throw new ApiError('VALIDATION', 'Paid leave must be between 0 and 31 days a month.');
    }
    if (!MODES.includes(input.payment_mode)) throw new ApiError('VALIDATION', 'Payment mode must be cash, UPI or bank transfer.');
    const from = input.effective_from || gymToday();
    const s = store(database);
    const now = nowIso();
    const existing = s.staff_salaries.find((row) => row.staff_id === staffId && row.effective_from === from);
    const before = existing ? { ...existing } : null;
    const row: StaffSalary = existing ?? {
      id: newId(), gym_id: database.gym.id, staff_id: staffId, effective_from: from, created_by: profile.id, created_at: now,
      pay_type: input.pay_type, amount_minor: input.amount_minor, paid_leave_days: input.paid_leave_days, payment_mode: input.payment_mode,
      notes: null, updated_at: now,
    };
    Object.assign(row, { pay_type: input.pay_type, amount_minor: input.amount_minor, paid_leave_days: input.paid_leave_days,
      payment_mode: input.payment_mode, notes: input.notes?.trim() || null, updated_at: now });
    if (!existing) s.staff_salaries.push(row);
    addAudit(database, 'payroll.salary_saved', 'staff_profile', staffId, { context: { staff_code: staff.staff_code, before, after: row } });
    recomputeDraftsFrom(database, staffId, from);
    commit(database);
    return { ...row };
  },

  async advances(staffId) {
    const database = db();
    requireManager(database);
    return store(database).salary_advances.filter((a) => !staffId || a.staff_id === staffId)
      .sort((a, b) => b.advance_date.localeCompare(a.advance_date) || b.created_at.localeCompare(a.created_at))
      .map((a) => advanceJson(database, a));
  },

  async createAdvance(input) {
    const database = db();
    requireManager(database);
    const staff = database.staff.find((s) => s.id === input.staff_id);
    if (!staff) throw new ApiError('NOT_FOUND', 'Staff profile not found.');
    checkAmount(input.amount_minor, 'Enter an advance between ₹1 and ₹10,00,000.');
    const date = input.advance_date || gymToday();
    if (date > gymToday()) throw new ApiError('VALIDATION', 'The advance date cannot be in the future.');
    if (!MODES.includes(input.payment_mode)) throw new ApiError('VALIDATION', 'Payment mode must be cash, UPI or bank transfer.');
    const advance: StoredAdvance = {
      id: newId(), gym_id: database.gym.id, staff_id: staff.id, advance_date: date, amount_minor: input.amount_minor,
      payment_mode: input.payment_mode, note: input.note?.trim() || null, created_at: nowIso(), cancelled_at: null, cancel_reason: null,
    };
    store(database).salary_advances.push(advance);
    addAudit(database, 'payroll.advance_recorded', 'salary_advance', advance.id, { context: { staff_id: staff.id, amount_minor: advance.amount_minor, advance_date: date } });
    recomputeDraftsFrom(database, staff.id, date);
    commit(database);
    return advanceJson(database, advance);
  },

  async cancelAdvance(id, reason) {
    const database = db();
    requireManager(database);
    const why = reasonOf(reason);
    const s = store(database);
    const advance = s.salary_advances.find((a) => a.id === id);
    if (!advance) throw new ApiError('NOT_FOUND', 'Advance not found.');
    if (advance.cancelled_at) throw new ApiError('CONFLICT', 'This advance is already cancelled.');
    if (recoveredMinor(database, id, ['finalised', 'paid']) > 0) throw new ApiError('CONFLICT', 'Part of this advance was already recovered in a finalised payslip.');
    const affected = new Set(s.payslip_items.filter((i) => i.advance_id === id).map((i) => i.payslip_id));
    s.payslip_items = s.payslip_items.filter((i) => i.advance_id !== id);
    Object.assign(advance, { cancelled_at: nowIso(), cancel_reason: why });
    for (const payslipId of affected) applyTotals(database, findPayslip(database, payslipId));
    addAudit(database, 'payroll.advance_cancelled', 'salary_advance', id, { reason: why });
    commit(database);
    return advanceJson(database, advance);
  },

  async month(month) {
    const database = db();
    requireManager(database);
    return monthJson(database, month);
  },

  async generate(month, staffId) {
    const database = db();
    const profile = requireManager(database);
    const end = monthEnd(month);
    if (`${month}-01` > gymToday()) throw new ApiError('VALIDATION', 'Payroll cannot be run for a future month.');
    if (staffId && !database.staff.some((s) => s.id === staffId)) throw new ApiError('NOT_FOUND', 'Staff profile not found.');
    const s = store(database);
    let created = 0;
    let recalculated = 0;
    const skipped: Array<{ staff_id: string; staff_name: string }> = [];
    for (const staff of eligibleStaff(database, month).filter((p) => !staffId || p.id === staffId)) {
      const existing = s.payslips.find((p) => p.staff_id === staff.id && p.month === month);
      if (existing) {
        if (existing.status === 'draft') { compute(database, existing); recalculated += 1; }
        continue;
      }
      const salary = salaryFor(database, staff.id, end);
      if (!salary) { skipped.push({ staff_id: staff.id, staff_name: staff.full_name }); continue; }
      const now = nowIso();
      const payslip: StoredPayslip = {
        id: newId(), gym_id: database.gym.id, staff_id: staff.id, month, status: 'draft', staff_name: staff.full_name,
        staff_code: staff.staff_code, designation: staff.designation, salary_id: salary.id, pay_type: salary.pay_type,
        salary_amount_minor: salary.amount_minor, paid_leave_allowance: salary.paid_leave_days, working_days: 0, full_days: 0,
        half_days: 0, leave_days: 0, absent_days: 0, comp_off_days: 0, late_count: 0, weekly_offs: 0, pending_days: 0,
        not_joined_days: 0, present_days: 0, paid_leave_applied: 0, computed_payable_days: 0, payable_days_override: null,
        override_reason: null, payable_days: 0, gross_minor: 0, additions_minor: 0, deductions_minor: 0, net_minor: 0,
        calculated_at: null, finalised_at: null, paid_on: null, payment_mode: null, payment_reference: null, payment_note: null,
        paid_at: null, created_at: now, updated_at: now, attendance_days: [], dismissed_advance_ids: [],
      };
      s.payslips.push(payslip);
      compute(database, payslip);
      created += 1;
    }
    addAudit(database, 'payroll.generated', 'gym', database.gym.id, { profile, context: { month, created, recalculated, skipped_no_salary: skipped.length } });
    commit(database);
    return { created, recalculated, skipped_no_salary: skipped, payroll: monthJson(database, month) };
  },

  async get(id) {
    return getFor(db(), id);
  },

  async recalculate(id) {
    const database = db();
    requireManager(database);
    compute(database, findPayslip(database, id));
    commit(database);
    return getFor(database, id);
  },

  async addItem(id, input) {
    const database = db();
    const profile = requireManager(database);
    const payslip = findPayslip(database, id);
    requireDraft(payslip);
    if (!KINDS.includes(input.kind)) throw new ApiError('VALIDATION', 'Choose bonus, allowance, deduction, penalty or advance recovery.');
    checkAmount(input.amount_minor, 'Enter an amount between ₹0.01 and ₹10,00,000.');
    const s = store(database);
    let label = input.label?.trim() || '';
    let advanceId: string | null = null;
    if (input.kind === 'advance_recovery') {
      const advance = s.salary_advances.find((a) => a.id === input.advance_id && a.staff_id === payslip.staff_id && !a.cancelled_at);
      if (!advance) throw new ApiError('VALIDATION', 'Choose an open advance of this staff member.');
      if (input.amount_minor > available(database, advance)) throw new ApiError('VALIDATION', 'The recovery is more than the advance still outstanding.');
      advanceId = advance.id;
      label ||= `Advance recovery (${advance.advance_date})`;
    }
    if (label.length > 120) throw new ApiError('VALIDATION', 'The description can be at most 120 characters.');
    s.payslip_items.push({
      id: newId(), payslip_id: id, kind: input.kind, label: label || input.kind.replace('_', ' ').replace(/^\w/, (c) => c.toUpperCase()),
      amount_minor: input.amount_minor, advance_id: advanceId, is_suggested: false, note: input.note?.trim() || null, created_at: nowIso(),
    });
    applyTotals(database, payslip);
    addAudit(database, 'payroll.item_added', 'payslip', id, { profile, reason: input.note ?? null, context: { kind: input.kind, amount_minor: input.amount_minor } });
    commit(database);
    return getFor(database, id);
  },

  async removeItem(itemId) {
    const database = db();
    requireManager(database);
    const s = store(database);
    const item = s.payslip_items.find((i) => i.id === itemId);
    if (!item) throw new ApiError('NOT_FOUND', 'Payslip line not found.');
    const payslip = findPayslip(database, item.payslip_id);
    requireDraft(payslip);
    s.payslip_items = s.payslip_items.filter((i) => i.id !== itemId);
    if (item.is_suggested && item.advance_id) payslip.dismissed_advance_ids.push(item.advance_id);
    applyTotals(database, payslip);
    addAudit(database, 'payroll.item_removed', 'payslip', payslip.id, { context: { kind: item.kind, amount_minor: item.amount_minor } });
    commit(database);
    return getFor(database, payslip.id);
  },

  async setOverride(id, days, reason) {
    const database = db();
    requireManager(database);
    const payslip = findPayslip(database, id);
    requireDraft(payslip);
    let why: string | null = null;
    if (days !== null) {
      if (!isValidPayableDays(days)) throw new ApiError('VALIDATION', 'Payable days must be between 0 and 31, in steps of half a day.');
      why = reasonOf(reason, 'Give a reason of at least 5 characters for the override.');
    }
    payslip.payable_days_override = days;
    payslip.override_reason = why;
    compute(database, payslip);
    addAudit(database, 'payroll.override_set', 'payslip', id, { reason: why, context: { after: days, computed_payable_days: payslip.computed_payable_days } });
    commit(database);
    return getFor(database, id);
  },

  async finalise(id) {
    const database = db();
    const profile = requireManager(database);
    const payslip = findPayslip(database, id);
    if (payslip.status !== 'draft') throw new ApiError('CONFLICT', 'This payslip is already finalised.');
    if (!payslip.calculated_at) throw new ApiError('CONFLICT', 'Recalculate this payslip before finalising it.');
    if (payslip.net_minor < 0) throw new ApiError('VALIDATION', 'Net pay is below zero. Reduce the deductions before finalising.');
    const s = store(database);
    const byAdvance = new Map<string, number>();
    for (const item of s.payslip_items.filter((i) => i.payslip_id === id && i.advance_id)) {
      byAdvance.set(item.advance_id!, (byAdvance.get(item.advance_id!) ?? 0) + item.amount_minor);
    }
    for (const [advanceId, amount] of byAdvance) {
      const advance = s.salary_advances.find((a) => a.id === advanceId);
      if (!advance || amount > outstanding(database, advance)) {
        throw new ApiError('CONFLICT', 'An advance recovery is more than the advance still outstanding. Remove or reduce it.');
      }
    }
    Object.assign(payslip, { status: 'finalised', finalised_at: nowIso(), updated_at: nowIso() });
    addAudit(database, 'payroll.payslip_finalised', 'payslip', id, { profile, context: { month: payslip.month, net_minor: payslip.net_minor } });
    commit(database);
    return getFor(database, id);
  },

  async unfinalise(id, reason) {
    const database = db();
    const profile = requireManager(database);
    if (!permissionsFor(profile).manage_roles) throw new ApiError('FORBIDDEN', 'Only the gym owner can re-open a finalised payslip.');
    const why = reasonOf(reason, 'Give a reason of at least 5 characters for re-opening.');
    const payslip = findPayslip(database, id);
    if (payslip.status === 'paid') throw new ApiError('CONFLICT', 'A paid payslip cannot be re-opened.');
    if (payslip.status !== 'finalised') throw new ApiError('CONFLICT', 'Only a finalised payslip can be re-opened.');
    Object.assign(payslip, { status: 'draft', finalised_at: null, updated_at: nowIso() });
    addAudit(database, 'payroll.payslip_unfinalised', 'payslip', id, { profile, reason: why, context: { month: payslip.month, net_minor: payslip.net_minor } });
    commit(database);
    return getFor(database, id);
  },

  async markPaid(id, input) {
    const database = db();
    const profile = requireManager(database);
    const payslip = findPayslip(database, id);
    if (payslip.status === 'paid') throw new ApiError('CONFLICT', 'This payslip is already marked as paid.');
    if (payslip.status !== 'finalised') throw new ApiError('CONFLICT', 'Finalise the payslip before marking it paid.');
    const paidOn = input.paid_on || gymToday();
    if (paidOn > gymToday()) throw new ApiError('VALIDATION', 'The payment date cannot be in the future.');
    if (paidOn < `${payslip.month}-01`) throw new ApiError('VALIDATION', 'The payment date cannot be before the payroll month.');
    if (!MODES.includes(input.payment_mode)) throw new ApiError('VALIDATION', 'Payment mode must be cash, UPI or bank transfer.');
    Object.assign(payslip, {
      status: 'paid', paid_on: paidOn, payment_mode: input.payment_mode, payment_reference: input.reference?.trim() || null,
      payment_note: input.note?.trim() || null, paid_at: nowIso(), updated_at: nowIso(),
    });
    addAudit(database, 'payroll.payslip_paid', 'payslip', id, { profile, context: { month: payslip.month, net_minor: payslip.net_minor, paid_on: paidOn, payment_mode: input.payment_mode } });
    commit(database);
    return getFor(database, id);
  },

  async discard(id, reason) {
    const database = db();
    requireManager(database);
    const why = reasonOf(reason);
    const payslip = findPayslip(database, id);
    if (payslip.status !== 'draft') throw new ApiError('CONFLICT', 'Only a draft payslip can be discarded.');
    const s = store(database);
    s.payslips = s.payslips.filter((p) => p.id !== id);
    s.payslip_items = s.payslip_items.filter((i) => i.payslip_id !== id);
    addAudit(database, 'payroll.payslip_discarded', 'payslip', id, { reason: why, context: { month: payslip.month } });
    commit(database);
  },

  async myPayslips() {
    const database = db();
    const profile = currentProfile(database);
    if (profile.role !== 'staff' || !profile.staff_id) throw new ApiError('FORBIDDEN', 'Only staff can view their payslips.');
    return store(database).payslips
      .filter((p) => p.staff_id === profile.staff_id && p.status !== 'draft')
      .sort((a, b) => b.month.localeCompare(a.month))
      .map((p) => { const row = summary(p); delete row.override_reason; return row; });
  },

  async pdf(id) {
    const database = db();
    const payslip = getFor(database, id);
    const { buildPayslipPdf } = await import('@/lib/pdf/payslip-pdf');
    const bytes = await buildPayslipPdf({ gym: database.gym, payslip });
    return { blob: new Blob([bytes as unknown as BlobPart], { type: 'application/pdf' }), filename: payslipFilename(payslip) };
  },
};
