import { lazy, useEffect, useReducer, useRef } from 'react';
import type { ComponentProps, ComponentType } from 'react';
import { useLocation } from 'react-router-dom';
import { ErrorBoundary } from '@/app/error-boundary';
import { isChunkLoadError, reloadOnceForStaleChunk } from '@/app/chunk-reload';

/**
 * Drop-in replacement for React.lazy for route screens and layouts:
 * - a chunk that fails to download after a deploy triggers one page reload (stale-deploy recovery);
 * - each screen gets its own error boundary, so a crash shows "Try again / Copy error details" inside
 *   the current layout (navigation keeps working) and is cleared when the route changes;
 * - "Try again" after a failed download re-imports the chunk instead of re-throwing React.lazy's cached error.
 *
 * The surrounding <Suspense> (in App or the layout) still provides the loading fallback.
 */
export function lazyRoute<T extends ComponentType<any>>(factory: () => Promise<{ default: T }>): ComponentType<ComponentProps<T>> {
  let failed = false;
  const make = () =>
    lazy(() =>
      factory().catch((error: unknown) => {
        failed = true;
        // Keep suspending while the page reloads so the error screen does not flash.
        if (isChunkLoadError(error) && reloadOnceForStaleChunk()) return new Promise<never>(() => undefined);
        throw error;
      }),
    );
  let Current = make();

  function RouteScreen(props: ComponentProps<T>) {
    const { pathname } = useLocation();
    const [, rerender] = useReducer((n: number) => n + 1, 0);
    const lastPath = useRef<string | null>(null);
    if (lastPath.current !== pathname) {
      lastPath.current = pathname;
      if (failed) {
        failed = false;
        Current = make();
      }
    }
    useEffect(() => {
      if (failed) {
        failed = false;
        Current = make();
        rerender();
      }
    }, [pathname]);
    const onReset = () => {
      if (failed) {
        failed = false;
        Current = make();
      }
      rerender();
    };
    const Screen = Current as unknown as ComponentType<ComponentProps<T>>;
    return (
      <ErrorBoundary variant="route" resetKey={pathname} onReset={onReset}>
        <Screen {...props} />
      </ErrorBoundary>
    );
  }
  return RouteScreen;
}
