// deno test --allow-env supabase/functions/_tests
// Drives the member-sign-in handler with Deno.serve captured and fetch stubbed (no network, no database).

type Call = { method: string; path: string; body: unknown };
type Route = (call: Call) => Response | undefined;

const SUPABASE_URL = 'http://supabase.test';
let route: Route = () => undefined;
let calls: Call[] = [];

function assertEquals(actual: unknown, expected: unknown, label = ''): void {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    throw new Error(`${label} expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
  }
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

const authUser = (id: string, email: string) => ({ id, email, aud: 'authenticated', role: 'authenticated', app_metadata: {}, user_metadata: {}, created_at: '' });

globalThis.fetch = (async (input: Request | URL | string, init?: RequestInit) => {
  const request = new Request(input, init);
  const url = new URL(request.url);
  const text = await request.text();
  const call: Call = { method: request.method, path: url.pathname + url.search, body: text ? JSON.parse(text) : null };
  calls.push(call);
  const response = route(call);
  if (!response) throw new Error(`unexpected request ${call.method} ${call.path}`);
  return response;
}) as typeof fetch;

Deno.env.set('SUPABASE_URL', SUPABASE_URL);
Deno.env.set('SUPABASE_SERVICE_ROLE_KEY', 'service-key-for-tests');
let handler: ((request: Request) => Promise<Response>) | null = null;
// deno-lint-ignore no-explicit-any
(Deno as any).serve = (h: (request: Request) => Promise<Response>) => {
  handler = h;
  return {} as Deno.HttpServer;
};
await import('../member-sign-in/index.ts');

async function post(body: unknown): Promise<{ status: number; body: Record<string, unknown> }> {
  if (!handler) throw new Error('handler not registered');
  const response = await handler(new Request('http://fn.test/member-sign-in', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  }));
  return { status: response.status, body: await response.json() };
}

function setup(r: Route) {
  calls = [];
  route = r;
}

const opts = { sanitizeOps: false, sanitizeResources: false };
const MEMBER_ID = '11111111-2222-3333-4444-555555555555';
const GYM_ID = '99999999-2222-3333-4444-555555555555';
const create = (email: string | null) => ({
  status: 'create', member_id: MEMBER_ID, gym_id: GYM_ID, full_name: 'Ravi Kumar', mobile: '9876543210', email,
});

Deno.test({ name: 'resolve ok returns the Auth email', ...opts, fn: async () => {
  setup(({ path }) => path === '/rest/v1/rpc/member_login_resolve' ? json({ status: 'ok', email: 'a@b.co' }) : undefined);
  const res = await post({ action: 'resolve', full_name: 'Ravi Kumar', password: 'secret' });
  assertEquals(res, { status: 200, body: { email: 'a@b.co' } });
  assertEquals(calls[0].body, { p_full_name: 'Ravi Kumar', p_password: 'secret' }, 'rpc args');
} });

Deno.test({ name: 'resolve invalid / rate_limited / bad input', ...opts, fn: async () => {
  setup(() => json({ status: 'invalid' }));
  assertEquals(await post({ action: 'resolve', full_name: 'Ravi Kumar', password: 'x' }), { status: 401, body: { error: 'invalid' } });
  setup(() => json({ status: 'rate_limited' }));
  assertEquals((await post({ action: 'resolve', full_name: 'Ravi Kumar', password: 'x' })).status, 429);
  setup(() => undefined);
  assertEquals((await post({ action: 'resolve', full_name: 'R', password: 'x' })).status, 400);
  assertEquals((await post({ action: 'resolve', full_name: 'Ravi', password: 'x'.repeat(73) })).status, 400);
  assertEquals((await post({ action: 'resolve', full_name: 42, password: 'x' })).status, 400);
  assertEquals((await post({ action: 'nope' })).status, 400);
  assertEquals(calls.length, 0, 'no requests for bad input');
} });

Deno.test({ name: 'create: real email taken -> internal mobile address, profile + self link', ...opts, fn: async () => {
  const created: string[] = [];
  setup(({ method, path, body }) => {
    if (path === '/rest/v1/rpc/member_login_resolve') return json(create('Ravi@Example.com'));
    if (method === 'POST' && path === '/auth/v1/admin/users') {
      const b = body as { email: string; password: string; email_confirm: boolean };
      created.push(b.email);
      assertEquals([b.password, b.email_confirm], ['9876543210', true], 'createUser');
      if (b.email === 'ravi@example.com') return json({ code: 'email_exists', msg: 'A user with this email address has already been registered' }, 422);
      return json(authUser('aaaaaaaa-0000-4000-8000-000000000001', b.email));
    }
    if (method === 'POST' && path.startsWith('/rest/v1/profiles')) return new Response(null, { status: 201 });
    if (path === '/rest/v1/rpc/member_self_link_login') return json({ member_id: MEMBER_ID, user_id: 'aaaaaaaa-0000-4000-8000-000000000001' });
    return undefined;
  });
  const res = await post({ action: 'resolve', full_name: 'Ravi Kumar', password: '9876543210' });
  assertEquals(res, { status: 200, body: { email: '9876543210@login.rangade.invalid' } });
  assertEquals(created, ['ravi@example.com', '9876543210@login.rangade.invalid'], 'emails tried');
  const profile = calls.find((c) => c.path.startsWith('/rest/v1/profiles'))!.body as Record<string, unknown>;
  assertEquals([profile.id, profile.gym_id, profile.phone, profile.account_status], ['aaaaaaaa-0000-4000-8000-000000000001', GYM_ID, '+919876543210', 'invited'], 'profile');
  assertEquals(calls.at(-1)!.body, { p_member_id: MEMBER_ID, p_user_id: 'aaaaaaaa-0000-4000-8000-000000000001' }, 'link args');
} });

Deno.test({ name: 'create: weak-password rule -> 503 with dashboard hint', ...opts, fn: async () => {
  setup(({ path }) => {
    if (path === '/rest/v1/rpc/member_login_resolve') return json(create(null));
    if (path === '/auth/v1/admin/users') return json({ code: 'weak_password', msg: 'Password should contain at least one character of each' }, 422);
    return undefined;
  });
  const res = await post({ action: 'resolve', full_name: 'Ravi Kumar', password: '9876543210' });
  assertEquals(res.status, 503);
  if (!String(res.body.error).includes('No required characters')) throw new Error('missing dashboard hint');
} });

Deno.test({ name: 'create: link failure deletes the profile and Auth user', ...opts, fn: async () => {
  setup(({ method, path }) => {
    if (path === '/rest/v1/rpc/member_login_resolve') return json(create(null));
    if (method === 'POST' && path === '/auth/v1/admin/users') return json(authUser('aaaaaaaa-0000-4000-8000-000000000002', '9876543210@login.rangade.invalid'));
    if (method === 'POST' && path.startsWith('/rest/v1/profiles')) return new Response(null, { status: 201 });
    if (path === '/rest/v1/rpc/member_self_link_login') return json({ code: 'P0001', message: 'CONFLICT', hint: 'already' }, 400);
    if (method === 'DELETE' && path.startsWith('/rest/v1/profiles?id=eq.aaaaaaaa-0000-4000-8000-000000000002')) return new Response(null, { status: 204 });
    if (method === 'GET' && path === '/auth/v1/admin/users/aaaaaaaa-0000-4000-8000-000000000002') {
      return json(authUser('aaaaaaaa-0000-4000-8000-000000000002', '9876543210@login.rangade.invalid'));
    }
    if (method === 'DELETE' && path === '/auth/v1/admin/users/aaaaaaaa-0000-4000-8000-000000000002') return json({});
    return undefined;
  });
  const res = await post({ action: 'resolve', full_name: 'Ravi Kumar', password: '9876543210' });
  assertEquals(res.status, 409);
  if (!calls.some((c) => c.method === 'DELETE' && c.path === '/auth/v1/admin/users/aaaaaaaa-0000-4000-8000-000000000002')) throw new Error('Auth user not deleted');
  if (!calls.some((c) => c.method === 'DELETE' && c.path.startsWith('/rest/v1/profiles'))) throw new Error('profile not deleted');
} });

Deno.test({ name: 'reset moves logins onto the member email and never reveals a match', ...opts, fn: async () => {
  setup(({ method, path }) => {
    if (path === '/rest/v1/rpc/member_reset_email_targets') {
      return json([
        { user_id: 'aaaaaaaa-0000-4000-8000-000000000003', auth_email: '9876543210@login.rangade.invalid', member_email: 'ravi@example.com' },
        { user_id: 'aaaaaaaa-0000-4000-8000-000000000004', auth_email: 'ravi@example.com', member_email: 'ravi@example.com' },
      ]);
    }
    if (method === 'PUT' && path === '/auth/v1/admin/users/aaaaaaaa-0000-4000-8000-000000000003') return json(authUser('aaaaaaaa-0000-4000-8000-000000000003', 'ravi@example.com'));
    if (method === 'PATCH' && path.startsWith('/rest/v1/profiles')) return new Response(null, { status: 204 });
    return undefined;
  });
  assertEquals(await post({ action: 'reset', email: ' Ravi@Example.com ' }), { status: 200, body: { ok: true } });
  assertEquals(calls[0].body, { p_email: 'ravi@example.com' }, 'rpc args');
  const updates = calls.filter((c) => c.method === 'PUT');
  assertEquals(updates.map((c) => [c.path, c.body]), [['/auth/v1/admin/users/aaaaaaaa-0000-4000-8000-000000000003', { email: 'ravi@example.com', email_confirm: false }]], 'updates');

  setup(({ path }) => path === '/rest/v1/rpc/member_reset_email_targets' ? json([]) : undefined);
  assertEquals(await post({ action: 'reset', email: 'nobody@example.com' }), { status: 200, body: { ok: true } });
  setup(() => undefined);
  assertEquals((await post({ action: 'reset', email: 'not-an-email' })).status, 400);
} });
