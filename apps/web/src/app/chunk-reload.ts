/**
 * Stale-deploy recovery. After a new deploy the hashed chunks of the previous build are gone, so an
 * open tab that lazily imports a screen gets a 404 / "Failed to fetch dynamically imported module".
 * We reload the page once (guarded so a genuinely broken chunk cannot cause a reload loop) to pick
 * up the new index.html; if the reload already happened, the error reaches the error boundary.
 */

const RELOAD_KEY = 'rg:chunk-reload-at';
const RELOAD_WINDOW_MS = 60_000;

const CHUNK_ERROR_PATTERNS = [
  /Failed to fetch dynamically imported module/i,
  /error loading dynamically imported module/i,
  /Importing a module script failed/i,
  /Unable to preload CSS/i,
  /Loading (CSS )?chunk [\w-]+ failed/i,
  /'text\/html' is not a valid JavaScript MIME type/i,
];

export function isChunkLoadError(error: unknown): boolean {
  if (!error) return false;
  const message = error instanceof Error ? `${error.name} ${error.message}` : String(error);
  return (error instanceof Error && error.name === 'ChunkLoadError') || CHUNK_ERROR_PATTERNS.some((p) => p.test(message));
}

function storage(): Storage | null {
  try {
    return window.sessionStorage;
  } catch {
    return null;
  }
}

/** True when a recovery reload already happened in the last minute (so we must not reload again). */
export function recentlyReloadedForChunk(now = Date.now()): boolean {
  const last = Number(storage()?.getItem(RELOAD_KEY) ?? 0);
  return Number.isFinite(last) && now - last < RELOAD_WINDOW_MS;
}

/**
 * Reloads the page once to recover from a stale deploy. Returns false (and does nothing) when a reload
 * was already attempted recently or the device is offline — the caller should then show an error.
 */
export function reloadOnceForStaleChunk(): boolean {
  if (typeof window === 'undefined' || !navigator.onLine || recentlyReloadedForChunk()) return false;
  storage()?.setItem(RELOAD_KEY, String(Date.now()));
  window.location.reload();
  return true;
}

/** Vite emits `vite:preloadError` when a modulepreload/CSS dependency of a dynamic import fails. */
export function installChunkErrorRecovery(): void {
  if (typeof window === 'undefined') return;
  window.addEventListener('vite:preloadError', (event) => {
    if (reloadOnceForStaleChunk()) event.preventDefault();
  });
}
