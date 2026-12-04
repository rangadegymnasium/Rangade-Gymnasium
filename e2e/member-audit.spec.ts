import { expect, test } from '@playwright/test';
import { callApi, signIn } from './helpers';
import { expectNoSeriousA11yViolations, hasHorizontalOverflow, settle } from './audit-axe';

// v3 audit: member portal on a phone (390x844).
test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, reducedMotion: 'reduce' });

const MEMBER_ROUTES = ['/member', '/member/membership', '/member/payments', '/member/payments?tab=invoices', '/member/profile',
  '/member/health', '/member/notifications', '/member/support', '/member/buy'];

test.describe('member portal: accessibility', () => {
  test('axe has no serious/critical violations on any member screen, and nothing scrolls sideways', async ({ page }) => {
    test.setTimeout(120_000);
    await signIn(page, 'member');
    for (const path of MEMBER_ROUTES) {
      await page.goto(path);
      await settle(page);
      await expectNoSeriousA11yViolations(page, path);
      expect(await hasHorizontalOverflow(page), path).toBe(false);
    }
  });

  test('shell controls are named from their visible text (no mismatching aria-label)', async ({ page }) => {
    await signIn(page, 'member');
    const banner = page.getByRole('banner');
    const home = banner.getByRole('link', { name: /^Rangade Member home/ });
    await expect(home).toBeVisible();
    expect(await home.getAttribute('aria-label')).toBeNull();
    const account = banner.getByRole('button', { name: 'Account menu' });
    expect(await account.getAttribute('aria-label')).toBeNull();
    await account.click();
    await expect(page.getByRole('dialog', { name: 'Account' })).toBeVisible();
  });
});

