import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

// TSD 15.1 E2E "exports": admin runs a report and exports it; staff cannot reach reports.

test.describe('reports and exports', () => {
  test('admin exports a report as CSV and PDF', async ({ page }) => {
    await signIn(page, 'admin');
    await page.goto('/admin/reports');
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    // Some report output (table rows or summary figures) is rendered.
    await expect(page.getByRole('table').or(page.getByRole('list')).first()).toBeVisible({ timeout: 15_000 });

    const csv = page.waitForEvent('download');
    await page.getByRole('button', { name: /export csv/i }).click();
    const csvFile = await csv;
    expect(csvFile.suggestedFilename()).toMatch(/\.csv$/i);
    const csvPath = await csvFile.path();
    const { readFileSync } = await import('node:fs');
    const content = readFileSync(csvPath, 'utf8');
    expect(content.split(/\r?\n/).length).toBeGreaterThan(1);

    const pdf = page.waitForEvent('download');
    await page.getByRole('button', { name: /export pdf/i }).click();
    expect((await pdf).suggestedFilename()).toMatch(/\.pdf$/i);
  });

  test('staff cannot open reports', async ({ page }) => {
    await signIn(page, 'staff');
    await page.goto('/admin/reports');
    await expect(page).toHaveURL(/\/staff\/?$/);
  });
});
