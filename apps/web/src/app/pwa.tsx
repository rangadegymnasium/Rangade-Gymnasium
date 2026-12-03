import { useEffect } from 'react';
import { useRegisterSW } from 'virtual:pwa-register/react';
import { toast } from '@/components/ui';

const UPDATE_CHECK_MS = 60 * 60 * 1000;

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
      window.setInterval(() => {
        if (navigator.onLine) void registration.update().catch(() => undefined);
      }, UPDATE_CHECK_MS);
    },
  });

  useEffect(() => {
    if (!needRefresh) return;
    const id = toast('New version available', {
      description: 'Reload to get the latest Rangade Gymnasium app.',
      duration: Infinity,
      action: { label: 'Reload', onClick: () => void updateServiceWorker(true) },
      cancel: { label: 'Later', onClick: () => setNeedRefresh(false) },
    });
    return () => { toast.dismiss(id); };
  }, [needRefresh, setNeedRefresh, updateServiceWorker]);

  return null;
}
