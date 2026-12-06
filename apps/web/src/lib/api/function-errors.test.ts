import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '@/lib/api/errors';
import { codeForFunctionStatus, toFunctionApiError, toMemberSignInError } from '@/lib/api/function-errors';

/** supabase-js FunctionsHttpError: generic message, the Response in `context`. */
function httpError(status: number, body: unknown = undefined) {
  const text = body === undefined ? '' : typeof body === 'string' ? body : JSON.stringify(body);
  return {
    name: 'FunctionsHttpError',
    message: 'Edge Function returned a non-2xx status code',
    context: new Response(text, { status, headers: { 'Content-Type': 'application/json' } }),
  };
}

const fetchError = { name: 'FunctionsFetchError', message: 'Failed to send a request to the Edge Function', context: new TypeError('Failed to fetch') };
const relayError = { name: 'FunctionsRelayError', message: 'Relay Error invoking the Edge Function', context: {} };

describe('codeForFunctionStatus', () => {
  it.each([
    [400, 'VALIDATION'], [413, 'VALIDATION'], [401, 'UNAUTHENTICATED'], [403, 'FORBIDDEN'], [404, 'NOT_FOUND'],
    [409, 'CONFLICT'], [429, 'RATE_LIMITED'], [503, 'NOT_CONFIGURED'], [500, 'PROVIDER_ERROR'], [502, 'PROVIDER_ERROR'],
    [504, 'PROVIDER_ERROR'], [418, 'UNKNOWN'],
  ])('%i -> %s', (status, code) => {
    expect(codeForFunctionStatus(status)).toBe(code);
  });
});

describe('toFunctionApiError', () => {
  it.each([
    [400, 'VALIDATION', 'Enter a valid 10-digit mobile number for the login.'],
    [401, 'UNAUTHENTICATED', 'Your session has expired. Sign in again.'],
    [403, 'FORBIDDEN', 'Only an active gym administrator can perform this action.'],
    [404, 'NOT_FOUND', 'Member record not found.'],
    [409, 'CONFLICT', 'This mobile number already has a login. Use another number or reset that login’s password.'],
    [429, 'RATE_LIMITED', 'Too many attempts. Wait a few minutes and try again.'],
    [503, 'NOT_CONFIGURED', 'Mobile-number passwords are blocked by the Auth password rules.'],
    [500, 'PROVIDER_ERROR', 'The status was saved, but sign-in could not be blocked. Retry this action.'],
  ])('a %i shows the server message as %s', async (status, code, message) => {
    const error = await toFunctionApiError(httpError(status, { error: message }));
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ code, message });
    expect(error.message).not.toMatch(/non-2xx/);
  });

  it('falls back to a friendly message when the body is not JSON or has no error', async () => {
    const html = await toFunctionApiError(httpError(502, '<html>Bad gateway</html>'));
    expect(html.code).toBe('PROVIDER_ERROR');
    expect(html.message).not.toMatch(/non-2xx|html/i);
    const empty = await toFunctionApiError(httpError(409));
    expect(empty.code).toBe('CONFLICT');
    expect(empty.message).not.toMatch(/non-2xx/);
    const blank = await toFunctionApiError(httpError(400, { error: '   ' }));
    expect(blank.code).toBe('VALIDATION');
    expect(blank.message.length).toBeGreaterThan(5);
  });

  it('caps an over-long server message', async () => {
    const error = await toFunctionApiError(httpError(400, { error: 'x'.repeat(5000) }));
    expect(error.message.length).toBeLessThanOrEqual(500);
  });

  it('does not consume the original response body', async () => {
    const raw = httpError(400, { error: 'Bad input.' });
    await toFunctionApiError(raw);
    await expect(raw.context.json()).resolves.toEqual({ error: 'Bad input.' });
  });

  it('maps a fetch failure to the network message and a relay failure to PROVIDER_ERROR', async () => {
    await expect(toFunctionApiError(fetchError)).resolves.toMatchObject({ code: 'UNKNOWN', message: expect.stringMatching(/network unavailable/i) });
    await expect(toFunctionApiError(relayError)).resolves.toMatchObject({ code: 'PROVIDER_ERROR' });
  });

  it('passes an ApiError through and never shows the generic supabase-js text', async () => {
    const original = new ApiError('FORBIDDEN', 'No.');
    await expect(toFunctionApiError(original)).resolves.toBe(original);
    const unknown = await toFunctionApiError({ name: 'FunctionsError', message: 'Edge Function returned a non-2xx status code' });
    expect(unknown.message).not.toMatch(/non-2xx/);
  });
});

