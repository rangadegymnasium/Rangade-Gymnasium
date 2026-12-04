/**
 * Real-backend integration harness: the production adapter (supabaseApi) talks
 * to a local PostgREST over HTTP. Only the GoTrue (auth.*) and Edge Function
 * surfaces are emulated:
 *  - "sign in" = a session with a locally minted JWT written to the adapter's
 *    session storage (supabase-js then sends it as the Bearer token itself);
 *  - /functions/v1/admin-user invite/activate/delete_unlinked are emulated with
 *    the same service-role table writes the real edge function performs.
 */
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mintJwt } from './jwt';
import { loginEmailForMobile, normaliseMobile, passwordProblem } from '../../apps/web/src/lib/login-id';

export const OWNER_ID = 'a0000000-0000-4000-8000-000000000001';

const env = (name: string) => {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set; run through npm run test:integration.`);
  return value;
};

// ---------------------------------------------------------------------------
// SQL (superuser, test fixtures / assertions only)
// ---------------------------------------------------------------------------
export function sql(query: string): string {
  return execFileSync('psql', ['-X', '-q', '-tA', '-v', 'ON_ERROR_STOP=1', '-d', env('RANGADE_IT_DB'), '-c', query], {
    encoding: 'utf8',
    env: { ...process.env, PGTZ: 'Asia/Kolkata' },
  }).trim();
}
export const sqlJson = <T>(query: string): T => JSON.parse(sql(`select coalesce((${query})::text, 'null')`)) as T;
export const lit = (value: string) => `'${value.replaceAll("'", "''")}'`;

// ---------------------------------------------------------------------------
// Sessions
// ---------------------------------------------------------------------------
const store = new Map<string, string>();
export const memorySessionStorage = {
  async getItem(key: string) { return store.get(key) ?? null; },
  async setItem(key: string, value: string) { store.set(key, value); },
  async removeItem(key: string) { store.delete(key); },
};
const storageKey = () => `sb-${new URL(env('VITE_SUPABASE_URL')).hostname.split('.')[0]}-auth-token`;

export function tokenFor(userId: string, role: 'authenticated' | 'service_role' = 'authenticated') {
  return mintJwt(role === 'service_role' ? { role } : { sub: userId, role, aud: 'authenticated' }, env('RANGADE_IT_JWT_SECRET'));
}

/** Signs the adapter in as this auth user (no GoTrue round trip). */
export function signInAs(userId: string) {
  const now = Math.floor(Date.now() / 1000);
  store.set(storageKey(), JSON.stringify({
    access_token: tokenFor(userId),
    refresh_token: `it-refresh-${userId}`,
    token_type: 'bearer',
    expires_in: 6 * 3600,
    expires_at: now + 6 * 3600,
    user: {
      id: userId, aud: 'authenticated', role: 'authenticated', email: `${userId}@it.test`,
      app_metadata: { provider: 'email' }, user_metadata: {}, created_at: new Date().toISOString(),
    },
  }));
}
export const signInAsOwner = () => signInAs(OWNER_ID);
export function signOut() { store.delete(storageKey()); }

// ---------------------------------------------------------------------------
// Service-role PostgREST (what edge functions use)
// ---------------------------------------------------------------------------
async function service(method: string, pathAndQuery: string, body?: unknown, prefer?: string) {
  const response = await realFetch(`${env('RANGADE_IT_PGRST_URL')}/${pathAndQuery}`, {
    method,
    headers: {
      Authorization: `Bearer ${tokenFor('', 'service_role')}`,
      'Content-Type': 'application/json',
      Accept: 'application/json',
      ...(prefer ? { Prefer: prefer } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  if (!response.ok) throw new Error(`service ${method} ${pathAndQuery} -> ${response.status} ${text}`);
  return text ? JSON.parse(text) as unknown : null;
}

// ---------------------------------------------------------------------------
// admin-user edge function emulation (subset used by the adapter)
// ---------------------------------------------------------------------------
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

function bearerSub(headers: Headers): string | null {
  const token = headers.get('authorization')?.replace(/^Bearer\s+/i, '') ?? '';
  try {
    const payload = JSON.parse(Buffer.from(token.split('.')[1] ?? '', 'base64url').toString('utf8')) as { sub?: string };
    return payload.sub ?? null;
  } catch {
    return null;
  }
}

/** auth users created through the emulated create_login, by login email. */
export const invitedUsers = new Map<string, string>();

async function adminUser(headers: Headers, body: Record<string, unknown>): Promise<Response> {
  const caller = bearerSub(headers);
  const gymId = caller ? sql(`select p.gym_id from profiles p join user_roles r on r.user_id = p.id where p.id = ${lit(caller)} and r.role = 'admin' and p.account_status = 'active'`) : '';
  if (!gymId) return json(403, { error: 'Only gym administrators can manage accounts.' });
  const action = body.action;
  if (action === 'create_login') {
    // Mirrors supabase/functions/admin-user: mobile number + admin-set password (internal login email).
    const mobile = normaliseMobile(body.mobile);
    if (!mobile) return json(400, { error: 'Enter a valid 10-digit mobile number for the login.' });
    const problem = passwordProblem(String(body.password ?? ''));
    if (problem) return json(400, { error: problem });
    const email = loginEmailForMobile(mobile);
    const userId = randomUUID();
    sql(`insert into auth.users (id, email) values (${lit(userId)}, ${lit(email)})`);
    await service('POST', 'profiles', {
      id: userId, gym_id: gymId, email, display_name: String(body.display_name ?? ''), phone: String(body.phone ?? '') || null, account_status: 'invited',
    });
    invitedUsers.set(email, userId);
    return json(200, { user_id: userId });
  }
  if (action === 'activate') {
    const userId = String(body.user_id ?? '');
    const role = String(body.role ?? '');
    const target = await service('GET', `profiles?select=id,gym_id,account_status&id=eq.${userId}&gym_id=eq.${gymId}`) as { account_status: string }[];
    if (target[0]?.account_status !== 'invited') return json(404, { error: 'The invited account was not found.' });
    const link = role === 'member'
      ? await service('GET', `members?select=id&auth_user_id=eq.${userId}&gym_id=eq.${gymId}`) as unknown[]
      : await service('GET', `staff_profiles?select=id&user_id=eq.${userId}&gym_id=eq.${gymId}`) as unknown[];
    if (link.length === 0) return json(409, { error: 'Create the member or staff record before activating its login.' });
    const permissions = { health_access: false, export_reports: false, manage_payments: false, reverse_payments: false, manage_staff: false, manage_settings: false, manage_roles: false };
    await service('POST', 'user_roles', { user_id: userId, gym_id: gymId, role, permissions, assigned_by: caller }, 'resolution=merge-duplicates');
    await service('PATCH', `profiles?id=eq.${userId}`, { account_status: 'active' });
    return json(200, { user_id: userId, activated: true });
  }
  if (action === 'delete_unlinked') {
    const userId = String(body.user_id ?? '');
    sql(`delete from auth.users where id = ${lit(userId)} and not exists (select 1 from user_roles where user_id = ${lit(userId)})`);
    return json(200, { user_id: userId, deleted: true });
  }
  return json(400, { error: `admin-user action ${String(action)} is not emulated` });
}

// ---------------------------------------------------------------------------
// fetch bridge: ${VITE_SUPABASE_URL}/rest/v1/* -> PostgREST root
// ---------------------------------------------------------------------------
const realFetch: typeof fetch = globalThis.fetch.bind(globalThis);

export function installFetchBridge() {
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    const base = new URL(env('VITE_SUPABASE_URL'));
    if (url.host !== base.host) return realFetch(request);
    if (url.pathname.startsWith('/rest/v1/')) {
      url.pathname = url.pathname.slice('/rest/v1'.length);
      const body = request.method === 'GET' || request.method === 'HEAD' ? undefined : await request.text();
      return realFetch(url, { method: request.method, headers: request.headers, body });
    }
    if (url.pathname === '/functions/v1/admin-user') {
      return adminUser(request.headers, await request.json() as Record<string, unknown>);
    }
    return json(501, { error: `${url.pathname} is not available in the integration harness` });
  }) as typeof fetch;
}

// ---------------------------------------------------------------------------
// Fixture helpers
// ---------------------------------------------------------------------------
let phoneSeq = Math.floor(Math.random() * 1e6);
/** Unique valid Indian mobile number per call. */
export function uniquePhone(): string {
  phoneSeq += 1;
  return `9${String(100000000 + ((process.pid * 7919 + phoneSeq) % 900000000)).padStart(9, '0')}`;
}
export const today = () => sql(`select (now() at time zone 'Asia/Kolkata')::date`);
