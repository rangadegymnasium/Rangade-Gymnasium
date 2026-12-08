import { expect, test, type Page } from '@playwright/test';
import { callApi, dialog, signIn } from './helpers';
import { expectNoSeriousA11yViolations } from './audit-axe';

// Logo and profile photos (master SQL 11.14): the picked image is compressed in the browser (WebP) and, in the demo,
// stored as a data: URL. A large noisy PNG stands in for a phone camera photo.

async function bigPng(page: Page, width = 1600, height = 1200): Promise<Buffer> {
  const base64 = await page.evaluate(({ w, h }) => {
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d')!;
    const gradient = ctx.createLinearGradient(0, 0, w, h);
    gradient.addColorStop(0, '#f5c542');
    gradient.addColorStop(1, '#2bb3c0');
    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, w, h);
    const noise = ctx.getImageData(0, 0, w, h);
    for (let i = 0; i < noise.data.length; i += 4) noise.data[i] = (noise.data[i]! + ((i * 7919) % 97)) % 256;
    ctx.putImageData(noise, 0, 0);
    return canvas.toDataURL('image/png').split(',')[1]!;
  }, { w: width, h: height });
  return Buffer.from(base64, 'base64');
}

async function pickAndSave(page: Page, saveName: RegExp) {
  const picker = dialog(page);
  await expect(picker).toBeVisible();
  await picker.getByTestId('photo-file-input').setInputFiles({ name: 'camera.png', mimeType: 'image/png', buffer: await bigPng(page) });
  await expect(picker.getByText(/^Compressed .* → \d+ KB$/)).toBeVisible({ timeout: 20_000 });
  await expect(picker.getByTestId('photo-preview')).toHaveAttribute('src', /^blob:/);
  await expectNoSeriousA11yViolations(page, 'photo picker');
  await picker.getByRole('button', { name: saveName }).click();
  await expect(picker).toBeHidden();
}

test.describe('logo and profile photos', () => {
  test('member adds and removes their own photo; the shell avatar follows', async ({ page }) => {
    await signIn(page, 'member');
    await page.goto('/member/profile');
    await page.getByRole('button', { name: /^add photo$/i }).click();
    await pickAndSave(page, /^save photo$/i);

    const header = page.getByRole('banner').getByRole('button', { name: /account menu/i });
    await expect(header.locator('img')).toHaveAttribute('src', /^data:image\/(webp|jpeg);base64,/);
    const stored = await callApi(page, 'api.bootstrap().then(b => ({ avatar: b.user.avatar_url, photo: b.member.photo_url }))');
    const value = stored.value as { avatar: string; photo: string };
    expect(value.avatar).toMatch(/^data:image\//);
    expect(value.photo).toBe(value.avatar);
    expect(value.avatar.length).toBeLessThan(Math.ceil((60 * 1024 * 4) / 3) + 40); // ≤ 60 KB as base64

    await page.getByRole('button', { name: /^change photo$/i }).click();
    await dialog(page).getByRole('button', { name: /^remove photo$/i }).click();
    await expect(dialog(page)).toBeHidden();
    await expect(header.locator('img')).toHaveCount(0);
    await expect(page.getByRole('button', { name: /^add photo$/i })).toBeVisible();
  });

  test('staff sets their photo from the profile page', async ({ page }) => {
    await signIn(page, 'staff');
    await page.goto('/staff/profile');
    await page.getByRole('button', { name: /^add photo$/i }).click();
    await pickAndSave(page, /^save photo$/i);
    await expect(page.getByRole('button', { name: /^change photo$/i })).toBeVisible();
    await expect(page.getByRole('banner').getByRole('button', { name: /account menu/i }).locator('img')).toHaveAttribute('src', /^data:image\//);
  });

  test('admin uploads the gym logo, sets a member photo and their own photo', async ({ page }) => {
    await signIn(page, 'admin');
    await page.goto('/admin/settings');
    await page.getByRole('button', { name: /^upload logo$/i }).click();
    await pickAndSave(page, /^save logo$/i);
    await expect(page.locator('[data-testid="brand-logo"][data-custom-logo]').first()).toHaveAttribute('src', /^data:image\//);
    await expect(page.getByRole('button', { name: /^change logo$/i })).toBeVisible();
    const logo = await callApi(page, 'api.settings.gym().then(g => g.logo_url)');
    expect(String(logo.value)).toMatch(/^data:image\/(webp|png);base64,/);

    const members = await callApi(page, "api.members.list({ search: 'Rohan Patil' }).then(p => p.rows[0].id)");
    await page.goto(`/admin/members/${String(members.value)}`);
    await page.getByRole('button', { name: /change photo of rohan patil/i }).click();
    await pickAndSave(page, /^save photo$/i);
    await expect(page.getByRole('button', { name: /change photo of rohan patil/i }).locator('img')).toHaveAttribute('src', /^data:image\//);

    await page.getByRole('button', { name: /account menu/i }).click();
    await page.getByRole('menuitem', { name: /^my photo$/i }).click();
    await pickAndSave(page, /^save photo$/i);
    await expect(page.getByRole('button', { name: /account menu/i }).locator('img')).toHaveAttribute('src', /^data:image\//);

    await page.goto('/admin/settings');
    await page.getByRole('button', { name: /^change logo$/i }).click();
    await dialog(page).getByRole('button', { name: /^remove logo$/i }).click();
    await expect(dialog(page)).toBeHidden();
    await expect(page.locator('[data-testid="brand-logo"][data-custom-logo]')).toHaveCount(0);
  });

  test('a non-image file shows a friendly error', async ({ page }) => {
    await signIn(page, 'member');
    await page.goto('/member/profile');
    await page.getByRole('button', { name: /^add photo$/i }).click();
    await dialog(page).getByTestId('photo-file-input').setInputFiles({ name: 'bill.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4') });
    await expect(dialog(page).getByRole('alert')).toContainText(/not an image/i);
    await expect(dialog(page).getByRole('button', { name: /^save photo$/i })).toBeDisabled();
  });
});
