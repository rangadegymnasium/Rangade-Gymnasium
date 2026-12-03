import { useSyncExternalStore } from 'react';
import { Toaster as SonnerToaster, toast } from 'sonner';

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
  const documentTheme = useDocumentThemeValue();
  const theme = forced ?? documentTheme;
  return (
    <SonnerToaster
      theme={theme}
      richColors
      closeButton
      position="top-center"
      offset="calc(env(safe-area-inset-top) + 12px)"
      toastOptions={{ className: 'font-sans', duration: 4500 }}
      containerAriaLabel="Notifications"
    />
  );
}

/** Standard success/error toasts so wording stays consistent. */
export const notify = {
  saved: (what = 'Changes') => toast.success(`${what} saved`),
  success: (message: string, description?: string) => toast.success(message, { description }),
  error: (message: string, description?: string) => toast.error(message, { description }),
  info: (message: string, description?: string) => toast(message, { description }),
};
