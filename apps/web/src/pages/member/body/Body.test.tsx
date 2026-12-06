import '@testing-library/jest-dom/vitest';
import type React from 'react';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AuthProvider } from '@/app/auth-context';
import { demoApi, resetDemoDb } from '@/lib/demo';

vi.mock('@/lib/api/client', async () => {
  const demo = await import('@/lib/demo');
  return { api: demo.demoApi, APP_MODE: 'demo' };
});
import MemberBody from './Body';
import { BodyHomeCard } from './BodyHomeCard';

function renderAt(element: React.ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/member/body']}>
        <AuthProvider>
          <Routes>
            <Route path="/member/body" element={element} />
          </Routes>
        </AuthProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('member BMI & body page (demo adapter)', () => {
  beforeAll(async () => {
    resetDemoDb();
    await demoApi.auth.signIn('member@rangadegym.in', 'Member@123');
  });

  it('shows the empty state, Asian-Indian note and disclaimer, then records a first entry', async () => {
    renderAt(<MemberBody />);
    expect(await screen.findByText('Know your BMI', {}, { timeout: 4000 })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'BMI & body' })).toBeInTheDocument();
    expect(screen.getByText('We use Asian-Indian BMI cut-offs')).toBeInTheDocument();
    expect(screen.getByText(/not medical advice/)).toBeInTheDocument();

    // validation: nothing entered
    fireEvent.click(screen.getByRole('button', { name: 'Save entry' }));
    expect(await screen.findByText('Enter weight in kg.')).toBeInTheDocument();
    expect(screen.getByText('Enter height in cm.')).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText(/Weight/), { target: { value: '68' } });
    fireEvent.change(screen.getByLabelText(/Height/), { target: { value: '170' } });
    // live preview with the Asian-Indian category (23.5 = overweight; WHO would say normal)
    expect(screen.getByText('23.5')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Save entry' }));

    expect(await screen.findByRole('heading', { name: 'Your BMI' }, { timeout: 4000 })).toBeInTheDocument();
    expect(screen.getByText(/Healthy weight for/)).toBeInTheDocument();
    expect(screen.getByText('53.5–66.2 kg')).toBeInTheDocument();
    expect(screen.getByRole('list', { name: 'Body measurement history' })).toBeInTheDocument();
    // height is remembered: next time only the weight is asked for
    await waitFor(() => expect(screen.queryByLabelText(/Height/)).not.toBeInTheDocument());
    expect(screen.getByText('From your last entry')).toBeInTheDocument();
  });

  it('home card shows the latest BMI', async () => {
    renderAt(<BodyHomeCard />);
    expect(await screen.findByRole('link', { name: /BMI 23\.5, Overweight/ }, { timeout: 4000 })).toHaveAttribute('href', '/member/body');
  });
});
