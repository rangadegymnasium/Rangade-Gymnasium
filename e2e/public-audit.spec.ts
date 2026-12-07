import { expect, test } from '@playwright/test';
import { callApi, chooseStaffLogin, signIn } from './helpers';
import { expectNoSeriousA11yViolations, hasHorizontalOverflow, settle } from './audit-axe';

// v3 audit: public surface (landing, sign-in, password links, public invoice page).

test.describe('public pages: accessibility', () => {
  // Scroll-reveal cards start transparent until scrolled into view; reduced motion shows them at once so axe
  // checks the real colours (the reveal itself is skipped for reduced-motion users anyway).
  test.use({ reducedMotion: 'reduce' });
  for (const path of ['/', '/login', '/login?mode=forgot', '/reset-password', '/activate-account', '/i/AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA']) {
    test(`axe: ${path}`, async ({ page }) => {
      await page.goto(path);
      await settle(page);
      await expectNoSeriousA11yViolations(page, path);
    });
  }
});

test.describe('landing on phones', () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

  test('does not scroll sideways (contact grid used to widen the page to 441px)', async ({ page }) => {
    await page.goto('/');
    await page.getByRole('region', { name: /come say hello/i }).scrollIntoViewIfNeeded();
    expect(await page.evaluate(() => window.innerWidth)).toBe(390);
    expect(await hasHorizontalOverflow(page)).toBe(false);
  });

  test('reflows with 200% text size', async ({ page }) => {
    await page.goto('/');
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await page.addStyleTag({ content: 'html { font-size: 200% !important; }' });
    await page.waitForTimeout(200);
    expect(await hasHorizontalOverflow(page)).toBe(false);
    await expect(page.getByRole('banner').getByRole('link', { name: /^login$/i })).toBeInViewport();
  });

  test('footer links and the header logo are 44px tap targets with names that include their visible text', async ({ page }) => {
    await page.goto('/');
    const logo = page.getByRole('banner').getByRole('link', { name: /^Rangade.*back to top/i });
    await expect(logo).toBeVisible();
    expect(await logo.getAttribute('aria-label')).toBeNull();
    const footer = page.getByRole('navigation', { name: 'Footer' });
    for (const target of [footer.getByRole('link', { name: 'Member login' }), footer.getByRole('link', { name: 'Download the app' }),
      footer.getByRole('button', { name: 'Privacy notice' }), footer.getByRole('button', { name: 'Terms of use' })]) {
      const box = await target.boundingBox();
      expect(box?.height ?? 0).toBeGreaterThanOrEqual(44);
    }
  });
});

