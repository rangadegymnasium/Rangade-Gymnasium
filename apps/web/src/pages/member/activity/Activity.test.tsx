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
import MemberActivity from './Activity';
import { StepCountCard, WaterCard } from '@/components/activity/ActivityCards';

function renderAt(element: React.ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/member/activity']}>
        <AuthProvider>
          <Routes>
            <Route path="/member/activity" element={element} />
          </Routes>
        </AuthProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('member Activity page (browser, demo adapter)', () => {
  beforeAll(async () => {
    resetDemoDb();
    sessionStorage.clear();
    await demoApi.auth.signIn('member@rangadegym.in', 'Member@123');
  });

  it('offers manual steps in the browser and logs water with undo', async () => {
    renderAt(<MemberActivity />);
    expect(await screen.findByText('Steps are counted in the phone app', {}, { timeout: 4000 })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Activity' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Connect/ })).not.toBeInTheDocument();
    expect(screen.getByRole('img', { name: /Steps in the last 7 days/ })).toBeInTheDocument();

    const water = screen.getByRole('region', { name: 'Water' });
    expect(within(water).getByRole('button', { name: 'Undo last' })).toBeDisabled();
    const bar = () => within(water).getByRole('progressbar', { name: /Water today/ });
    fireEvent.click(within(water).getByRole('button', { name: '+250 ml glass' }));
    await waitFor(() => expect(bar()).toHaveAttribute('aria-valuetext', '250 of 2,500 ml'), { timeout: 4000 });
    expect(within(water).getByText('of 2,500 ml')).toBeInTheDocument();
    await waitFor(() => expect(within(water).getByRole('button', { name: '+500 ml bottle' })).toBeEnabled());
    fireEvent.click(within(water).getByRole('button', { name: '+500 ml bottle' }));
    await waitFor(() => expect(bar()).toHaveAttribute('aria-valuetext', '750 of 2,500 ml'), { timeout: 4000 });
    await waitFor(() => expect(within(water).getByRole('button', { name: 'Undo the last 500 ml' })).toBeEnabled());
    fireEvent.click(within(water).getByRole('button', { name: 'Undo the last 500 ml' }));
    await waitFor(() => expect(bar()).toHaveAttribute('aria-valuetext', '250 of 2,500 ml'), { timeout: 4000 });
  });

  it('home cards link to the Activity page', async () => {
    renderAt(<><StepCountCard /><WaterCard /></>);
    await waitFor(() => expect(screen.getAllByRole('link')).toHaveLength(2), { timeout: 4000 });
    expect(screen.getAllByRole('link').map((l) => l.getAttribute('href'))).toEqual(['/member/activity', '/member/activity']);
    expect(screen.getByRole('link', { name: /^Step count/ })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /^Water.*250/ })).toBeInTheDocument();
  });
});
