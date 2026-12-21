import { useEffect, useRef } from 'react';
import { useRegisterSW } from 'virtual:pwa-register/react';

const UPDATE_CHECK_MS = 60 * 60 * 1000;
const FOREGROUND_CHECK_MS = 5 * 60 * 1000;

/**
 * Registers the service worker (web/PWA only — never inside Capacitor) and keeps it current: a waiting worker is
 * activated without a reload; the update screen itself is app/update-gate.tsx. Rendered lazily from App.
 */
export default function PwaUpdatePrompt() {
  const cleanupRef = useRef<(() => void) | null>(null);
  const {
    needRefresh: [needRefresh, setNeedRefresh],
    updateServiceWorker,
  } = useRegisterSW({
    immediate: true,
    onRegisteredSW(_url, registration) {
      cleanupRef.current?.();
      if (!registration) return;
      let lastCheck = Date.now();
      const check = () => {
        if (!navigator.onLine || registration.installing) return;
        lastCheck = Date.now();
        void registration.update().catch(() => undefined);
      };
      const timer = window.setInterval(check, UPDATE_CHECK_MS);
      // Phones keep the PWA suspended for days: look for a new deploy whenever it comes back to the foreground.
      const onVisibility = () => {
        if (document.visibilityState === 'visible' && Date.now() - lastCheck > FOREGROUND_CHECK_MS) check();
      };
      document.addEventListener('visibilitychange', onVisibility);
      window.addEventListener('online', check);
      cleanupRef.current = () => {
        window.clearInterval(timer);
        document.removeEventListener('visibilitychange', onVisibility);
        window.removeEventListener('online', check);
      };
    },
    onRegisterError() {
      // No service worker (private mode, blocked): the app still works online without offline fallback.
    },
  });

  useEffect(() => () => { cleanupRef.current?.(); cleanupRef.current = null; }, []);

  // The forced "Update required" screen (app/update-gate.tsx, driven by /version.json) decides when the open page
  // reloads. Here a waiting worker is only activated quietly (no reload), so its precache matches the code the
  // page will load next and the user is never asked twice for the same release.
  useEffect(() => {
    if (!needRefresh) return;
    setNeedRefresh(false);
    void updateServiceWorker(false).catch(() => undefined);
  }, [needRefresh, setNeedRefresh, updateServiceWorker]);

  return null;
}
