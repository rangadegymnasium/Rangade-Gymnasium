import { ApiError, type ApiErrorCode } from '@/lib/api/errors';

/**
 * Maps a supabase-js Edge Function failure to an ApiError the screens can show.
 *
 * supabase-js reports every non-2xx answer as `FunctionsHttpError` with the generic message "Edge Function returned
 * a non-2xx status code"; the real reason is in `context` (the Response), whose JSON body is `{ error: string }`
 * (supabase/functions/_shared/http.ts errorResponse). The status decides the code, the server's message is shown.
 */

const NETWORK_MESSAGE = 'Network unavailable. Check your connection and try again.';
const NETWORK_PATTERN = /failed to fetch|networkerror|load failed|network request failed/i;
const MAX_MESSAGE_LENGTH = 500;

const DEFAULT_MESSAGES: Record<ApiErrorCode, string> = {
  VALIDATION: 'Some details are invalid. Check them and try again.',
  UNAUTHENTICATED: 'Your session has expired. Please sign in again.',
  FORBIDDEN: 'You do not have permission to do this.',
  NOT_FOUND: 'The record was not found. It may have been removed.',
  CONFLICT: 'This could not be saved because it conflicts with existing data. Refresh and try again.',
  DUPLICATE_MEMBER: 'A member with these details already exists.',
  RATE_LIMITED: 'Too many attempts. Please wait a few minutes and try again.',
  NOT_CONFIGURED: 'This feature is not set up yet. Ask the gym administrator.',
  PROVIDER_ERROR: 'The server could not complete this request. Please try again shortly.',
  UNKNOWN: 'The request could not be completed.',
};

/** ApiError code for an Edge Function HTTP status. */
export function codeForFunctionStatus(status: number): ApiErrorCode {
  if (status === 400 || status === 413 || status === 415 || status === 422) return 'VALIDATION';
  if (status === 401) return 'UNAUTHENTICATED';
  if (status === 403) return 'FORBIDDEN';
  if (status === 404) return 'NOT_FOUND';
  if (status === 409) return 'CONFLICT';
  if (status === 429) return 'RATE_LIMITED';
  if (status === 503) return 'NOT_CONFIGURED';
  if (status >= 500) return 'PROVIDER_ERROR';
  return 'UNKNOWN';
}

export type FunctionFailure =
  | { kind: 'http'; status: number; serverMessage: string | null }
  | { kind: 'relay' }
  | { kind: 'network' }
  | { kind: 'other'; message: string };

function responseLike(value: unknown): value is Pick<Response, 'status'> & Partial<Pick<Response, 'clone' | 'json' | 'text' | 'bodyUsed'>> {
  return typeof value === 'object' && value !== null && typeof (value as { status?: unknown }).status === 'number';
}

/** The `{ error }` message of an Edge Function response, or null (never throws). */
async function serverMessageOf(response: Partial<Pick<Response, 'clone' | 'json' | 'text' | 'bodyUsed'>>): Promise<string | null> {
  try {
    if (response.bodyUsed) return null;
    const source = typeof response.clone === 'function' ? response.clone() : response;
    if (typeof source.text !== 'function') return null;
    const raw = await source.text();
    if (!raw) return null;
    const body = JSON.parse(raw) as unknown;
    const candidate = typeof body === 'object' && body !== null
      ? (body as { error?: unknown; message?: unknown }).error ?? (body as { message?: unknown }).message
      : null;
    if (typeof candidate !== 'string') return null;
    const message = candidate.trim();
    return message ? message.slice(0, MAX_MESSAGE_LENGTH) : null;
  } catch {
    return null;
  }
}

/** Classifies a `functions.invoke` error (FunctionsHttpError / FunctionsRelayError / FunctionsFetchError / other). */
export async function classifyFunctionError(error: unknown): Promise<FunctionFailure> {
  const e = (error ?? {}) as { name?: unknown; message?: unknown; context?: unknown };
  const name = typeof e.name === 'string' ? e.name : '';
  const message = typeof e.message === 'string' ? e.message : '';
  if (responseLike(e.context) && (name === 'FunctionsHttpError' || name === '' || e.context.status >= 400)) {
    return { kind: 'http', status: e.context.status, serverMessage: await serverMessageOf(e.context) };
  }
  if (name === 'FunctionsRelayError') return { kind: 'relay' };
  if (name === 'FunctionsFetchError' || NETWORK_PATTERN.test(message)) return { kind: 'network' };
  return { kind: 'other', message };
}

/** Generic mapping used by every Edge Function call: status -> code, the server's message when it sent one. */
export async function toFunctionApiError(error: unknown): Promise<ApiError> {
  if (error instanceof ApiError) return error;
  const failure = await classifyFunctionError(error);
  switch (failure.kind) {
    case 'http': {
      const code = codeForFunctionStatus(failure.status);
      // A bare 5xx from the platform (no JSON body) gets the friendly default, never "non-2xx status code".
      return new ApiError(code, failure.serverMessage ?? DEFAULT_MESSAGES[code], { details: { status: failure.status } });
    }
    case 'relay':
      return new ApiError('PROVIDER_ERROR', 'The server could not be reached right now. Please try again shortly.');
    case 'network':
      return new ApiError('UNKNOWN', NETWORK_MESSAGE);
    default:
      return new ApiError('UNKNOWN', failure.message && !/non-2xx/i.test(failure.message) ? failure.message : DEFAULT_MESSAGES.UNKNOWN);
  }
}

/**
 * The `member-sign-in` function: like toFunctionApiError, but a failed match (400/401/404) always gets one fixed
 * answer, so the screen never says whether a member with that name exists.
 */
export async function toMemberSignInError(error: unknown): Promise<ApiError> {
  if (error instanceof ApiError) return error;
  const failure = await classifyFunctionError(error);
  if (failure.kind === 'http') {
    const { status } = failure;
    if (status === 400 || status === 401 || status === 404) return new ApiError('UNAUTHENTICATED', 'The name or password is incorrect.');
    if (status === 429) return new ApiError('RATE_LIMITED', 'Too many attempts. Please wait a few minutes and try again.');
    if (status === 503) return new ApiError('NOT_CONFIGURED', failure.serverMessage ?? 'Member sign-in is not available right now.');
    if (status >= 500) return new ApiError('PROVIDER_ERROR', 'The sign-in service is temporarily unavailable. Please try again shortly.');
    // 409: the login could not be set up (only reached after the password matched): show the server's advice.
    if (status === 409) return new ApiError('CONFLICT', failure.serverMessage ?? 'Sign-in could not be set up. Ask the gym to create your login.');
  }
  if (failure.kind === 'relay') {
    return new ApiError('PROVIDER_ERROR', 'The sign-in service is temporarily unavailable. Please try again shortly.');
  }
  if (failure.kind === 'network') return new ApiError('UNKNOWN', NETWORK_MESSAGE);
  return new ApiError('UNKNOWN', failure.kind === 'other' && failure.message && !/non-2xx/i.test(failure.message) ? failure.message : DEFAULT_MESSAGES.UNKNOWN);
}
