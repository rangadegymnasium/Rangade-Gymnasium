import { expect, test } from '@playwright/test';
import { SEED, bodyText } from './helpers';

// Public landing page at "/" (web only): Login entry, app downloads, and no member/admin data.

test.describe('public landing page', () => {
  test('Login button opens the sign-in page', async ({ page }) => {
    await page.goto('/');
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await page.getByRole('banner').getByRole('link', { name: /^login$/i }).click();
    await expect(page).toHaveURL(/\/login$/);
    await expect(page.getByRole('button', { name: /^sign in/i })).toBeVisible();
  });

  test('download section offers install / coming-soon options', async ({ page }) => {
    await page.goto('/');
    const download = page.getByRole('region', { name: /on your phone/i });
    await download.scrollIntoViewIfNeeded();
    await expect(download.getByRole('button', { name: /android/i })).toBeVisible();
    await expect(download.getByRole('button', { name: /iphone/i })).toBeVisible();
    await expect(download.getByText(/google play.*coming soon/i)).toBeVisible();
    await expect(download.getByText(/app store.*coming soon/i)).toBeVisible();
  });

  test('shows no admin, staff or member data', async ({ page }) => {
    await page.goto('/');
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    const text = await bodyText(page);
    for (const name of [SEED.ownMemberName, ...SEED.otherMemberNames]) expect(text, name).not.toContain(name);
    for (const health of [...SEED.otherMembersHealthText, SEED.ownHealthText]) expect(text).not.toMatch(health);
    expect(text).not.toMatch(/RG-20\d\d-\d{4}/); // member codes
    expect(text).not.toMatch(/\bRG\/\d{2}-\d{2}\/\d{5}\b/); // invoice numbers
    expect(text).not.toMatch(/admin@|staff@|member@rangadegym/i);
    // No in-app navigation to protected areas from the public page.
    for (const href of await page.locator('a[href]').evaluateAll((els) => els.map((e) => e.getAttribute('href') ?? ''))) {
      expect(href, href).not.toMatch(/^\/(admin|staff|member)\b/);
    }
  });
});
