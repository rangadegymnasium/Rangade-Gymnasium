import '@testing-library/jest-dom/vitest';
import type React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AuthProvider } from '@/app/auth-context';
import { demoApi, resetDemoDb } from '@/lib/demo';

vi.mock('@/lib/api/client', async () => {
  const demo = await import('@/lib/demo');
  return { api: demo.demoApi, APP_MODE: 'demo' };
});
import MemberProfile from '@/pages/member/Profile';
import StaffProfile from '@/pages/staff/Profile';
import ResetPassword from '@/pages/ResetPassword';

function renderAt(path: string, element: React.ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[path]}>
        <AuthProvider>
          <Routes>
            <Route path={path} element={element} />
          </Routes>
        </AuthProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

async function fillChangeForm(current: string, next: string, confirm = next) {
  fireEvent.change(await screen.findByLabelText(/^Current password/, {}, { timeout: 4000 }), { target: { value: current } });
  fireEvent.change(screen.getByLabelText(/^New password/), { target: { value: next } });
  fireEvent.change(screen.getByLabelText(/^Confirm new password/), { target: { value: confirm } });
  fireEvent.click(screen.getByRole('button', { name: /^Change password/ }));
}

afterEach(() => cleanup());

describe('member: change password', () => {
  beforeEach(async () => {
    resetDemoDb();
    await demoApi.auth.signIn('member@rangadegym.in', 'Member@123');
  });

  it('shows the login ID and rejects a wrong current password', async () => {
    renderAt('/member/profile', <MemberProfile />);
    expect(await screen.findByText(/your login id/i, {}, { timeout: 4000 })).toBeInTheDocument();
    await fillChangeForm('NotMyPassword1', 'NewPassword2026');
    expect(await screen.findByText(/current password is incorrect/i)).toBeInTheDocument();
  });

  it('blocks a weak new password before calling the server', async () => {
    const spy = vi.spyOn(demoApi.auth, 'changePassword');
    renderAt('/member/profile', <MemberProfile />);
    await fillChangeForm('Member@123', 'short1');
    expect(await screen.findByRole('alert')).toHaveTextContent(/at least 10 characters/i);
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  });

  it('changes the password with the correct current password', async () => {
    const spy = vi.spyOn(demoApi.auth, 'changePassword');
    renderAt('/member/profile', <MemberProfile />);
    await fillChangeForm('Member@123', 'NewPassword2026');
    await waitFor(() => expect(spy).toHaveBeenCalledWith('Member@123', 'NewPassword2026'));
    await waitFor(() => expect(screen.getByLabelText(/^Current password/)).toHaveValue(''));
    expect(screen.queryByText(/current password is incorrect/i)).not.toBeInTheDocument();
    spy.mockRestore();
    await demoApi.auth.signOut();
    await expect(demoApi.auth.signIn('member@rangadegym.in', 'NewPassword2026')).resolves.toMatchObject({ role: 'member' });
  });
});

describe('staff: no self-service password change', () => {
  beforeEach(async () => {
    resetDemoDb();
    await demoApi.auth.signIn('staff@rangadegym.in', 'Staff@123');
  });

  it('profile shows the admin-sets-it note and no change-password form', async () => {
    renderAt('/staff/profile', <StaffProfile />);
    expect(await screen.findByText(/your password is set by the gym admin/i, {}, { timeout: 4000 })).toBeInTheDocument();
    expect(screen.queryByLabelText(/^Current password/)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /change password/i })).not.toBeInTheDocument();
  });

  it('the reset-password page does not offer a new-password form to signed-in staff', async () => {
    renderAt('/reset-password', <ResetPassword />);
    expect(await screen.findByText(/your password is set by the gym admin/i, {}, { timeout: 4000 })).toBeInTheDocument();
    expect(screen.queryByLabelText(/^New password/)).not.toBeInTheDocument();
  });

  it('the API refuses a staff password change', async () => {
    await expect(demoApi.auth.changePassword('Staff@123', 'NewPassword2026')).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });
});
