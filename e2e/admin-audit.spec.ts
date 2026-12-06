import { expect, test, type Page } from '@playwright/test';
import { callApi, dialog, pinWeekday, settled, signIn } from './helpers';

// v3 admin audit regressions. Navigation inside a test uses in-app links (not page.goto) where the bug was a stale
// TanStack Query cache, because a full reload starts with an empty cache and would hide it.

async function nav(page: Page, group: RegExp | null, link: RegExp) {
  const sidebar = page.getByRole('navigation', { name: 'Primary' }).first();
  if (group) {
    const toggle = sidebar.getByRole('button', { name: group });
    if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click();
  }
  await sidebar.getByRole('link', { name: link }).click();
  await settled(page);
}

test.describe('admin audit regressions', () => {
  test('record payment: "balance after payment" is the balance before minus the amount (not counted twice)', async ({ page }) => {
    await signIn(page, 'admin');
    await page.goto('/admin/payments?action=record');
    const d = dialog(page);
    await d.getByRole('combobox', { name: /member/i }).fill('Aditya Rane');
    await page.getByRole('option', { name: /Aditya Rane/ }).first().click();
    await expect(d.getByText(/Outstanding/).first()).toBeVisible();
    await expect(d).toContainText('balance ₹2,500');
    await d.getByRole('textbox', { name: /amount received/i }).fill('1000');
    await d.getByRole('button', { name: /^record payment$/i }).click();
    await expect(d.getByRole('heading', { name: /payment recorded/i })).toBeVisible();
    // Wait for the invalidated billing-cycle query to refetch (it used to be subtracted from the refreshed balance).
    await page.waitForTimeout(800);
    await expect(d).toContainText(/Balance after payment\s*₹1,500/i);
  });

  test('closing a dialog returns keyboard focus to the button that opened it', async ({ page }) => {
    await pinWeekday(page); // seed has no attendance on the Sunday weekly off
    await signIn(page, 'admin');
    await page.goto('/admin/attendance');
    await settled(page);
    const trigger = page.getByRole('button', { name: /^correct attendance for/i }).first();
    await trigger.focus();
    await page.keyboard.press('Enter');
    await expect(dialog(page)).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(dialog(page)).toHaveCount(0);
    await expect(trigger).toBeFocused();
  });

  test('timestamps show the IST calendar date even when the browser is in another timezone', async ({ browser }) => {
    const context = await browser.newContext({ timezoneId: 'America/Los_Angeles', locale: 'en-IN' });
    const page = await context.newPage();
    // The app stores a received date as 12:00 IST (06:30 UTC) — still the previous calendar day in Los Angeles.
    await signIn(page, 'admin');
    const memberships = await callApi(page, `api.members.list({ search: 'Ishita Kulkarni', page_size: 5 }).then(r => api.memberships.forMember(r.rows[0].id).then(ms => ({ member: r.rows[0].id, ms: ms.filter(m => m.outstanding_minor > 0).map(m => m.id) })))`);
    const { member, ms } = memberships.value as { member: string; ms: string[] };
    const recorded = await callApi(page, `api.payments.record({ member_id: '${member}', membership_id: '${ms[0]}', amount_minor: 10000, mode: 'cash', received_at: '2026-11-20T06:30:00.000Z' })`);
    expect(recorded.ok, recorded.message).toBe(true);
    const receipt = (recorded.value as { receipt_no: string }).receipt_no;
    // Flag it so it appears in the "Needs your review" card, which shows the received date.
    const flagged = await callApi(page, `api.payments.list({ search: '${receipt}', status: 'all' }).then(r => api.payments.flagDispute(r.rows[0].id, 'Bank says this did not arrive'))`);
    expect(flagged.ok, flagged.message).toBe(true);
    await page.goto('/admin/payments');
    await settled(page);
    const review = page.getByText(receipt).first();
    await expect(review).toContainText('20 Nov 2026');
    await expect(review).not.toContainText('19 Nov 2026');
    await context.close();
  });

  test('logging a privacy request updates the dashboard count straight away', async ({ page }) => {
    await signIn(page, 'admin');
    await settled(page);
    const tile = page.getByRole('link', { name: /open privacy requests/i });
    const before = Number(((await tile.innerText()).match(/requests\s*(\d+)/i) ?? [])[1]);
    expect(Number.isFinite(before)).toBe(true);

    await nav(page, null, /^privacy requests$/i);
    await page.getByRole('button', { name: /^log a request$/i }).click();
    const d = dialog(page);
    await d.getByRole('searchbox', { name: /search member/i }).fill('Rohan');
    await d.getByText(/Rohan Patil/).first().click();
    await d.getByRole('combobox', { name: /request type/i }).selectOption('access');
    await d.getByRole('textbox', { name: /what the member asked for/i }).fill('Please send me a copy of my data.');
    await d.getByRole('button', { name: /log request/i }).click();
    await expect(page.getByText(/privacy request logged/i).first()).toBeVisible();

    await nav(page, null, /^dashboard$/i);
    await expect(page.getByRole('link', { name: /open privacy requests/i })).toContainText(String(before + 1));
  });

  test('after merging, the kept record shows the merge without a reload (no stale cache)', async ({ page }) => {
    await signIn(page, 'admin');
    // View the record that will be kept first, so its queries are cached.
    await nav(page, null, /^members$/i);
    await page.getByRole('searchbox', { name: /search members/i }).first().fill('Aarav Deshmukh');
    await page.getByRole('link', { name: /^Aarav Deshmukh/ }).first().click();
    await page.getByRole('tab', { name: /activity/i }).click();
    await settled(page);
    await expect(page.getByRole('tabpanel')).not.toContainText(/merged/i);

    // Open the duplicate and merge it into the kept record.
    await page.getByRole('link', { name: /^members$/i }).first().click();
    await page.getByRole('searchbox', { name: /search members/i }).first().fill('Aarav D. (enquiry)');
    await page.getByRole('link', { name: /Aarav D\. \(enquiry\)/ }).first().click();
    await settled(page);
    await page.getByRole('button', { name: /more actions/i }).click();
    await page.getByRole('menuitem', { name: /merge duplicate record/i }).click();
    const d = dialog(page);
    await d.getByText('Aarav Deshmukh').first().click();
    await d.getByRole('checkbox').check();
    await d.getByRole('textbox', { name: /reason/i }).fill('Same person, registered twice at the desk');
    await d.getByRole('button', { name: /merge records/i }).click();
    await expect(page.getByText(/records merged/i).first()).toBeVisible();

    await page.getByRole('tab', { name: /activity/i }).click();
    await expect(page.getByRole('tabpanel')).toContainText(/merged/i);
  });

  test('desk UPI order: the UTR toast does not imply the payment is confirmed; verifying refreshes the member page', async ({ page }) => {
    await signIn(page, 'admin');
    // Cache the member's memberships tab first.
    await nav(page, null, /^members$/i);
    await page.getByRole('searchbox', { name: /search members/i }).first().fill('Aarav Deshmukh');
    await page.getByRole('link', { name: /^Aarav Deshmukh/ }).first().click();
    await page.getByRole('tab', { name: /memberships/i }).click();
    await settled(page);
    const before = await page.getByRole('tabpanel').getByText(/Monthly/).count();

    await nav(page, /payments & invoices/i, /^UPI verification$/i);
    await page.getByRole('button', { name: /new desk order/i }).click();
    const desk = dialog(page);
    await desk.getByRole('textbox', { name: /find the member/i }).fill('Aarav Deshmukh');
    await desk.getByRole('button', { name: /Aarav Deshmukh/ }).or(desk.getByText('Aarav Deshmukh')).first().click();
    await desk.getByRole('radio', { name: /^Monthly · ₹1,500/ }).check();
    await desk.getByRole('button', { name: /create order and show qr/i }).click();
    await desk.getByRole('textbox', { name: /UTR/i }).fill('612345678901');
    await desk.getByRole('button', { name: /save utr for verification/i }).click();
    await expect(page.getByText(/not paid yet/i).first()).toBeVisible();
    await expect(page.getByText(/your payment will be confirmed/i)).toHaveCount(0);
    await page.keyboard.press('Escape');

    const row = page.getByRole('row', { name: /612345678901/ });
    await row.getByRole('button', { name: /^verify$/i }).click();
    const verify = dialog(page);
    for (const box of await verify.getByRole('checkbox').all()) await box.check();
    await verify.getByRole('button', { name: /verify and record payment/i }).click();
    await expect(page.getByText(/payment verified/i).first()).toBeVisible();

    await nav(page, null, /^members$/i);
    await page.getByRole('searchbox', { name: /search members/i }).first().fill('Aarav Deshmukh');
    await page.getByRole('link', { name: /^Aarav Deshmukh/ }).first().click();
    await page.getByRole('tab', { name: /memberships/i }).click();
    await expect.poll(() => page.getByRole('tabpanel').getByText(/Monthly/).count(), { timeout: 3_000 }).toBeGreaterThan(before);
  });

  test('sidebar marks only "UPI verification" as current on the UPI page', async ({ page }) => {
    await signIn(page, 'admin');
    await page.goto('/admin/payments/upi');
    const sidebar = page.getByRole('navigation', { name: 'Primary' }).first();
    await expect(sidebar.getByRole('link', { name: /^UPI verification$/ })).toHaveAttribute('aria-current', 'page');
    await expect(sidebar.getByRole('link', { name: /^Payments$/ })).not.toHaveAttribute('aria-current', 'page');
    await expect(sidebar.getByRole('link', { name: /^Payments$/ })).not.toHaveClass(/bg-brand/);
  });
});
