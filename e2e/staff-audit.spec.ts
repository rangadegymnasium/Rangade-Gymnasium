import { expect, test, type Page } from '@playwright/test';
import { signIn } from './helpers';
import { expectNoSeriousA11yViolations, hasHorizontalOverflow, settle } from './audit-axe';

// v3 audit: staff workspace on a phone (412x915, a common Android size).
test.use({ viewport: { width: 412, height: 915 }, isMobile: true, hasTouch: true, reducedMotion: 'reduce' });

const STAFF_ROUTES = ['/staff', '/staff/attendance', '/staff/members', '/staff/members?q=ro', '/staff/tasks', '/staff/tasks?view=done',
  '/staff/profile', '/staff/upi', '/staff/whatsapp'];

/** Replace demo API methods in the page (Vite serves one shared module instance). */
async function patchAttendanceApi(page: Page, mode: 'lose-response' | 'restore') {
  await page.evaluate(async (m) => {
    const { api } = (await import(/* @vite-ignore */ '/src/lib/api/client.ts')) as { api: { attendance: Record<string, (...a: unknown[]) => Promise<unknown>> } };
    const w = window as unknown as { __realAttendance?: Record<string, (...a: unknown[]) => Promise<unknown>> };
    if (!w.__realAttendance) w.__realAttendance = { checkIn: api.attendance.checkIn!, today: api.attendance.today! };
    const real = w.__realAttendance;
    if (m === 'restore') {
      api.attendance.checkIn = real.checkIn!;
      api.attendance.today = real.today!;
      return;
    }
    // The server records the check-in but the response is lost; confirming also fails (still no network).
    api.attendance.checkIn = async (...args) => { await real.checkIn!(...args); throw new TypeError('Failed to fetch'); };
    api.attendance.today = async () => { throw new TypeError('Failed to fetch'); };
  }, mode);
}

test.describe('staff workspace: accessibility', () => {
  test('axe has no serious/critical violations on any staff screen, and nothing scrolls sideways', async ({ page }) => {
    test.setTimeout(120_000);
    await signIn(page, 'staff');
    for (const path of STAFF_ROUTES) {
      await page.goto(path);
      await settle(page);
      await expectNoSeriousA11yViolations(page, path);
      expect(await hasHorizontalOverflow(page), path).toBe(false);
    }
  });

  test('task cards link to the member with a 44px target', async ({ page }) => {
    await signIn(page, 'staff');
    await page.goto('/staff/tasks');
    const link = page.locator('article').first().getByRole('link').first();
    await expect(link).toBeVisible();
    expect((await link.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44);
  });
});

test.describe('check-in with a flaky network', () => {
  test('an unconfirmed check-in stays locked, then is confirmed automatically when the phone reconnects', async ({ page, context }) => {
    await signIn(page, 'staffNotCheckedIn');
    const hero = page.getByRole('region', { name: /today’s attendance/i });
    const checkIn = hero.getByRole('button', { name: /^check in/i });
    await expect(checkIn).toBeEnabled();

    await patchAttendanceApi(page, 'lose-response');
    await checkIn.click();
    await expect(hero.getByText(/not confirmed yet/i)).toBeVisible();
    // Locked: no second punch while the first one is unknown.
    await expect(checkIn).toBeDisabled();

    // Network comes back: the app re-checks with the server by itself and finds the saved check-in.
    await patchAttendanceApi(page, 'restore');
    await context.setOffline(true);
    await expect(hero.getByText(/you’re offline/i)).toBeVisible();
    await context.setOffline(false);
    await expect(hero.getByText(/check-in saved/i)).toBeVisible();
    await expect(hero.getByRole('button', { name: /^check out/i })).toBeEnabled();

    // The confirmation's OK button is a full-size tap target.
    const ok = hero.getByRole('button', { name: /^ok$/i });
    const box = await ok.boundingBox();
    expect(box?.height ?? 0).toBeGreaterThanOrEqual(44);
    expect(box?.width ?? 0).toBeGreaterThanOrEqual(44);
  });

  test('offline: check-in is disabled and says nothing is stored on the phone', async ({ page, context }) => {
    await signIn(page, 'staffNotCheckedIn');
    const hero = page.getByRole('region', { name: /today’s attendance/i });
    await expect(hero.getByRole('button', { name: /^check in/i })).toBeEnabled();
    await context.setOffline(true);
    await expect(hero.getByRole('button', { name: /^check in/i })).toBeDisabled();
    await expect(hero.getByText(/attendance can’t be recorded until you reconnect/i)).toBeVisible();
    await context.setOffline(false);
    await expect(hero.getByRole('button', { name: /^check in/i })).toBeEnabled();
  });
});

test.describe('staff navigation', () => {
  test('account menu offers the WhatsApp queue only to staff with the permission', async ({ page }) => {
    await signIn(page, 'staff'); // seeded staff do not have send_whatsapp
    await page.getByRole('banner').getByRole('button', { name: 'Account menu' }).click();
    const sheet = page.getByRole('dialog', { name: 'Account' });
    await expect(sheet.getByRole('link', { name: /my profile/i })).toBeVisible();
    await expect(sheet.getByRole('link', { name: /whatsapp queue/i })).toHaveCount(0);
  });

  test('Help in the account menu scrolls to the help section', async ({ page }) => {
    await signIn(page, 'staff');
    await page.getByRole('banner').getByRole('button', { name: 'Account menu' }).click();
    await page.getByRole('dialog', { name: 'Account' }).getByRole('link', { name: /^help$/i }).click();
    await expect(page).toHaveURL(/\/staff\/profile#help$/);
    await expect(page.locator('#help')).toBeInViewport();
  });

  test('member summary shows no finance or health data', async ({ page }) => {
    await signIn(page, 'staff');
    await page.goto('/staff/members?q=rohan');
    await page.getByRole('link', { name: /Rohan Patil/ }).first().click();
    await expect(page.getByRole('heading', { name: /member summary/i })).toBeVisible();
    const text = (await page.locator('main').innerText()).replace(/\s+/g, ' ');
    expect(text).not.toMatch(/₹|balance due|outstanding|invoice|receipt no/i);
    expect(text).not.toMatch(/lower-back tightness|injur|allerg/i);
  });
});
