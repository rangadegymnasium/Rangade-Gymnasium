import { describe, expect, it } from 'vitest';
import { ApiError } from '@/lib/api/errors';
import { toAuthApiError } from '@/lib/api/auth-errors';

/** Shapes of supabase-js v2 auth errors (AuthApiError has name/status/code/message). */
const authApiError = (status: number, code: string, message: string) => Object.assign(new Error(message), { name: 'AuthApiError', status, code });

describe('toAuthApiError', () => {
  it('wrong password is UNAUTHENTICATED (was UNKNOWN → "Something went wrong")', () => {
    expect(toAuthApiError(authApiError(400, 'invalid_credentials', 'Invalid login credentials')).code).toBe('UNAUTHENTICATED');
  });

  it('banned / unconfirmed accounts get exactly the wrong-password answer (no account-existence leak)', () => {
    const wrong = toAuthApiError(authApiError(400, 'invalid_credentials', 'Invalid login credentials'));
    for (const [code, message] of [['user_banned', 'User is banned'], ['email_not_confirmed', 'Email not confirmed']]) {
      const mapped = toAuthApiError(authApiError(400, code!, message!));
      expect(mapped.code).toBe(wrong.code);
      expect(mapped.message).toBe(wrong.message);
      expect(mapped.message).not.toMatch(/banned|confirm/i);
    }
  });

  it('rate limits (sign-in and the 2-per-hour reset mailer) are RATE_LIMITED', () => {
    expect(toAuthApiError(authApiError(429, 'over_request_rate_limit', 'Request rate limit reached')).code).toBe('RATE_LIMITED');
    expect(toAuthApiError(authApiError(429, 'over_email_send_rate_limit', 'Email rate limit exceeded')).code).toBe('RATE_LIMITED');
  });

  it('network failures say so instead of echoing a raw fetch error', () => {
    const err = Object.assign(new Error('Failed to fetch'), { name: 'AuthRetryableFetchError', status: 0 });
    expect(toAuthApiError(err).message).toMatch(/network unavailable/i);
  });

  it('expired reset/invite session maps to UNAUTHENTICATED so the "link expired" screen shows', () => {
    const missing = Object.assign(new Error('Auth session missing!'), { name: 'AuthSessionMissingError', status: 400 });
    expect(toAuthApiError(missing).code).toBe('UNAUTHENTICATED');
  });

  it('reauthentication-required password change asks the user to sign in again', () => {
    for (const code of ['reauthentication_needed', 'reauthentication_not_valid']) {
      const mapped = toAuthApiError(authApiError(400, code, 'Password update requires reauthentication'));
      expect(mapped.code).toBe('VALIDATION');
      expect(mapped.message).toMatch(/sign in again to change your password/i);
    }
  });

  it('password policy errors are VALIDATION with plain wording', () => {
    expect(toAuthApiError(authApiError(422, 'weak_password', 'Password is known to be weak')).code).toBe('VALIDATION');
    expect(toAuthApiError(authApiError(422, 'same_password', 'New password should be different')).code).toBe('VALIDATION');
  });

  it('passes ApiError through and maps 5xx to PROVIDER_ERROR', () => {
    const own = new ApiError('FORBIDDEN', 'x');
    expect(toAuthApiError(own)).toBe(own);
    expect(toAuthApiError(authApiError(500, 'unexpected_failure', 'boom')).code).toBe('PROVIDER_ERROR');
  });
});
