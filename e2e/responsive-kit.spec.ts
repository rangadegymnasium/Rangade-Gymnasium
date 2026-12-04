import { expect, test, type Page } from '@playwright/test';
import { settled, signIn } from './helpers';

// Responsive foundation (UI kit + layouts) at phone / tablet / desktop widths: nothing scrolls sideways and the shared
// components switch layout where they should (DataTable cards, FilterBar sheet, Dialog bottom sheet, Tabs, admin nav).

const MEMBER = '/admin/members/00000000-0000-4000-8000-000000002007';

async function expectNoSidewaysScroll(page: Page, label: string) {
  const { scroll, inner } = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, inner: window.innerWidth }));
  expect(scroll, `${label}: page scrolls sideways (${scroll}px > ${inner}px)`).toBeLessThanOrEqual(inner);
}

async function box(page: Page, selector: string) {
  return page.locator(selector).first().evaluate((el) => {
    const r = el.getBoundingClientRect();
    return { x: r.x, y: r.y, width: r.width, height: r.height, right: r.right, bottom: r.bottom, vw: window.innerWidth, vh: window.innerHeight };
  });
}

for (const width of [360, 768, 1280]) {
  test.describe(`kit @ ${width}px`, () => {
    test.use({ viewport: { width, height: width < 700 ? 780 : 900 } });

    test('admin routes using the kit do not scroll sideways', async ({ page }) => {
      await signIn(page, 'admin');
      for (const route of ['/admin', '/admin/members', `${MEMBER}?tab=payments`, '/admin/payments', '/admin/reports', '/admin/settings', '/admin/audit']) {
        await page.goto(route);
        await settled(page);
        await expectNoSidewaysScroll(page, route);
      }
    });

    test('DataTable: cards below md, table from md', async ({ page }) => {
      await signIn(page, 'admin');
      await page.goto(`${MEMBER}?tab=payments`);
      await settled(page);
      const history = page.getByRole('list', { name: 'Payment history' }).or(page.getByRole('table', { name: 'Payment history' }));
      await expect(history).toBeVisible();
      if (width < 768) {
        await expect(page.getByRole('table', { name: 'Payment history' })).toHaveCount(0);
        const card = page.locator('[data-row-card]').first();
        await expect(card).toBeVisible();
        await expect(card.getByText('Amount', { exact: true })).toBeVisible();
        const b = await box(page, '[data-row-card]');
        expect(b.right).toBeLessThanOrEqual(b.vw);
      } else {
        await expect(page.getByRole('table', { name: 'Payment history' })).toBeVisible();
        await expect(page.locator('[data-row-card]')).toHaveCount(0);
      }
    });

    test('FilterBar: Filters sheet on phones, inline controls from sm', async ({ page }) => {
      await signIn(page, 'admin');
      await page.goto('/admin/members');
      await settled(page);
      const search = page.getByRole('searchbox', { name: 'Search members', exact: true });
      await expect(search).toBeVisible();
      if (width < 640) {
        await expect(page.getByRole('combobox', { name: 'Member status' })).toHaveCount(0);
        const s = await search.boundingBox();
        expect(s!.width).toBeGreaterThan(width - 64); // full width
        await page.getByRole('button', { name: /^Filters/ }).click();
        const sheet = page.getByRole('dialog', { name: 'Filters' });
        await expect(sheet).toBeVisible();
        await sheet.getByRole('combobox', { name: 'Member status' }).selectOption('active');
        await sheet.getByRole('button', { name: 'Show results' }).click();
        await expect(sheet).toBeHidden();
        await expect(page.getByRole('button', { name: 'Filters (1)' })).toBeVisible();
      } else {
        await expect(page.getByRole('combobox', { name: 'Member status' })).toBeVisible();
        await expect(page.getByRole('button', { name: /^Filters/ })).toHaveCount(0);
      }
      await expectNoSidewaysScroll(page, '/admin/members');
    });

    test('Dialog: bottom sheet with full-width stacked footer on phones, centred from sm', async ({ page }) => {
      await signIn(page, 'admin');
      await page.goto('/admin/payments');
      await settled(page);
      await page.getByRole('button', { name: 'Record payment' }).first().click();
      const dialog = page.getByRole('dialog', { name: /record payment/i });
      await expect(dialog).toBeVisible();
      await page.waitForTimeout(400); // open animation
      const d = await dialog.evaluate((el) => {
        const r = el.getBoundingClientRect();
        const footer = el.querySelector('[data-dialog-footer]')?.getBoundingClientRect();
        const btn = el.querySelector('[data-dialog-footer] > *')?.getBoundingClientRect();
        return { top: r.top, bottom: r.bottom, left: r.left, right: r.right, vw: window.innerWidth, vh: window.innerHeight, footerBottom: footer?.bottom ?? null, btnWidth: btn?.width ?? null, footerWidth: footer?.width ?? null };
      });
      expect(d.top).toBeGreaterThanOrEqual(0);
      expect(d.bottom).toBeLessThanOrEqual(d.vh + 1);
      expect(d.right).toBeLessThanOrEqual(d.vw + 1);
      expect(d.footerBottom, 'footer visible without scrolling').not.toBeNull();
      expect(d.footerBottom!).toBeLessThanOrEqual(d.vh + 1);
      if (width < 640) {
        expect(Math.round(d.bottom)).toBe(d.vh); // anchored to the bottom edge
        expect(d.btnWidth!).toBeGreaterThan(d.footerWidth! - 60); // full-width buttons
      } else {
        expect(d.bottom).toBeLessThan(d.vh - 8); // centred, not a sheet
      }
      await page.keyboard.press('Escape');
      await expect(dialog).toBeHidden();
    });

    test('admin navigation: drawer below lg, rail at lg, sidebar from xl', async ({ page }) => {
      await signIn(page, 'admin');
      const aside = page.getByRole('complementary', { name: 'Admin navigation' });
      if (width < 1024) {
        await expect(aside).toBeHidden();
        await page.getByRole('button', { name: 'Open navigation' }).click();
        const drawer = page.getByRole('dialog', { name: 'Rangade Gymnasium' });
        await expect(drawer).toBeVisible();
        await expect(drawer.getByRole('link', { name: 'Members', exact: true })).toBeVisible();
        await page.keyboard.press('Escape');
        await expect(drawer).toBeHidden();
        if (width < 640) {
          await page.getByRole('button', { name: 'Search members' }).click();
          await expect(page.getByRole('searchbox', { name: /search members by name/i })).toBeFocused();
        }
      } else {
        await expect(aside).toBeVisible();
        await expect(aside.getByText('Members', { exact: true })).toBeVisible(); // full sidebar at 1280
      }
      await expectNoSidewaysScroll(page, '/admin');
    });

    test('member shell: tab bar inside the viewport, content column centred', async ({ page }) => {
      await signIn(page, 'member');
      for (const route of ['/member', '/member/payments', '/member/profile']) {
        await page.goto(route);
        await settled(page);
        await expectNoSidewaysScroll(page, route);
        const nav = await box(page, 'nav[aria-label="Primary"] ul');
        expect(nav.x).toBeGreaterThanOrEqual(0);
        expect(nav.right).toBeLessThanOrEqual(nav.vw);
        expect(nav.bottom).toBeLessThanOrEqual(nav.vh);
        const main = await box(page, 'main#main');
        expect(Math.abs(main.x - (main.vw - main.right))).toBeLessThanOrEqual(2); // centred
      }
    });
  });
}

