import { expect, test, type Page } from '@playwright/test';
import { callApi, dialog, signIn } from './helpers';

// Owner decisions 4 + 5: UPI dynamic-QR orders confirmed only by admin verification; coupons priced by the server.

const UTR = '412345678901';

async function switchUser(page: Page, role: 'admin' | 'member' | 'staff') {
  await callApi(page, 'api.auth.signOut()');
  await signIn(page, role);
}

test.describe('UPI orders and coupons', () => {
  test('member renews with a coupon, submits a UTR, admin verifies, member gets the invoice', async ({ page }) => {
    await signIn(page, 'member');
    await page.goto('/member/buy');
    await expect(page.getByRole('heading', { name: /renew membership/i })).toBeVisible();
    await page.getByRole('radio', { name: /^Monthly · ₹1,500/ }).check();
    await page.getByRole('textbox', { name: /coupon code/i }).fill('RENEW500');
    await expect(page.getByText(/RENEW500.*applied/)).toBeVisible();
    await expect(page.getByRole('region', { name: /order summary/i })).toContainText('RENEW500');
    await page.getByRole('button', { name: /continue to pay by upi/i }).click();

    await expect(page).toHaveURL(/\/member\/upi\/[0-9a-f-]+$/);
    const orderUrl = page.url();
    const qr = page.getByRole('img', { name: /UPI QR code to pay/i });
    await expect(qr).toBeVisible();
    const alt = (await qr.getAttribute('alt')) ?? '';
    const orderRef = alt.match(/order (\S+)$/)?.[1] ?? '';
    expect(orderRef).toMatch(/^RG/);
    await expect(page.getByText(/Discount \(RENEW500\)/)).toBeVisible();
    await expect(page.getByText(/Awaiting payment/).first()).toBeVisible();

    // Invalid UTR is rejected client-side.
    await page.getByRole('textbox', { name: /UTR/i }).fill('12345');
    await page.getByRole('button', { name: /submit UTR/i }).click();
    await expect(page.getByText(/12-digit UTR/i).first()).toBeVisible();

    await page.getByRole('textbox', { name: /UTR/i }).fill(UTR);
    await page.getByRole('button', { name: /submit UTR/i }).click();
    await expect(page.getByText(/Awaiting verification/).first()).toBeVisible();
    await expect(page.getByText(/not confirmed until then/i)).toBeVisible();
    // Never claims payment before admin verification.
    await expect(page.getByText(/payment verified|payment confirmed|paid successfully/i)).toHaveCount(0);

    await switchUser(page, 'admin');
    await page.goto('/admin/payments/upi');
    const row = page.getByRole('row', { name: new RegExp(orderRef) });
    await expect(row).toContainText(UTR);
    await row.getByRole('button', { name: /^verify$/i }).click();
    const verify = dialog(page);
    await expect(verify).toContainText(UTR);
    const confirm = verify.getByRole('button', { name: /verify and record payment/i });
    await expect(confirm).toBeDisabled();
    for (const box of await verify.getByRole('checkbox').all()) await box.check();
    await confirm.click();
    await expect(page.getByText(/payment verified/i).first()).toBeVisible();
    await expect(row).toHaveCount(0); // left the "awaiting verification" list

    // Coupon redemption recorded.
    const coupons = await callApi(page, `api.coupons.list({}).then(r => (r.rows ?? r).find(c => c.code === 'RENEW500'))`);
    expect((coupons.value as { redemption_count: number }).redemption_count).toBe(1);

    // The verified order links to the invoice register, pre-searched by invoice number (?q=).
    await page.getByRole('combobox', { name: /^status$/i }).selectOption('verified');
    await page.getByRole('button', { name: `Open order ${orderRef}` }).click();
    const invoiceLink = dialog(page).getByRole('link', { name: /^Invoice \S/ });
    const invoiceNo = ((await invoiceLink.textContent()) ?? '').replace(/^.*Invoice\s*/, '').trim();
    expect(invoiceNo).toMatch(/\/\d{2}-\d{2}\//);
    await invoiceLink.click();
    await expect(page).toHaveURL(/\/admin\/invoices\?q=/);
    await expect(page.getByRole('searchbox', { name: /search invoices/i })).toHaveValue(invoiceNo);
    await expect(page.getByRole('row', { name: new RegExp(invoiceNo.replace(/[/]/g, '\\/')) })).toBeVisible();

    await switchUser(page, 'member');
    await page.goto(orderUrl);
    await expect(page.getByText(/payment verified/i).first()).toBeVisible();
    await page.getByRole('link', { name: /view invoice/i }).click();
    await expect(page).toHaveURL(/\/member\/invoices\//);
    await expect(page.getByRole('article', { name: /^Invoice / })).toBeVisible();
  });

  test('desk order: staff creates a QR order and enters the UTR, but cannot verify', async ({ page }) => {
    await signIn(page, 'staff');
    await page.goto('/staff/upi');
    await page.getByRole('button', { name: /new order/i }).click();
    const desk = dialog(page);
    await desk.getByRole('textbox', { name: /find the member/i }).fill('Aarav');
    await desk.getByRole('button', { name: /Aarav Deshmukh/ }).or(desk.getByText('Aarav Deshmukh')).first().click();
    await desk.getByRole('radio', { name: /^Monthly · ₹1,500/ }).check();
    await desk.getByRole('button', { name: /create order and show qr/i }).click();
    await expect(desk.getByRole('img', { name: /UPI QR code to pay/i })).toBeVisible();
    await desk.getByRole('textbox', { name: /UTR/i }).fill('512345678901');
    await desk.getByRole('button', { name: /save utr for verification/i }).click();
    await expect(desk.getByText(/Awaiting verification/).first()).toBeVisible();

    // Staff cannot verify through the API either.
    const list = await callApi(page, `api.upi.list({ status: 'submitted' }).then(r => r.rows.map(o => o.id))`);
    const id = (list.value as string[])[0];
    const denied = await callApi(page, `api.upi.verify('${id}')`);
    expect(denied.ok).toBe(false);
  });

  test('admin creates a coupon and deactivates it', async ({ page }) => {
    await signIn(page, 'admin');
    await page.goto('/admin/coupons');
    await page.getByRole('button', { name: /new coupon/i }).click();
    const form = dialog(page);
    await form.getByRole('textbox', { name: /^code/i }).fill('E2EFLAT200');
    await form.getByRole('radio', { name: /flat|amount|₹/i }).first().check();
    await form.getByRole('textbox', { name: /^discount \(₹\)/i }).fill('200');
    await form.getByRole('button', { name: /save|create/i }).last().click();
    await expect(form).toBeHidden();
    const row = page.getByRole('row', { name: /E2EFLAT200/ });
    await expect(row).toContainText('₹200 off');
    await expect(row).toContainText(/active/i);

    await row.getByRole('button', { name: /deactivate E2EFLAT200/i }).click();
    const confirm = dialog(page);
    await confirm.getByRole('textbox', { name: /reason/i }).fill('Offer ended (e2e)');
    await confirm.getByRole('button', { name: /deactivate coupon/i }).click();
    await expect(page.getByRole('row', { name: /E2EFLAT200/ })).toContainText(/inactive/i);

    // An inactive coupon is refused by the server quote.
    const plans = await callApi(page, 'api.plans.list(false).then(p => p[0].id)');
    const quote = await callApi(page, `api.coupons.quote({ code: 'E2EFLAT200', plan_id: '${plans.value}', member_id: null, kind: 'new' })`);
    expect(quote.ok && (quote.value as { valid: boolean }).valid).toBe(false);
  });
});
