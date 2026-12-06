import fs from 'node:fs';
import path from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { callApi, dialog, pinWeekday, signIn, type Role } from './helpers';
import { auditPage, selectedViewports, shotPath, writeResults, type RouteResult } from './responsive-helpers';

// Responsive audit (owner: "the whole UI isn't compatible for mobile, tablet or other screens").
// Every route and key dialog is loaded at 10 viewports (320 px phone → 1920 px desktop) in demo mode and measured:
//   hard (fails the test): no sideways page scroll; an open dialog fits the viewport with every button reachable.
//   recorded only:          touch targets < 44 px (≤ 820 px wide), clipped text, fixed bars covering content,
//                           overlapping fixed elements, console errors.
// Results: $RESPONSIVE_OUT/responsive-results/<route>.json, screenshots: $RESPONSIVE_OUT/responsive-shots/<vp>/<route>.png
// (default RESPONSIVE_OUT = test-results/responsive).
// Known open defects are listed in FIXME (finding id from RESPONSIVE_FINDINGS.md); they show up as test.fixme
// entries and are excluded from the hard assertion for that route × viewport only — never silently skipped.

/** Aditya Rane (demo seed): memberships, payments and an outstanding balance. */
const MEMBER_ID = '00000000-0000-4000-8000-000000002007';
const ADMIN_MEMBER = `/admin/members/${MEMBER_ID}`;

interface Ctx {
  vars: Record<string, string>;
}
interface RouteDef {
  id: string;
  role: Role | null;
  path: string | ((ctx: Ctx) => string);
  /** Pin the browser clock to a fixed weekday before sign-in (routes that need seeded attendance for "today"). */
  pinWeekday?: boolean;
  /** Once per test, after sign-in. */
  setup?: (page: Page, ctx: Ctx) => Promise<void>;
  /** Per viewport, after the page settled (open a dialog, advance a wizard step…). */
  action?: (page: Page, ctx: Ctx) => Promise<void>;
  /** Per viewport, after measuring (undo side effects). */
  cleanup?: (page: Page, ctx: Ctx) => Promise<void>;
}

const route = (role: Role | null, p: string, id?: string): RouteDef => ({
  id: id ?? `${role ?? 'public'}${p.replace(/[/?=&:]+/g, '_').replace(/_+$/, '') || '_root'}`,
  role,
  path: p,
});

const ADMIN_PATHS = [
  '/admin',
  '/admin/members',
  '/admin/members/new',
  ADMIN_MEMBER,
  `${ADMIN_MEMBER}?tab=memberships`,
  `${ADMIN_MEMBER}?tab=health`,
  `${ADMIN_MEMBER}?tab=payments`,
  `${ADMIN_MEMBER}?tab=invoices`,
  `${ADMIN_MEMBER}?tab=notifications`,
  `${ADMIN_MEMBER}?tab=notes`,
  `${ADMIN_MEMBER}?tab=activity`,
  '/admin/memberships',
  '/admin/memberships?tab=followups',
  '/admin/memberships?tab=plans',
  '/admin/payments',
  '/admin/payments/upi',
  '/admin/invoices',
  '/admin/invoices?tab=adjustments',
  '/admin/coupons',
  '/admin/staff',
  '/admin/attendance',
  '/admin/attendance?tab=exceptions',
  '/admin/attendance?tab=monthly',
  '/admin/notifications',
  '/admin/notifications?tab=rules',
  '/admin/notifications?tab=templates',
  '/admin/notifications?tab=pauses',
  '/admin/notifications?tab=status',
  '/admin/whatsapp',
  '/admin/reports',
  '/admin/settings',
  '/admin/settings?section=invoices',
  '/admin/settings?section=attendance',
  '/admin/settings?section=reminders',
  '/admin/settings?section=privacy',
  '/admin/settings?section=upi',
  '/admin/settings?section=whatsapp',
  '/admin/settings?section=website',
  '/admin/settings?section=access',
  '/admin/privacy-requests',
  '/admin/audit',
  '/admin/import',
];
const STAFF_PATHS = ['/staff', '/staff/attendance', '/staff/members', `/staff/members/${MEMBER_ID}`, '/staff/tasks', '/staff/profile', '/staff/whatsapp', '/staff/upi'];
const MEMBER_PATHS = ['/member', '/member/membership', '/member/payments', '/member/profile', '/member/health', '/member/notifications', '/member/support', '/member/buy'];
const PUBLIC_PATHS = ['/', '/login', '/login?mode=forgot', '/reset-password', '/activate-account'];

const shortId = (p: string) => p.replace(MEMBER_ID, 'member-2007');