test.describe('kit @ 1024px (landscape tablet)', () => {
  test.use({ viewport: { width: 1024, height: 768 } });
  test('admin sidebar is an icon rail by default and can expand', async ({ page }) => {
    await signIn(page, 'admin');
    const aside = page.getByRole('complementary', { name: 'Admin navigation' });
    await expect(aside).toBeVisible();
    await expect(aside.getByRole('link', { name: 'Members', exact: true })).toBeVisible();
    await expect(aside.getByText('Members', { exact: true })).toHaveCount(0); // icon only
    await aside.getByRole('button', { name: 'Expand navigation' }).click();
    await expect(aside.getByText('Members', { exact: true })).toBeVisible();
    await expectNoSidewaysScroll(page, '/admin');
  });
});

test.describe('kit @ 360px: tabs', () => {
  test.use({ viewport: { width: 360, height: 780 } });
  test('many tabs become a select; the strip keeps the active tab in view', async ({ page }) => {
    await signIn(page, 'admin');
    await page.goto(`${MEMBER}?tab=invoices`);
    await settled(page);
    const select = page.getByRole('combobox', { name: /member detail sections|sections/i }).first();
    if (await select.count()) {
      await expect(select).toHaveValue('invoices');
    } else {
      // Fewer tabs than the select threshold: the active tab is scrolled into view inside the strip.
      const active = page.getByRole('tab', { selected: true });
      const b = await active.boundingBox();
      expect(b!.x).toBeGreaterThanOrEqual(0);
      expect(b!.x + b!.width).toBeLessThanOrEqual(360);
    }
    await expectNoSidewaysScroll(page, 'member detail invoices');
  });
});

test.describe('kit @ 768px: tab strip', () => {
  test.use({ viewport: { width: 768, height: 1024 } });
  test('active tab is scrolled into view and the overflowing side is marked (edge fade)', async ({ page }) => {
    await signIn(page, 'admin');
    await page.goto(`${MEMBER}?tab=activity`);
    await settled(page);
    const list = page.getByRole('tablist', { name: 'Member sections' });
    const active = list.getByRole('tab', { selected: true });
    await expect(active).toBeInViewport({ ratio: 0.95 });
    const overflows = await list.evaluate((el) => el.scrollWidth > el.clientWidth + 2);
    if (overflows) {
      // Scrolled to the last tab: there is more to the left.
      await expect(list).toHaveAttribute('data-overflow-start', 'true');
      await list.evaluate((el) => el.scrollTo({ left: 0 }));
      await expect(list).toHaveAttribute('data-overflow-end', 'true');
    }
    await expectNoSidewaysScroll(page, 'member detail activity');
  });
});
