import { useSyncExternalStore } from 'react';
import { Toaster as SonnerToaster, toast } from 'sonner';
import { useMediaQuery } from '@/hooks/useMediaQuery';
import { translate, useT } from '@/lib/i18n';

function subscribeTheme(onChange: () => void) {
  const observer = new MutationObserver(onChange);
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
  return () => observer.disconnect();
}

function useDocumentThemeValue(): 'light' | 'dark' {
  return useSyncExternalStore(
    subscribeTheme,
    () => (document.documentElement.dataset.theme === 'light' ? 'light' : 'dark'),
    () => 'dark',
  );
}

export { toast };

/** App-wide toaster. Mounted once in main.tsx; theme follows <html data-theme> set by the layouts. */
export function Toaster({ theme: forced }: { theme?: 'light' | 'dark' }) {
  const t = useT();
  const documentTheme = useDocumentThemeValue();
  const theme = forced ?? documentTheme;
  // Touch screens: toasts are swipe-to-dismiss and auto-hide; Sonner's 20px close button is too small a target there.
  // Mouse/keyboard: keep it, with a 44px hit area (pseudo-element) around the small visual.
  const coarse = useMediaQuery('(pointer: coarse)');
  return (
    <SonnerToaster
      theme={theme}
      richColors
      closeButton={!coarse}
      position="top-center"
      offset="calc(env(safe-area-inset-top) + 12px)"
      mobileOffset={{ top: 'calc(env(safe-area-inset-top) + 8px)', left: 'max(0.75rem, env(safe-area-inset-left))', right: 'max(0.75rem, env(safe-area-inset-right))' }}
      toastOptions={{ className: 'font-sans', duration: 4500, classNames: { closeButton: "before:absolute before:-inset-3 before:content-['']" } }}
      containerAriaLabel={t('common.toast.notifications')}
    />
  );
}

/** Standard success/error toasts so wording stays consistent. */
export const notify = {
  /** "Changes saved", or "<what> saved" (pass `what` already translated). */
  saved: (what?: string) => toast.success(what ? translate('common.toast.saved', { what }) : translate('common.toast.changesSaved')),
  success: (message: string, description?: string) => toast.success(message, { description }),
  error: (message: string, description?: string) => toast.error(message, { description }),
  info: (message: string, description?: string) => toast(message, { description }),
};
