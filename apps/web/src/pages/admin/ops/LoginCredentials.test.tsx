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
    await waitFor(() => expect(onSave).toHaveBeenCalledWith(generated));
    expect(await screen.findByTestId('handover-password')).toHaveTextContent(generated);
    expect(screen.getByTestId('handover-login-id')).toHaveTextContent('98765 43210');
    expect(screen.getByText(/will not be shown again/i)).toBeInTheDocument();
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
