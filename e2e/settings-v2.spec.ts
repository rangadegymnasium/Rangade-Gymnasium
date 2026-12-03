import { expect, test, type Page } from '@playwright/test';
import { callApi, signIn } from './helpers';

// Settings sections added in v2: UPI payments, WhatsApp, Website & apps. Each saves and persists.

async function save(page: Page) {
  const button = page.getByRole('main').getByRole('button', { name: /^save changes$/i });
  await expect(button).toBeEnabled();
  await button.click();
  await expect(button).toBeDisabled(); // form is clean again after a successful save
}

test.describe('settings v2 sections', () => {
  test('UPI payments: validates the UPI ID and saves', async ({ page }) => {
    await signIn(page, 'admin');
    await page.goto('/admin/settings?section=upi');
    const vpa = page.getByRole('textbox', { name: /UPI ID \(VPA\)/i });
    await vpa.fill('not a vpa');
    await page.getByRole('textbox', { name: /payee name/i }).fill('Rangade Gymnasium');
    await page.getByRole('main').getByRole('button', { name: /^save changes$/i }).click();
    await expect(page.getByText(/valid UPI ID/i).first()).toBeVisible();

    await vpa.fill('rangadegym@okicici');
    await expect(page.getByRole('img', { name: /QR/i }).first()).toBeVisible(); // ₹1 test QR preview
    await save(page);
    await page.reload();
    await expect(page.getByRole('textbox', { name: /UPI ID \(VPA\)/i })).toHaveValue('rangadegym@okicici');
    const gym = await callApi(page, 'api.bootstrap().then(b => b.gym.settings.upi_vpa)');
    expect(gym.value).toBe('rangadegym@okicici');
  });

  test('WhatsApp: mode and gym number save', async ({ page }) => {
    await signIn(page, 'admin');
    await page.goto('/admin/settings?section=whatsapp');
    await expect(page.getByRole('radio', { name: /one tap per message/i })).toBeChecked();
    await page.getByRole('textbox', { name: /gym whatsapp number/i }).fill('12');
    await page.getByRole('main').getByRole('button', { name: /^save changes$/i }).click();
    await expect(page.getByRole('textbox', { name: /gym whatsapp number/i })).toHaveAttribute('aria-invalid', 'true');

    await page.getByRole('textbox', { name: /gym whatsapp number/i }).fill('+919822012345');
    await page.getByRole('spinbutton', { name: /invoice link valid for/i }).fill('14');
    await save(page);
    await page.reload();
    await expect(page.getByRole('spinbutton', { name: /invoice link valid for/i })).toHaveValue('14');
    await expect(page.getByRole('textbox', { name: /gym whatsapp number/i })).toHaveValue(/9822012345/);
  });

  test('Website & apps: opening hours and store links save and show on the landing page', async ({ page }) => {
    await signIn(page, 'admin');
    await page.goto('/admin/settings?section=website');
    await page.getByRole('textbox', { name: /opening hours/i }).fill('Mon–Sat 6:00 am–10:00 pm');
    await page.getByRole('textbox', { name: /google play listing/i }).fill('http://insecure.example.test/app');
    await page.getByRole('main').getByRole('button', { name: /^save changes$/i }).click();
    await expect(page.getByText(/https:\/\//i).first()).toBeVisible();
    await page.getByRole('textbox', { name: /google play listing/i }).fill('https://play.google.com/store/apps/details?id=in.rangadegym.app');
    await save(page);
    await page.reload();
    await expect(page.getByRole('textbox', { name: /opening hours/i })).toHaveValue('Mon–Sat 6:00 am–10:00 pm');

    await callApi(page, 'api.auth.signOut()');
    await page.goto('/');
    await expect(page.getByText('Mon–Sat 6:00 am–10:00 pm').first()).toBeVisible();
    await expect(page.locator('a[href^="https://play.google.com/store/apps/details?id=in.rangadegym.app"]').first()).toBeVisible();
  });
});
