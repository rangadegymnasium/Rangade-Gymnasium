import path from 'node:path';
import { defineConfig } from 'vitest/config';

// Real-backend integration tests: the production Supabase adapter (lib/api/supabase.ts)
// against a disposable local Postgres + PostgREST. Run with `npm run test:integration`.
const root = path.resolve(import.meta.dirname, '../..');

export default defineConfig({
  root,
  resolve: { alias: { '@': path.resolve(root, 'apps/web/src') } },
  define: { __APP_VERSION__: JSON.stringify('it'), __BUILD_ID__: JSON.stringify('it') },
  test: {
    environment: 'node',
    include: ['tests/integration/**/*.itest.ts'],
    globalSetup: ['tests/integration/global-setup.ts'],
    setupFiles: ['tests/integration/setup.ts'],
    // One shared database: files run one after another, tests in order.
    fileParallelism: false,
    sequence: { concurrent: false },
    testTimeout: 30_000,
    hookTimeout: 180_000,
  },
});
