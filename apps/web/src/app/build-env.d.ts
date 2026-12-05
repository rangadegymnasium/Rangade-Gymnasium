/** Build-time constants injected by vite.config.ts `define`. */
declare const __APP_VERSION__: string;
declare const __BUILD_ID__: string;

interface ImportMetaEnv {
  /** Optional Sentry DSN. When empty, error reporting stays local (console only) and no SDK is downloaded. */
  readonly VITE_SENTRY_DSN?: string;
  /** Optional: 0..1 sample rate for error events (default 1). */
  readonly VITE_SENTRY_SAMPLE_RATE?: string;
  readonly VITE_IDLE_TIMEOUT_ADMIN_MINUTES?: string;
  readonly VITE_IDLE_TIMEOUT_MOBILE_MINUTES?: string;
  /** Public https address of the web app (invoice links shared from the native app). Default https://rangade-gymnasium.vercel.app */
  readonly VITE_PUBLIC_APP_URL?: string;
}
