import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';
import path from 'node:path';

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
  plugins: [
    react(),
    VitePWA({
      // Registered manually from app/pwa.tsx (skipped inside Capacitor native shells) with an update prompt.
      injectRegister: false,
      registerType: 'prompt',
      strategies: 'generateSW',
      includeAssets: ['favicon.svg', 'favicon-48x48.png', 'apple-touch-icon.png', 'offline.html'],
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
        globPatterns: ['**/*.{js,css,woff2,svg,png,webmanifest}', 'offline.html'],
        globIgnores: ['**/index.html'],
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
          groups: [
            { name: 'pdf', test: /node_modules[\\/](pdf-lib|@pdf-lib|pako)[\\/]/, priority: 30 },
            { name: 'charts', test: /node_modules[\\/](recharts|d3-[^\\/]+|victory-vendor|internmap|decimal\.js-light|es-toolkit|recharts-scale|react-smooth|immer|reselect|@reduxjs|redux|react-redux)[\\/]/, priority: 25 },
            { name: 'supabase', test: /node_modules[\\/]@supabase[\\/]/, priority: 20 },
            { name: 'react', test: /node_modules[\\/](react|react-dom|react-router|react-router-dom|scheduler|@tanstack)[\\/]/, priority: 15 },
            { name: 'ui-vendor', test: /node_modules[\\/](@radix-ui|@floating-ui|sonner|lucide-react|react-remove-scroll[^\\/]*|aria-hidden|react-hook-form|@hookform|zod|date-fns|clsx|tailwind-merge|class-variance-authority)[\\/]/, priority: 10 },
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
