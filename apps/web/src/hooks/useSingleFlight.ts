import { useCallback, useRef } from 'react';

/**
 * Lets only one submission run at a time. A disabled/loading button is not enough on its own: when a phone's
 * main thread is busy, a double tap delivers both clicks before React re-renders the button as disabled, and
 * each click started its own request (e.g. two UPI orders, two health declaration versions).
 *
 * `run(fn)` starts `fn` unless one is already in flight; the lock is released when it settles. Errors are
 * swallowed here — callers show them through the mutation's own `error` state.
 */
export function useSingleFlight() {
  const inFlight = useRef(false);
  return useCallback((fn: () => Promise<unknown>) => {
    if (inFlight.current) return;
    inFlight.current = true;
    void fn().catch(() => undefined).finally(() => {
      inFlight.current = false;
    });
  }, []);
}
