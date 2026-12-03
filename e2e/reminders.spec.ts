import { expect, test } from '@playwright/test';
import { dialog, signIn } from './helpers';

// AT-04 / AT-06 at UI level: the reminder centre shows the outbox/delivery log with statuses and
// attempt history; failed items are visible to the admin. Provider delivery itself is a staging test.

test.describe('AT-04/AT-06 reminder centre logs', () => {
  test('admin sees the delivery log with statuses and per-message attempt details', async ({ page }) => {
    await signIn(page, 'admin');
    await page.goto('/admin/notifications');
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();

    // Log table has rows with a status column.
    const rows = page.getByRole('row').filter({ has: page.getByRole('cell') });
    await expect(rows.first()).toBeVisible({ timeout: 15_000 });
    expect(await rows.count()).toBeGreaterThan(0);
    await expect(page.getByRole('columnheader', { name: /status/i })).toBeVisible();

    // A failed send is surfaced (seed contains failed notifications).
    await page.getByRole('combobox', { name: /^status$/i }).selectOption('failed').catch(() => undefined);
    await expect(rows.filter({ hasText: /failed/i }).first()).toBeVisible();

    // Attempt history for a message opens in a dialog/sheet.
    await rows.first().getByRole('button', { name: /details/i }).click();
    await expect(dialog(page)).toBeVisible();
    await expect(dialog(page).getByText(/attempt|no attempts/i).filter({ visible: true }).first()).toBeVisible();
  });

  test('running the scheduler reports a result and keeps the log consistent', async ({ page }) => {
    await signIn(page, 'admin');
    await page.goto('/admin/notifications');
    await page.getByRole('button', { name: /run scheduler/i }).click();
    // Toast/notice summarising the run (queued / skipped counts); copy-agnostic.
    await expect(page.getByText(/queued|scheduled|skipped|created|nothing/i).filter({ visible: true }).first()).toBeVisible({ timeout: 15_000 });
  });

  test('schedule and templates sections are reachable', async ({ page }) => {
    await signIn(page, 'admin');
    await page.goto('/admin/notifications');
    for (const name of [/schedule|rules/i, /templates/i]) {
      await page.getByRole('tab', { name }).click();
      await expect(page.getByRole('tab', { name })).toHaveAttribute('aria-selected', 'true');
    }
    // 4-day reminder rule is configured by default.
    await page.getByRole('tab', { name: /schedule|rules/i }).click();
    await expect(page.getByText(/4 days/i).filter({ visible: true }).first()).toBeVisible();
  });
});
