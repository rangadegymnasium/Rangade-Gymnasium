import { defineConfig, devices } from '@playwright/test';

/**
 * E2E runs against the development demo adapter (VITE_DATA_MODE=demo): seeded, in-browser data,
 * fresh per test because every Playwright test gets a new browser context (new localStorage).
 *
 * The PWA check needs a production build (vite-plugin-pwa emits the manifest and service worker only
 * at build time), so a second server builds into an ignored cache folder and serves it with
 * `vite preview`. Set E2E_PWA=0 to skip it (e.g. while the build is broken by unrelated work).
 */
const DEMO_PORT = Number(process.env.E2E_PORT ?? 5199);
const PWA_PORT = Number(process.env.E2E_PWA_PORT ?? 4199);
const PWA_ENABLED = process.env.E2E_PWA !== '0';
const PWA_OUT_DIR = '../../node_modules/.cache/rangade-e2e-pwa';
/** Optional viewport override for debugging, e.g. E2E_VIEWPORT=1920x1600. Default: Desktop Chrome 1280x720. */
const VIEWPORT = process.env.E2E_VIEWPORT?.match(/^(\d+)x(\d+)$/);
const viewportOverride = VIEWPORT ? { viewport: { width: Number(VIEWPORT[1]), height: Number(VIEWPORT[2]) } } : {};

export default defineConfig({
  testDir: './e2e',
  fullyParallel: false,
  workers: process.env.CI ? 1 : 2,
  retries: process.env.CI ? 1 : 0,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  reporter: [['list']],
  use: {
    baseURL: `http://127.0.0.1:${DEMO_PORT}`,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    acceptDownloads: true,
    actionTimeout: 15_000,
    locale: 'en-IN',
    timezoneId: 'Asia/Kolkata',
  },
  projects: [
    {
      name: 'demo-desktop',
      testIgnore: /pwa\.spec\.ts/,
      use: { ...devices['Desktop Chrome'], ...viewportOverride },
    },
    {
      name: 'pwa-build',
      testMatch: /pwa\.spec\.ts/,
      use: { ...devices['Desktop Chrome'], baseURL: `http://127.0.0.1:${PWA_PORT}` },
    },
  ],
  webServer: [
    {
      command: `npm run dev --workspace @rangade/web -- --host 127.0.0.1 --port ${DEMO_PORT} --strictPort`,
      url: `http://127.0.0.1:${DEMO_PORT}`,
      reuseExistingServer: !process.env.CI,
      env: { VITE_DATA_MODE: 'demo' },
      timeout: 120_000,
    },
    ...(PWA_ENABLED
      ? [
          {
            // `vite build` (not `npm run build`) so a transient typecheck error elsewhere does not block the PWA check.
            command:
              `npm exec --workspace @rangade/web -- vite build --outDir ${PWA_OUT_DIR} --emptyOutDir && ` +
              `npm exec --workspace @rangade/web -- vite preview --outDir ${PWA_OUT_DIR} --host 127.0.0.1 --port ${PWA_PORT} --strictPort`,
            url: `http://127.0.0.1:${PWA_PORT}/manifest.webmanifest`,
            reuseExistingServer: !process.env.CI,
            timeout: 240_000,
          },
        ]
      : []),
  ],
});
