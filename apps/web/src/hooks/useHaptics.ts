import { useCallback } from 'react';
import { Capacitor } from '@capacitor/core';
import { Haptics, ImpactStyle, NotificationType } from '@capacitor/haptics';

/** Light haptic feedback on native (no-op on web). Use for check-in/out success and destructive confirms. */
export function useHaptics() {
  const native = Capacitor.isNativePlatform();
  const impact = useCallback((style: 'light' | 'medium' | 'heavy' = 'light') => {
    if (!native) return;
    const map = { light: ImpactStyle.Light, medium: ImpactStyle.Medium, heavy: ImpactStyle.Heavy };
    void Haptics.impact({ style: map[style] }).catch(() => undefined);
  }, [native]);
  const notify = useCallback((type: 'success' | 'warning' | 'error' = 'success') => {
    if (!native) return;
    const map = { success: NotificationType.Success, warning: NotificationType.Warning, error: NotificationType.Error };
    void Haptics.notification({ type: map[type] }).catch(() => undefined);
  }, [native]);
  return { impact, notify };
}
