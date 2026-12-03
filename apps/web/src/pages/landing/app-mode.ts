import { Capacitor } from '@capacitor/core';

/**
 * Tiny, eagerly-loaded helpers (imported by App.tsx): decide whether "/" shows the marketing
 * landing page, and capture the PWA `beforeinstallprompt` event as early as possible so the
 * landing page's "Install app" button can use it even if the event fired before its chunk loaded.
 */

export function isStandaloneDisplay(): boolean {
  if (typeof window === 'undefined') return false;
  const nav = navigator as Navigator & { standalone?: boolean };
  if (nav.standalone === true) return true;
  if (typeof window.matchMedia !== 'function') return false;
  return ['standalone', 'fullscreen', 'minimal-ui'].some((mode) => window.matchMedia(`(display-mode: ${mode})`).matches);
}

/**
 * Only the native Android/iOS app skips the landing page. The website (including an installed
 * web app / Add to Home Screen) always opens on the landing page at "/", per the owner's request.
 */
export function shouldSkipLanding(): boolean {
  return Capacitor.isNativePlatform();
}

export interface BeforeInstallPromptEvent extends Event {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform?: string }>;
}

let deferredPrompt: BeforeInstallPromptEvent | null = null;
let installed = false;
const listeners = new Set<() => void>();
const notify = () => listeners.forEach((fn) => fn());

if (typeof window !== 'undefined' && !Capacitor.isNativePlatform()) {
  window.addEventListener('beforeinstallprompt', (event) => {
    event.preventDefault();
    deferredPrompt = event as BeforeInstallPromptEvent;
    notify();
  });
  window.addEventListener('appinstalled', () => {
    deferredPrompt = null;
    installed = true;
    notify();
  });
}

export const installPromptStore = {
  get: () => deferredPrompt,
  wasInstalled: () => installed,
  subscribe(fn: () => void) {
    listeners.add(fn);
    return () => { listeners.delete(fn); };
  },
  /** Shows the browser install dialog. Returns the outcome, or 'unavailable'. */
  async prompt(): Promise<'accepted' | 'dismissed' | 'unavailable'> {
    const event = deferredPrompt;
    if (!event) return 'unavailable';
    deferredPrompt = null;
    notify();
    try {
      await event.prompt();
      const choice = await event.userChoice;
      return choice.outcome;
    } catch {
      return 'unavailable';
    }
  },
};
