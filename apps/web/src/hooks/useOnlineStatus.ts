import { useEffect, useState } from 'react';
import { Capacitor } from '@capacitor/core';
import { Network } from '@capacitor/network';

/** Online/offline status from the browser and, on native, the Capacitor Network plugin. */
export function useOnlineStatus(): boolean {
  const [online, setOnline] = useState(() => (typeof navigator === 'undefined' ? true : navigator.onLine));
  useEffect(() => {
    const on = () => setOnline(true);
    const off = () => setOnline(false);
    window.addEventListener('online', on);
    window.addEventListener('offline', off);
    let disposed = false;
    let remove: (() => void) | undefined;
    if (Capacitor.isNativePlatform()) {
      void Network.getStatus().then((s) => { if (!disposed) setOnline(s.connected); }).catch(() => undefined);
      void Network.addListener('networkStatusChange', (s) => setOnline(s.connected))
        .then((h) => { if (disposed) void h.remove(); else remove = () => void h.remove(); })
        .catch(() => undefined);
    }
    return () => {
      disposed = true;
      window.removeEventListener('online', on);
      window.removeEventListener('offline', off);
      remove?.();
    };
  }, []);
  return online;
}
