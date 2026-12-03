/**
 * Error reporting.
 *
 * - Always: global `error` / `unhandledrejection` handlers log a scrubbed summary to the console.
 * - Optional: when VITE_SENTRY_DSN is set in a production build, @sentry/react is downloaded lazily
 *   (its own chunk) and receives scrubbed events. Without a DSN nothing is downloaded and nothing is
 *   sent anywhere.
 *
 * Privacy: no user identity, no request bodies, no query strings, no console/fetch breadcrumbs.
 * Only navigation breadcrumbs with ids redacted are kept, so health and finance data never leave
 * the device through error reports.
 */
import type { BrowserOptions, Breadcrumb, ErrorEvent as SentryErrorEvent } from '@sentry/react';
import { safeErrorDetails, scrubPath, scrubText, scrubUrl } from '@/app/error-scrub';
import { isChunkLoadError } from '@/app/chunk-reload';

type Reporter = (error: unknown, context?: { source: string }) => void;

let sentryCapture: Reporter | null = null;
let installed = false;
/** True only while a configured Sentry SDK is loading: errors raised meanwhile are queued for it. */
let queueing = false;
const pending: Array<[unknown, { source: string } | undefined]> = [];

/** Errors that are expected user/API outcomes, not bugs: never reported. */
function isExpected(error: unknown): boolean {
  if (error && typeof error === 'object' && 'code' in error) {
    const code = (error as { code?: unknown }).code;
    if (typeof code === 'string' && ['UNAUTHENTICATED', 'FORBIDDEN', 'NOT_FOUND', 'VALIDATION', 'DUPLICATE_MEMBER', 'CONFLICT', 'RATE_LIMITED'].includes(code)) {
      return true;
    }
  }
  if (error instanceof DOMException && error.name === 'AbortError') return true;
  return false;
}

export function reportError(error: unknown, context?: { source: string }): void {
  if (isExpected(error)) return;
  const details = safeErrorDetails(error);
  if (import.meta.env.MODE !== 'test') {
    console.error(`[rangade] ${context?.source ?? 'error'}: ${details.error}: ${details.message}`);
  }
  if (sentryCapture) sentryCapture(error, context);
  else if (queueing && pending.length < 10) pending.push([error, context]);
}

export function scrubBreadcrumb(crumb: Breadcrumb): Breadcrumb | null {
  if (crumb.category === 'navigation') {
    const data = crumb.data ?? {};
    return {
      ...crumb,
      data: {
        from: typeof data.from === 'string' ? scrubPath(data.from) : undefined,
        to: typeof data.to === 'string' ? scrubPath(data.to) : undefined,
      },
    };
  }
  // console, fetch, xhr, ui.click, ui.input: may carry names, phone numbers, amounts or health answers.
  return null;
}

export function scrubEvent(event: SentryErrorEvent): SentryErrorEvent | null {
  delete event.user;
  delete event.server_name;
  delete event.extra;
  if (event.request) {
    event.request = { url: scrubUrl(event.request.url), headers: event.request.headers?.['User-Agent'] ? { 'User-Agent': event.request.headers['User-Agent'] } : undefined };
  }
  if (event.message) event.message = scrubText(event.message);
  if (event.transaction) event.transaction = scrubPath(event.transaction);
  for (const exception of event.exception?.values ?? []) {
    if (exception.value) exception.value = scrubText(exception.value);
    for (const frame of exception.stacktrace?.frames ?? []) {
      if (frame.abs_path) frame.abs_path = scrubUrl(frame.abs_path);
      delete frame.vars;
    }
  }
  event.breadcrumbs = (event.breadcrumbs ?? []).map(scrubBreadcrumb).filter((b): b is Breadcrumb => b !== null);
  if (event.contexts) {
    const { browser, os, device } = event.contexts;
    event.contexts = { browser, os, device };
  }
  event.tags = { ...event.tags, route: typeof window !== 'undefined' ? scrubPath(window.location.pathname) : undefined };
  return event;
}

async function startSentry(dsn: string) {
  const Sentry = await import('@sentry/react');
  const sampleRate = Number(import.meta.env.VITE_SENTRY_SAMPLE_RATE ?? 1);
  const options: BrowserOptions = {
    dsn,
    release: `rangade-web@${__APP_VERSION__}+${__BUILD_ID__}`,
    environment: import.meta.env.VITE_APP_ENV || import.meta.env.MODE,
    // Collect no user info, cookies, headers, bodies, query strings or stack-frame variables.
    dataCollection: {
      userInfo: false,
      cookies: false,
      httpHeaders: false,
      httpBodies: [],
      urlQueryParams: false,
      stackFrameVariables: false,
    },
    sampleRate: Number.isFinite(sampleRate) && sampleRate >= 0 && sampleRate <= 1 ? sampleRate : 1,
    maxBreadcrumbs: 20,
    // Defaults minus integrations that could capture data values; breadcrumbs are filtered again below.
    integrations: (defaults) => defaults.filter((integration) => !['Breadcrumbs', 'Dedupe'].includes(integration.name)).concat([
      Sentry.breadcrumbsIntegration({ dom: false, fetch: false, xhr: false, history: true, sentry: false }),
      Sentry.dedupeIntegration(),
    ]),
    beforeBreadcrumb: (crumb) => scrubBreadcrumb(crumb),
    beforeSend: (event) => scrubEvent(event),
    ignoreErrors: [/ResizeObserver loop/i, /Non-Error promise rejection captured/i],
  };
  Sentry.init(options);
  sentryCapture = (error, context) => {
    Sentry.captureException(error, { tags: { source: context?.source ?? 'error' } });
  };
  queueing = false;
  for (const [error, context] of pending.splice(0)) sentryCapture(error, context);
}

/** Installs global handlers once and, when configured, starts Sentry. Safe to call in tests. */
export function initMonitoring(): void {
  if (installed || typeof window === 'undefined') return;
  installed = true;

  window.addEventListener('error', (event) => {
    // Resource load errors (img/script) have no `error`; chunk failures are handled by chunk-reload.
    if (!event.error || isChunkLoadError(event.error)) return;
    reportError(event.error, { source: 'window.error' });
  });
  window.addEventListener('unhandledrejection', (event) => {
    if (isChunkLoadError(event.reason)) return;
    reportError(event.reason, { source: 'unhandledrejection' });
  });

  const dsn = import.meta.env.VITE_SENTRY_DSN?.trim();
  if (dsn && import.meta.env.PROD) {
    queueing = true;
    void startSentry(dsn).catch(() => {
      // Reporting must never break the app (e.g. blocked by an ad blocker).
      queueing = false;
      pending.length = 0;
    });
  }
}
