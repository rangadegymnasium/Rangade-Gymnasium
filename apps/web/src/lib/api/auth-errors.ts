import { ApiError } from '@/lib/api/errors';

/**
 * Maps a supabase-js auth error (AuthApiError / AuthRetryableFetchError / AuthSessionMissingError …) to an
 * ApiError the screens understand. Auth errors carry `code`/`status`, not our ApiErrorCode strings, so the
 * generic mapper turned every failed sign-in — including a plain wrong password — into UNKNOWN, which the
 * sign-in screen showed as "Something went wrong: Invalid login credentials".
 *
 * Privacy: `user_banned` and `email_not_confirmed` are reported by GoTrue without checking the password, so
 * they get exactly the same answer as wrong credentials — the screen must never reveal that an account exists.
 */
export function toAuthApiError(error: unknown): ApiError {
  if (error instanceof ApiError) return error;
  const e = (error ?? {}) as { name?: string; code?: string; status?: number; message?: string };
  const code = typeof e.code === 'string' ? e.code : '';
  const status = typeof e.status === 'number' ? e.status : 0;
  const name = typeof e.name === 'string' ? e.name : '';
  const message = typeof e.message === 'string' ? e.message : '';

  if (status === 429 || /rate_limit/i.test(code)) {
    return new ApiError('RATE_LIMITED', 'Too many attempts. Please wait a few minutes and try again.');
  }
  if (name === 'AuthRetryableFetchError' || /failed to fetch|networkerror|load failed|network request failed/i.test(message)) {
    return new ApiError('UNKNOWN', 'Network unavailable. Check your connection and try again.');
  }
  if (['invalid_credentials', 'user_banned', 'email_not_confirmed', 'user_not_found', 'invalid_grant'].includes(code)
    || (status === 400 && /invalid login credentials/i.test(message))) {
    return new ApiError('UNAUTHENTICATED', 'The email or password is incorrect.');
  }
  if (name === 'AuthSessionMissingError' || ['session_not_found', 'session_expired', 'refresh_token_not_found', 'refresh_token_already_used', 'bad_jwt', 'no_authorization'].includes(code) || status === 401) {
    return new ApiError('UNAUTHENTICATED', 'Your session has expired. Please sign in again.');
  }
  // "Secure password change" is on: a session older than Supabase's window must re-authenticate first.
  if (code === 'reauthentication_needed' || code === 'reauthentication_not_valid' || /requires reauthentication/i.test(message)) {
    return new ApiError('VALIDATION', 'For your security, please sign in again to change your password — or use a new reset link from the sign-in screen.');
  }
  if (code === 'weak_password') {
    return new ApiError('VALIDATION', 'This password is too easy to guess. Choose a longer one with letters, numbers and symbols.');
  }
  if (code === 'same_password') {
    return new ApiError('VALIDATION', 'Choose a password that is different from your current one.');
  }
  if (status >= 500) {
    return new ApiError('PROVIDER_ERROR', 'The sign-in service is temporarily unavailable. Please try again shortly.');
  }
  return new ApiError('UNKNOWN', message || 'The request could not be completed.');
}
