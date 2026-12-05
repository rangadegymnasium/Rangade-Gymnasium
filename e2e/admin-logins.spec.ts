import { expect, test, type Page } from '@playwright/test';
import { callApi, chooseStaffLogin, dialog, signIn } from './helpers';

// Owner decision 2026-12-04: the admin creates member and staff logins. Login ID = the 10-digit mobile number,
// password = one the admin sets and hands over. No email invitations.
// Owner decision 2026-12-05: members sign in with their full name; their password defaults to their mobile number.

function uniqueMobile(prefix: string) {
  return `${prefix}${String(Date.now()).slice(-8)}`;
}

function spaced(mobile: string) {
  return `${mobile.slice(0, 5)} ${mobile.slice(5)}`;
}

async function signOut(page: Page) {
  await callApi(page, 'api.auth.signOut()');
  await page.goto('/login');
}

async function signInWithMobile(page: Page, mobile: string, password: string) {
  await chooseStaffLogin(page);
  await page.getByRole('textbox', { name: /^mobile number or email/i }).fill(mobile);
  await page.getByRole('textbox', { name: /^password/i }).fill(password);
  await page.getByRole('button', { name: /^sign in/i }).click();
}

/** Clicks "Generate" in the open password field and returns the generated password. */
async function generatePassword(scope: ReturnType<Page['locator']> | Page, label = /^(new )?password|member app password/i) {
  await scope.getByRole('button', { name: /^generate$/i }).click();
  const value = await scope.getByLabel(label).first().inputValue();
  expect(value).toMatch(/^(?=.*[A-Za-z])(?=.*\d).{10,}$/);
  return value;
}

test.describe('admin-created member logins', () => {
  test('registration creates a login with the mobile number and a password (no email needed)', async ({ page }) => {
    const mobile = uniqueMobile('97');
    const name = `Login Member ${mobile.slice(-4)}`;
    await signIn(page, 'admin');
    await page.goto('/admin/members/new');

    await page.getByRole('textbox', { name: /mobile/i }).first().fill(mobile);
    await page.getByRole('button', { name: /^check/i }).click();
    await expect(page.getByText(/no existing member/i)).toBeVisible();
    await page.getByRole('button', { name: /continue/i }).first().click();

    await page.getByLabel(/full name/i).fill(name);
    await page.getByLabel(/contact name/i).first().fill('E2E Emergency');
    await page.getByLabel(/contact mobile/i).first().fill('9866543211');
    await page.getByRole('button', { name: /continue/i }).last().click();

    await page.getByRole('checkbox', { name: /privacy notice|acknowledges/i }).check();
    await page.getByRole('checkbox', { name: /create a member app login/i }).check();
    await expect(page.getByText(spaced(mobile)).first()).toBeVisible();
    // Default: their mobile number. A custom password must still be strong.
    await expect(page.getByRole('radio', { name: /use their mobile number as password/i })).toBeChecked();
    await page.getByRole('radio', { name: /set a custom password/i }).check();
    await page.getByLabel(/^custom password/i).fill('short');
    await page.getByRole('button', { name: /create member/i }).click();
    await expect(page.getByText(/at least 10 characters/i).filter({ visible: true }).first()).toBeVisible();
    const password = await generatePassword(page, /^custom password/i);
    await page.getByRole('button', { name: /create member/i }).click();
    await expect(page.getByText(/RG-\d{4}-\d{4}/).filter({ visible: true }).first()).toBeVisible({ timeout: 15_000 });

    await signOut(page);
    await signInWithMobile(page, spaced(mobile), password);
    await expect(page).toHaveURL(/\/member\/?$/, { timeout: 20_000 });
  });

  test('admin creates a login for an existing member, hands it over, then resets the password', async ({ page }) => {
    const mobile = uniqueMobile('96');
    const name = `Existing Member ${mobile.slice(-4)}`;
    await signIn(page, 'admin');
    const created = await callApi(page, `api.members.create({ full_name: '${name}', phone: '${mobile}', emergency_contact_name: 'E2E Contact', emergency_contact_phone: '9866543211', joined_on: '2026-12-01', preferred_channel: 'whatsapp' })`);
    expect(created.ok).toBe(true);
    const memberId = (created.value as { member: { id: string } }).member.id;

    await page.goto(`/admin/members/${memberId}`);
    await page.getByRole('button', { name: /more actions/i }).click();
    await page.getByRole('menuitem', { name: /create member login/i }).click();
    const create = dialog(page);
    await expect(create.getByText(/members sign in with their full name and this password/i)).toBeVisible();
    await expect(create.getByText(spaced(mobile))).toBeVisible();
    // Default: the password is their mobile number.
    await expect(create.getByRole('radio', { name: /use their mobile number as password/i })).toBeChecked();
    const password = mobile;
    await create.getByRole('button', { name: /^create login$/i }).click();
    await expect(create.getByTestId('handover-login-id')).toHaveText(name);
    await expect(create.getByTestId('handover-password')).toHaveText(password);
    await create.getByRole('button', { name: /^done$/i }).click();
    await expect(page.getByText(/member app access/i).first()).toBeVisible();

    // Reset (e.g. the member forgot it).
    await page.getByRole('button', { name: /more actions/i }).click();
    await page.getByRole('menuitem', { name: /reset login password/i }).click();
    const reset = dialog(page);
    await reset.getByRole('radio', { name: /set a custom password/i }).check();
    await expect(reset.getByRole('button', { name: /show password/i })).toHaveAttribute('aria-pressed', 'false');
    const newPassword = await generatePassword(reset);
    await reset.getByRole('button', { name: /set new password/i }).click();
    await expect(reset.getByTestId('handover-password')).toHaveText(newPassword);
    await expect(reset.getByText(/will not be shown again/i)).toBeVisible();
    await reset.getByRole('button', { name: /^done$/i }).click();

    await signOut(page);
    await signInWithMobile(page, mobile, password);
    await expect(page.getByText(/incorrect/i).first()).toBeVisible();
    await page.getByRole('textbox', { name: /^password/i }).fill(newPassword);
    await page.getByRole('button', { name: /^sign in/i }).click();
    await expect(page).toHaveURL(/\/member\/?$/, { timeout: 20_000 });
  });
});

