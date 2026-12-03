import fs from 'node:fs';
import { expect, test } from '@playwright/test';
import { dialog, signIn } from './helpers';

// Owner decision 3: legacy data import with dry-run validation, batch history and undo.

const HEADER = 'member_code,full_name,phone,email,joined_on';
const csv = (...rows: string[]) => ({ name: 'legacy-members.csv', mimeType: 'text/csv', buffer: Buffer.from([HEADER, ...rows].join('\n')) });

test('import members: template, dry-run errors, commit, undo', async ({ page }) => {
  await signIn(page, 'admin');
  await page.goto('/admin/import');
  await expect(page.getByRole('heading', { name: /import existing data/i })).toBeVisible();

  // Template download.
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: /download members template/i }).click()]);
  expect(download.suggestedFilename()).toBe('rangade-members-template.csv');
  const template = fs.readFileSync((await download.path())!, 'utf8').replace(/^﻿/, '');
  expect(template.split(/\r?\n/)[0]).toContain('full_name,phone');

  const fileInput = page.getByLabel(/members csv file/i);

  // Dry run with an invalid row: errors are listed and nothing can be imported.
  await fileInput.setInputFiles(csv('OLD-901,Legacy Tester One,98700 11223,one@example.test,01/06/2023', 'OLD-902,Legacy Tester Two,12345,,2023-07-15'));
  const review = page.getByRole('region', { name: /4\. review legacy-members\.csv/i }).or(page.locator('section', { hasText: /4\. Review/ })).first();
  await expect(review).toContainText(/2 rows: 1 ready, 0 already in the app, 1 with errors/);
  await expect(page.getByText(/fix the errors and upload again/i)).toBeVisible();
  await expect(page.getByRole('button', { name: /^import \d+ members$/i })).toBeDisabled();

  // Fixed file: commit.
  await fileInput.setInputFiles(csv('OLD-901,Legacy Tester One,98700 11223,one@example.test,01/06/2023', 'OLD-902,Legacy Tester Two,98700 44556,,2023-07-15'));
  await expect(review).toContainText(/2 rows: 2 ready/);
  await page.getByRole('textbox', { name: /batch label/i }).fill('E2E legacy batch');
  await page.getByRole('button', { name: /^import 2 members$/i }).click();
  await expect(page.getByText(/members imported/i).first()).toBeVisible();

  const batch = page.getByRole('row', { name: /E2E legacy batch/ });
  await expect(batch).toBeVisible();
  await page.goto('/admin/members?q=Legacy%20Tester');
  await expect(page.getByRole('row', { name: /Legacy Tester One/ })).toBeVisible();

  // Undo the batch (reason required).
  await page.goto('/admin/import');
  await page.getByRole('row', { name: /E2E legacy batch/ }).getByRole('button', { name: /undo import/i }).click();
  const confirm = dialog(page);
  await confirm.getByRole('textbox', { name: /reason/i }).fill('Imported by mistake in e2e');
  await confirm.getByRole('button', { name: /undo import/i }).click();
  await expect(page.getByText('Import undone')).toBeVisible();
  await expect(page.getByRole('row', { name: /E2E legacy batch/ })).toContainText(/undone/i);
  await page.goto('/admin/members?q=Legacy%20Tester');
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  await expect(page.getByRole('row', { name: /Legacy Tester One/ })).toHaveCount(0);
});
