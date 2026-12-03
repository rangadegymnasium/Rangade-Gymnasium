import type { PublicSiteProfile } from '@/types/public-site';

export type DevicePlatform = 'android' | 'ios' | 'desktop';

/** Best-effort platform detection (iPadOS reports as Macintosh with touch). */
export function detectPlatform(userAgent: string, maxTouchPoints = 0): DevicePlatform {
  if (/android/i.test(userAgent)) return 'android';
  if (/iphone|ipad|ipod/i.test(userAgent)) return 'ios';
  if (/macintosh/i.test(userAgent) && maxTouchPoints > 1) return 'ios';
  return 'desktop';
}

export type DownloadAction =
  | { type: 'link'; href: string }
  | { type: 'install-prompt' }
  | { type: 'instructions'; sheet: 'android' | 'ios' };

export interface DownloadButtonModel {
  id: 'android' | 'ios';
  /** Small line above the title, e.g. "Get it on". */
  eyebrow: string;
  title: string;
  action: DownloadAction;
  /** "Google Play — coming soon" etc. when no store listing is set. */
  badge: string | null;
  secondary: { href: string; label: string } | null;
  /** True for the visitor's own platform (shown first and emphasised). */
  recommended: boolean;
}

export type AppLinks = Pick<PublicSiteProfile, 'android_url' | 'play_store_url' | 'app_store_url' | 'ios_url'>;

export interface DownloadEnv {
  platform: DevicePlatform;
  /** A captured beforeinstallprompt event is available. */
  canPromptInstall: boolean;
}

const httpsOnly = (value: string | null | undefined): string | null =>
  typeof value === 'string' && /^https:\/\//i.test(value.trim()) ? value.trim() : null;

export function androidButton(links: Partial<AppLinks> | null | undefined, env: DownloadEnv): DownloadButtonModel {
  const play = httpsOnly(links?.play_store_url);
  const apk = httpsOnly(links?.android_url);
  const recommended = env.platform === 'android';
  if (play) {
    return { id: 'android', eyebrow: 'Get it on', title: 'Google Play', action: { type: 'link', href: play }, badge: null,
      secondary: apk ? { href: apk, label: 'Or download the Android APK' } : null, recommended };
  }
  if (apk) {
    return { id: 'android', eyebrow: 'Android', title: 'Download APK', action: { type: 'link', href: apk },
      badge: 'Google Play — coming soon', secondary: null, recommended };
  }
  return {
    id: 'android', eyebrow: 'Android', title: 'Install app',
    action: env.canPromptInstall ? { type: 'install-prompt' } : { type: 'instructions', sheet: 'android' },
    badge: 'Google Play — coming soon', secondary: null, recommended,
  };
}

export function iosButton(links: Partial<AppLinks> | null | undefined, env: DownloadEnv): DownloadButtonModel {
  const store = httpsOnly(links?.app_store_url);
  const beta = httpsOnly(links?.ios_url);
  const recommended = env.platform === 'ios';
  if (store) {
    return { id: 'ios', eyebrow: 'Download on the', title: 'App Store', action: { type: 'link', href: store }, badge: null, secondary: null, recommended };
  }
  if (beta) {
    return { id: 'ios', eyebrow: 'iPhone beta', title: 'Join on TestFlight', action: { type: 'link', href: beta },
      badge: 'App Store — coming soon', secondary: null, recommended };
  }
  return { id: 'ios', eyebrow: 'iPhone & iPad', title: 'Add to Home Screen', action: { type: 'instructions', sheet: 'ios' },
    badge: 'App Store — coming soon', secondary: null, recommended };
}

/** Both buttons, the visitor's platform first. */
export function downloadButtons(links: Partial<AppLinks> | null | undefined, env: DownloadEnv): DownloadButtonModel[] {
  const buttons = [androidButton(links, env), iosButton(links, env)];
  return env.platform === 'ios' ? buttons.reverse() : buttons;
}