describe('toMemberSignInError', () => {
  it.each([400, 401, 404])('a %i never reveals whether the name exists', async (status) => {
    const error = await toMemberSignInError(httpError(status, { error: 'invalid' }));
    expect(error).toMatchObject({ code: 'UNAUTHENTICATED', message: 'The name or password is incorrect.' });
  });

  it('shows the set-up advice on a 409 and the configuration hint on a 503', async () => {
    await expect(toMemberSignInError(httpError(409, { error: 'Sign-in could not be set up for this member. Ask the gym to create your login.' })))
      .resolves.toMatchObject({ code: 'CONFLICT', message: expect.stringMatching(/ask the gym/i) });
    await expect(toMemberSignInError(httpError(503, { error: 'Sign-in with a mobile number as password is blocked.' })))
      .resolves.toMatchObject({ code: 'NOT_CONFIGURED', message: expect.stringMatching(/blocked/) });
  });

  it('keeps server details of a 5xx out of the sign-in screen', async () => {
    await expect(toMemberSignInError(httpError(500, { error: 'internal detail' })))
      .resolves.toMatchObject({ code: 'PROVIDER_ERROR', message: expect.not.stringMatching(/internal detail/) });
  });

  it('maps network and relay failures', async () => {
    await expect(toMemberSignInError(fetchError)).resolves.toMatchObject({ message: expect.stringMatching(/network unavailable/i) });
    await expect(toMemberSignInError(relayError)).resolves.toMatchObject({ code: 'PROVIDER_ERROR' });
  });
});

// The adapter: every edge-function call (e.g. Add staff member) surfaces the function's own message.
const invoke = vi.fn();
const rpc = vi.fn();
vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({ rpc, functions: { invoke }, auth: {} }),
}));

describe('supabase adapter: edge function errors', () => {
  beforeEach(() => {
    vi.stubEnv('VITE_SUPABASE_URL', 'https://example.supabase.co');
    vi.stubEnv('VITE_SUPABASE_PUBLISHABLE_KEY', 'sb_publishable_test');
    invoke.mockReset();
    rpc.mockReset();
  });

  it('Add staff member shows why the login could not be created', async () => {
    invoke.mockResolvedValue({ data: null, error: httpError(409, { error: 'This mobile number already has a login. Use another number or reset that login’s password.' }) });
    const { supabaseApi } = await import('@/lib/api/supabase');
    await expect(supabaseApi.staff.create({
      full_name: 'Asha Patil', phone: '9823011144', password: 'Secret12345',
    } as Parameters<typeof supabaseApi.staff.create>[0])).rejects.toMatchObject({
      code: 'CONFLICT', message: expect.stringMatching(/already has a login/),
    });
    expect(rpc).not.toHaveBeenCalled();
  });

  it('a validation failure from admin-user is VALIDATION with the server text', async () => {
    invoke.mockResolvedValue({ data: null, error: httpError(400, { error: 'Use letters and numbers in the password.' }) });
    const { supabaseApi } = await import('@/lib/api/supabase');
    await expect(supabaseApi.staff.setLoginPassword('6f1c2a0e-1d2b-4c3d-8e9f-0a1b2c3d4e5f', 'abcdefghijk'))
      .rejects.toMatchObject({ code: 'VALIDATION', message: 'Use letters and numbers in the password.' });
  });
});
