import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { mintJwt } from './jwt';

const here = import.meta.dirname;

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.unref();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      server.close(() => resolve(port));
    });
  });
}

function requireBinary(name: string, hint: string) {
  try {
    execFileSync(name, ['--version'], { stdio: 'ignore' });
  } catch {
    throw new Error(`${name} is not on PATH. ${hint}`);
  }
}

async function waitFor(url: string, child: ChildProcess, log: () => string) {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`PostgREST exited early:\n${log()}`);
    try {
      const response = await fetch(url);
      if (response.ok) return;
    } catch {
      // not listening yet
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`PostgREST did not become ready:\n${log()}`);
}

export default async function setup() {
  requireBinary('psql', 'Install PostgreSQL 17 client tools and start a local server (PGHOST/PGUSER/PGPASSWORD).');
  requireBinary('postgrest', 'Install PostgREST (brew install postgrest, or the release binary on Linux).');

  const db = process.env.RANGADE_IT_DB ?? `rangade_it_${process.pid}`;
  const secret = process.env.RANGADE_IT_JWT_SECRET ?? 'rangade-integration-only-secret-0123456789abcdef';
  const authPassword = 'rangade_it_authenticator';
  const port = await freePort();

  execFileSync('bash', [path.join(here, 'setup-db.sh')], {
    stdio: process.env.RANGADE_IT_VERBOSE ? 'inherit' : ['ignore', 'ignore', 'inherit'],
    env: { ...process.env, RANGADE_IT_DB: db, RANGADE_IT_AUTH_PASSWORD: authPassword },
  });

  const host = process.env.PGHOST && !process.env.PGHOST.startsWith('/') ? process.env.PGHOST : 'localhost';
  const pgPort = process.env.PGPORT ?? '5432';
  const workDir = mkdtempSync(path.join(tmpdir(), 'rangade-it-'));
  const configPath = path.join(workDir, 'postgrest.conf');
  writeFileSync(configPath, [
    `db-uri = "postgres://authenticator:${authPassword}@${host}:${pgPort}/${db}"`,
    'db-schemas = "public"',
    'db-anon-role = "anon"',
    `jwt-secret = "${secret}"`,
    `server-port = ${port}`,
    'server-host = "127.0.0.1"',
    'db-pool = 5',
    'log-level = "error"',
  ].join('\n'));

  let output = '';
  const child = spawn('postgrest', [configPath], { stdio: ['ignore', 'pipe', 'pipe'] });
  child.stdout?.on('data', (chunk) => { output += String(chunk); });
  child.stderr?.on('data', (chunk) => { output += String(chunk); });
  await waitFor(`http://127.0.0.1:${port}/`, child, () => output);

  const anonKey = mintJwt({ role: 'anon', iss: 'rangade-it' }, secret);
  Object.assign(process.env, {
    RANGADE_IT_DB: db,
    RANGADE_IT_JWT_SECRET: secret,
    RANGADE_IT_PGRST_URL: `http://127.0.0.1:${port}`,
    // The adapter builds `${url}/rest/v1`; tests/integration/setup.ts maps that onto PostgREST's root.
    VITE_SUPABASE_URL: `http://127.0.0.1:${port}`,
    VITE_SUPABASE_PUBLISHABLE_KEY: anonKey,
  });

  child.on('exit', (code, signal) => { output += `\n[postgrest exited: code=${code} signal=${signal}]\n`; });

  return async () => {
    // In CI, always show PostgREST's own log so backend failures are diagnosable.
    if (process.env.CI) console.log(`----- PostgREST log (last 4000 chars) -----\n${output.slice(-4000)}\n-----`);
    child.kill('SIGTERM');
    if (!process.env.RANGADE_IT_KEEP_DB) {
      try { execFileSync('dropdb', ['--if-exists', '--force', db], { stdio: 'ignore' }); } catch { /* best effort */ }
    }
  };
}
