import { useCallback, useEffect, useRef, useState } from 'react';

const ACTIVITY_EVENTS = ['pointerdown', 'keydown', 'wheel', 'touchstart', 'scroll'] as const;

export interface IdleTimerOptions {
  /** Total idle time before `onIdle` fires (ms). */
  timeoutMs: number;
  /** How long before timeout to enter the warning phase (ms). */
  warningMs: number;
  onIdle: () => void;
  enabled?: boolean;
  /** Shared key so activity in another tab of the same app counts too. */
  storageKey?: string;
}

/**
 * Inactivity timer. Uses wall-clock timestamps (survives background tabs / app suspension: when the app resumes
 * after the deadline, `onIdle` fires immediately). Activity in other tabs is shared via localStorage.
 */
export function useIdleTimer({ timeoutMs, warningMs, onIdle, enabled = true, storageKey = 'rg:last-activity' }: IdleTimerOptions) {
  const [warning, setWarning] = useState(false);
  const [remainingMs, setRemainingMs] = useState(timeoutMs);
  const lastActivity = useRef(Date.now());
  const onIdleRef = useRef(onIdle);
  onIdleRef.current = onIdle;
  const fired = useRef(false);

  const markActive = useCallback(() => {
    lastActivity.current = Date.now();
    fired.current = false;
    setWarning(false);
    try { localStorage.setItem(storageKey, String(lastActivity.current)); } catch { /* storage unavailable */ }
  }, [storageKey]);

  useEffect(() => {
    if (!enabled) return;
    markActive();
    let throttle = 0;
    const onActivity = () => {
      const now = Date.now();
      if (now - throttle < 1000) return;
      throttle = now;
      // While the warning dialog is open only an explicit "Stay signed in" resets the timer.
      if (now - lastActivity.current >= timeoutMs - warningMs) return;
      markActive();
    };
    const onStorage = (e: StorageEvent) => {
      if (e.key === storageKey && e.newValue) {
        const t = Number(e.newValue);
        if (t > lastActivity.current) { lastActivity.current = t; setWarning(false); }
      }
    };
    const tick = () => {
      const idle = Date.now() - lastActivity.current;
      const left = timeoutMs - idle;
      setRemainingMs(Math.max(0, left));
      if (left <= 0) {
        if (!fired.current) { fired.current = true; setWarning(false); onIdleRef.current(); }
      } else {
        setWarning(left <= warningMs);
      }
    };
    ACTIVITY_EVENTS.forEach((e) => window.addEventListener(e, onActivity, { passive: true }));
    window.addEventListener('storage', onStorage);
    document.addEventListener('visibilitychange', tick);
    const interval = window.setInterval(tick, 1000);
    return () => {
      ACTIVITY_EVENTS.forEach((e) => window.removeEventListener(e, onActivity));
      window.removeEventListener('storage', onStorage);
      document.removeEventListener('visibilitychange', tick);
      window.clearInterval(interval);
    };
  }, [enabled, timeoutMs, warningMs, storageKey, markActive]);

  return { warning, remainingMs, reset: markActive };
}
