import { expect, test } from '@playwright/test';
import { signIn } from './helpers';
import { hasHorizontalOverflow, settle } from './audit-axe';

// v3 responsive audit: public, member and staff screens never scroll sideways from 320px phones to wide desktops,
// including landscape phones and tablets; tablet/desktop layouts use more than one column.

const SIZES = [[320, 640], [390, 844], [844, 390], [768, 1024], [1024, 768], [1366, 768], [1920, 1080]] as const;
const ROUTES = {
  public: ['/', '/login', '/reset-password'],
  member: ['/member', '/member/membership', '/member/payments', '/member/profile', '/member/health', '/member/support', '/member/buy', '/member/notifications'],
  staff: ['/staff', '/staff/attendance', '/staff/members?q=ro', '/staff/tasks', '/staff/profile', '/staff/upi'],
} as const;

test.use({ reducedMotion: 'reduce' });

for (const [width, height] of SIZES) {
  test(`no sideways scroll at ${width}x${height}`, async ({ page }) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width, height });
    for (const path of ROUTES.public) {
      await page.goto(path);
      await settle(page);
      expect(await hasHorizontalOverflow(page), `${path} @${width}`).toBe(false);
    }
    await signIn(page, 'member');
    for (const path of ROUTES.member) {
      await page.goto(path);
      await settle(page);
      expect(await hasHorizontalOverflow(page), `${path} @${width}`).toBe(false);
    }
    await page.evaluate(async () => {
      const { api } = (await import(/* @vite-ignore */ '/src/lib/api/client.ts')) as { api: { auth: { signOut(): Promise<void> } } };
      await api.auth.signOut();
    });
    await signIn(page, 'staff');
    for (const path of ROUTES.staff) {
      await page.goto(path);
      await settle(page);
      expect(await hasHorizontalOverflow(page), `${path} @${width}`).toBe(false);
    }
  });
}

test('landing hero is two columns on a portrait tablet', async ({ page }) => {
  await page.setViewportSize({ width: 768, height: 1024 });
  await page.goto('/');
  const heading = await page.getByRole('heading', { level: 1 }).boundingBox();
  const phone = await page.getByRole('figure').first().boundingBox();
  expect(phone!.x).toBeGreaterThan(heading!.x + heading!.width - 1);
});

test('member home uses two columns on a landscape tablet', async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 768 });
  await signIn(page, 'member');
  const hero = await page.getByRole('region', { name: 'Membership' }).boundingBox();
  const activity = await page.getByRole('heading', { name: /recent activity/i }).boundingBox();
  expect(activity!.x).toBeGreaterThan(hero!.x + hero!.width - 1);
});

test('desk UPI QR fits a 320px phone', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await signIn(page, 'member');
  await page.goto('/member/buy');
  await page.getByRole('radio', { name: /^Monthly · ₹1,500/ }).check();
  await page.getByRole('button', { name: /continue to pay by upi/i }).click();
  const qr = page.getByRole('img', { name: /UPI QR code to pay/i });
  await expect(qr).toBeVisible();
  const box = await qr.boundingBox();
  expect(box!.x + box!.width).toBeLessThanOrEqual(320);
  expect(await hasHorizontalOverflow(page)).toBe(false);
});
