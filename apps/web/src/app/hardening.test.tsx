import { render, screen } from '@testing-library/react';
import { formatErrorDetails, safeErrorDetails, scrubPath, scrubText } from '@/app/error-scrub';
import { runtimeConfigProblems } from '@/app/runtime-config';
import { isChunkLoadError } from '@/app/chunk-reload';
import { scrubBreadcrumb } from '@/app/monitoring';
import { ErrorBoundary } from '@/app/error-boundary';

describe('error scrubbing', () => {
  it('removes emails, phone numbers, UTRs, ids, tokens and VPAs', () => {
    const text = scrubText(
      'Member ravi@example.com +91 98765 43210 paid UTR 123456789012 to gym@okaxis for 0f8fad5b-d9cb-469f-a165-70867728950e token eyJhbGciOi.eyJzdWIiOi.sig',
    );
    expect(text).not.toMatch(/ravi@example\.com|98765|123456789012|okaxis|0f8fad5b|eyJhbGci/);
    expect(text).toContain('[email]');
  });

  it('redacts dynamic route segments and public invoice tokens', () => {
    expect(scrubPath('/admin/members/0f8fad5b-d9cb-469f-a165-70867728950e?q=ravi')).toBe('/admin/members/:id');
    expect(scrubPath('/i/Zm9vYmFyYmF6')).toBe('/i/:token');
    expect(scrubPath('/member/payments')).toBe('/member/payments');
  });

  it('builds copyable details without the raw message', () => {
    const details = safeErrorDetails(new Error('Failed for 9876543210'));
    expect(formatErrorDetails(details)).not.toContain('9876543210');
    expect(details.version).toBeTruthy();
  });

  it('keeps only navigation breadcrumbs', () => {
    expect(scrubBreadcrumb({ category: 'console', message: 'health answers' })).toBeNull();
    expect(scrubBreadcrumb({ category: 'fetch', data: { url: '/rest/v1/rpc/x' } })).toBeNull();
    expect(scrubBreadcrumb({ category: 'navigation', data: { from: '/admin/members/123', to: '/admin' } })?.data).toEqual({ from: '/admin/members/:id', to: '/admin' });
  });
});

describe('runtime config', () => {
  it('accepts development without config (demo mode)', () => {
    expect(runtimeConfigProblems({ DEV: true })).toEqual([]);
  });
  it('flags a production build without Supabase settings', () => {
    expect(runtimeConfigProblems({ DEV: false })).toHaveLength(2);
  });
  it('flags placeholders and secret keys', () => {
    expect(runtimeConfigProblems({ DEV: false, VITE_SUPABASE_URL: 'https://YOUR_PROJECT_REF.supabase.co', VITE_SUPABASE_PUBLISHABLE_KEY: 'YOUR_SUPABASE_PUBLISHABLE_KEY' })).toHaveLength(2);
    expect(runtimeConfigProblems({ DEV: false, VITE_SUPABASE_URL: 'https://abc.supabase.co', VITE_SUPABASE_PUBLISHABLE_KEY: 'sb_secret_abc' })[0]).toMatch(/SECRET/);
    expect(runtimeConfigProblems({ DEV: false, VITE_SUPABASE_URL: 'http://abc.supabase.co', VITE_SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_x' })[0]).toMatch(/https/);
  });
  it('accepts a valid configuration', () => {
    expect(runtimeConfigProblems({ DEV: false, VITE_SUPABASE_URL: 'https://abc.supabase.co', VITE_SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_x' })).toEqual([]);
  });
});

describe('chunk load errors', () => {
  it('recognises stale-deploy import failures', () => {
    expect(isChunkLoadError(new TypeError('Failed to fetch dynamically imported module: https://x/assets/Home-abc.js'))).toBe(true);
    expect(isChunkLoadError(new Error('Importing a module script failed.'))).toBe(true);
    expect(isChunkLoadError(new Error('Cannot read properties of undefined'))).toBe(false);
  });
});

describe('ErrorBoundary', () => {
  it('shows retry and copy details when a child throws', () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    function Boom(): never {
      throw new Error('render failed');
    }
    render(<ErrorBoundary variant="route"><Boom /></ErrorBoundary>);
    expect(screen.getByRole('alert')).toHaveTextContent('Something went wrong');
    expect(screen.getByRole('button', { name: /try again/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /copy error details/i })).toBeInTheDocument();
    spy.mockRestore();
  });
});
