import type { Gym } from '@/types/domain';
import type {
  PayrollApi,
  PayrollGenerateResult,
  PayrollMonth,
  Payslip,
  PayslipDetail,
  SalaryAdvance,
  StaffSalary,
  StaffSalaryOverview,
} from '@/types/payroll';

type Rpc = <T>(name: string, args?: Record<string, unknown>) => Promise<T>;

/** Postgres numeric columns arrive as numbers or strings depending on the driver path; normalise them. */
const NUMERIC_KEYS = ['present_days', 'paid_leave_applied', 'computed_payable_days', 'payable_days_override', 'payable_days'] as const;

export function normalisePayslip<T extends Payslip>(payslip: T): T {
  const copy = { ...payslip } as Record<string, unknown>;
  for (const key of NUMERIC_KEYS) {
    const value = copy[key];
    if (typeof value === 'string') copy[key] = Number(value);
  }
  return copy as T;
}

function normaliseMonth(month: PayrollMonth): PayrollMonth {
  return { ...month, rows: (month.rows ?? []).map((row) => ({ ...row, payslip: row.payslip ? normalisePayslip(row.payslip) : null })) };
}

export function payslipFilename(payslip: Pick<Payslip, 'staff_code' | 'month'>): string {
  return `payslip-${payslip.staff_code}-${payslip.month}.pdf`.replace(/[^A-Za-z0-9._-]/g, '-');
}

/** Supabase implementation of api.payroll (RPCs in master section 11.7). */
export function createSupabasePayrollApi(rpc: Rpc, loadGym: () => Promise<Gym | null>): PayrollApi {
  const detail = async (name: string, args: Record<string, unknown>) => normalisePayslip(await rpc<PayslipDetail>(name, args));
  return {
    salary: (staffId) => rpc<StaffSalaryOverview>('staff_salary_list', { p_staff_id: staffId }),
    saveSalary: (staffId, input) => rpc<StaffSalary>('staff_salary_save', { p_staff_id: staffId, p_payload: input }),
    advances: (staffId) => rpc<SalaryAdvance[]>('salary_advance_list', { p_staff_id: staffId ?? null }),
    createAdvance: (input) => rpc<SalaryAdvance>('salary_advance_create', { p_payload: input }),
    cancelAdvance: (id, reason) => rpc<SalaryAdvance>('salary_advance_cancel', { p_advance_id: id, p_reason: reason }),
    month: async (month) => normaliseMonth(await rpc<PayrollMonth>('payroll_month', { p_month: month })),
    async generate(month, staffId) {
      const result = await rpc<PayrollGenerateResult>('payroll_generate', { p_month: month, p_staff_id: staffId ?? null });
      return { ...result, payroll: normaliseMonth(result.payroll) };
    },
    get: (id) => detail('payslip_get', { p_payslip_id: id }),
    recalculate: (id) => detail('payslip_recalculate', { p_payslip_id: id }),
    addItem: (id, input) => detail('payslip_item_add', { p_payslip_id: id, p_payload: input }),
    removeItem: (itemId) => detail('payslip_item_remove', { p_item_id: itemId }),
    setOverride: (id, days, reason) => detail('payslip_set_override', { p_payslip_id: id, p_days: days, p_reason: reason ?? null }),
    finalise: (id) => detail('payslip_finalise', { p_payslip_id: id }),
    unfinalise: (id, reason) => detail('payslip_unfinalise', { p_payslip_id: id, p_reason: reason }),
    markPaid: (id, input) => detail('payslip_mark_paid', { p_payslip_id: id, p_payload: input }),
    async discard(id, reason) { await rpc('payslip_discard', { p_payslip_id: id, p_reason: reason }); },
    myPayslips: async () => (await rpc<Payslip[]>('payslip_my_list')).map(normalisePayslip),
    async pdf(id) {
      const [payslip, gym] = await Promise.all([detail('payslip_get', { p_payslip_id: id }), loadGym()]);
      const { buildPayslipPdf } = await import('@/lib/pdf/payslip-pdf');
      const bytes = await buildPayslipPdf({ gym, payslip });
      return { blob: new Blob([bytes as unknown as BlobPart], { type: 'application/pdf' }), filename: payslipFilename(payslip) };
    },
  };
}
