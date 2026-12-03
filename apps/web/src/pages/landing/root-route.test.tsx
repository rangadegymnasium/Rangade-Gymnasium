import '@testing-library/jest-dom/vitest';
import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { AppApi } from '@/lib/api/types';

// Auth bootstrap that never answers: a returning visitor whose stored session cannot be checked
// (slow, blocked or paused backend). The public landing page must still render at "/".
vi.mock('@/lib/api/client', async () => {
  const { demoApi } = await import('@/lib/demo');
  const api = { ...demoApi, bootstrap: () => new Promise(() => undefined) } as unknown as AppApi;
  return { api, APP_MODE: 'demo' };
});

import { AuthProvider } from '@/app/auth-context';
import App from '@/app/App';

function renderAt(path: string) {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={[path]}>
        <AuthProvider>
          <App />
        </AuthProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('root route while the auth bootstrap is pending', () => {
  it('shows the landing page at "/" without waiting for the session check', async () => {
    renderAt('/');
    expect(await screen.findByRole('heading', { level: 1 }, { timeout: 5000 })).toBeInTheDocument();
    expect(screen.queryByText('Loading Rangade Gymnasium…')).not.toBeInTheDocument();
  });

  it('keeps the boot screen on app routes until the session is known', () => {
    renderAt('/login');
    expect(screen.getByText('Loading Rangade Gymnasium…')).toBeInTheDocument();
  });
});
