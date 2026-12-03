/** Client-side shell configuration. These are UX settings, not secrets. */

function minutesFromEnv(value: unknown, fallback: number): number {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

export const shellConfig = {
  /** Admin web inactivity auto-logout (minutes). Override with VITE_IDLE_TIMEOUT_ADMIN_MINUTES. */
  adminIdleMinutes: minutesFromEnv(import.meta.env.VITE_IDLE_TIMEOUT_ADMIN_MINUTES, 15),
  /** Staff/Member inactivity auto-logout (minutes). Override with VITE_IDLE_TIMEOUT_MOBILE_MINUTES. */
  mobileIdleMinutes: minutesFromEnv(import.meta.env.VITE_IDLE_TIMEOUT_MOBILE_MINUTES, 30),
  /** Warning shown this many seconds before auto-logout. */
  idleWarningSeconds: 60,
} as const;
