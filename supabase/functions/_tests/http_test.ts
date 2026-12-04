// deno test --allow-env supabase/functions/_tests
// Authorization helpers of _shared/http.ts against a stubbed Supabase API
// (no network: globalThis.fetch is replaced for each test).
import { errorResponse, isServiceKeyRequest, readJson, ResponseError, verifyGymAdmin } from '../_shared/http.ts';

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

const SUPABASE_URL = 'https://stub.supabase.test';
const SECRET = 'sb_secret_stub_0123456789abcdef';

function setEnv() {
  Deno.env.set('SUPABASE_URL', SUPABASE_URL);
  Deno.env.set('SUPABASE_SECRET_KEYS', JSON.stringify({ default: SECRET, rotated: 'sb_secret_rotated_0123456789' }));
  Deno.env.delete('SUPABASE_SERVICE_ROLE_KEY');
}

type Account = { profile: Record<string, unknown> | null; role: Record<string, unknown> | null };

/** Stubs Auth (/auth/v1/user) and PostgREST (/rest/v1/profiles, /rest/v1/user_roles). */
function stubSupabase(tokens: Record<string, Account & { id: string }>) {
  const original = globalThis.fetch;
  globalThis.fetch = (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    const json = (body: unknown, status = 200) => Promise.resolve(new Response(JSON.stringify(body), {
      status, headers: { 'Content-Type': 'application/json' },
    }));
    if (url.pathname === '/auth/v1/user') {
      const token = request.headers.get('Authorization')?.replace(/^Bearer /, '') ?? '';
      const account = tokens[token];
      if (!account) return json({ code: 401, msg: 'invalid JWT' }, 401);
      return json({ id: account.id, aud: 'authenticated', role: 'authenticated', email: 'x@example.test' });
    }
    if (request.headers.get('apikey') !== SECRET) return json({ message: 'no service key' }, 401);
    const id = url.searchParams.get('id')?.replace('eq.', '') ?? url.searchParams.get('user_id')?.replace('eq.', '');
    const account = Object.values(tokens).find((candidate) => candidate.id === id);
    if (url.pathname === '/rest/v1/profiles') return json(account?.profile ?? null);
    if (url.pathname === '/rest/v1/user_roles') return json(account?.role ?? null);
    return json({ message: 'unexpected ' + url.pathname }, 404);
  };
  return () => { globalThis.fetch = original; };
}

const GYM = '11111111-1111-1111-1111-111111111111';
const OTHER_GYM = '22222222-2222-2222-2222-222222222222';
const accounts = {
  'admin-token': { id: 'a1', profile: { id: 'a1', gym_id: GYM, account_status: 'active' }, role: { role: 'admin', gym_id: GYM } },
  'staff-token': { id: 's1', profile: { id: 's1', gym_id: GYM, account_status: 'active' }, role: { role: 'staff', gym_id: GYM } },
  'member-token': { id: 'm1', profile: { id: 'm1', gym_id: GYM, account_status: 'active' }, role: { role: 'member', gym_id: GYM } },
  'suspended-token': { id: 'x1', profile: { id: 'x1', gym_id: GYM, account_status: 'suspended' }, role: { role: 'admin', gym_id: GYM } },
  'crossgym-token': { id: 'c1', profile: { id: 'c1', gym_id: GYM, account_status: 'active' }, role: { role: 'admin', gym_id: OTHER_GYM } },
  'noprofile-token': { id: 'n1', profile: null, role: null },
};

async function statusOf(token: string | null): Promise<number> {
  const headers: Record<string, string> = token ? { Authorization: `Bearer ${token}` } : {};
  try {
    await verifyGymAdmin(new Request('https://fn.test', { method: 'POST', headers }));
    return 200;
  } catch (error) {
    if (error instanceof ResponseError) return error.status;
    throw error;
  }
}

Deno.test('verifyGymAdmin: only an active admin of the same gym passes', async () => {
  setEnv();
  const restore = stubSupabase(accounts);
  try {
    assert(await statusOf('admin-token') === 200, 'active admin');
    assert(await statusOf(null) === 401, 'missing token');
    assert(await statusOf('forged-token') === 401, 'token Auth does not accept');
    assert(await statusOf('staff-token') === 403, 'staff');
    assert(await statusOf('member-token') === 403, 'member');
    assert(await statusOf('suspended-token') === 403, 'suspended admin');
    assert(await statusOf('crossgym-token') === 403, 'role row of another gym');
    assert(await statusOf('noprofile-token') === 403, 'user without profile');
  } finally {
    restore();
  }
});

Deno.test('isServiceKeyRequest: exact project secret keys only', () => {
  setEnv();
  const request = (headers: Record<string, string>) => new Request('https://fn.test', { method: 'POST', headers });
  assert(isServiceKeyRequest(request({ Authorization: `Bearer ${SECRET}` })), 'bearer secret');
  assert(isServiceKeyRequest(request({ apikey: 'sb_secret_rotated_0123456789' })), 'rotated secret');
  assert(!isServiceKeyRequest(request({ Authorization: `Bearer ${SECRET}x` })), 'longer key');
  assert(!isServiceKeyRequest(request({ Authorization: `Bearer ${SECRET.slice(0, -1)}` })), 'prefix of key');
  assert(!isServiceKeyRequest(request({ apikey: 'sb_publishable_abc' })), 'publishable key');
  assert(!isServiceKeyRequest(request({})), 'no key');
  Deno.env.set('SUPABASE_SECRET_KEYS', '');
  assert(!isServiceKeyRequest(request({ Authorization: 'Bearer ' })), 'empty configuration never matches');
});

Deno.test('errorResponse: unexpected errors give a generic message', async () => {
  const original = console.error;
  const logged: string[] = [];
  console.error = (...args: unknown[]) => { logged.push(args.map(String).join(' ')); };
  try {
    const response = errorResponse(new Error('duplicate key: Key (email)=(ravi@example.com) for sb_secret_abcdefghijkl'));
    assert(response.status === 500, 'status 500');
    const body = await response.json() as { error: string };
    assert(!body.error.includes('ravi') && !body.error.includes('sb_secret'), 'client message leaks details');
    assert(logged.length === 1 && !logged[0].includes('ravi@example.com') && !logged[0].includes('sb_secret_abc'), `log leaks: ${logged[0]}`);
    const known = errorResponse(new ResponseError(403, 'Only an active gym administrator can perform this action.'));
    assert(known.status === 403, 'ResponseError status kept');
  } finally {
    console.error = original;
  }
});

Deno.test('readJson: oversized bodies are 413', async () => {
  const big = new Request('https://fn.test', { method: 'POST', body: JSON.stringify({ a: 'x'.repeat(70 * 1024) }) });
  try {
    await readJson(big);
    throw new Error('expected 413');
  } catch (error) {
    assert(error instanceof ResponseError && error.status === 413, `unexpected ${error}`);
  }
});
