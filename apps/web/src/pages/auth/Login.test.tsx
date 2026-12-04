import '@testing-library/jest-dom/vitest';
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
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
    fireEvent.change(await screen.findByLabelText(/^Mobile number or email/), { target: { value: 'nobody@example.com' } });
    fireEvent.change(screen.getByLabelText(/^Password/), { target: { value: 'whatever1' } });
    fireEvent.click(screen.getByRole('button', { name: /^Sign in/ }));
    expect(await screen.findByText(/email or password is incorrect/i)).toBeInTheDocument();
  });

  it('signs a member in and lands on member home', async () => {
    renderLogin();
    fireEvent.change(await screen.findByLabelText(/^Mobile number or email/), { target: { value: 'member@rangadegym.in' } });
    fireEvent.change(screen.getByLabelText(/^Password/), { target: { value: 'Member@123' } });
    fireEvent.click(screen.getByRole('button', { name: /^Sign in/ }));
    expect(await screen.findByText('member home', {}, { timeout: 4000 })).toBeInTheDocument();
  });

  it('accepts a mobile number as the login ID (mapped to the internal login address)', async () => {
    const { api } = await import('@/lib/api/client');
    const spy = vi.spyOn(api.auth, 'signIn');
    renderLogin();
    fireEvent.change(await screen.findByLabelText(/^Mobile number or email/), { target: { value: '+91 98765 43210' } });
    fireEvent.change(screen.getByLabelText(/^Password/), { target: { value: 'whatever1' } });
    fireEvent.click(screen.getByRole('button', { name: /^Sign in/ }));
    await waitFor(() => expect(spy).toHaveBeenCalledWith('+91 98765 43210', 'whatever1'));
    expect(screen.queryByText(/enter a 10-digit mobile number/i)).not.toBeInTheDocument();
    spy.mockRestore();
  });

  it('rejects an identifier that is neither a mobile number nor an email', async () => {
    const { api } = await import('@/lib/api/client');
    const spy = vi.spyOn(api.auth, 'signIn');
    renderLogin();
    fireEvent.change(await screen.findByLabelText(/^Mobile number or email/), { target: { value: '12345' } });
    fireEvent.change(screen.getByLabelText(/^Password/), { target: { value: 'whatever1' } });
    fireEvent.click(screen.getByRole('button', { name: /^Sign in/ }));
    expect(await screen.findByText(/enter a 10-digit mobile number or a valid email/i)).toBeInTheDocument();
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  });

  it('forgot password for a mobile login says to ask the front desk and sends no email', async () => {
    const { api } = await import('@/lib/api/client');
    const spy = vi.spyOn(api.auth, 'requestPasswordReset');
    renderLogin();
    fireEvent.change(await screen.findByLabelText(/^Mobile number or email/), { target: { value: '9876543210' } });
    fireEvent.click(screen.getByRole('button', { name: /forgot password/i }));
    expect(await screen.findByText(/ask the gym front desk to reset your password/i)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /call \+91 73855 41771/i })).toHaveAttribute('href', 'tel:+917385541771');
    expect(screen.queryByLabelText(/^Email/)).not.toBeInTheDocument();
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  });

  it('forgot password opened directly starts on the front-desk answer', async () => {
    renderLogin('/login?mode=forgot');
    expect(await screen.findByText(/ask the gym front desk to reset your password/i)).toBeInTheDocument();
  });

  it('forgot password keeps the typed owner email and offers the email link', async () => {
    renderLogin();
    fireEvent.change(await screen.findByLabelText(/^Mobile number or email/), { target: { value: 'admin@rangadegym.in' } });
    fireEvent.click(screen.getByRole('button', { name: /forgot password/i }));
    expect(await screen.findByLabelText(/^Email/)).toHaveValue('admin@rangadegym.in');
    expect(screen.getByRole('button', { name: /send reset link/i })).toBeInTheDocument();
  });

  it('forgot password never reveals whether the account exists', async () => {
    renderLogin('/login?mode=forgot');
    fireEvent.click(await screen.findByRole('button', { name: /reset by email/i }));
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
    fireEvent.click(await screen.findByRole('button', { name: /reset by email/i }));
    fireEvent.change(await screen.findByLabelText(/^Email/), { target: { value: 'member@rangadegym.in' } });
    fireEvent.click(screen.getByRole('button', { name: /send reset link/i }));
    expect(await screen.findByText(/if an account matches/i)).toBeInTheDocument();
    expect(screen.queryByText(/too many/i)).not.toBeInTheDocument();
    spy.mockRestore();
  });
});
