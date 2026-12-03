import { expect, test } from '@playwright/test';
import { SEED, signIn } from './helpers';

// AT-01 / SOP 13 "Member registration": unique ID, required acknowledgement, duplicate flagged.

const btn = (name: RegExp) => ({ name });

test.describe('AT-01 member registration', () => {
  test.beforeEach(async ({ page }) => {
    await signIn(page, 'admin');
    await page.goto('/admin/members/new');
  });

  test('existing mobile number is flagged as a possible duplicate and needs confirmation to continue', async ({ page }) => {
    await page.getByRole('textbox', { name: /mobile/i }).first().fill(SEED.existingPhone);
    await page.getByRole('button', btn(/^check/i)).click();

    // The existing member is listed as a possible match.
    await expect(page.getByText(/possible (existing|duplicate)|already (exists|registered)/i).filter({ visible: true }).first()).toBeVisible();
    await expect(page.getByText('Aarav Deshmukh').filter({ visible: true }).first()).toBeVisible();

    // Continuing without the explicit "different person" confirmation + reason is blocked.
    const proceed = page.getByRole('button', btn(/continue|register (anyway|as new)|proceed/i)).first();
    await proceed.click();
    await expect(page.getByText(/confirm|reason/i).filter({ visible: true }).first()).toBeVisible();
    await expect(page.getByLabel(/full name/i)).toHaveCount(0);
  });

  test('new member completes details, privacy acknowledgement and consent, and gets a unique member ID', async ({ page }) => {
    const phone = `98${String(Date.now()).slice(-8)}`;
    const name = `E2E Member ${phone.slice(-4)}`;

    await page.getByRole('textbox', { name: /mobile/i }).first().fill(phone);
    await page.getByRole('button', btn(/^check/i)).click();
    await expect(page.getByText(/no existing member/i)).toBeVisible();
    await page.getByRole('button', btn(/continue/i)).first().click();

    // Details
    await page.getByLabel(/full name/i).fill(name);
    const email = page.getByLabel(/^email/i).first();
    if (await email.isVisible()) await email.fill(`e2e.${phone}@example.test`);
    const contactName = page.getByLabel(/contact name/i).first();
    if (await contactName.isVisible()) await contactName.fill('E2E Emergency');
    const contactMobile = page.getByLabel(/contact mobile|emergency (phone|mobile)/i).first();
    if (await contactMobile.isVisible()) await contactMobile.fill('9866543211');
    await page.getByRole('button', btn(/continue/i)).last().click();

    // Privacy notice: creating the member requires the acknowledgement.
    const create = page.getByRole('button', btn(/create member/i));
    await expect(create).toBeVisible();
    await create.click();
    await expect(page.getByText(/acknowledg|confirm|required/i).filter({ visible: true }).first()).toBeVisible();
    await page.getByRole('checkbox', { name: /privacy notice|acknowledges/i }).check();
    await create.click();

    // Member ID assigned (RG-YYYY-NNNN) and shown once created.
    await expect(page.getByText(/RG-\d{4}-\d{4}/).filter({ visible: true }).first()).toBeVisible({ timeout: 15_000 });
    await expect(page.getByText(name).filter({ visible: true }).first()).toBeVisible();

    // The new member is searchable in the register.
    await page.goto(`/admin/members?q=${encodeURIComponent(name)}`);
    await expect(page.getByText(name).filter({ visible: true }).first()).toBeVisible();
  });
});
