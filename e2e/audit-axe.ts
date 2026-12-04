import AxeBuilder from '@axe-core/playwright';
import { expect, type Page } from '@playwright/test';

/**
 * axe scan of the current page; fails on serious/critical violations (WCAG 2.1 A/AA + best practice).
 * The dev-only demo banner is excluded (it never ships in production builds).
 */
export async function expectNoSeriousA11yViolations(page: Page, label = page.url()) {
  const result = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'best-practice'])
    .exclude('[role="note"]')
    .analyze();
  const serious = result.violations
    .filter((v) => v.impact === 'serious' || v.impact === 'critical')
    .map((v) => `${v.impact} ${v.id}: ${v.nodes.slice(0, 3).map((n) => n.target.join(' ')).join(' | ')}`);
  expect(serious, `axe serious/critical violations on ${label}`).toEqual([]);
}

/** Document scroll width vs. viewport: true when the page scrolls sideways. */
export async function hasHorizontalOverflow(page: Page): Promise<boolean> {
  return page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
}

/** Wait for route content (skeletons/spinners gone) before scanning. */
export async function settle(page: Page) {
  await expect(page.locator('main').first()).toBeVisible({ timeout: 20_000 });
  await expect(page.locator('[aria-busy="true"], [role="status"] .skeleton')).toHaveCount(0, { timeout: 20_000 }).catch(() => undefined);
  await page.waitForTimeout(300);
}
