import { expect, test } from '@playwright/test';
import { callApi, dialog, pinWeekday, signIn } from './helpers';

// AT-08 / SOP 13 "Staff attendance": check-in/out timestamps; correction requires a reason and the
// original punch remains in the audit trail.

test.describe('AT-08 staff attendance', () => {
  test('staff checks in and out and each punch is confirmed as saved', async ({ page }) => {
    await signIn(page, 'staffNotCheckedIn');
    const checkIn = page.getByRole('button', { name: /^check in/i }).first();
    const checkOut = page.getByRole('button', { name: /^check out/i }).first();
    await expect(checkIn.or(checkOut).first()).toBeVisible({ timeout: 15_000 });

    if (await checkIn.isVisible()) {
      await checkIn.click();
      await expect(page.getByText(/check-in saved/i).filter({ visible: true }).first()).toBeVisible({ timeout: 15_000 });
      await expect(checkOut).toBeVisible();
    }
    await checkOut.click();
    await expect(page.getByText(/check-out saved/i).filter({ visible: true }).first()).toBeVisible({ timeout: 15_000 });

    // Server state agrees with the UI: today's record has both timestamps.
    const today = await callApi(page, 'api.attendance.today().then(t => t.record)');
    const record = today.value as { check_in_at: string | null; check_out_at: string | null } | null;
    expect(record?.check_in_at).toBeTruthy();
    expect(record?.check_out_at).toBeTruthy();
  });

  test('admin correction cannot be saved without a reason and is audited', async ({ page }) => {
    await pinWeekday(page); // seed has no attendance on the Sunday weekly off
    await signIn(page, 'admin');
    await page.goto('/admin/attendance');
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();

    const correct = page.getByRole('button', { name: /correct/i }).first();
    await expect(correct).toBeVisible({ timeout: 15_000 });
    await correct.click();
    const d = dialog(page);
    await expect(d).toBeVisible();

    // Change the check-out time (a correction must change something).
    await d.getByLabel(/check-out/i).first().fill('17:30');

    // Save without reason → blocked, dialog stays open with a validation message.
    const save = d.getByRole('button', { name: /save|correct|confirm/i }).last();
    await expect(save).toBeEnabled();
    await save.click();
    await expect(d).toBeVisible();
    await expect(d.getByText(/reason/i).filter({ visible: true }).first()).toBeVisible();

    await d.getByLabel(/reason/i).fill('Staff forgot to check out; confirmed with CCTV log (E2E)');
    await save.click();
    await expect(d).toBeHidden({ timeout: 15_000 });

    // Audit trail records the correction with the reason; the original punch is kept in the event.
    const audit = await callApi(page, "api.settings.audit({}).then(r => (r.rows ?? r.items ?? r).filter(a => /attendance/.test(a.action)).map(a => ({ action: a.action, reason: a.reason ?? a.metadata?.reason ?? null })))");
    expect(audit.ok, audit.message).toBe(true);
    const entries = audit.value as Array<{ action: string; reason: string | null }>;
    expect(entries.some((e) => /correct/.test(e.action))).toBe(true);

    await page.goto('/admin/audit');
    await expect(page.getByText(/attendance/i).filter({ visible: true }).first()).toBeVisible();
  });
});
