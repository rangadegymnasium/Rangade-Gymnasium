import { AxeBuilder } from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { settled, signIn } from './helpers';

// v3 admin audit: every admin route is scanned with axe (WCAG 2.1 A/AA) and must have no serious/critical violations,
// no horizontal page overflow on tablet/phone widths, and no console errors.

/** Aditya Rane (demo seed): has memberships, payments and an outstanding balance. */
const MEMBER = '/admin/members/00000000-0000-4000-8000-000000002007';

const ROUTES = [
  '/admin',
  '/admin/members',
  '/admin/members/new',
  MEMBER,
  `${MEMBER}?tab=memberships`,
  `${MEMBER}?tab=health`,
  `${MEMBER}?tab=payments`,
  `${MEMBER}?tab=invoices`,
  `${MEMBER}?tab=notifications`,
  `${MEMBER}?tab=notes`,
  `${MEMBER}?tab=activity`,
  '/admin/memberships',
  '/admin/memberships?tab=followups',
  '/admin/memberships?tab=plans',
  '/admin/payments',
  '/admin/payments/upi',
  '/admin/invoices',
  '/admin/invoices?tab=adjustments',
  '/admin/coupons',
  '/admin/staff',
  '/admin/attendance',
  '/admin/attendance?tab=exceptions',
  '/admin/attendance?tab=monthly',
  '/admin/notifications',
  '/admin/notifications?tab=rules',
  '/admin/notifications?tab=templates',
  '/admin/notifications?tab=pauses',
  '/admin/notifications?tab=status',
  '/admin/whatsapp',
  '/admin/reports',
  '/admin/settings',
  '/admin/settings?section=invoices',
  '/admin/settings?section=attendance',
  '/admin/settings?section=reminders',
  '/admin/settings?section=privacy',
  '/admin/settings?section=upi',
  '/admin/settings?section=whatsapp',
  '/admin/settings?section=website',
  '/admin/settings?section=access',
  '/admin/privacy-requests',
  '/admin/audit',
  '/admin/import',
];

async function seriousViolations(page: Page, include?: string) {
  let builder = new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']);
  if (include) builder = builder.include(include);
  const result = await builder.analyze();
  return result.violations
    .filter((v) => v.impact === 'serious' || v.impact === 'critical')
    .map((v) => `${v.impact} ${v.id}: ${v.nodes.slice(0, 3).map((n) => n.target.join(' ')).join(' | ')}`);
}

function collectConsoleErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('pageerror', (e) => errors.push(e.message));
  return errors;
}

test.describe('admin accessibility (axe, WCAG 2.1 AA)', () => {
  test.describe.configure({ timeout: 240_000 });

  // Batches of routes (one sign-in each) so a slow machine doesn't blow a single test's budget.
  const BATCH = 8;
  for (let start = 0; start < ROUTES.length; start += BATCH) {
    const batch = ROUTES.slice(start, start + BATCH);
    test(`admin routes ${start + 1}–${start + batch.length}: no serious/critical axe violations and no console errors`, async ({ page }) => {
      const errors = collectConsoleErrors(page);
      await signIn(page, 'admin');
      const failures: string[] = [];
      for (const route of batch) {
        errors.length = 0;
        await page.goto(route);
        await settled(page);
        await page.waitForTimeout(400); // let charts/tabs finish their first paint
        for (const v of await seriousViolations(page)) failures.push(`${route} → ${v}`);
        for (const e of errors) failures.push(`${route} → console: ${e}`);
      }
      expect(failures, failures.join('\n')).toEqual([]);
    });
  }

  test('admin dialogs have no serious or critical axe violations', async ({ page }) => {
    await signIn(page, 'admin');
    const cases: Array<[string, RegExp]> = [
      ['/admin/payments', /^record payment$/i],
      ['/admin/memberships', /^new membership$/i],
      ['/admin/coupons', /^new coupon$/i],
      ['/admin/staff', /^add staff$/i],
      ['/admin/staff', /^suspend suresh kadam$/i],
      ['/admin/attendance', /^add entry$/i],
      ['/admin/privacy-requests', /^log a request$/i],
      ['/admin/payments/upi', /^new desk order$/i],
    ];
    const failures: string[] = [];
    for (const [route, name] of cases) {
      await page.goto(route);
      await settled(page);
      await page.getByRole('button', { name }).first().click();
      await expect(page.getByRole('dialog').or(page.getByRole('alertdialog')).last()).toBeVisible();
      await page.waitForTimeout(300); // open animation
      for (const v of await seriousViolations(page, '[role=dialog],[role=alertdialog]')) failures.push(`${route} ${name} → ${v}`);
      await page.keyboard.press('Escape');
    }
    expect(failures, failures.join('\n')).toEqual([]);
  });

  for (const width of [1024, 768, 390, 320]) {
    test(`no horizontal page overflow at ${width}px`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
      await signIn(page, 'admin');
      const overflowing: string[] = [];
      for (const route of ROUTES) {
        await page.goto(route);
        await settled(page);
        await page.waitForTimeout(300);
        const { scroll, client } = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, client: document.documentElement.clientWidth }));
        if (scroll > client + 1) overflowing.push(`${route}: ${scroll}px > ${client}px`);
      }
      expect(overflowing, overflowing.join('\n')).toEqual([]);
    });
  }
});