const IMPORT_CSV = {
  name: 'legacy-members.csv',
  mimeType: 'text/csv',
  buffer: Buffer.from(['member_code,full_name,phone,email,joined_on', 'OLD-901,Legacy Tester One,98700 11223,one@example.test,01/06/2023', 'OLD-902,Legacy Tester Two,12345,,2023-07-15'].join('\n')),
};

/** First row card of a DataTable's phone layout (rendered instead of the table below md). */
const mobileCard = (page: Page) => page.locator('main ul.md\\:hidden > li').filter({ visible: true }).first().locator('button, a').first();

async function pickMember(page: Page, scope: ReturnType<typeof dialog>, name: string) {
  await scope.getByRole('textbox', { name: /find the member/i }).fill(name.split(' ')[0]!);
  await scope.getByRole('button', { name: new RegExp(name) }).or(scope.getByText(name)).first().click();
}

const ROUTES: RouteDef[] = [
  ...PUBLIC_PATHS.map((p) => route(null, p)),
  {
    id: 'public_invoice_token',
    role: null,
    path: (ctx) => `/i/${ctx.vars.token}`,
    setup: async (page, ctx) => {
      await signIn(page, 'admin');
      const created = await callApi(page, `api.invoices.list({ page_size: 1 }).then((p) => api.invoiceShare.create(p.rows[0].id))`);
      expect(created.ok, created.message).toBe(true);
      ctx.vars.token = (created.value as { token: string }).token;
      await callApi(page, 'api.auth.signOut()');
    },
  },
  ...ADMIN_PATHS.map((p) => ({ ...route('admin', p), id: `admin${shortId(p).replace(/^\/admin/, '').replace(/[/?=&:]+/g, '_').replace(/_+$/, '') || '_dashboard'}` })),
  ...STAFF_PATHS.map((p) => ({ ...route('staff', p), id: `staff${shortId(p).replace(/^\/staff/, '').replace(/[/?=&:]+/g, '_').replace(/_+$/, '') || '_home'}` })),
  ...MEMBER_PATHS.map((p) => ({ ...route('member', p), id: `member${p.replace(/^\/member/, '').replace(/[/?=&:]+/g, '_').replace(/_+$/, '') || '_home'}` })),
  {
    id: 'member_invoice_viewer',
    role: 'member',
    path: (ctx) => `/member/invoices/${ctx.vars.invoice}`,
    setup: async (page, ctx) => {
      const r = await callApi(page, 'api.memberPortal.invoices().then((rows) => rows[0].id)');
      expect(r.ok, r.message).toBe(true);
      ctx.vars.invoice = r.value as string;
    },
  },
  {
    id: 'member_upi_order',
    role: 'member',
    path: (ctx) => ctx.vars.order!,
    setup: async (page, ctx) => {
      await page.goto('/member/buy');
      await page.getByRole('radio', { name: /^Monthly · ₹1,500/ }).check();
      await page.getByRole('button', { name: /continue to pay by upi/i }).click();
      await expect(page).toHaveURL(/\/member\/upi\/[0-9a-f-]+$/);
      ctx.vars.order = new URL(page.url()).pathname;
    },
  },
  // ---- Dialogs and wizard steps ----
  {
    id: 'dlg_register_step1_duplicate',
    role: 'admin',
    path: '/admin/members/new',
    action: async (page) => {
      await page.getByRole('textbox', { name: /mobile/i }).first().fill('9820000001');
      await page.getByRole('button', { name: /^check/i }).click();
      await expect(page.getByText('Aarav Deshmukh').filter({ visible: true }).first()).toBeVisible();
    },
  },
  {
    id: 'dlg_register_step2_details',
    role: 'admin',
    path: '/admin/members/new',
    action: async (page) => {
      await page.getByRole('textbox', { name: /mobile/i }).first().fill('9811122233');
      await page.getByRole('button', { name: /^check/i }).click();
      await expect(page.getByText(/no existing member/i)).toBeVisible();
      await page.getByRole('button', { name: /continue/i }).first().click();
      await expect(page.getByLabel(/full name/i)).toBeVisible();
    },
  },
  {
    id: 'dlg_register_step3_privacy',
    role: 'admin',
    path: '/admin/members/new',
    action: async (page) => {
      await page.getByRole('textbox', { name: /mobile/i }).first().fill('9811122233');
      await page.getByRole('button', { name: /^check/i }).click();
      await expect(page.getByText(/no existing member/i)).toBeVisible();
      await page.getByRole('button', { name: /continue/i }).first().click();
      await page.getByLabel(/full name/i).fill('Responsive Check Person');
      const contactName = page.getByLabel(/contact name/i).first();
      if (await contactName.isVisible()) await contactName.fill('Emergency Person');
      const contactMobile = page.getByLabel(/contact mobile|emergency (phone|mobile)/i).first();
      if (await contactMobile.isVisible()) await contactMobile.fill('9866543211');
      await page.getByRole('button', { name: /continue/i }).last().click();
      await expect(page.getByRole('button', { name: /create member/i })).toBeVisible();
    },
  },
  {
    id: 'dlg_record_payment',
    role: 'admin',
    path: '/admin/payments?action=record',
    action: async (page) => {
      const d = dialog(page);
      await d.getByRole('combobox', { name: /member/i }).fill('Aditya Rane');
      await page.getByRole('option', { name: /Aditya Rane/ }).first().click();
      await expect(d.getByText(/Outstanding/).first()).toBeVisible();
    },
  },
  {
    id: 'dlg_upi_verify',
    role: 'admin',
    path: '/admin/payments/upi',
    setup: async (page) => {
      await callApi(page, 'api.auth.signOut()');
      await signIn(page, 'member');
      await page.goto('/member/buy');
      await page.getByRole('radio', { name: /^Monthly · ₹1,500/ }).check();
      await page.getByRole('button', { name: /continue to pay by upi/i }).click();
      await expect(page).toHaveURL(/\/member\/upi\/[0-9a-f-]+$/);
      await page.getByRole('textbox', { name: /UTR/i }).fill('412345678901');
      await page.getByRole('button', { name: /submit UTR/i }).click();
      await expect(page.getByText(/Awaiting verification/).first()).toBeVisible();
      await callApi(page, 'api.auth.signOut()');
      await signIn(page, 'admin');
    },
    action: async (page) => {
      // Desktop/tablet: row "Verify" button. Phones (< md): the row is a card that opens the order, which has Verify.
      const direct = page.getByRole('button', { name: /^verify$/i }).filter({ visible: true });
      if (await direct.count()) await direct.first().click();
      else {
        await mobileCard(page).click();
        await dialog(page).getByRole('button', { name: /^verify$/i }).click();
      }
      await expect(dialog(page)).toContainText('412345678901');
    },
  },
  {
    id: 'dlg_desk_order_form',
    role: 'staff',
    path: '/staff/upi',
    action: async (page) => {
      await page.getByRole('button', { name: /new order/i }).click();
      const desk = dialog(page);
      await pickMember(page, desk, 'Aarav Deshmukh');
      await desk.getByRole('radio', { name: /^Monthly · ₹1,500/ }).check();
    },
  },
  {
    id: 'dlg_desk_order_qr',
    role: 'staff',
    path: '/staff/upi',
    action: async (page) => {
      await page.getByRole('button', { name: /new order/i }).click();
      const desk = dialog(page);
      await pickMember(page, desk, 'Aarav Deshmukh');
      await desk.getByRole('radio', { name: /^Monthly · ₹1,500/ }).check();
      await desk.getByRole('button', { name: /create order and show qr/i }).click();
      await expect(desk.getByRole('img', { name: /UPI QR code to pay/i })).toBeVisible();
    },
    cleanup: async (page) => {
      await callApi(page, `api.upi.list({ status: 'pending' }).then((r) => Promise.all(r.rows.map((o) => api.upi.cancel(o.id))))`);
    },
  },
  {
    id: 'dlg_coupon_new',
    role: 'admin',
    path: '/admin/coupons',
    action: async (page) => {
      await page.getByRole('button', { name: /new coupon/i }).click();
      await expect(dialog(page)).toBeVisible();
    },
  },
  {
    id: 'dlg_coupon_edit',
    role: 'admin',
    path: '/admin/coupons',
    action: async (page) => {
      await page.getByRole('button', { name: /^Edit / }).first().click();
      await expect(dialog(page)).toBeVisible();
    },
  },
  {
    id: 'dlg_attendance_correction',
    role: 'admin',
    path: '/admin/attendance',
    pinWeekday: true, // seed has no attendance on the Sunday weekly off
    action: async (page) => {
      const direct = page.getByRole('button', { name: /^correct attendance for/i }).filter({ visible: true });
      if (await direct.count()) await direct.first().click();
      else await mobileCard(page).click(); // phones: tapping the day's card opens the correction
      await expect(dialog(page)).toBeVisible();
    },
  },
  {
    id: 'dlg_import_dry_run',
    role: 'admin',
    path: '/admin/import',
    action: async (page) => {
      await page.getByLabel(/members csv file/i).setInputFiles(IMPORT_CSV);
      await expect(page.getByText(/fix the errors and upload again/i)).toBeVisible();
    },
  },
];