test.describe('buy / renew with a coupon', () => {
  test('cannot create the order while the coupon is still being checked, or with a coupon that does not apply', async ({ page }) => {
    await signIn(page, 'member');
    await page.goto('/member/buy');
    await page.getByRole('radio', { name: /^Monthly · ₹1,500/ }).check();
    const coupon = page.getByRole('textbox', { name: /coupon code/i });
    const submit = page.getByRole('button', { name: /continue to pay by upi/i });

    // Submit inside the 400 ms debounce: previously this created a full-price order without the coupon.
    await coupon.fill('RENEW500');
    await submit.click();
    await expect(page.getByText(/coupon hasn’t been confirmed yet/i)).toBeVisible();
    await expect(page).toHaveURL(/\/member\/buy$/);

    // A code the server rejects must be cleared or fixed first.
    await coupon.fill('NOSUCHCODE');
    await expect(page.getByText(/cannot be applied|not found|isn’t valid|not valid|doesn’t exist|does not exist/i).first()).toBeVisible();
    await submit.click();
    await expect(page.getByText(/This coupon can’t be used/i)).toBeVisible();
    await expect(page).toHaveURL(/\/member\/buy$/);

    // A valid, settled coupon goes through and is priced by the server.
    await coupon.fill('RENEW500');
    await expect(page.getByText(/RENEW500.*applied/)).toBeVisible();
    await submit.click();
    await expect(page).toHaveURL(/\/member\/upi\/[0-9a-f-]+$/);
    await expect(page.getByText(/Discount \(RENEW500\)/)).toBeVisible();
  });

  test('UPI flow on a phone: order, resume from Home, submit UTR, Home shows awaiting verification', async ({ page }) => {
    await signIn(page, 'member');
    await page.goto('/member/buy');
    await page.getByRole('radio', { name: /^Monthly · ₹1,500/ }).check();
    await page.getByRole('button', { name: /continue to pay by upi/i }).click();
    await expect(page).toHaveURL(/\/member\/upi\//);
    await page.getByRole('link', { name: /^Home$/ }).click();
    await expect(page.getByRole('link', { name: /finish your upi payment/i })).toBeVisible();
    await page.getByRole('link', { name: /finish your upi payment/i }).click();
    await page.getByRole('textbox', { name: /UTR/i }).fill('412345678901');
    await page.getByRole('button', { name: /submit UTR/i }).click();
    await expect(page.getByText(/Awaiting verification/).first()).toBeVisible();
    await page.getByRole('link', { name: /^Home$/ }).click();
    await expect(page.getByRole('link', { name: /awaiting verification/i })).toBeVisible();
  });
});

test.describe('profile', () => {
  test('email cannot be the preferred channel without an email address', async ({ page }) => {
    await signIn(page, 'member');
    await page.goto('/member/profile');
    const email = page.getByRole('textbox', { name: /^email/i });
    if (!(await email.inputValue())) await email.fill('rohan@example.com');
    await page.getByRole('radio', { name: /^email$/i }).check();
    await email.fill('');
    await page.getByRole('button', { name: /save contact details/i }).click();
    await expect(page.getByText(/add an email address, or choose another preferred channel/i)).toBeVisible();
  });
});

test.describe('double taps', () => {
  /** Clicks a button several times in the same task, like a double tap on a busy phone (before React re-renders). */
  async function burstClick(page: import('@playwright/test').Page, name: RegExp, times = 3) {
    await page.evaluate(({ source, flags, n }) => {
      const re = new RegExp(source, flags);
      const button = [...document.querySelectorAll('button')].find((b) => re.test(b.textContent ?? ''));
      if (!button) throw new Error(`no button ${re}`);
      for (let i = 0; i < n; i += 1) button.click();
    }, { source: name.source, flags: name.flags, n: times });
  }

  test('a burst of taps creates one UPI order and sends the UTR once', async ({ page }) => {
    await signIn(page, 'member');
    const orders = () => callApi(page, 'api.upi.list({ page_size: 50 }).then((p) => p.rows.length)').then((r) => r.value as number);
    const before = await orders();
    await page.goto('/member/buy');
    await page.getByRole('radio', { name: /^Monthly · ₹1,500/ }).check();
    await burstClick(page, /continue to pay by upi/i);
    await expect(page).toHaveURL(/\/member\/upi\//);
    await page.waitForTimeout(500);
    expect(await orders()).toBe(before + 1);

    await page.getByRole('textbox', { name: /UTR/i }).fill('412345678901');
    await page.evaluate(async () => {
      const { api } = (await import(/* @vite-ignore */ '/src/lib/api/client.ts')) as { api: { upi: { submitUtr: (...a: unknown[]) => Promise<unknown> } } };
      const real = api.upi.submitUtr.bind(api.upi);
      (window as unknown as { __utrCalls: number }).__utrCalls = 0;
      api.upi.submitUtr = (...a) => { (window as unknown as { __utrCalls: number }).__utrCalls += 1; return real(...a); };
    });
    await burstClick(page, /submit UTR/i);
    await expect(page.getByText(/Awaiting verification/).first()).toBeVisible();
    expect(await page.evaluate(() => (window as unknown as { __utrCalls: number }).__utrCalls)).toBe(1);
  });

  test('a burst of taps saves one new health declaration version', async ({ page }) => {
    await signIn(page, 'member');
    await page.goto('/member/health');
    const versions = page.getByRole('region', { name: /version history/i }).getByRole('listitem');
    await expect(versions.first()).toBeVisible();
    const before = await versions.count();
    await page.getByRole('textbox', { name: /^injuries/i }).fill('Mild knee pain on squats');
    await page.getByText(/I confirm this information is accurate/).click();
    await burstClick(page, /save new version|submit declaration/i);
    await expect(page.getByText(/saved as version/i)).toBeVisible();
    await page.waitForTimeout(500);
    await expect(versions).toHaveCount(before + 1);
  });
});

test('payments "Contact the gym" link and UPI "Copy UPI ID" are 44px targets (RM-02/RM-03)', async ({ page }) => {
  await signIn(page, 'member');
  await page.goto('/member/payments');
  expect((await page.getByRole('link', { name: 'Contact the gym' }).boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44);
  await page.goto('/member/buy');
  await page.getByRole('radio', { name: /^Monthly · ₹1,500/ }).check();
  await page.getByRole('button', { name: /continue to pay by upi/i }).click();
  const copy = await page.getByRole('button', { name: 'Copy UPI ID' }).boundingBox();
  expect(copy?.width ?? 0).toBeGreaterThanOrEqual(44);
  expect(copy?.height ?? 0).toBeGreaterThanOrEqual(44);
});
