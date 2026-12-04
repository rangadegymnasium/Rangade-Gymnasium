import { readFileSync } from 'node:fs';
import path from 'node:path';

/**
 * Hosting config guard. Vercel uses apps/web/vercel.json (Root Directory apps/web); the root vercel.json is
 * the fallback when the project is built from the repo root. Both must stay in step and keep these rules.
 */
type Header = { key: string; value: string };
type VercelConfig = {
  rewrites: Array<{ source: string; destination: string }>;
  headers: Array<{ source: string; headers: Header[] }>;
};

const repoRoot = path.resolve(import.meta.dirname, '../../../..');
const load = (file: string) => JSON.parse(readFileSync(path.join(repoRoot, file), 'utf8')) as VercelConfig;
const configs = { 'apps/web/vercel.json': load('apps/web/vercel.json'), 'vercel.json': load('vercel.json') };

/** Vercel `source` patterns are path-to-regexp; the ones used here are plain regex groups anchored at "/". */
const sourceMatches = (source: string, pathname: string) => new RegExp(`^${source}$`).test(pathname);

function headersFor(config: VercelConfig, pathname: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const rule of config.headers) {
    if (sourceMatches(rule.source, pathname)) for (const h of rule.headers) out[h.key.toLowerCase()] = h.value;
  }
  return out;
}

describe.each(Object.entries(configs))('%s', (_name, config) => {
  it('rewrites app routes to index.html but never hashed assets (a missing chunk must 404, not be cached HTML)', () => {
    const spa = config.rewrites.find((r) => r.destination === '/index.html');
    expect(spa).toBeDefined();
    for (const route of ['/', '/login', '/member', '/admin/members/123', '/i/abc', '/assetsx']) {
      expect(sourceMatches(spa!.source, route), route).toBe(true);
    }
    expect(sourceMatches(spa!.source, '/assets/index-OLDHASH.js')).toBe(false);
    expect(sourceMatches(spa!.source, '/assets/charts-OLDHASH.js')).toBe(false);
  });

  it('caches hashed assets for a year and revalidates the shell, service worker and manifest', () => {
    expect(headersFor(config, '/assets/index-abc.js')['cache-control']).toBe('public, max-age=31536000, immutable');
    for (const file of ['/sw.js', '/index.html', '/manifest.webmanifest', '/offline.html']) {
      expect(headersFor(config, file)['cache-control'], file).toBe('no-cache');
    }
    expect(headersFor(config, '/login')['cache-control']).toBeUndefined();
  });

  it('sends the security headers on every route with a strict CSP', () => {
    const h = headersFor(config, '/admin/members');
    expect(h['x-content-type-options']).toBe('nosniff');
    expect(h['x-frame-options']).toBe('DENY');
    expect(h['strict-transport-security']).toMatch(/max-age=\d{8,}/);
    expect(h['referrer-policy']).toBe('strict-origin-when-cross-origin');
    const csp = h['content-security-policy'] ?? '';
    expect(csp).toMatch(/script-src 'self'(;|$)/);
    expect(csp).not.toMatch(/unsafe-eval/);
    expect(csp).toMatch(/frame-ancestors 'none'/);
    expect(csp).toMatch(/base-uri 'self'/);
    expect(csp).toMatch(/connect-src [^;]*https:\/\/\*\.supabase\.co/);
  });
});

it('root and apps/web vercel.json agree on rewrites and headers', () => {
  const a = configs['apps/web/vercel.json'];
  const b = configs['vercel.json'];
  expect(b.rewrites).toEqual(a.rewrites);
  expect(b.headers).toEqual(a.headers);
});
