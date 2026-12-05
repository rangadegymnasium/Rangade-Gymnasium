import { expect, test } from '@playwright/test';
import { ACCOUNTS, chooseStaffLogin, signIn } from './helpers';

// Owner decision 2026-12-04: members/staff sign in with a mobile number + admin-set password; only members may
// change their own password; mobile logins reset at the front desk; the owner keeps email reset.

test('forgot password with a mobile number says to ask the front desk, not to check email', async ({ page }) => {
  await page.goto('/login');
  await chooseStaffLogin(page);
  await page.getByRole('textbox', { name: /^mobile number or email/i }).fill('98765 43210');
  await page.getByRole('button', { name: /forgot password/i }).click();
  await expect(page.getByText(/ask the gym front desk to reset your password/i)).toBeVisible();
  await expect(page.getByRole('link', { name: /^call \+91/i })).toHaveAttribute('href', /^tel:\+91\d{10}$/);
  await expect(page.getByRole('button', { name: /send reset link/i })).toHaveCount(0);
  // The owner can still switch to the email link.
  await page.getByRole('button', { name: /reset by email/i }).click();
  await expect(page.getByRole('button', { name: /send reset link/i })).toBeVisible();
});

test('an identifier that is neither a mobile number nor an email is rejected', async ({ page }) => {
  await page.goto('/login');
  await chooseStaffLogin(page);
  await page.getByRole('textbox', { name: /^mobile number or email/i }).fill('12345');
  await page.getByRole('textbox', { name: /^password/i }).fill('whatever1');
  await page.getByRole('button', { name: /^sign in/i }).click();
  await expect(page.getByText(/enter a 10-digit mobile number or a valid email/i)).toBeVisible();
  await expect(page).toHaveURL(/\/login/);
});

test('a member changes their own password and signs in with the new one', async ({ page }) => {
  await signIn(page, 'member');
  await page.goto('/member/profile#password');
  const form = page.getByRole('form', { name: /change password/i });
  await expect(page.getByText(/your login id/i)).toBeVisible();

  await form.getByLabel(/^current password/i).fill('NotMyPassword1');
  await form.getByLabel(/^new password/i).fill('NewPassword2026');
  await form.getByLabel(/^confirm new password/i).fill('NewPassword2026');
  await form.getByRole('button', { name: /^change password/i }).click();
  await expect(form.getByText(/current password is incorrect/i)).toBeVisible();

  await form.getByLabel(/^current password/i).fill(ACCOUNTS.member.password);
  await form.getByRole('button', { name: /^change password/i }).click();
  await expect(page.getByText(/^password changed$/i)).toBeVisible();

  await page.getByRole('main').getByRole('button', { name: /^sign out$/i }).click();
  await page.getByRole('dialog').getByRole('button', { name: /^sign out$/i }).click();
  await expect(page).toHaveURL(/\/login/);
  await chooseStaffLogin(page);
  await page.getByRole('textbox', { name: /^mobile number or email/i }).fill(ACCOUNTS.member.email);
  await page.getByRole('textbox', { name: /^password/i }).fill('NewPassword2026');
  await page.getByRole('button', { name: /^sign in/i }).click();
  await expect(page).toHaveURL(ACCOUNTS.member.home, { timeout: 20_000 });
});

test('staff see no change-password form, on Profile or the reset page', async ({ page }) => {
  await signIn(page, 'staff');
  await page.goto('/staff/profile');
  await expect(page.getByText(/your password is set by the gym admin/i)).toBeVisible();
  await expect(page.getByLabel(/^current password/i)).toHaveCount(0);
  await page.goto('/reset-password');
  await expect(page.getByText(/your password is set by the gym admin/i)).toBeVisible();
  await expect(page.getByLabel(/^new password/i)).toHaveCount(0);
});
