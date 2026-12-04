import { expect, test } from '@playwright/test';
import { callApi, signIn } from './helpers';

// AT-10 / SOP 13 "Role access": each role reaches only its own area. Client guards are UX only;
// the API-level checks below exercise the demo adapter's permission layer (RLS/RPC on Supabase is covered by SQL tests).

test.describe('AT-10 role route guards', () => {
  test('signed-out visitor is sent to login from every protected area', async ({ page }) => {
    for (const path of ['/admin', '/admin/payments', '/staff', '/member', '/member/payments']) {
      await page.goto(path);
      await expect(page, `from ${path}`).toHaveURL(/\/login/);
    }
  });

  test('member cannot open admin or staff areas', async ({ page }) => {
    await signIn(page, 'member');
    for (const path of ['/admin', '/admin/members', '/admin/payments', '/admin/settings', '/staff', '/staff/members']) {
      await page.goto(path);
      await expect(page, `from ${path}`).toHaveURL(/\/member\/?$/);
    }
  });

  test('staff cannot open the admin area', async ({ page }) => {
    await signIn(page, 'staff');
    for (const path of ['/admin', '/admin/members', '/admin/invoices', '/admin/reports', '/admin/audit', '/admin/settings']) {
      await page.goto(path);
      await expect(page, `from ${path}`).toHaveURL(/\/staff\/?$/);
    }
  });

  test('admin cannot open the member portal', async ({ page }) => {
    await signIn(page, 'admin');
    await page.goto('/member');
    await expect(page).toHaveURL(/\/admin\/?$/);
  });

  test('API rejects admin-only actions for staff and member sessions', async ({ page }) => {
    await signIn(page, 'staff');
    for (const expr of [
      "api.settings.gym().then(() => api.settings.audit({}))",
      "api.reports.exportCsv('collections', {})",
      "api.staff.create({ full_name: 'X', phone: '9800000000', email: 'x@example.test', designation: 'X', joining_date: '2026-01-01', create_login: true, password: 'StaffPass123' })",
    ]) {
      const result = await callApi(page, expr);
      expect(result.ok, `staff: ${expr}`).toBe(false);
    }

    await callApi(page, 'api.auth.signOut()');
    await signIn(page, 'member');
    for (const expr of ["api.members.list({})", "api.payments.list({})", "api.invoices.list({})", "api.attendance.daily('2026-01-01')"]) {
      const result = await callApi(page, expr);
      expect(result.ok, `member: ${expr}`).toBe(false);
    }
  });
});
