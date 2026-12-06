import { translate } from '@/lib/i18n/store';

export type ApiErrorCode =
  | 'UNAUTHENTICATED'
  | 'FORBIDDEN'
  | 'NOT_FOUND'
  | 'VALIDATION'
  | 'DUPLICATE_MEMBER'
  | 'CONFLICT'
  | 'PROVIDER_ERROR'
  | 'NOT_CONFIGURED'
  | 'RATE_LIMITED'
  | 'UNKNOWN';

export class ApiError extends Error {
  readonly code: ApiErrorCode;
  readonly details?: unknown;
  readonly correlationId?: string;

  constructor(code: ApiErrorCode, message: string, options?: { details?: unknown; correlationId?: string }) {
    super(message);
    this.name = 'ApiError';
    this.code = code;
    this.details = options?.details;
    this.correlationId = options?.correlationId;
  }
}

export function isApiError(error: unknown): error is ApiError {
  return error instanceof ApiError;
}

export function userMessageForError(error: unknown): string {
  if (isApiError(error)) return error.message;
  if (error instanceof Error) {
    if (error.message.includes('Failed to fetch') || error.message.includes('NetworkError')) {
      return translate('common.error.network');
    }
    return error.message;
  }
  return translate('common.error.generic');
}
