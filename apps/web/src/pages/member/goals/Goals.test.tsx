import '@testing-library/jest-dom/vitest';
import type React from 'react';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AuthProvider } from '@/app/auth-context';
import { demoApi, resetDemoDb } from '@/lib/demo';

vi.mock('@/lib/api/client', async () => {
  const demo = await import('@/lib/demo');
  return { api: demo.demoApi, APP_MODE: 'demo' };
});
import MemberGoals from './Goals';
import { GoalsHomeCard } from './goal-ui';

function renderAt(element: React.ReactNode, path = '/member/goals') {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[path]}>
        <AuthProvider>
          <Routes>
            <Route path="/member/goals" element={element} />
            <Route path="/member" element={element} />
          </Routes>
        </AuthProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('member goals page (demo adapter)', () => {
  beforeAll(async () => {
    resetDemoDb();
    await demoApi.auth.signIn('member@rangadegym.in', 'Member@123');
  });

  it('home card invites the member to set a goal', async () => {
    renderAt(<GoalsHomeCard />, '/member');
    expect(await screen.findByRole('link', { name: /^Set a fitness goal/ }, { timeout: 4000 })).toHaveAttribute('href', '/member/goals');
  });

  it('creates a custom goal with a weekly reminder, logs progress and celebrates when achieved', async () => {
    renderAt(<MemberGoals />);
    expect(await screen.findByText('Set your first goal', {}, { timeout: 4000 })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /New goal/ }));

    const dialog = await screen.findByRole('dialog', { name: 'New goal' });
    fireEvent.click(within(dialog).getByRole('radio', { name: /Custom/ }));
    // client validation: name, unit and target are needed for a custom goal
    fireEvent.click(within(dialog).getByRole('button', { name: 'Create goal' }));
    expect(await within(dialog).findByText('Add a unit, e.g. km, push-ups or minutes.')).toBeInTheDocument();

    fireEvent.change(within(dialog).getByLabelText(/Goal name/), { target: { value: 'Run 5 km' } });
    fireEvent.change(within(dialog).getByLabelText(/^Unit/), { target: { value: 'km' } });
    fireEvent.change(within(dialog).getByLabelText(/Starting point/), { target: { value: '2' } });
    fireEvent.change(within(dialog).getByLabelText(/^Target(?! date)/), { target: { value: '5' } });
    fireEvent.click(within(dialog).getByRole('radio', { name: 'On days' }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Thu' }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Create goal' }));

    // opens the new goal's detail
    expect(await screen.findByRole('heading', { name: 'Run 5 km' }, { timeout: 4000 })).toBeInTheDocument();
    expect(screen.getByText('Mon, Thu at 7:00 am')).toBeInTheDocument();
    expect(screen.getByText(/No check-ins yet/)).toBeInTheDocument();

    const form = screen.getByRole('form', { name: 'Log progress' });
    fireEvent.change(within(form).getByLabelText(/Progress \(km\)/), { target: { value: '3.5' } });
    fireEvent.click(within(form).getByRole('button', { name: 'Save progress' }));
    expect(await screen.findByRole('list', { name: 'Check-in history' }, { timeout: 4000 })).toBeInTheDocument();
    expect(screen.getAllByText('50%').length).toBeGreaterThan(0);

    fireEvent.change(within(form).getByLabelText(/Progress \(km\)/), { target: { value: '5' } });
    fireEvent.click(within(form).getByRole('button', { name: 'Save progress' }));
    expect(await screen.findByText('You’ve hit your target!', {}, { timeout: 4000 })).toBeInTheDocument();
    fireEvent.click(screen.getAllByRole('button', { name: 'Mark achieved' })[0]!);
    expect(await screen.findByText('Goal achieved!', {}, { timeout: 4000 })).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole('form', { name: 'Log progress' })).not.toBeInTheDocument());
    expect(screen.getByRole('button', { name: /Reopen goal/ })).toBeInTheDocument();
  });
});
