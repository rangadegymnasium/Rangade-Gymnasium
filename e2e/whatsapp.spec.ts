import { expect, test, type Page } from '@playwright/test';
import { callApi, dialog, signIn } from './helpers';

// Owner decisions 1 + 2: own-number WhatsApp click-to-send queue (wa.me, a person presses Send)
// and invoice share links (/i/<token>) that open without signing in.

/** Never leave the test browser for WhatsApp: window.open is recorded, wa.me navigations are stubbed. */
async function stubWhatsapp(page: Page) {
  await page.addInitScript(() => {
    (window as unknown as { __opened: string[] }).__opened = [];
    window.open = ((url?: string | URL) => {
      (window as unknown as { __opened: string[] }).__opened.push(String(url));
      return null;
    }) as typeof window.open;
  });
  await page.context().route(/^https:\/\/(wa\.me|api\.whatsapp\.com)\//, (route) => route.fulfill({ status: 200, contentType: 'text/html', body: '<title>WhatsApp stub</title>' }));
}

test.describe('WhatsApp (own number)', () => {
  test('queue: open WhatsApp, mark sent, skip with a reason', async ({ page }) => {
    await stubWhatsapp(page);
    await signIn(page, 'admin');
    await page.goto('/admin/whatsapp');
    await expect(page.getByRole('heading', { name: 'WhatsApp queue' })).toBeVisible();
    const items = page.getByRole('main').getByRole('listitem');
    await expect(items.first()).toBeVisible();
    const before = await items.count();
    expect(before).toBeGreaterThanOrEqual(2);

    // 1) Open WhatsApp: a wa.me link with the URL-encoded message, opened in a new tab.
    const first = items.first();
    const open = first.getByRole('link', { name: /open whatsapp to message/i });
    const href = (await open.getAttribute('href')) ?? '';
    expect(href).toMatch(/^https:\/\/wa\.me\/91\d{10}\?text=/);
    const text = decodeURIComponent(href.split('?text=')[1] ?? '');
    expect(text.length).toBeGreaterThan(10);
    expect(text).not.toMatch(/health|allergy|injury|medical/i);
    const [popup] = await Promise.all([page.waitForEvent('popup'), open.click()]);
    await popup.close();
    await expect(first.getByRole('link', { name: /open whatsapp to message/i })).toContainText(/open again/i);

    // 2) Mark sent (recorded with who/when; leaves the queue).
    const sentName = ((await first.getByRole('paragraph').first().textContent()) ?? '').replace(/\s+RG-.*$/, '').trim();
    await first.getByRole('button', { name: /^mark sent: the message to/i }).click();
    await expect(page.getByText(`Marked sent: ${sentName}`)).toBeVisible();
    await expect(items).toHaveCount(before - 1);

    // 3) Skip needs a reason.
    const next = items.first();
    const skipName = ((await next.getByRole('paragraph').first().textContent()) ?? '').replace(/\s+RG-.*$/, '').trim();
    await next.getByRole('button', { name: /^skip the message/i }).click();
    const confirm = dialog(page);
    await confirm.getByRole('button', { name: /skip message/i }).click();
    await expect(confirm.getByRole('alert')).toContainText(/reason/i);
    await expect(confirm).toBeVisible();
    await confirm.getByRole('textbox', { name: /why are you skipping/i }).fill('Renewed at the desk');
    await confirm.getByRole('button', { name: /skip message/i }).click();
    await expect(page.getByText(`Skipped: ${skipName}`)).toBeVisible();
    await expect(items).toHaveCount(Math.max(0, before - 2));

    // The demo dispatcher never sends own-number rows by itself.
    const run = await callApi(page, 'api.notifications.dispatchDue()');
    expect(run.ok, run.message).toBe(true);
    const outbox = await callApi(page, `api.whatsapp.queue({ group: 'all' }).then(q => q.total)`);
    expect(outbox.value).toBe(Math.max(0, before - 2));
  });

  test('the reminder dispatcher never marks own-number WhatsApp messages as sent', async ({ page }) => {
    await signIn(page, 'admin');
    // Run the dispatcher before anyone opens the queue (rows are still "scheduled").
    const run = await callApi(page, 'api.notifications.dispatchDue()');
    expect(run.ok, run.message).toBe(true);
    const queue = await callApi(page, `api.whatsapp.queue({ group: 'all' }).then(q => q.total)`);
    expect(queue.value as number).toBeGreaterThanOrEqual(2);
  });

  test('"Send next" flow opens WhatsApp with the keyboard (window.open stubbed)', async ({ page }) => {
    await stubWhatsapp(page);
    await signIn(page, 'admin');
    await page.goto('/admin/whatsapp');
    await page.getByRole('button', { name: /send next/i }).click();
    const card = page.getByRole('region', { name: /send next message/i });
    await expect(card).toBeVisible();
    await page.keyboard.press('o');
    const opened = await page.evaluate(() => (window as unknown as { __opened: string[] }).__opened);
    expect(opened).toHaveLength(1);
    expect(opened[0]).toMatch(/^https:\/\/wa\.me\/91\d{10}\?text=/);
  });

  test('invoice "Share on WhatsApp" builds a wa.me link with a /i/ link that opens without login', async ({ page }) => {
    await stubWhatsapp(page);
    await signIn(page, 'admin');
    await page.goto('/admin/invoices');
    const share = page.getByRole('button', { name: /^share invoice .* on whatsapp$/i }).first();
    await expect(share).toBeVisible();
    await share.click();
    const shareDialog = dialog(page);
    const open = shareDialog.getByRole('link', { name: /open whatsapp/i });
    const href = (await open.getAttribute('href')) ?? '';
    expect(href).toMatch(/^https:\/\/wa\.me\/\d{10,15}\?text=/);
    const message = decodeURIComponent(href.split('?text=')[1] ?? '');
    const link = message.match(/https?:\/\/\S+\/i\/([A-Za-z0-9_-]{32,})/);
    expect(link, message).not.toBeNull();
    // The encoded URL must not contain raw spaces or newlines.
    expect(href).not.toMatch(/\s/);
    await shareDialog.getByRole('button', { name: /^close$/i }).first().click();

    // Public page in a signed-out session.
    await callApi(page, 'api.auth.signOut()');
    await page.goto(`/i/${link![1]}`);
    await expect(page).toHaveURL(/\/i\//);
    await expect(page.getByRole('article', { name: /^Invoice / })).toBeVisible();
    await expect(page.getByRole('button', { name: /download pdf/i })).toBeVisible();
    await expect(page.getByText(/billed to/i)).toBeVisible();

    // A wrong token shows the "not available" state, no data.
    await page.goto('/i/AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA');
    await expect(page.getByText(/this invoice link isn’t available/i)).toBeVisible();
  });
});
