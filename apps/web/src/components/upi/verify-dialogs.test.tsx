import '@testing-library/jest-dom/vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { describe, expect, it, vi } from 'vitest';
import type { UpiOrder } from '@/types/upi';
import { ApiError } from '@/lib/api/errors';
import { VerifyUpiDialog } from './verify-dialogs';

const verify = vi.fn();
vi.mock('@/lib/api/client', () => ({ api: { upi: { verify: (...args: unknown[]) => verify(...args) } } }));

function order(id: string, utr: string): UpiOrder {
  return {
    id, order_ref: `RGP-${id}`, member_id: 'm1', member_name: 'Asha Patil', member_code: 'RG-2026-0001', member_phone: null,
    plan_id: 'p1', plan_name: 'Monthly', kind: 'renewal', renew_from_membership_id: null, start_date: '2026-12-01', end_date: null,
    base_minor: 150000, coupon_code: null, discount_minor: 0, taxable_minor: 150000, tax_rate_bps: 0, tax_inclusive: false, tax_minor: 0,
    amount_minor: 150000, currency: 'INR', vpa: 'gym@upi', payee_name: 'Gym', status: 'submitted', utr, expires_at: '2026-12-04T10:00:00Z',
    submitted_at: '2026-12-04T09:00:00Z', submitted_by_name: null, verified_at: null, verified_by_name: null, verify_note: null,
    rejected_at: null, rejected_reason: null, cancelled_at: null, expired_at: null, payment_id: null, membership_id: null,
  } as unknown as UpiOrder;
}

describe('VerifyUpiDialog', () => {
  it('does not show the previous order’s error when another order is opened', async () => {
    verify.mockRejectedValueOnce(new ApiError('CONFLICT', 'This order was already verified by another admin.'));
    const client = new QueryClient();
    const view = (o: UpiOrder) => (
      <QueryClientProvider client={client}><VerifyUpiDialog order={o} onOpenChange={vi.fn()} /></QueryClientProvider>
    );
    const { rerender } = render(view(order('a', '111111111111')));
    for (const box of screen.getAllByRole('checkbox')) fireEvent.click(box);
    fireEvent.click(screen.getByRole('button', { name: /verify and record payment/i }));
    expect(await screen.findByText(/already verified by another admin/i)).toBeInTheDocument();

    rerender(view(order('b', '222222222222')));
    await waitFor(() => expect(screen.queryByText(/already verified by another admin/i)).not.toBeInTheDocument());
    // The checklist starts unticked for the new order.
    expect(screen.getByRole('button', { name: /verify and record payment/i })).toBeDisabled();
  });
});
