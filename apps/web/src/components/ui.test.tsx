import '@testing-library/jest-dom/vitest';
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { ConfirmDialog, DataTable, IconButton, Input, MetricCard, ProgressRing, StatusChip, resolveStatus } from '@/components/ui';

describe('StatusChip', () => {
  it('renders text (not colour only) for known statuses', () => {
    render(<StatusChip status="expiring_soon" kind="member" />);
    expect(screen.getByText('Expiring soon')).toBeInTheDocument();
  });

  it('humanises unknown statuses', () => {
    expect(resolveStatus('awaiting_docs').label).toBe('Awaiting docs');
    expect(resolveStatus('finalised', 'invoice').label).toBe('Issued');
    expect(resolveStatus('partially_paid', 'payment').label).toBe('Part paid');
  });
});

describe('form controls', () => {
  it('wires label, required marker and inline error', () => {
    render(<Input label="Mobile number" required error="Enter a valid mobile number" />);
    const input = screen.getByLabelText(/Mobile number/);
    expect(input).toHaveAttribute('aria-invalid', 'true');
    expect(input).toHaveAttribute('aria-required', 'true');
    expect(screen.getByRole('alert')).toHaveTextContent('Enter a valid mobile number');
    expect(input.getAttribute('aria-describedby')).toContain(screen.getByRole('alert').id);
  });

  it('icon buttons have an accessible name', () => {
    render(<IconButton label="Notifications" icon={<span />} />);
    expect(screen.getByRole('button', { name: 'Notifications' })).toBeInTheDocument();
  });
});

describe('ConfirmDialog', () => {
  it('requires a reason for destructive actions and passes it to onConfirm', async () => {
    const onConfirm = vi.fn().mockResolvedValue(undefined);
    const onOpenChange = vi.fn();
    render(<ConfirmDialog open onOpenChange={onOpenChange} title="Reverse payment" destructive confirmLabel="Reverse" onConfirm={onConfirm} />);
    fireEvent.click(screen.getByRole('button', { name: 'Reverse' }));
    expect(onConfirm).not.toHaveBeenCalled();
    expect(await screen.findByText(/Enter a reason/)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText(/Reason/), { target: { value: 'Duplicate UPI entry' } });
    fireEvent.click(screen.getByRole('button', { name: 'Reverse' }));
    await waitFor(() => expect(onConfirm).toHaveBeenCalledWith('Duplicate UPI entry'));
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
  });
});

describe('MetricCard / ProgressRing', () => {
  it('links metric to filtered register', () => {
    render(
      <MemoryRouter>
        <MetricCard label="Expiring soon" value={12} to="/admin/members?status=expiring_soon" />
      </MemoryRouter>,
    );
    expect(screen.getByRole('link')).toHaveAttribute('href', '/admin/members?status=expiring_soon');
  });

  it('exposes progress semantics', () => {
    render(<ProgressRing value={12} max={30} label="Days remaining" valueText="12 of 30 days" />);
    const ring = screen.getByRole('progressbar', { name: 'Days remaining' });
    expect(ring).toHaveAttribute('aria-valuenow', '12');
    expect(ring).toHaveAttribute('aria-valuetext', '12 of 30 days');
  });
});

describe('DataTable', () => {
  const rows = [
    { id: 'a', name: 'Zed', amount: 100 },
    { id: 'b', name: 'Asha', amount: 300 },
  ];
  const columns = [
    { id: 'name', header: 'Name', sortable: true, sortValue: (r: (typeof rows)[number]) => r.name },
    { id: 'amount', header: 'Amount', numeric: true },
  ];

  it('sorts client-side and shows empty state', () => {
    const { rerender } = render(
      <MemoryRouter>
        <DataTable caption="Members" columns={columns} rows={rows} getRowId={(r) => r.id} />
      </MemoryRouter>,
    );
    fireEvent.click(screen.getByRole('button', { name: /Name/ }));
    const cells = screen.getAllByRole('cell').filter((c) => ['Zed', 'Asha'].includes(c.textContent ?? ''));
    expect(cells.map((c) => c.textContent)).toEqual(['Asha', 'Zed']);
    rerender(
      <MemoryRouter>
        <DataTable caption="Members" columns={columns} rows={[]} getRowId={(r) => r.id} emptyTitle="No members found" />
      </MemoryRouter>,
    );
    expect(screen.getByText('No members found')).toBeInTheDocument();
  });

  it('renders error with retry', () => {
    const onRetry = vi.fn();
    render(
      <MemoryRouter>
        <DataTable caption="Members" columns={columns} rows={undefined} getRowId={(r) => r.id} error={new Error('boom')} onRetry={onRetry} />
      </MemoryRouter>,
    );
    fireEvent.click(screen.getByRole('button', { name: /Retry/ }));
    expect(onRetry).toHaveBeenCalled();
  });
});
