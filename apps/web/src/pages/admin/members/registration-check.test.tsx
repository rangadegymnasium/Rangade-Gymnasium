import '@testing-library/jest-dom/vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import { DuplicateCheckStep } from './registration-check';

const duplicates = vi.fn();
vi.mock('@/lib/api/client', () => ({
  api: { members: { duplicates: (...args: unknown[]) => duplicates(...args), list: vi.fn() } },
}));

function renderStep(onContinue = vi.fn()) {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter>
        <DuplicateCheckStep initial={null} onContinue={onContinue} />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return onContinue;
}

describe('DuplicateCheckStep', () => {
  it('continues directly when no duplicate exists', async () => {
    duplicates.mockResolvedValueOnce([]);
    const onContinue = renderStep();
    fireEvent.change(screen.getByRole('textbox', { name: /Mobile number/ }), { target: { value: '9876543210' } });
    fireEvent.click(screen.getByRole('button', { name: 'Check' }));
    await screen.findByText('No existing member found');
    fireEvent.click(screen.getByRole('button', { name: 'Continue to details' }));
    expect(onContinue).toHaveBeenCalledWith({ phone: '9876543210', matches: [], override: null });
  });

  it('requires explicit confirmation and a reason before continuing past a duplicate', async () => {
    duplicates.mockResolvedValueOnce([
      { id: 'm1', member_code: 'RG-2026-0001', full_name: 'Asha Patil', phone: '+919876543210', status: 'active', joined_on: '2026-01-01', match_reason: 'Same mobile number' },
    ]);
    const onContinue = renderStep();
    fireEvent.change(screen.getByRole('textbox', { name: /Mobile number/ }), { target: { value: '9876543210' } });
    fireEvent.click(screen.getByRole('button', { name: 'Check' }));
    await screen.findByText('Possible existing member');
    expect(screen.getByRole('link', { name: /Open record/ })).toHaveAttribute('href', '/admin/members/m1');

    const proceed = screen.getByRole('button', { name: 'Continue as a different person' });
    fireEvent.click(proceed);
    expect(onContinue).not.toHaveBeenCalled();
    expect(await screen.findByText('Please confirm before continuing.')).toBeInTheDocument();

    fireEvent.click(screen.getByLabelText(/confirm this is a different person/));
    fireEvent.change(screen.getByLabelText(/Reason for continuing/), { target: { value: 'Sister sharing the family phone' } });
    fireEvent.click(proceed);
    await waitFor(() => expect(onContinue).toHaveBeenCalledTimes(1));
    expect(onContinue.mock.calls[0]![0].override).toEqual({ reason: 'Sister sharing the family phone' });
  });
});
