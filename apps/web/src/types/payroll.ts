/**
 * Staff salary and payroll (master SQL section 11.7). Money is integer paise; months are 'YYYY-MM';
 * dates are Asia/Kolkata business dates. Admin-only (admins with manage_staff), except a staff
 * member's own finalised/paid payslips.
 */

export type PayType = 'monthly' | 'per_day';
export type SalaryPaymentMode = 'cash' | 'upi' | 'bank_transfer';
export type PayslipStatus = 'draft' | 'finalised' | 'paid';
export type PayslipItemKind = 'bonus' | 'allowance' | 'deduction' | 'penalty' | 'advance_recovery';
/** Day status used by payroll (same precedence as the attendance monthly summary). */
export type PayrollDayStatus = 'present' | 'late' | 'half_day' | 'leave' | 'absent' | 'weekly_off' | 'pending' | 'not_joined';

export interface StaffSalary {
  id: string;
  gym_id: string;
  staff_id: string;
  pay_type: PayType;
  /** Monthly salary, or the rate per day, in paise. */
  amount_minor: number;
  effective_from: string;
  paid_leave_days: number;
  payment_mode: SalaryPaymentMode;
  notes: string | null;
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

export interface StaffSalaryInput {
  pay_type: PayType;
  amount_minor: number;
  effective_from: string;
  paid_leave_days: number;
  payment_mode: SalaryPaymentMode;
  notes?: string;
}

export interface StaffSalaryOverview {
  staff_id: string;
  /** Salary in force today (or the earliest future one when none is in force yet). */
  current: StaffSalary | null;
  /** Newest effective date first. */
  history: StaffSalary[];
}

export interface SalaryAdvance {
  id: string;
  gym_id: string;
  staff_id: string;
  staff_name: string;
  staff_code: string;
  advance_date: string;
  amount_minor: number;
  payment_mode: SalaryPaymentMode;
  note: string | null;
  created_at: string;
  cancelled_at: string | null;
  cancel_reason: string | null;
  /** Recovered through finalised/paid payslips. */
  recovered_minor: number;
  /** Held by recovery lines on draft payslips. */
  pending_minor: number;
  outstanding_minor: number;
  status: 'open' | 'recovered' | 'cancelled';
}

export interface SalaryAdvanceInput {
  staff_id: string;
  amount_minor: number;
  advance_date: string;
  payment_mode: SalaryPaymentMode;
  note?: string;
}

export interface PayrollDay {
  date: string;
  status: PayrollDayStatus;
  /** True when the date is the gym's weekly off day. */
  weekly_off: boolean;
  minutes: number;
  late_minutes: number;
  corrected: boolean;
}

export interface PayslipItem {
  id: string;
  payslip_id: string;
  kind: PayslipItemKind;
  label: string;
  amount_minor: number;
  advance_id: string | null;
  /** Suggested advance recovery (removing it stops the suggestion for this payslip). */
  is_suggested: boolean;
  note: string | null;
  created_at: string;
}

export interface PayslipItemInput {
  kind: PayslipItemKind;
  label?: string;
  amount_minor: number;
  advance_id?: string;
  note?: string;
}

export interface Payslip {
  id: string;
  gym_id: string;
  staff_id: string;
  month: string;
  status: PayslipStatus;
  staff_name: string;
  staff_code: string;
  designation: string | null;
  salary_id: string | null;
  pay_type: PayType;
  salary_amount_minor: number;
  paid_leave_allowance: number;
  working_days: number;
  full_days: number;
  half_days: number;
  leave_days: number;
  absent_days: number;
  comp_off_days: number;
  late_count: number;
  weekly_offs: number;
  pending_days: number;
  not_joined_days: number;
  present_days: number;
  paid_leave_applied: number;
  computed_payable_days: number;
  payable_days_override: number | null;
  override_reason?: string | null;
  payable_days: number;
  gross_minor: number;
  additions_minor: number;
  deductions_minor: number;
  net_minor: number;
  calculated_at: string | null;
  finalised_at: string | null;
  paid_on: string | null;
  payment_mode: SalaryPaymentMode | null;
  payment_reference: string | null;
  payment_note: string | null;
  paid_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface PayslipDetail extends Payslip {
  attendance_days: PayrollDay[];
  items: PayslipItem[];
  /** Open advances of this staff member (admin view only). */
  advances: SalaryAdvance[];
  /** Admin may re-open a finalised payslip (owner: manage_roles). */
  can_reopen: boolean;
}

export interface PayrollMonthRow {
  staff_id: string;
  staff_name: string;
  staff_code: string;
  designation: string;
  employment_status: 'active' | 'suspended' | 'deactivated';
  joining_date: string;
  /** Salary in force at the month end, or null (no payslip can be generated). */
  salary: StaffSalary | null;
  payslip: Payslip | null;
}

export interface PayrollMonthTotals {
  payslips: number;
  draft: number;
  finalised: number;
  paid: number;
  gross_minor: number;
  additions_minor: number;
  deductions_minor: number;
  net_minor: number;
  paid_minor: number;
}

export interface PayrollMonth {
  month: string;
  period_start: string;
  period_end: string;
  working_days: number;
  weekly_off_day: number;
  /** False while the month is still running (later days count as pending, not absent). */
  month_complete: boolean;
  rows: PayrollMonthRow[];
  totals: PayrollMonthTotals;
}

export interface PayrollGenerateResult {
  created: number;
  recalculated: number;
  skipped_no_salary: Array<{ staff_id: string; staff_name: string }>;
  payroll: PayrollMonth;
}

export interface PayslipPaymentInput {
  paid_on: string;
  payment_mode: SalaryPaymentMode;
  reference?: string;
  note?: string;
}

export interface PayrollApi {
  /** Salary in force + full history (admin). */
  salary(staffId: string): Promise<StaffSalaryOverview>;
  /** Adds a salary from `effective_from` (same date replaces it). Open drafts follow it. */
  saveSalary(staffId: string, input: StaffSalaryInput): Promise<StaffSalary>;
  advances(staffId?: string): Promise<SalaryAdvance[]>;
  createAdvance(input: SalaryAdvanceInput): Promise<SalaryAdvance>;
  cancelAdvance(id: string, reason: string): Promise<SalaryAdvance>;
  month(month: string): Promise<PayrollMonth>;
  /** Creates drafts for staff without one and recalculates drafts (all staff, or one). */
  generate(month: string, staffId?: string): Promise<PayrollGenerateResult>;
  get(payslipId: string): Promise<PayslipDetail>;
  recalculate(payslipId: string): Promise<PayslipDetail>;
  addItem(payslipId: string, input: PayslipItemInput): Promise<PayslipDetail>;
  removeItem(itemId: string): Promise<PayslipDetail>;
  /** `days` null clears the override; otherwise 0-31 in half days with a reason. */
  setOverride(payslipId: string, days: number | null, reason?: string): Promise<PayslipDetail>;
  finalise(payslipId: string): Promise<PayslipDetail>;
  /** Owner only (manage_roles); finalised and not paid; reason required. */
  unfinalise(payslipId: string, reason: string): Promise<PayslipDetail>;
  markPaid(payslipId: string, input: PayslipPaymentInput): Promise<PayslipDetail>;
  /** Deletes a draft (reason required). */
  discard(payslipId: string, reason: string): Promise<void>;
  /** Staff: own finalised/paid payslips. */
  myPayslips(): Promise<Payslip[]>;
  /** Payslip PDF (admin, or staff for their own finalised/paid payslip). */
  pdf(payslipId: string): Promise<{ blob: Blob; filename: string }>;
}
