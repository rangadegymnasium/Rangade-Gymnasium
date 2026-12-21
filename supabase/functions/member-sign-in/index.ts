// Anonymous member sign-in by full name (owner decision, 2026-12-05).
//
// Members sign in with their registered full name + a password that is their registered 10-digit mobile
// number, unless they changed it later. This function only tells the browser which Auth email to sign in
// with; the browser then calls signInWithPassword itself, so Auth still checks the password and applies its
// own limits. A member with no login yet gets one here the first time they use name + mobile number.
// Email is optional and only used for password reset (action `reset`). Staff/owner sign-in is unchanged.
//
// The matching and the per-name rate limit live in the database (master 11.5, service role only).
// Logs never carry names, phone numbers, emails or passwords.
import { errorResponse, jsonResponse, readJson, ResponseError, serve, serviceClient } from '../_shared/http.ts';
import { isWeakPasswordError, loginEmailForMobile, memberLoginEmailFallback, normaliseMobile } from '../_shared/logins.ts';

const NAME_MAX = 120;
const PASSWORD_MAX = 72;
const EMAIL_MAX = 254;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

const WEAK_PASSWORD_MESSAGE =
  'Sign-in with a mobile number as password is blocked by the Auth password rules. In Supabase Dashboard → Authentication → Providers → Email, set Password requirements to "No required characters" (minimum length 10).';

type Client = ReturnType<typeof serviceClient>;

type Resolution =
  | { status: 'ok'; email: string }
  | { status: 'create'; member_id: string; gym_id: string; full_name: string; mobile: string; email: string | null }
  | { status: 'invalid' }
  | { status: 'rate_limited' };

function boundedString(value: unknown, max: number): string | null {
  if (typeof value !== 'string') return null;
  if (value.length === 0 || value.length > max) return null;
  return value;
}

type AuthErrorLike = { code?: string; message?: string; status?: number } | null | undefined;

function isEmailTaken(error: AuthErrorLike): boolean {
  if (!error) return false;
  return error.code === 'email_exists' || error.code === 'user_already_exists' ||
    /already|exists|registered/i.test(error.message ?? '');
}

/** Auth user for a member who has no login yet: their real email first, then internal mobile addresses. */
async function createAuthUser(client: Client, member: Extract<Resolution, { status: 'create' }>) {
  const candidates = [
    member.email?.trim().toLowerCase() || null,
    loginEmailForMobile(member.mobile),
    memberLoginEmailFallback(member.mobile, member.member_id),
  ].filter((email): email is string => Boolean(email));
  for (const email of [...new Set(candidates)]) {
    const { data, error } = await client.auth.admin.createUser({
      email,
      password: member.mobile,
      email_confirm: true,
      user_metadata: { display_name: member.full_name, gym_id: member.gym_id, login_mobile: member.mobile },
    });
    if (!error && data.user) return { userId: data.user.id, email };
    if (isWeakPasswordError(error)) throw new ResponseError(503, WEAK_PASSWORD_MESSAGE);
    if (!isEmailTaken(error)) {
      console.error('member-sign-in: createUser failed', error?.code ?? error?.status ?? 'unknown');
      throw new ResponseError(500, 'Sign-in could not be set up. Try again.');
    }
  }
  throw new ResponseError(409, 'Sign-in could not be set up for this member. Ask the gym to create your login.');
}

async function resolve(client: Client, body: Record<string, unknown>): Promise<Response> {
  const fullName = boundedString(body.full_name, NAME_MAX);
  const password = boundedString(body.password, PASSWORD_MAX);
  if (!fullName || fullName.trim().length < 2 || !password) {
    throw new ResponseError(400, 'Enter your full name and password.');
  }
  const { data, error } = await client.rpc('member_login_resolve', { p_full_name: fullName, p_password: password });
  if (error || !data) {
    console.error('member-sign-in: resolve failed', error?.code ?? 'unknown');
    throw new ResponseError(500, 'Sign-in is unavailable right now. Try again.');
  }
  const result = data as Resolution;
  if (result.status === 'ok') return jsonResponse({ email: result.email });
  if (result.status === 'rate_limited') {
    return jsonResponse({ error: 'Too many attempts. Wait a few minutes and try again.' }, 429);
  }
  if (result.status !== 'create') return jsonResponse({ error: 'invalid' }, 401);

  // First sign-in of a member without a login: the database confirmed the password is their mobile number.
  if (normaliseMobile(result.mobile) !== result.mobile) throw new ResponseError(500, 'Sign-in could not be set up. Try again.');
  const { userId, email } = await createAuthUser(client, result);
  const cleanUp = async () => {
    // No orphans: remove the profile (if written) and the Auth user.
    await client.from('profiles').delete().eq('id', userId).then(() => undefined, () => undefined);
    await client.auth.admin.deleteUser(userId).catch(() => undefined);
  };
  try {
    const { error: profileError } = await client.from('profiles').insert({
      id: userId, gym_id: result.gym_id, email, display_name: result.full_name,
      phone: `+91${result.mobile}`, account_status: 'invited',
    });
    if (profileError) {
      console.error('member-sign-in: profile insert failed', profileError.code ?? 'unknown');
      throw new ResponseError(500, 'Sign-in could not be set up. Try again.');
    }
    const { error: linkError } = await client.rpc('member_self_link_login', {
      p_member_id: result.member_id, p_user_id: userId,
    });
    if (linkError) {
      console.error('member-sign-in: link failed', linkError.code ?? 'unknown');
      // Usually a second sign-in for the same member finished first.
      throw new ResponseError(409, 'Your login is already being set up. Try signing in again.');
    }
  } catch (error) {
    await cleanUp();
    throw error;
  }
  return jsonResponse({ email });
}

