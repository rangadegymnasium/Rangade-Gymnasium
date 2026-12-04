import '@testing-library/jest-dom/vitest';
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AuthProvider } from '@/app/auth-context';
import Login from '@/pages/Login';

vi.mock('@/lib/api/client', async () => {
  const demo = await import('@/lib/demo');
  return { api: demo.demoApi, APP_MODE: 'demo' };
});

function renderLogin(entry: string | { pathname: string; search?: string; state?: unknown } = '/login') {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter initialEntries={[entry]}>
        <AuthProvider>
          <Routes>
            <Route path="/login" element={<Login />} />
            <Route path="/member" element={<p>member home</p>} />
          </Routes>
        </AuthProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('Login', () => {
  it('shows the inactivity notice', async () => {
    renderLogin({ pathname: '/login', state: { reason: 'inactivity' } });
    expect(await screen.findByText(/signed out after a period of inactivity/i)).toBeInTheDocument();
  });

  it('uses generic wording for wrong credentials', async () => {
    renderLogin();
    fireEvent.change(await screen.findByLabelText(/^Email/), { target: { value: 'nobody@example.com' } });
    fireEvent.change(screen.getByLabelText(/^Password/), { target: { value: 'whatever1' } });
    fireEvent.click(screen.getByRole('button', { name: /^Sign in/ }));
    expect(await screen.findByText(/email or password is incorrect/i)).toBeInTheDocument();
  });

  it('signs a member in and lands on member home', async () => {
    renderLogin();
    fireEvent.change(await screen.findByLabelText(/^Email/), { target: { value: 'member@rangadegym.in' } });
    fireEvent.change(screen.getByLabelText(/^Password/), { target: { value: 'Member@123' } });
    fireEvent.click(screen.getByRole('button', { name: /^Sign in/ }));
    expect(await screen.findByText('member home', {}, { timeout: 4000 })).toBeInTheDocument();
  });

  it('forgot password never reveals whether the account exists', async () => {
    renderLogin('/login?mode=forgot');
    fireEvent.change(await screen.findByLabelText(/^Email/), { target: { value: 'nobody@example.com' } });
    fireEvent.click(screen.getByRole('button', { name: /send reset link/i }));
    expect(await screen.findByText(/if an account matches/i, {}, { timeout: 4000 })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /resend link in/i })).toBeDisabled();
  });
});

describe('Login: forgot password rate limit', () => {
  it('a rate-limited reset request looks exactly like a sent one (no account-existence signal)', async () => {
    const { api } = await import('@/lib/api/client');
    const { ApiError } = await import('@/lib/api/errors');
    const spy = vi.spyOn(api.auth, 'requestPasswordReset').mockRejectedValueOnce(new ApiError('RATE_LIMITED', 'Too many attempts.'));
    renderLogin('/login?mode=forgot');
    fireEvent.change(await screen.findByLabelText(/^Email/), { target: { value: 'member@rangadegym.in' } });
    fireEvent.click(screen.getByRole('button', { name: /send reset link/i }));
    expect(await screen.findByText(/if an account matches/i)).toBeInTheDocument();
    expect(screen.queryByText(/too many/i)).not.toBeInTheDocument();
    spy.mockRestore();
  });
});