/**
 * Known open defects: route id → { finding id → viewports (or '*') }. Excluded from the hard assertion for those
 * route × viewport pairs only and listed as test.fixme. Keep in sync with RESPONSIVE_FINDINGS.md.
 */
const FIXME: Record<string, Record<string, string[] | '*'>> = {};

function fixmeFor(routeId: string, viewport: string): string[] {
  const entry = FIXME[routeId];
  if (!entry) return [];
  return Object.entries(entry).filter(([, vps]) => vps === '*' || vps.includes(viewport)).map(([id]) => id);
}

async function settle(page: Page) {
  await page.waitForLoadState('load');
  await expect(page.locator('#root > *').first()).toBeVisible({ timeout: 20_000 });
  // Measure real content, not loading placeholders: fail if a page never finishes loading.
  await expect(page.locator('[aria-busy="true"]')).toHaveCount(0, { timeout: 15_000 });
  await expect(page.locator('.skeleton')).toHaveCount(0, { timeout: 15_000 });
  // Let lazy chunks, fonts and transitions finish (slide-up dialogs animate in).
  await page.evaluate(() => document.fonts?.ready);
  await page.waitForTimeout(450);
}

const VIEWPORTS = selectedViewports();
const only = process.env.RESPONSIVE_ROUTES?.split(',').filter(Boolean);

