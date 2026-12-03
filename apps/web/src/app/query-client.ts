import { MutationCache, QueryCache, QueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { isApiError, userMessageForError } from '@/lib/api/errors';

const NO_RETRY_CODES = new Set(['UNAUTHENTICATED', 'FORBIDDEN', 'NOT_FOUND', 'VALIDATION', 'DUPLICATE_MEMBER', 'CONFLICT', 'NOT_CONFIGURED']);

/**
 * Shared TanStack Query client.
 * - Cache is in-memory only (never persisted) and is cleared on sign-out / account switch by AuthProvider.
 * - Permanent errors are not retried; transient ones retry once with backoff.
 * - Initial-load errors are rendered by the page (ErrorState/QueryState); a toast is shown only when a
 *   background refetch fails while stale data is on screen.
 * - Mutations never retry automatically (duplicate protection for payments/attendance — TSD 13.3).
 */
export function createAppQueryClient(): QueryClient {
  return new QueryClient({
    queryCache: new QueryCache({
      onError: (error, query) => {
        if (query.state.data !== undefined) toast.error(userMessageForError(error), { id: `query-error-${query.queryHash}` });
      },
    }),
    mutationCache: new MutationCache({
      onError: (error, _vars, _ctx, mutation) => {
        // Skip when the mutation handles its own errors (onError) or opts out with `meta: { silentError: true }`.
        if (mutation.options.onError || mutation.meta?.silentError) return;
        toast.error(userMessageForError(error));
      },
    }),
    defaultOptions: {
      queries: {
        staleTime: 30_000,
        gcTime: 5 * 60_000,
        refetchOnWindowFocus: false,
        retry: (failureCount, error) => {
          if (isApiError(error) && NO_RETRY_CODES.has(error.code)) return false;
          return failureCount < 1;
        },
      },
      mutations: { retry: false },
    },
  });
}
