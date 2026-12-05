import '@testing-library/jest-dom/vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Membership, MembershipPlan } from '@/types/domain';
import { ApiError } from '@/lib/api/errors';
import { addDaysToDate, gymToday } from '@/lib/dates';
import { ChangeDatesDialog } from './ChangeDatesDialog';

const changeDates = vi.fn();
const listPlans = vi.fn();
vi.mock('@/lib/api/client', () => ({
  api: {
    plans: { list: (...args: unknown[]) => listPlans(...args) },
    memberships: { changeDates: (...args: unknown[]) => changeDates(...args) },
  },
}));

const today = gymToday();
const plan = { id: 'p1', name: 'Yearly', duration_months: 12, duration_days: null } as unknown as MembershipPlan;

function membership(overrides: Partial<Membership> = {}): Membership {
  return {
    id: 'ms1', gym_id: 'g1', member_id: 'm1', plan_id: 'p1', plan_name: 'Yearly', member_name: 'Asha Patil',
    start_date: today, end_date: addDaysToDate(addDaysToDate(today, 365), -1), due_date: today,
    price_minor: 1200000, discount_minor: 0, tax_minor: 0, total_minor: 1200000, status: 'active',
    freeze_start: null, freeze_end: null, extension_days: 0, grace_days: 0, renewed_from_id: null, notes: null,
    created_at: '', updated_at: '', paid_minor: 0, outstanding_minor: 1200000, days_remaining: 364, effective_status: 'active',
    invoice: { invoice_no: 'RG/26-27/00012', status: 'finalised' } as Membership['invoice'],
    ...overrides,
  };
}

function renderDialog(ms: Membership, onOpenChange = vi.fn()) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}><ChangeDatesDialog open membership={ms} onOpenChange={onOpenChange} /></QueryClientProvider>);
  return { onOpenChange };
}

describe('ChangeDatesDialog', () => {
  beforeEach(() => {
    changeDates.mockReset();
    listPlans.mockReset().mockResolvedValue([plan]);
  });

  it('fills the end date from the plan when the start changes, shows the new period and sends only start + reason', async () => {
    const ms = membership();
    changeDates.mockImplementation(async (_id: string, input: { start_date: string }) => ({ ...ms, start_date: input.start_date }));
    const { onOpenChange } = renderDialog(ms);
    await waitFor(() => expect(listPlans).toHaveBeenCalled());
    await screen.findByText(/plan length ends/i);

    const start = '2026-11-05';
    fireEvent.change(screen.getByLabelText(/start date/i), { target: { value: start } });
    await waitFor(() => expect(screen.getByLabelText(/end date/i)).toHaveValue('2027-11-04'));
    expect(screen.getByText(/05 Nov 2026 – 04 Nov 2027/)).toBeInTheDocument();
    expect(screen.getByText(/RG\/26-27\/00012/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /save dates/i }));
    expect(await screen.findByText(/at least 5 characters/i)).toBeInTheDocument();
    expect(changeDates).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText(/reason/i), { target: { value: 'Start date entered wrong' } });
    fireEvent.click(screen.getByRole('button', { name: /save dates/i }));
    await waitFor(() => expect(changeDates).toHaveBeenCalledWith('ms1', { start_date: start, reason: 'Start date entered wrong' }));
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
  });

  it('sends an edited end date and shows the server error', async () => {
    changeDates.mockRejectedValue(new ApiError('CONFLICT', 'This member already has a membership covering the selected period.'));
    renderDialog(membership());
    await screen.findByText(/plan length ends/i);
    fireEvent.change(screen.getByLabelText(/start date/i), { target: { value: '2026-11-05' } });
    await waitFor(() => expect(screen.getByLabelText(/end date/i)).toHaveValue('2027-11-04'));
    fireEvent.change(screen.getByLabelText(/end date/i), { target: { value: '2027-10-31' } });
    fireEvent.change(screen.getByLabelText(/reason/i), { target: { value: 'Agreed shorter period' } });
    fireEvent.click(screen.getByRole('button', { name: /save dates/i }));
    await waitFor(() => expect(changeDates).toHaveBeenCalledWith('ms1', { start_date: '2026-11-05', end_date: '2027-10-31', reason: 'Agreed shorter period' }));
    expect(await screen.findByText(/already has a membership covering/i)).toBeInTheDocument();
  });

  it('explains and blocks a membership with a recorded freeze', async () => {
    renderDialog(membership({ freeze_start: addDaysToDate(today, 10), freeze_end: addDaysToDate(today, 14) }));
    expect(screen.getByText(/freeze recorded/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /save dates/i })).toBeDisabled();
    expect(screen.getByLabelText(/start date/i)).toBeDisabled();
  });
});