test.describe('responsive audit', () => {
  test.describe.configure({ mode: 'parallel' });

  for (const [routeId, findings] of Object.entries(FIXME)) {
    for (const [findingId, vps] of Object.entries(findings)) {
      test.fixme(`${findingId}: ${routeId} @ ${vps === '*' ? 'all viewports' : vps.join(', ')}`, () => undefined);
    }
  }

  for (const def of ROUTES) {
    if (only && !only.some((o) => def.id.includes(o))) continue;
    test(`${def.id}`, async ({ page }) => {
      test.setTimeout(60_000 + VIEWPORTS.length * 25_000);
      const ctx: Ctx = { vars: {} };
      const consoleErrors: string[] = [];
      page.on('console', (m) => {
        if (m.type() === 'error') consoleErrors.push(m.text().slice(0, 300));
      });
      page.on('pageerror', (e) => consoleErrors.push(`pageerror: ${e.message.slice(0, 300)}`));

      await page.setViewportSize({ width: 1280, height: 800 });
      if (def.pinWeekday) await pinWeekday(page);
      if (def.role) await signIn(page, def.role);
      if (def.setup) await def.setup(page, ctx);

      const results: RouteResult[] = [];
      for (const vp of VIEWPORTS) {
        consoleErrors.length = 0;
        await page.setViewportSize({ width: vp.width, height: vp.height });
        const url = typeof def.path === 'function' ? def.path(ctx) : def.path;
        const result: RouteResult = { route: def.id, viewport: vp.name, url, audit: null, consoleErrors: [] };
        // Two attempts: a dev-server hot reload (other work editing source) can destroy the page mid-measurement.
        for (let attempt = 1; attempt <= 2; attempt++) {
          result.error = undefined;
          try {
            await page.goto(url);
            await settle(page);
            if (def.action) {
              await def.action(page, ctx);
              await page.waitForTimeout(400);
            }
            result.audit = await auditPage(page, { measureTargets: vp.width <= 820 || vp.height <= 500 });
            const file = shotPath(vp.name, def.id);
            fs.mkdirSync(path.dirname(file), { recursive: true });
            await page.screenshot({ path: file, fullPage: true, timeout: 45_000 });
            if (def.cleanup) await def.cleanup(page, ctx);
            break;
          } catch (error) {
            result.error = (error as Error).message.split('\n')[0]!.slice(0, 300);
            if (attempt === 1 && def.cleanup) await def.cleanup(page, ctx).catch(() => undefined);
          }
        }
        result.consoleErrors = [...consoleErrors];
        results.push(result);
      }
      writeResults(def.id, results);

      for (const r of results) {
        const known = fixmeFor(def.id, r.viewport);
        const tag = `${def.id} @ ${r.viewport}`;
        expect.soft(r.error, `${tag}: route could not be loaded/driven`).toBeUndefined();
        if (!r.audit || known.length) continue;
        expect.soft(r.audit.overflowPx, `${tag}: sideways page scroll ${r.audit.overflowPx}px — ${JSON.stringify(r.audit.overflowOffenders.slice(0, 3))}`).toBeLessThanOrEqual(0);
        if (r.audit.dialog) {
          expect.soft(r.audit.dialog.fitsViewport, `${tag}: dialog outside viewport ${JSON.stringify(r.audit.dialog.rect)}`).toBe(true);
          expect.soft(r.audit.dialog.unreachableButtons, `${tag}: dialog buttons unreachable without page scroll`).toEqual([]);
        }
      }
    });
  }
});
