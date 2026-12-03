import { expect, test } from '@playwright/test';

async function signIn(page: import('@playwright/test').Page, email = 'admin@rangadegym.in', password = 'Admin@123') {
  await page.goto('/login');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Sign in' }).click();
}

test('admin registers a unique member and assigns a membership with a recorded payment', async ({ page }) => {
  await signIn(page);
  await expect(page).toHaveURL(/\/admin\/?$/);
  await expect(page.getByText(/Development demo/)).toBeVisible();

  await page.getByRole('link', { name: 'Members', exact: true }).click();
  await page.getByRole('button', { name: 'New member' }).click();
  await page.getByLabel('Full name', { exact: true }).fill('E2E Workflow Member');
  await page.getByLabel('Phone', { exact: true }).fill('9866543210');
  await page.getByLabel('Email', { exact: true }).fill('e2e.workflow@example.test');
  await page.getByLabel('Emergency contact', { exact: true }).fill('E2E Contact');
  await page.getByLabel('Emergency phone', { exact: true }).fill('9866543211');
  await page.getByRole('button', { name: 'Create', exact: true }).click();
  await expect(page.getByText('E2E Workflow Member')).toBeVisible();
  const registeredMemberRow = page.getByRole('row').filter({ hasText: 'E2E Workflow Member' });
  await expect(registeredMemberRow.getByText(/RG-\d{4}-\d{4}/)).toBeVisible();

  await page.getByRole('button', { name: 'New member' }).click();
  await page.getByLabel('Full name', { exact: true }).fill('Duplicate Workflow Member');
  await page.getByLabel('Phone', { exact: true }).fill('9866543210');
  await page.getByLabel('Emergency contact', { exact: true }).fill('E2E Contact');
  await page.getByLabel('Emergency phone', { exact: true }).fill('9866543211');
  await page.getByRole('button', { name: 'Create', exact: true }).click();
  await expect(page.getByText(/A member with this mobile number already exists/)).toBeVisible();
  await page.getByRole('button', { name: 'Cancel' }).click();

  await page.getByRole('link', { name: 'Memberships' }).click();
  await page.getByRole('button', { name: 'New membership' }).click();
  const member = page.getByLabel('Member');
  const memberValue = await member.locator('option').filter({ hasText: 'E2E Workflow Member' }).getAttribute('value');
  expect(memberValue).toBeTruthy();
  await member.selectOption(memberValue!);
  const plan = page.getByLabel('Plan');
  const planValue = await plan.locator('option').nth(1).getAttribute('value');
  expect(planValue).toBeTruthy();
  await plan.selectOption(planValue!);
  await page.getByRole('button', { name: 'Create', exact: true }).click();
  await expect(page.getByText('E2E Workflow Member')).toBeVisible();

  await page.getByRole('link', { name: 'Payments' }).click();
  await page.getByRole('button', { name: 'Record payment' }).click();
  const membership = page.getByLabel('Membership');
  const membershipOption = membership.locator('option').filter({ hasText: 'E2E Workflow Member' }).first();
  const membershipValue = await membershipOption.getAttribute('value');
  expect(membershipValue).toBeTruthy();
  await membership.selectOption(membershipValue!);
  await page.getByLabel('Amount (INR)').fill('1.00');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  const paymentRow = page.getByRole('row').filter({ hasText: 'E2E Workflow Member' });
  await expect(paymentRow).toBeVisible();
  await expect(paymentRow.getByText(/RG\/RCP\/\d{2}-\d{2}\/\d{5}/)).toBeVisible();
});

test('member role cannot open the admin area', async ({ page }) => {
  await signIn(page, 'member@rangadegym.in', 'Member@123');
  await expect(page).toHaveURL(/\/member\/?$/);
  await page.goto('/admin/members');
  await expect(page).toHaveURL(/\/member\/?$/);
  await expect(page.getByText('Member', { exact: true })).toBeVisible();
  await expect(page.getByText('Gymnasium Console')).toHaveCount(0);
});
