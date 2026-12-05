import '@testing-library/jest-dom/vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { PayrollMonth, Payslip, PayslipDetail } from '@/types/payroll';
import AdminPayroll from './Payroll';

const payroll = {
  month: vi.fn(),
  generate: vi.fn(),
  get: vi.fn(),
  finalise: vi.fn(),
  salary: vi.fn(),
  pdf: vi.fn(),
};
vi.mock('@/lib/api/client', () => ({ api: { payroll: new Proxy({}, { get: (_t, key: string) => (payroll as Record<string, unknown>)[key] }) } }));
const auth = { user: { role: 'admin', permissions: {} as Record<string, boolean> } };
vi.mock('@/app/auth-context', () => ({ useAuth: () => auth }));

const payslip: Payslip = {
  id: 'ps1', gym_id: 'g1', staff_id: 's1', month: '2026-11', status: 'draft', staff_name: 'Asha Patil', staff_code: 'RG-ST-0001',
  designation: 'Trainer', salary_id: 'sal1', pay_type: 'monthly', salary_amount_minor: 1_500_100, paid_leave_allowance: 2,
  working_days: 25, full_days: 21, half_days: 2, leave_days: 1, absent_days: 2, comp_off_days: 0, late_count: 3, weekly_offs: 4,
  pending_days: 0, not_joined_days: 0, present_days: 22, paid_leave_applied: 2, computed_payable_days: 24, payable_days_override: null,
  payable_days: 24, gross_minor: 1_440_100, additions_minor: 0, deductions_minor: 200_000, net_minor: 1_240_100, calculated_at: '2026-12-01T05:00:00Z',
  finalised_at: null, paid_on: null, payment_mode: null, payment_reference: null, payment_note: null, paid_at: null,
  created_at: '2026-12-01T05:00:00Z', updated_at: '2026-12-01T05:00:00Z',
};
const detail: PayslipDetail = {
  ...payslip,
  attendance_days: [{ date: '2026-11-01', status: 'weekly_off', weekly_off: true, minutes: 0, late_minutes: 0, corrected: false },
    { date: '2026-11-02', status: 'present', weekly_off: false, minutes: 480, late_minutes: 0, corrected: false }],
  items: [{ id: 'i1', payslip_id: 'ps1', kind: 'advance_recovery', label: 'Advance recovery (20 Nov 2026)', amount_minor: 200_000,
    advance_id: 'a1', is_suggested: true, note: null, created_at: '2026-12-01T05:00:00Z' }],
  advances: [], can_reopen: true,
};
const month: PayrollMonth = {
  month: '2026-11', period_start: '2026-11-01', period_end: '2026-11-30', working_days: 25, weekly_off_day: 0, month_complete: true,
  rows: [
    { staff_id: 's1', staff_name: 'Asha Patil', staff_code: 'RG-ST-0001', designation: 'Trainer', employment_status: 'active', joining_date: '2024-01-01',
      salary: null, payslip },
    { staff_id: 's2', staff_name: 'Chetan More', staff_code: 'RG-ST-0003', designation: 'Cleaner', employment_status: 'active', joining_date: '2025-01-01',
      salary: null, payslip: null },
  ],
  totals: { payslips: 1, draft: 1, finalised: 0, paid: 0, gross_minor: 1_440_100, additions_minor: 0, deductions_minor: 200_000, net_minor: 1_240_100, paid_minor: 0 },
};

function renderPage(path = '/admin/payroll?month=2026-11') {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[path]}><AdminPayroll /></MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('AdminPayroll', () => {
  beforeEach(() => {
    for (const fn of Object.values(payroll)) fn.mockReset();
    auth.user = { role: 'admin', permissions: {} };
    payroll.month.mockResolvedValue(month);
    payroll.get.mockResolvedValue(detail);
    payroll.salary.mockResolvedValue({ staff_id: 's2', current: null, history: [] });
  });

  it('lists the month with payable days, net pay and status, and offers salary setup where none is set', async () => {
    renderPage();
    expect((await screen.findAllByText('Asha Patil')).length).toBeGreaterThan(0);
    expect(payroll.month).toHaveBeenCalledWith('2026-11');
    expect(screen.getAllByText('₹12,401').length).toBeGreaterThan(0);
    expect(screen.getAllByText('Draft').length).toBeGreaterThan(0);
    expect(screen.getAllByText('No salary').length).toBeGreaterThan(0);
    fireEvent.click(screen.getAllByRole('button', { name: 'Set salary' })[0]!);
    expect(await screen.findByText('No salary set')).toBeInTheDocument();
    expect(payroll.salary).toHaveBeenCalledWith('s2');
  });

  it('runs payroll generation for the selected month', async () => {
    payroll.generate.mockResolvedValue({ created: 0, recalculated: 1, skipped_no_salary: [{ staff_id: 's2', staff_name: 'Chetan More' }], payroll: month });
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: 'Recalculate drafts' }));
    await waitFor(() => expect(payroll.generate).toHaveBeenCalledWith('2026-11'));
  });

  it('opens a payslip with its lines and attendance, and finalises it after confirmation', async () => {
    payroll.finalise.mockResolvedValue({ ...detail, status: 'finalised', finalised_at: '2026-12-02T05:00:00Z' });
    renderPage('/admin/payroll?month=2026-11&payslip=ps1');
    const sheet = await screen.findByRole('dialog');
    expect(await within(sheet).findByText('Advance recovery (20 Nov 2026)')).toBeInTheDocument();
    expect(within(sheet).getByRole('grid', { name: /attendance for the month/i })).toBeInTheDocument();
    expect(within(sheet).getByText('Net pay')).toBeInTheDocument();
    fireEvent.click(within(sheet).getByRole('button', { name: 'Finalise' }));
    const confirm = await screen.findByRole('dialog', { name: /finalise this payslip/i });
    fireEvent.click(within(confirm).getByRole('button', { name: 'Finalise' }));
    await waitFor(() => expect(payroll.finalise).toHaveBeenCalledWith('ps1'));
  });

  it('is closed to admins without staff management', () => {
    auth.user = { role: 'admin', permissions: { manage_staff: false } };
    renderPage();
    expect(screen.getByText(/managed by the gym owner/i)).toBeInTheDocument();
    expect(payroll.month).not.toHaveBeenCalled();
  });
});
