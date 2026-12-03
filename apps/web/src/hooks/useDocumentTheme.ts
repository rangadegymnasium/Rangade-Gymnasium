import { useEffect } from 'react';
import { Capacitor } from '@capacitor/core';
import { StatusBar, Style } from '@capacitor/status-bar';

const THEME_COLOURS = { dark: '#1A1A1A', light: '#F3F6F7' } as const;

/**
 * Marks the active shell theme on <html data-theme> (used by portaled dialogs/toasts), updates the
 * browser theme-color, and on native sets the status bar style/colour to match.
 */
export function useDocumentTheme(theme: 'dark' | 'light', statusBarColour: string = THEME_COLOURS[theme]) {
  useEffect(() => {
    const root = document.documentElement;
    root.dataset.theme = theme;
    root.style.colorScheme = theme;
    document.body.style.background = THEME_COLOURS[theme];
    const meta = document.querySelector('meta[name="theme-color"]');
    meta?.setAttribute('content', statusBarColour);
    if (Capacitor.isNativePlatform()) {
      void StatusBar.setStyle({ style: theme === 'dark' ? Style.Dark : Style.Light }).catch(() => undefined);
      if (Capacitor.getPlatform() === 'android') {
        void StatusBar.setBackgroundColor({ color: statusBarColour }).catch(() => undefined);
      }
    }
  }, [theme, statusBarColour]);
}
