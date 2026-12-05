/** Client-side shell configuration. These are UX settings, not secrets. */

function minutesFromEnv(value: unknown, fallback: number): number {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

const DEFAULT_PUBLIC_APP_URL = 'https://rangade-gymnasium.vercel.app';

/** https origin (no path, no trailing slash) or null. Same shape the server accepts for invoice links. */
export function normalisePublicAppUrl(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim().replace(/\/+$/, '');
  return /^https:\/\/[A-Za-z0-9.-]+(:\d{1,5})?$/.test(trimmed) ? trimmed : null;
}

/**
 * Public web address of the app, used for links people open outside the app (shared invoice links).
 * The Android/iOS app runs from https://localhost, so it needs this. Override with VITE_PUBLIC_APP_URL.
 */
export const publicAppUrl: string = normalisePublicAppUrl(import.meta.env.VITE_PUBLIC_APP_URL) ?? DEFAULT_PUBLIC_APP_URL;

export const shellConfig = {
  /** Admin web inactivity auto-logout (minutes). Override with VITE_IDLE_TIMEOUT_ADMIN_MINUTES. */
  adminIdleMinutes: minutesFromEnv(import.meta.env.VITE_IDLE_TIMEOUT_ADMIN_MINUTES, 15),
  /** Staff/Member inactivity auto-logout (minutes). Override with VITE_IDLE_TIMEOUT_MOBILE_MINUTES. */
  mobileIdleMinutes: minutesFromEnv(import.meta.env.VITE_IDLE_TIMEOUT_MOBILE_MINUTES, 30),
  /** Warning shown this many seconds before auto-logout. */
  idleWarningSeconds: 60,
} as const;
