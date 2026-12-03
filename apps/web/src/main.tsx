import React from 'react';
import ReactDOM from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import { config as zodConfig } from 'zod';
import { QueryClientProvider } from '@tanstack/react-query';
import { AuthProvider } from '@/app/auth-context';
import { createAppQueryClient } from '@/app/query-client';
import { ErrorBoundary } from '@/app/error-boundary';
import { installChunkErrorRecovery } from '@/app/chunk-reload';
import { initMonitoring } from '@/app/monitoring';
import { ConfigErrorScreen, runtimeConfigProblems } from '@/app/runtime-config';
import App from '@/app/App';
import { Toaster } from '@/components/ui';
// Latin + Latin Extended only (English/Marathi-transliterated names); other scripts fall back to system fonts.
import '@fontsource/space-grotesk/latin-500.css';
import '@fontsource/space-grotesk/latin-ext-500.css';
import '@fontsource/space-grotesk/latin-600.css';
import '@fontsource/space-grotesk/latin-ext-600.css';
import '@fontsource/space-grotesk/latin-700.css';
import '@fontsource/space-grotesk/latin-ext-700.css';
import '@fontsource/inter/latin-400.css';
import '@fontsource/inter/latin-ext-400.css';
import '@fontsource/inter/latin-500.css';
import '@fontsource/inter/latin-ext-500.css';
import '@fontsource/inter/latin-600.css';
import '@fontsource/inter/latin-ext-600.css';
import '@/styles.css';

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
  root.render(
    <React.StrictMode>
      <ErrorBoundary variant="app">
        <QueryClientProvider client={queryClient}>
          <BrowserRouter>
            <AuthProvider>
              <App />
              <Toaster />
            </AuthProvider>
          </BrowserRouter>
        </QueryClientProvider>
      </ErrorBoundary>
    </React.StrictMode>,
  );
}
