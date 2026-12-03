import { useEffect } from 'react';
import { useRegisterSW } from 'virtual:pwa-register/react';
import { toast } from '@/components/ui';

const UPDATE_CHECK_MS = 60 * 60 * 1000;
const FOREGROUND_CHECK_MS = 5 * 60 * 1000;

/**
 * Registers the service worker (web/PWA only — never inside Capacitor) and shows a
 * "New version available — Reload" prompt when an update is waiting. Rendered lazily from App.
 */
export default function PwaUpdatePrompt() {
  const {
    needRefresh: [needRefresh, setNeedRefresh],
    updateServiceWorker,
  } = useRegisterSW({
    immediate: true,
    onRegisteredSW(_url, registration) {
      if (!registration) return;
      let lastCheck = Date.now();
      const check = () => {
        if (!navigator.onLine || registration.installing) return;
        lastCheck = Date.now();
        void registration.update().catch(() => undefined);
      };
      window.setInterval(check, UPDATE_CHECK_MS);
      // Phones keep the PWA suspended for days: look for a new deploy whenever it comes back to the foreground.
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible' && Date.now() - lastCheck > FOREGROUND_CHECK_MS) check();
      });
      window.addEventListener('online', check);
    },
    onRegisterError() {
      // No service worker (private mode, blocked): the app still works online without offline fallback.
    },
  });

  useEffect(() => {
    if (!needRefresh) return;
    const id = toast('New version available', {
      description: 'Reload to get the latest Rangade Gymnasium app.',
      duration: Infinity,
      // updateServiceWorker(true) activates the waiting worker and reloads once it controls the page; the
      // timeout reloads anyway if activation stalls (e.g. another tab), since index.html is never precached.
      action: {
        label: 'Reload',
        onClick: () => {
          void updateServiceWorker(true);
          window.setTimeout(() => window.location.reload(), 3000);
        },
      },
      cancel: { label: 'Later', onClick: () => setNeedRefresh(false) },
    });
    return () => { toast.dismiss(id); };
  }, [needRefresh, setNeedRefresh, updateServiceWorker]);

  return null;
}