const RESET_WINDOW_MS = 10 * 60 * 1000;
const RESET_MAX_PER_KEY = 5;
const resetAttempts = new Map<string, number[]>();

function isResetRateLimited(key: string): boolean {
  const now = Date.now();
  const recent = (resetAttempts.get(key) ?? []).filter((ts) => now - ts < RESET_WINDOW_MS);
  if (recent.length >= RESET_MAX_PER_KEY) {
    resetAttempts.set(key, recent);
    return true;
  }
  recent.push(now);
  resetAttempts.set(key, recent);
  if (resetAttempts.size > 1000) {
    for (const [k, list] of resetAttempts) {
      if (list.every((ts) => now - ts >= RESET_WINDOW_MS)) resetAttempts.delete(k);
    }
  }
  return false;
}

function isInternalLoginEmail(email: string | null | undefined): boolean {
  if (!email) return false;
  const lower = email.toLowerCase();
  return lower.endsWith('@member.rangadegym.in') || lower.endsWith('@rangadegym.in');
}

async function reset(client: Client, request: Request, body: Record<string, unknown>): Promise<Response> {
  const raw = boundedString(body.email, EMAIL_MAX);
  const email = raw?.trim().toLowerCase() ?? '';
  if (!EMAIL.test(email)) throw new ResponseError(400, 'Enter a valid email address.');
  const clientIp = request.headers.get('cf-connecting-ip')
    ?? request.headers.get('x-real-ip')
    ?? request.headers.get('x-forwarded-for')?.split(',')[0]?.trim()
    ?? 'unknown';
  if (isResetRateLimited(`ip:${clientIp}`) || isResetRateLimited(`email:${email}`)) {
    return jsonResponse({ error: 'Too many attempts. Wait a few minutes and try again.' }, 429);
  }
  const { data, error } = await client.rpc('member_reset_email_targets', { p_email: email });
  if (error) {
    console.error('member-sign-in: reset lookup failed', error.code ?? 'unknown');
  } else if (Array.isArray(data)) {
    // Only move synthetic internal logins onto the member's email; never overwrite a real verified email.
    for (const target of data as Array<{ user_id?: string; auth_email?: string | null; member_email?: string | null }>) {
      if (!target.user_id || !target.member_email) continue;
      if ((target.auth_email ?? '').toLowerCase() === target.member_email.toLowerCase()) continue;
      if (target.auth_email && !isInternalLoginEmail(target.auth_email)) continue;
      const { error: updateError } = await client.auth.admin.updateUserById(target.user_id, {
        email: target.member_email, email_confirm: false,
      }).catch((thrown: unknown) => ({ error: { code: thrown instanceof Error ? thrown.name : 'thrown', status: undefined } }));
      if (updateError) {
        // e.g. the address already belongs to another login: skip it silently.
        console.error('member-sign-in: reset email move skipped', updateError.code ?? updateError.status ?? 'unknown');
        continue;
      }
      await client.from('profiles').update({ email: target.member_email }).eq('id', target.user_id)
        .then(({ error: profileError }) => {
          if (profileError) console.error('member-sign-in: profile email sync failed', profileError.code ?? 'unknown');
        });
    }
  }
  // Never reveal whether anyone matched.
  return jsonResponse({ ok: true });
}

serve(async (request) => {
  try {
    if (request.method !== 'POST') throw new ResponseError(405, 'Method not allowed.');
    const body = await readJson(request, 4 * 1024);
    const client = serviceClient();
    if (body.action === 'resolve') return await resolve(client, body);
    if (body.action === 'reset') return await reset(client, request, body);
    throw new ResponseError(400, 'Unknown sign-in action.');
  } catch (error) {
    return errorResponse(error);
  }
});