test.describe('admin-created staff logins', () => {
  test('admin adds staff with a password (email optional) and resets it; staff sign in with the mobile number', async ({ page }) => {
    const mobile = uniqueMobile('95');
    const name = `Login Staff ${mobile.slice(-4)}`;
    await signIn(page, 'admin');
    await page.goto('/admin/staff?action=new');

    const form = dialog(page);
    await expect(form.getByText(/invite to sign in/i)).toHaveCount(0);
    await form.getByLabel(/full name/i).fill(name);
    await form.getByLabel(/mobile number/i).fill(mobile);
    await form.getByLabel(/designation/i).fill('Trainer');
    await form.getByRole('button', { name: /add staff member/i }).click();
    // The password is required.
    await expect(form.getByText(/at least 10 characters/i).filter({ visible: true }).first()).toBeVisible();
    const password = await generatePassword(form);
    await form.getByRole('button', { name: /add staff member/i }).click();

    const done = dialog(page);
    await expect(done.getByTestId('handover-login-id')).toHaveText(spaced(mobile));
    await expect(done.getByTestId('handover-password')).toHaveText(password);
    await done.getByRole('button', { name: /^done$/i }).click();

    // Reset from the staff list.
    await page.getByRole('button', { name: `Reset password for ${name}` }).first().click();
    const reset = dialog(page);
    await expect(reset.getByText(spaced(mobile))).toBeVisible();
    const newPassword = await generatePassword(reset);
    await reset.getByRole('button', { name: /set new password/i }).click();
    await expect(reset.getByTestId('handover-password')).toHaveText(newPassword);
    await reset.getByRole('button', { name: /^done$/i }).click();

    await signOut(page);
    await signInWithMobile(page, mobile, newPassword);
    await expect(page).toHaveURL(/\/staff\/?$/, { timeout: 20_000 });
  });
});
