import { expect, test } from '@playwright/test';
import { SEED, bodyText, callApi, settled, signIn } from './helpers';

// AT-02 / SOP 13 "Health privacy" + AT-10: staff without health permission cannot reach health or
// finance; a member sees only their own data. Assertions use seeded data, not UI copy.

test.describe('AT-02 staff cannot reach health or finance', () => {
  test('staff screens never show health declarations or finance areas', async ({ page }) => {
    await signIn(page, 'staff');

    // No navigation entry to health, payments, invoices or reports for staff.
    for (const name of [/health/i, /payments?/i, /invoices?/i, /reports?/i, /settings/i]) {
      await expect(page.getByRole('link', { name })).toHaveCount(0);
    }

    // Finance URLs bounce back to the staff home.
    for (const path of ['/admin/payments', '/admin/invoices', '/admin/reports', '/member/health']) {
      await page.goto(path);
      await expect(page, `from ${path}`).not.toHaveURL(new RegExp(path.replace(/\//g, '\\/')));
    }

    // Member list and a member summary (Aarav has a health declaration on file) show no health content.
    await page.goto('/staff/members');
    await settled(page);
    const aarav = page.getByText('Aarav Deshmukh').filter({ visible: true }).first();
    await page.getByRole('searchbox').or(page.getByRole('textbox', { name: /search/i })).first().fill('Aarav').catch(() => undefined);
    await expect(aarav).toBeVisible();
    await aarav.click();
    await expect(page).toHaveURL(/\/staff\/members\/[^/]+$/);
    await settled(page);
    await expect(page.getByText(/RG-\d{4}-\d{4}/).filter({ visible: true }).first()).toBeVisible();
    const text = await bodyText(page);
    for (const pattern of SEED.otherMembersHealthText) expect(text, `health text ${pattern}`).not.toMatch(pattern);
    // No invoice or receipt numbers on the staff summary.
    expect(text).not.toMatch(/RG\/(RCP\/)?\d{2}-\d{2}\/\d{5}/);
  });

  test('staff API calls for health declarations are denied', async ({ page }) => {
    await signIn(page, 'staff');
    const members = await callApi(page, "api.members.list({ search: 'Aarav' }).catch(() => ({ items: [] }))");
    // Whether or not staff may list members, reading another member's health declaration must fail.
    const id = (members.value as { items?: Array<{ id: string }> } | null)?.items?.[0]?.id ?? '00000000-0000-4000-8000-000000002001';
    const health = await callApi(page, `api.health.list('${id}')`);
    expect(health.ok).toBe(false);
  });
});

test.describe('AT-02/AT-10 member sees only their own data', () => {
  test('member portal shows own records and no other member', async ({ page }) => {
    await signIn(page, 'member');

    for (const path of ['/member', '/member/membership', '/member/payments', '/member/profile', '/member/health', '/member/notifications']) {
      await page.goto(path);
      await settled(page);
      const text = await bodyText(page);
      for (const other of SEED.otherMemberNames) expect(text, `${path} leaks ${other}`).not.toContain(other);
      for (const pattern of SEED.otherMembersHealthText) expect(text, `${path} leaks health ${pattern}`).not.toMatch(pattern);
    }

    // Own health declaration is visible to the member themself.
    await page.goto('/member/health');
    await settled(page);
    // Own declaration may be shown as text or prefilled in the edit form.
    await expect
      .poll(async () =>
        page.evaluate((src) => {
          const re = new RegExp(src, 'i');
          const values = Array.from(document.querySelectorAll('textarea, input')).map((el) => (el as HTMLInputElement).value);
          return re.test(document.body.innerText) || values.some((v) => re.test(v));
        }, SEED.ownHealthText.source),
      )
      .toBe(true);
  });

  test('member API cannot read another member', async ({ page }) => {
    await signIn(page, 'member');
    // members[0] (Aarav) — uuid(2001) in the demo seed.
    const otherId = '00000000-0000-4000-8000-000000002001';
    expect((await callApi(page, `api.members.get('${otherId}')`)).ok).toBe(false);
    expect((await callApi(page, `api.health.list('${otherId}')`)).ok).toBe(false);
    const own = await callApi(page, 'api.memberPortal.payments()');
    expect(own.ok).toBe(true);
  });
});
