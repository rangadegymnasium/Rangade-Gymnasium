import '@testing-library/jest-dom/vitest';
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { LoginPasswordDialog, loginIdForPhone } from './LoginCredentials';

describe('LoginPasswordDialog', () => {
  it('formats the login ID from the mobile number', () => {
    expect(loginIdForPhone('+91 98765-43210')).toBe('98765 43210');
  });

  it('validates, generates a password, saves and shows the hand-over details once', async () => {
    const onSave = vi.fn().mockResolvedValue(undefined);
    render(<LoginPasswordDialog open onOpenChange={() => undefined} mode="create" name="Kiran" phone="9876543210" onSave={onSave} />);
    expect(screen.getByText('98765 43210')).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText(/^Password/), { target: { value: 'short' } });
    fireEvent.click(screen.getByRole('button', { name: /create login/i }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/at least 10 characters/i);
    expect(onSave).not.toHaveBeenCalled();

    const toggle = screen.getByRole('button', { name: /show password/i });
    expect(toggle).toHaveAttribute('aria-pressed', 'false');
    fireEvent.click(screen.getByRole('button', { name: /generate/i }));
    const generated = (screen.getByLabelText(/^Password/) as HTMLInputElement).value;
    expect(generated).toMatch(/^(?=.*[A-Za-z])(?=.*\d).{12}$/);
    expect(screen.getByRole('button', { name: /hide password/i })).toHaveAttribute('aria-pressed', 'true');

    fireEvent.click(screen.getByRole('button', { name: /create login/i }));
    await waitFor(() => expect(onSave).toHaveBeenCalledWith(generated, { useMobile: false }));
    expect(await screen.findByTestId('handover-password')).toHaveTextContent(generated);
    expect(screen.getByTestId('handover-login-id')).toHaveTextContent('98765 43210');
    expect(screen.getByText(/will not be shown again/i)).toBeInTheDocument();
  });

  it('member logins default to the mobile number and show the full-name hand-over', async () => {
    const onSave = vi.fn().mockResolvedValue(undefined);
    render(<LoginPasswordDialog open onOpenChange={() => undefined} mode="create" name="Kiran Patil" phone="+91 98765 43210" onSave={onSave} memberMobileDefault />);
    expect(screen.getByText(/members sign in with their full name and this password/i)).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: /use their mobile number as password/i })).toBeChecked();
    expect(screen.queryByRole('button', { name: /generate/i })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /create login/i }));
    await waitFor(() => expect(onSave).toHaveBeenCalledWith('9876543210', { useMobile: true }));
    expect(await screen.findByTestId('handover-login-id')).toHaveTextContent('Kiran Patil');
    expect(screen.getByTestId('handover-password')).toHaveTextContent('9876543210');
    expect(screen.getByText(/password: their mobile number/i)).toBeInTheDocument();
  });

  it('member custom passwords keep the letters-and-numbers rule', async () => {
    const onSave = vi.fn().mockResolvedValue(undefined);
    render(<LoginPasswordDialog open onOpenChange={() => undefined} mode="reset" name="Kiran" phone="9876543210" onSave={onSave} memberMobileDefault />);
    fireEvent.click(screen.getByRole('radio', { name: /set a custom password/i }));
    fireEvent.change(screen.getByLabelText(/^New password/, { selector: 'input' }), { target: { value: '1234567890' } });
    fireEvent.click(screen.getByRole('button', { name: /set new password/i }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/letters and numbers/i);
    expect(onSave).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText(/^New password/, { selector: 'input' }), { target: { value: 'GoodPass1234' } });
    fireEvent.click(screen.getByRole('button', { name: /set new password/i }));
    await waitFor(() => expect(onSave).toHaveBeenCalledWith('GoodPass1234', { useMobile: false }));
    expect(await screen.findByText(/will not be shown again/i)).toBeInTheDocument();
  });

  it('shows the server error and keeps the form', async () => {
    const onSave = vi.fn().mockRejectedValue(new Error('This mobile number already has a login.'));
    render(<LoginPasswordDialog open onOpenChange={() => undefined} mode="reset" name="Kiran" phone="9876543210" onSave={onSave} />);
    fireEvent.change(screen.getByLabelText(/^New password/), { target: { value: 'GoodPass1234' } });
    fireEvent.click(screen.getByRole('button', { name: /set new password/i }));
    expect(await screen.findByText(/password not changed/i)).toBeInTheDocument();
    expect(screen.queryByTestId('handover-password')).not.toBeInTheDocument();
  });
});
