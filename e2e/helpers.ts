import { expect, type Page } from '@playwright/test';

/** Seeded demo accounts (apps/web/src/lib/demo/seed.ts). */
export const ACCOUNTS = {
  admin: { email: 'admin@rangadegym.in', password: 'Admin@123', home: /\/admin\/?$/ },
  staff: { email: 'staff@rangadegym.in', password: 'Staff@123', home: /\/staff\/?$/ },
  /** Nikita (RG-ST-0002) has no check-in today in the seed. */
  staffNotCheckedIn: { email: 'nikita@rangadegym.in', password: 'Staff@123', home: /\/staff\/?$/ },
  member: { email: 'member@rangadegym.in', password: 'Member@123', home: /\/member\/?$/ },
} as const;
export type Role = keyof typeof ACCOUNTS;

/** Seeded facts used for privacy assertions (stable demo data, not UI copy). */
export const SEED = {
  /** The member account (Rohan Patil) — members[2]. */
  ownMemberName: 'Rohan Patil',
  /** Other members' names that must never appear in the member portal. */
  otherMemberNames: ['Aarav Deshmukh', 'Ishita Kulkarni', 'Sneha Joshi', 'Meera Bhosale'],
  /** Existing member phone used to trigger the duplicate warning (Aarav Deshmukh). */
  existingPhone: '9820000001',
  /** Health declaration content of OTHER members (Aarav, Meera). Must not leak outside restricted health screens. */
  otherMembersHealthText: [/Dust allergy/i, /inhaler kept/i, /Penicillin/i, /low-impact warm-up/i, /ankle sprain/i],
  /** Health text of the signed-in member's own declaration. */
  ownHealthText: /lower-back tightness/i,
};

/**
 * The sign-in screen opens on the Member tab (full name + password, owner decision 2026-12-05). Mobile-number and
 * email logins live on the "Staff / Owner" tab; the choice is remembered, so clicking it again is harmless.
 */
export async function chooseStaffLogin(page: Page) {
  await page.getByRole('tab', { name: /staff \/ owner/i }).click();
  await expect(page.getByRole('textbox', { name: /^mobile number or email/i })).toBeVisible();
}

/** A fixed Wednesday (IST, mid-morning: after the seeded 08:56 check-ins). */
export const PINNED_WEEKDAY = new Date('2026-12-02T10:30:00+05:30');

/**
 * Pin the browser clock to a fixed weekday. The demo seed builds staff attendance for the last 12 days relative to
 * the browser's "today" and skips the weekly off day (Sunday), so on a real Sunday there is nothing to correct on
 * /admin/attendance. Call BEFORE the first navigation (signIn), so the seed is generated under the pinned date.
 * Only Date is frozen; timers keep running normally.
 */
export async function pinWeekday(page: Page) {
  await page.clock.setFixedTime(PINNED_WEEKDAY);
}

export async function signIn(page: Page, role: Role) {
  const account = ACCOUNTS[role];
  await page.goto('/login');
  await chooseStaffLogin(page);
  await page.getByRole('textbox', { name: /^mobile number or email/i }).fill(account.email);
  await page.getByRole('textbox', { name: /^password/i }).fill(account.password);
  await page.getByRole('button', { name: /^sign in/i }).click();
  await expect(page).toHaveURL(account.home, { timeout: 20_000 });
}

/** Navigate inside the SPA after sign-in (session persists in demo localStorage for this context). */
export async function open(page: Page, path: string) {
  await page.goto(path);
  await page.waitForLoadState('domcontentloaded');
}

/** Wait until the main region has rendered something other than a loading state. */
export async function settled(page: Page) {
  await expect(page.locator('main').first()).toBeVisible({ timeout: 20_000 });
  // Loading skeletons/spinners use role=status + aria-busy in the UI kit; wait for them to clear where present.
  await expect(page.locator('main [aria-busy="true"]')).toHaveCount(0, { timeout: 20_000 }).catch(() => undefined);
}

/**
 * Call the AppApi in the page (same module instance Vite serves to the app) to exercise
 * API-level permission checks of the demo adapter. Returns { ok, code?, message? }.
 */
export async function callApi(page: Page, expression: string): Promise<{ ok: boolean; code?: string; message?: string; value?: unknown }> {
  return page.evaluate(async (expr) => {
    // Vite dev serves source modules by URL, so this is the same `api` instance the app uses.
    const clientUrl = '/src/lib/api/client.ts';
    const mod = await import(/* @vite-ignore */ clientUrl);
    const api = (mod as { api: unknown }).api;
    try {
      const fn = new Function('api', `return (${expr});`) as (a: unknown) => Promise<unknown>;
      const value = await fn(api);
      return { ok: true, value: JSON.parse(JSON.stringify(value ?? null)) };
    } catch (error) {
      const e = error as { code?: string; message?: string };
      return { ok: false, code: e.code, message: e.message };
    }
  }, expression);
}

/** Text of the whole document body, for "must not contain" privacy checks. */
export async function bodyText(page: Page) {
  return (await page.locator('body').innerText()).replace(/\s+/g, ' ');
}

/** Find the first visible dialog (Radix Dialog / ConfirmDialog / Sheet). */
export function dialog(page: Page) {
  return page.getByRole('dialog').or(page.getByRole('alertdialog')).last();
}
