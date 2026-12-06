#!/usr/bin/env node
/**
 * Keeps a copy of every npm package the app needs inside the repository (vendor/npm-cache), so the project
 * still installs and builds if the npm registry, a package or a network connection is unavailable.
 *
 *   node scripts/vendor-npm.mjs      # (re)build vendor/npm-cache from package-lock.json — run after changing deps
 *   npm run install:offline          # install everything from vendor/npm-cache, no network
 *
 * The cache holds the exact tarballs package-lock.json pins (same integrity hashes). Platform-specific optional
 * packages (bundler/image native binaries) are kept only for the machines that build this app: macOS (Apple
 * Silicon and Intel) for development and Linux x64 with glibc for GitHub Actions and Vercel. Add a platform below
 * if you build somewhere else (e.g. Windows), then re-run this script.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const cacheDir = resolve(root, 'vendor/npm-cache');
const lock = JSON.parse(readFileSync(resolve(root, 'package-lock.json'), 'utf8'));

const PLATFORMS = [
  { os: 'darwin', cpu: 'arm64', libc: null },
  { os: 'darwin', cpu: 'x64', libc: null },
  { os: 'linux', cpu: 'x64', libc: 'glibc' },
];

/** npm's os/cpu/libc lists: ["linux"], ["!win32"] … true when the value is allowed (empty list = any). */
function allows(list, value) {
  if (!Array.isArray(list) || list.length === 0 || value === null) return true;
  const allow = list.filter((v) => !v.startsWith('!'));
  if (list.includes(`!${value}`)) return false;
  return allow.length === 0 || allow.includes(value);
}
const forSomePlatform = (pkg) => PLATFORMS.some((p) => allows(pkg.os, p.os) && allows(pkg.cpu, p.cpu) && allows(pkg.libc, p.os === 'linux' ? p.libc : null));

const tarballs = new Set();
let skipped = 0;
for (const [path, pkg] of Object.entries(lock.packages ?? {})) {
  if (!path || !pkg.resolved || pkg.link) continue; // root / workspace links
  if (!pkg.resolved.startsWith('https://')) continue;
  if (!forSomePlatform(pkg)) { skipped += 1; continue; }
  tarballs.add(pkg.resolved);
}

if (process.argv.includes('--clean') && existsSync(cacheDir)) rmSync(cacheDir, { recursive: true, force: true });

const list = [...tarballs].sort();
const BATCH = 60;
for (let i = 0; i < list.length; i += BATCH) {
  execFileSync('npm', ['cache', 'add', '--cache', cacheDir, ...list.slice(i, i + BATCH)], { stdio: ['ignore', 'ignore', 'inherit'] });
  process.stdout.write(`\rvendored ${Math.min(i + BATCH, list.length)}/${list.length} packages`);
}
process.stdout.write(`\nvendor/npm-cache ready (${list.length} packages; ${skipped} other-platform binaries skipped).\n`);
