import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';
import path from 'node:path';
import { readFileSync } from 'node:fs';
import { LANDING_TITLE, staticHeadTags } from './src/lib/seo.ts';

// One app version for web, Android and iOS: the root package.json "version" (see scripts/sync-native-version.mjs).
const rootPackage = JSON.parse(readFileSync(path.resolve(import.meta.dirname, '../../package.json'), 'utf8')) as { version: string };
const buildId = (process.env.VERCEL_GIT_COMMIT_SHA ?? process.env.GITHUB_SHA ?? '').slice(0, 7) || new Date().toISOString().slice(0, 16).replace(/[-:T]/g, '');

// Requests that must never be served from or written to a cache (private/API data — TSD 13.3/14).
const NETWORK_ONLY_PATTERNS = [
  /^https:\/\/[^/]+\.supabase\.(co|in)\//i,
  /\/functions\/v1\//i,
  /\/rest\/v1\//i,
  /\/auth\/v1\//i,
  /\/storage\/v1\//i,
  /\/realtime\/v1\//i,
];

export default defineConfig({
  define: {
    __APP_VERSION__: JSON.stringify(rootPackage.version),
    __BUILD_ID__: JSON.stringify(buildId),
  },
  plugins: [
    react(),
    {
      // Landing SEO in the static HTML: crawlers and link previews read it before any JavaScript runs
      // (same data the landing page sets at runtime; src/lib/seo.ts).
      name: 'rangade-static-seo',
      transformIndexHtml(html) {
        return html
          .replace('%RG_TITLE%', LANDING_TITLE.replace(/&/g, '&amp;'))
          .replace(/^\s*<!-- rg:seo[^\n]*-->$/m, staticHeadTags());
      },
    },
    {
      // /version.json — read by app/update-gate.tsx to force an update when a newer build/release is live.
      name: 'rangade-version-json',
      apply: 'build',
      generateBundle() {
        this.emitFile({ type: 'asset', fileName: 'version.json', source: `${JSON.stringify({ version: rootPackage.version, build: buildId })}\n` });
      },
    },
    VitePWA({
      // Registered manually from app/pwa.tsx (skipped inside Capacitor native shells) with an update prompt.
      injectRegister: false,
      registerType: 'prompt',
      strategies: 'generateSW',
      includeAssets: ['favicon.svg', 'favicon-48x48.png', 'apple-touch-icon.png', 'logo-192.webp', 'offline.html'],
      manifest: {
        id: '/',
        name: 'Rangade Gymnasium',
        short_name: 'Rangade',
        description: 'Rangade Gymnasium member, membership and operations workspace.',
        lang: 'en-IN',
        dir: 'ltr',
        theme_color: '#1A1A1A',
        background_color: '#1A1A1A',
        display: 'standalone',
        orientation: 'any',
        // Installed app opens the sign-in flow (signed-in users are sent on to their role home), not the marketing page.
        start_url: '/',
        scope: '/',
        categories: ['health', 'fitness', 'business'],
        icons: [
          { src: '/pwa-192x192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
          { src: '/pwa-512x512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
          { src: '/maskable-icon-512x512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
      },
      workbox: {
        // Precache only the static app shell (hashed JS/CSS, fonts, icons). index.html is NOT precached so a
        // deploy is picked up on the next navigation; navigations fall back to offline.html when the network fails.
        globPatterns: ['**/*.{js,css,woff2,svg,png,webp,webmanifest}', 'offline.html'],
        // charts/pdf (~840 kB) are only needed on a few admin/invoice screens: fetched on demand, not on install.
        globIgnores: ['**/index.html', '**/assets/charts-*.js', '**/assets/pdf-*.js', '**/pwa-512x512.png', '**/maskable-icon-512x512.png', '**/logo-512.webp', '**/logo-pdf.png'],
        navigateFallback: null,
        cleanupOutdatedCaches: true,
        clientsClaim: false,
        skipWaiting: false,
        maximumFileSizeToCacheInBytes: 3 * 1024 * 1024,
        runtimeCaching: [
          ...NETWORK_ONLY_PATTERNS.map((urlPattern) => ({ urlPattern, handler: 'NetworkOnly' as const })),
          {
            urlPattern: ({ request }: { request: Request }) => request.mode === 'navigate',
            handler: 'NetworkOnly' as const,
            options: { precacheFallback: { fallbackURL: 'offline.html' } },
          },
        ],
      },
      devOptions: { enabled: false },
    }),
  ],
  resolve: {
    alias: {
      '@': path.resolve(import.meta.dirname, './src'),
    },
  },
  server: {
    port: 5173,
    host: true,
  },
  build: {
    outDir: 'dist',
    sourcemap: false,
    chunkSizeWarningLimit: 600,
    rolldownOptions: {
      output: {
        codeSplitting: {
          // Groups capture their dependencies recursively, so shared runtime groups (react, ui-vendor, supabase)
          // must have the HIGHEST priority. Previously charts outranked react and captured React itself, so the
          // 440 kB charts chunk was modulepreloaded on every first paint (login, member home).
          groups: [
            { name: 'pdf', test: /node_modules[\\/](pdf-lib|@pdf-lib|pako)[\\/]/, priority: 15 },
            { name: 'charts', test: /node_modules[\\/](recharts|d3-[^\\/]+|victory-vendor|internmap|decimal\.js-light|es-toolkit|recharts-scale|react-smooth|immer|reselect|@reduxjs|redux|react-redux)[\\/]/, priority: 10 },
            { name: 'supabase', test: /node_modules[\\/]@supabase[\\/]/, priority: 30 },
            { name: 'react', test: /node_modules[\\/](react|react-dom|react-router|react-router-dom|scheduler|@tanstack)[\\/]/, priority: 40 },
            { name: 'ui-vendor', test: /node_modules[\\/](@radix-ui|@floating-ui|sonner|lucide-react|react-remove-scroll[^\\/]*|aria-hidden|react-hook-form|@hookform|zod|date-fns|clsx|tailwind-merge|class-variance-authority)[\\/]/, priority: 35 },
          ],
        },
      },
    },
  },
  test: {
    environment: 'jsdom',
    globals: true,
    setupFiles: ['./src/test/setup.ts'],
    include: ['src/**/*.test.{ts,tsx}'],
  },
});
