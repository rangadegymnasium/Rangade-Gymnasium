import { useEffect, useRef } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { Capacitor } from '@capacitor/core';
import { App as CapacitorApp } from '@capacitor/app';
import { SplashScreen } from '@capacitor/splash-screen';
import { Keyboard } from '@capacitor/keyboard';

const ROOT_PATHS = new Set(['/', '/login', '/admin', '/staff', '/member']);

export const isNative = Capacitor.isNativePlatform();

interface NativeShellOptions {
  /** True once auth bootstrap finished — hides the native splash. */
  ready: boolean;
  /** Called when the app returns to the foreground (refresh session/data). */
  onResume: () => void;
}

/**
 * Native lifecycle integration (TSD 13.2): splash hide, Android hardware back button
 * (close open dialog → navigate back → exit on a root screen), resume refresh, and a
 * `keyboard-open` body class so the floating tab bar hides while typing.
 */
export function useNativeShell({ ready, onResume }: NativeShellOptions) {
  const navigate = useNavigate();
  const location = useLocation();
  const pathRef = useRef(location.pathname);
  pathRef.current = location.pathname;
  const onResumeRef = useRef(onResume);
  onResumeRef.current = onResume;

  useEffect(() => {
    if (!isNative || !ready) return;
    // Hide only after the WebView has painted the first real frame (two rAFs), so the splash never gives way
    // to an empty WebView. If auth never settles, launchAutoHide (capacitor.config.ts) hides it anyway.
    let raf2 = 0;
    const raf1 = requestAnimationFrame(() => {
      raf2 = requestAnimationFrame(() => {
        void SplashScreen.hide({ fadeOutDuration: 200 }).catch(() => undefined);
      });
    });
    return () => {
      cancelAnimationFrame(raf1);
      cancelAnimationFrame(raf2);
    };
  }, [ready]);

  useEffect(() => {
    if (!isNative) return;
    const handles: Array<Promise<{ remove: () => Promise<void> }>> = [];

    handles.push(
      CapacitorApp.addListener('backButton', ({ canGoBack }) => {
        // 1. Close the top-most open Radix dialog/sheet/menu (they listen for Escape).
        const openLayer = document.querySelector('[role="dialog"][data-state="open"], [role="menu"][data-state="open"]');
        if (openLayer) {
          const target = (document.activeElement as HTMLElement | null) ?? document.body;
          target.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true }));
          return;
        }
        // 2. Exit on a root screen, otherwise go back in history.
        if (ROOT_PATHS.has(pathRef.current) || !canGoBack) {
          void CapacitorApp.exitApp();
          return;
        }
        navigate(-1);
      }),
    );

    handles.push(
      CapacitorApp.addListener('appStateChange', ({ isActive }) => {
        if (isActive) onResumeRef.current();
      }),
    );

    if (Capacitor.isPluginAvailable('Keyboard')) {
      handles.push(Keyboard.addListener('keyboardWillShow', () => document.body.classList.add('keyboard-open')));
      handles.push(Keyboard.addListener('keyboardWillHide', () => document.body.classList.remove('keyboard-open')));
    }

    // A service worker must never control the native WebView (assets are bundled; avoids stale caches).
    if ('serviceWorker' in navigator) {
      void navigator.serviceWorker.getRegistrations().then((regs) => regs.forEach((r) => void r.unregister())).catch(() => undefined);
    }

    return () => {
      handles.forEach((h) => void h.then((x) => x.remove()).catch(() => undefined));
      document.body.classList.remove('keyboard-open');
    };
  }, [navigate]);
}
