import React from 'react';
import ReactDOM from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import { config as zodConfig } from 'zod';
import { QueryClientProvider } from '@tanstack/react-query';
import { Capacitor } from '@capacitor/core';
import { AuthProvider } from '@/app/auth-context';
import { createAppQueryClient } from '@/app/query-client';
import { ErrorBoundary } from '@/app/error-boundary';
import { installChunkErrorRecovery } from '@/app/chunk-reload';
import { initMonitoring } from '@/app/monitoring';
import { ConfigErrorScreen, runtimeConfigProblems } from '@/app/runtime-config';
import App from '@/app/App';
import { Toaster } from '@/components/ui';
import { LanguageRoot } from '@/app/language';
import { initLanguage } from '@/lib/i18n';
// Latin + Latin Extended only; Devanagari (Hindi/Marathi) uses the system font listed in tailwind.config fontFamily.
// fonts.css adds the unicode-range the per-subset @fontsource files lack, so Latin Extended loads only when used.
import '@/app/fonts.css';
import '@/styles.css';

// Native app (Capacitor): `native` / `native-android` / `native-ios` on <html> switch on app-like scrolling and
// touch behaviour in styles.css. Set before the first render so the first frame already has it.
if (Capacitor.isNativePlatform()) {
  document.documentElement.classList.add('native', `native-${Capacitor.getPlatform()}`);
}

// CSP has no 'unsafe-eval': stop zod probing `new Function` (which logs a CSP violation on every load).
zodConfig({ jitless: true });
initMonitoring();
installChunkErrorRecovery();

const root = ReactDOM.createRoot(document.getElementById('root') as HTMLElement);
const configProblems = runtimeConfigProblems(import.meta.env);

if (configProblems.length > 0) {
  root.render(<ConfigErrorScreen problems={configProblems} />);
} else {
  const queryClient = createAppQueryClient();
  // Hindi/Marathi chosen on this device: load that dictionary first so the first screen is already in it
  // (English resolves at once). initLanguage never rejects.
  void initLanguage().then(() => root.render(
    <React.StrictMode>
      <ErrorBoundary variant="app">
        <QueryClientProvider client={queryClient}>
          <BrowserRouter>
            <AuthProvider>
              <LanguageRoot>
                <App />
              </LanguageRoot>
              <Toaster />
            </AuthProvider>
          </BrowserRouter>
        </QueryClientProvider>
      </ErrorBoundary>
    </React.StrictMode>,
  ));
}