test.describe('landing SEO', () => {
  test('canonical, description and JSON-LD carry only verified facts', async ({ page }) => {
    await page.goto('/');
    await expect(page).toHaveTitle(/Gym in Nalasopara East \| Rangade Gymnasium & Rangade Fitness Point/);
    await expect(page.locator('link[rel="canonical"]')).toHaveAttribute('href', 'https://rangade-gymnasium.vercel.app/');
    await expect(page.locator('meta[name="description"]')).toHaveAttribute('content', /Nalasopara East/);
    const ld = JSON.parse((await page.locator('#gym-jsonld').textContent()) ?? '{}') as { '@graph'?: Array<Record<string, unknown>> };
    const gyms = (ld['@graph'] ?? []).filter((node) => JSON.stringify(node['@type']) === JSON.stringify(['ExerciseGym', 'LocalBusiness']));
    expect(gyms).toHaveLength(2);
    for (const gym of gyms) {
      expect(gym.telephone).toBe('+917385541771');
      expect(gym.address).toMatchObject({ postalCode: '401209', addressRegion: 'Maharashtra', addressCountry: 'IN' });
    }
    // Never invented ratings, reviews, prices or opening hours.
    for (const node of ld['@graph'] ?? []) for (const key of ['aggregateRating', 'review', 'priceRange', 'openingHours', 'openingHoursSpecification']) expect(node).not.toHaveProperty(key);
  });

  test('robots.txt keeps private and one-time-link pages out of search', async ({ request }) => {
    const robots = await (await request.get('/robots.txt')).text();
    for (const path of ['/admin', '/staff', '/member', '/i/', '/reset-password', '/activate-account']) expect(robots).toContain(`Disallow: ${path}`);
    expect(robots).toMatch(/Sitemap: https:\/\/rangade-gymnasium\.vercel\.app\/sitemap\.xml/);
    const sitemap = await (await request.get('/sitemap.xml')).text();
    expect(sitemap).toContain('<loc>https://rangade-gymnasium.vercel.app/</loc>');
    expect(sitemap).not.toMatch(/\/(admin|staff|member|i)\//);
  });

  test('public invoice links are never indexed', async ({ page }) => {
    await page.goto('/i/AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA');
    await expect(page.locator('meta[name="robots"][content*="noindex"]')).toHaveCount(1);
  });
});

test.describe('sign-in copy and controls', () => {
  test('wrong password and unknown email get the same generic answer', async ({ page }) => {
    const messages: string[] = [];
    for (const [email, password] of [['member@rangadegym.in', 'WrongPass1!'], ['nobody-here@example.com', 'WrongPass1!']]) {
      await page.goto('/login');
      await chooseStaffLogin(page);
      await page.getByRole('textbox', { name: /^mobile number or email/i }).fill(email);
      await page.getByRole('textbox', { name: /^password/i }).fill(password);
      await page.getByRole('button', { name: /^sign in/i }).click();
      const notice = page.getByText(/email or password is incorrect/i);
      await expect(notice).toBeVisible();
      messages.push(await notice.innerText());
    }
    expect(messages[0]).toBe(messages[1]);
  });

  test('show-password toggle is a 44px target', async ({ page }) => {
    await page.goto('/login');
    const toggle = page.getByRole('button', { name: /show password/i });
    const box = await toggle.boundingBox();
    expect(box?.width ?? 0).toBeGreaterThanOrEqual(44);
    expect(box?.height ?? 0).toBeGreaterThanOrEqual(44);
    await toggle.click();
    await expect(page.getByRole('button', { name: /hide password/i })).toHaveAttribute('aria-pressed', 'true');
  });
});

test.describe('public invoice page (/i/:token) on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

  test('opens signed out: accessible, one h1, no sideways scroll, PDF downloads', async ({ page }) => {
    await signIn(page, 'admin');
    const created = await callApi(page, `api.invoices.list({ page_size: 1 }).then((p) => api.invoiceShare.create(p.rows[0].id))`);
    expect(created.ok, created.message).toBe(true);
    const token = (created.value as { token: string }).token;
    await callApi(page, 'api.auth.signOut()');

    await page.goto(`/i/${token}`);
    await expect(page.getByRole('article', { name: /^Invoice / })).toBeVisible();
    await expect(page.getByRole('heading', { level: 1 })).toHaveCount(1);
    await expectNoSeriousA11yViolations(page, '/i/<token>');
    expect(await hasHorizontalOverflow(page)).toBe(false);
    const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: /download pdf/i }).click()]);
    expect(download.suggestedFilename()).toMatch(/\.pdf$/);
  });
});

test.describe('stand-alone links are 44px tap targets on phones (responsive inspector RM-01/RM-04)', () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

  test('sign-in legal buttons and landing "Sign in" / WhatsApp links', async ({ page }) => {
    await page.goto('/login');
    for (const name of ['Terms of use', 'Privacy notice']) {
      expect((await page.getByRole('button', { name }).boundingBox())?.height ?? 0, name).toBeGreaterThanOrEqual(44);
    }
    await page.goto('/');
    for (const link of [page.getByRole('link', { name: /^sign in$/i }), page.getByRole('link', { name: /message us on whatsapp/i })]) {
      await link.scrollIntoViewIfNeeded();
      expect((await link.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44);
    }
  });
});
