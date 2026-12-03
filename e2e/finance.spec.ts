import { expect, test, type Page } from '@playwright/test';
import { callApi, dialog, signIn } from './helpers';

// AT-09 / SOP 13 "Invoice": payment recorded, receipt numbered and downloadable as PDF;
// DSD 13 "finalised invoice cannot be silently edited": cancellation needs a reason.

const RECEIPT_NO = /[A-Z0-9]{2,10}\/RCP\/\d{2}-\d{2}\/\d{5}/;

async function findOutstandingMembership(page: Page) {
  const res = await callApi(
    page,
    `api.memberships.list({ page_size: 200 }).then(r => (r.rows ?? r.items ?? []).filter(m => m.outstanding_minor > 0 && m.invoice).map(m => ({ id: m.id, member: m.member_name, code: m.member_code, outstanding: m.outstanding_minor })))`,
  );
  expect(res.ok, res.message).toBe(true);
  const rows = res.value as Array<{ id: string; member: string; code: string; outstanding: number }>;
  expect(rows.length, 'seed has a membership with an outstanding balance').toBeGreaterThan(0);
  return rows[0]!;
}

async function findCancellableInvoice(page: Page) {
  const res = await callApi(
    page,
    `api.invoices.list({ page_size: 200 }).then(r => (r.rows ?? r.items ?? []).filter(i => i.status === 'finalised' && !i.amount_paid_minor).map(i => ({ id: i.id, no: i.invoice_no })))`,
  );
  expect(res.ok, res.message).toBe(true);
  const rows = res.value as Array<{ id: string; no: string }>;
  expect(rows.length, 'seed has a finalised unpaid invoice').toBeGreaterThan(0);
  return rows[0]!;
}

test.describe('AT-09 payments, receipts and invoices', () => {
  test.beforeEach(async ({ page }) => {
    await signIn(page, 'admin');
  });

  test('record a part payment, get a numbered receipt and download its PDF', async ({ page }) => {
    const target = await findOutstandingMembership(page);
    await page.goto('/admin/payments');
    await page.getByRole('button', { name: /record payment/i }).first().click();
    const d = dialog(page);
    await expect(d).toBeVisible();

    await d.getByRole('combobox', { name: /member/i }).fill(target.code ?? target.member);
    await d.getByRole('option').filter({ hasText: target.member }).first().click();
    const cycle = d.getByLabel(/billing cycle|membership/i).and(d.locator('select'));
    await expect(cycle).toBeVisible();
    await cycle.selectOption(target.id);

    // Validation: empty amount is rejected inline, nothing recorded.
    await d.getByRole('button', { name: /^record payment/i }).click();
    await expect(d.getByText(/amount|required|enter/i).filter({ visible: true }).first()).toBeVisible();

    await d.getByLabel(/amount/i).fill('1');
    await d.getByRole('radio', { name: /cash/i }).check().catch(() => undefined);
    await d.getByRole('button', { name: /^record payment/i }).click();

    const done = dialog(page);
    await expect(done.getByText(RECEIPT_NO).filter({ visible: true }).first()).toBeVisible({ timeout: 15_000 });

    const download = page.waitForEvent('download');
    await done.getByRole('button', { name: /download receipt/i }).click();
    const file = await download;
    expect(file.suggestedFilename()).toMatch(/\.pdf$/i);

    await done.getByRole('button', { name: /^done$/i }).click();
    await expect(page.getByText(RECEIPT_NO).filter({ visible: true }).first()).toBeVisible();
  });

  test('cancelling a finalised invoice requires a reason', async ({ page }) => {
    const invoice = await findCancellableInvoice(page);
    await page.goto(`/admin/invoices?q=${encodeURIComponent(invoice.no)}`);
    await page.getByText(invoice.no, { exact: true }).filter({ visible: true }).first().click();

    await page.getByRole('button', { name: /cancel invoice/i }).first().click();
    const confirm = page.getByRole('alertdialog').or(page.getByRole('dialog').filter({ hasText: /reason/i })).last();
    await expect(confirm).toBeVisible();

    // No reason → still open and invoice not cancelled.
    await confirm.getByRole('button', { name: /cancel invoice/i }).click();
    await expect(confirm).toBeVisible();
    const stillFinal = await callApi(page, `api.invoices.get('${invoice.id}').then(i => i.status)`);
    expect(stillFinal.value).toBe('finalised');

    await confirm.getByRole('textbox').first().fill('Duplicate invoice raised in error during E2E test');
    await confirm.getByRole('button', { name: /cancel invoice/i }).click();
    await expect.poll(async () => (await callApi(page, `api.invoices.get('${invoice.id}').then(i => i.status)`)).value).toBe('cancelled');
    await expect(page.getByText(/cancelled/i).filter({ visible: true }).first()).toBeVisible();
  });
});
