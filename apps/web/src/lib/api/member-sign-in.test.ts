import { beforeEach, describe, expect, it, vi } from 'vitest';

const invoke = vi.fn();
const signInWithPassword = vi.fn();
const resetPasswordForEmail = vi.fn();
const signOut = vi.fn();
const getSession = vi.fn();
const rpc = vi.fn();
vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({
    rpc,
    functions: { invoke },
    auth: { signInWithPassword, resetPasswordForEmail, signOut, getSession },
  }),
}));

const MEMBER_USER = { id: 'u1', email: '9823011144@login.rangade.invalid', role: 'member', display_name: 'Rohan Patil' };

/** supabase-js FunctionsHttpError: `context` is the Response. */
function httpError(status: number) {
  return { name: 'FunctionsHttpError', message: 'Edge Function returned a non-2xx status code', context: new Response('{}', { status }) };
}

describe('supabase adapter: member sign-in with full name', () => {
  beforeEach(() => {
    vi.stubEnv('VITE_SUPABASE_URL', 'https://example.supabase.co');
    vi.stubEnv('VITE_SUPABASE_PUBLISHABLE_KEY', 'sb_publishable_test');
    for (const fn of [invoke, signInWithPassword, resetPasswordForEmail, signOut, getSession, rpc]) fn.mockReset();
    signInWithPassword.mockResolvedValue({ data: {}, error: null });
    signOut.mockResolvedValue({ error: null });
    getSession.mockResolvedValue({ data: { session: { access_token: 't' } }, error: null });
    rpc.mockImplementation(async (name: string) => (name === 'app_bootstrap'
      ? { data: { user: MEMBER_USER, gym: null, member: null, staff: null }, error: null }
      : { data: null, error: null }));
  });

  it('resolves the name to the login email, then signs in with the same password', async () => {
    invoke.mockResolvedValue({ data: { email: '9823011144@login.rangade.invalid' }, error: null });
    const { supabaseApi } = await import('@/lib/api/supabase');
    const user = await supabaseApi.auth.signIn('  Rohan   Patil ', '9823011144');
    expect(invoke).toHaveBeenCalledWith('member-sign-in', { body: { action: 'resolve', full_name: 'Rohan Patil', password: '9823011144' } });
    expect(signInWithPassword).toHaveBeenCalledWith({ email: '9823011144@login.rangade.invalid', password: '9823011144' });
    expect(user).toMatchObject({ id: 'u1', role: 'member' });
  });

  it.each([
    [400, 'UNAUTHENTICATED'],
    [401, 'UNAUTHENTICATED'],
    [404, 'UNAUTHENTICATED'],
    [409, 'CONFLICT'],
    [429, 'RATE_LIMITED'],
    [503, 'NOT_CONFIGURED'],
    [500, 'PROVIDER_ERROR'],
  ])('maps a %i from member-sign-in to %s and never calls Auth', async (status, code) => {
    invoke.mockResolvedValue({ data: null, error: httpError(status) });
    const { supabaseApi } = await import('@/lib/api/supabase');
    await expect(supabaseApi.auth.signIn('Rohan Patil', 'whatever1')).rejects.toMatchObject({ code });
    expect(signInWithPassword).not.toHaveBeenCalled();
  });

  it('reports a network failure as network unavailable', async () => {
    invoke.mockResolvedValue({ data: null, error: { name: 'FunctionsFetchError', message: 'Failed to send a request to the Edge Function', context: new TypeError('Failed to fetch') } });
    const { supabaseApi } = await import('@/lib/api/supabase');
    await expect(supabaseApi.auth.signIn('Rohan Patil', 'whatever1')).rejects.toThrow(/network unavailable/i);
  });

  it('a wrong password after the name resolves is UNAUTHENTICATED', async () => {
    invoke.mockResolvedValue({ data: { email: '9823011144@login.rangade.invalid' }, error: null });
    signInWithPassword.mockResolvedValue({ data: {}, error: { name: 'AuthApiError', code: 'invalid_credentials', status: 400, message: 'Invalid login credentials' } });
    const { supabaseApi } = await import('@/lib/api/supabase');
    await expect(supabaseApi.auth.signIn('Rohan Patil', 'wrong-pass1')).rejects.toMatchObject({ code: 'UNAUTHENTICATED' });
  });

  it('mobile-number and email sign-in skip the edge function', async () => {
    const { supabaseApi } = await import('@/lib/api/supabase');
    await supabaseApi.auth.signIn('98230 11144', 'Secret12345');
    expect(invoke).not.toHaveBeenCalled();
    expect(signInWithPassword).toHaveBeenCalledWith({ email: '9823011144@login.rangade.invalid', password: 'Secret12345' });
  });

  it('password reset prepares a member email via the function, then sends the Auth reset (even if the function fails)', async () => {
    invoke.mockRejectedValue(new Error('boom'));
    resetPasswordForEmail.mockResolvedValue({ data: {}, error: null });
    const { supabaseApi } = await import('@/lib/api/supabase');
    await supabaseApi.auth.requestPasswordReset(' rohan@example.com ');
    expect(invoke).toHaveBeenCalledWith('member-sign-in', { body: { action: 'reset', email: 'rohan@example.com' } });
    expect(resetPasswordForEmail).toHaveBeenCalledWith('rohan@example.com', expect.objectContaining({ redirectTo: expect.stringMatching(/\/reset-password$/) }));
  });

  it('password reset for a mobile number still points to the front desk', async () => {
    const { supabaseApi } = await import('@/lib/api/supabase');
    await expect(supabaseApi.auth.requestPasswordReset('9823011144')).rejects.toMatchObject({ code: 'VALIDATION' });
    expect(invoke).not.toHaveBeenCalled();
  });
});
