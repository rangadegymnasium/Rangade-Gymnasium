import { expect, test } from '@playwright/test';

// PWA installability (TSD 13 / UI brief): runs against a production build served by `vite preview`
// (see playwright.config.ts, project "pwa-build"). Skipped when E2E_PWA=0.
test.skip(process.env.E2E_PWA === '0', 'PWA build server disabled (E2E_PWA=0)');

test.describe('PWA manifest and service worker', () => {
  test('manifest is served, linked and installable', async ({ page, request }) => {
    const res = await request.get('/manifest.webmanifest');
    expect(res.ok()).toBe(true);
    expect(res.headers()['content-type'] ?? '').toMatch(/manifest\+json|json/);
    const manifest = await res.json();
    expect(manifest.name).toMatch(/Rangade/i);
    expect(manifest.short_name).toBeTruthy();
    expect(manifest.start_url).toBeTruthy();
    expect(['standalone', 'fullscreen', 'minimal-ui']).toContain(manifest.display);
    const sizes: string[] = (manifest.icons ?? []).map((i: { sizes: string }) => i.sizes);
    expect(sizes).toContain('192x192');
    expect(sizes).toContain('512x512');
    for (const icon of manifest.icons as Array<{ src: string }>) {
      const iconRes = await request.get(icon.src);
      expect(iconRes.ok(), icon.src).toBe(true);
    }

    await page.goto('/');
    await expect(page.locator('link[rel="manifest"]')).toHaveAttribute('href', /manifest\.webmanifest/);
  });

  test('service worker is generated and never caches Supabase/API traffic', async ({ request }) => {
    const res = await request.get('/sw.js');
    expect(res.ok()).toBe(true);
    const sw = await res.text();
    // Private/API routes must be routed NetworkOnly, never cache-first/stale-while-revalidate.
    expect(sw).toMatch(/NetworkOnly/);
    expect(sw).toMatch(/rest\\?\/v1/);
    expect(sw).toMatch(/auth\\?\/v1/);
    expect(sw).not.toMatch(/StaleWhileRevalidate|CacheFirst/);
  });
});
