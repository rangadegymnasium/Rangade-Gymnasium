import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import UpdateGate from './update-gate';
import { resetAppUpdate } from './app-update';

function mockVersion(body: unknown) {
  return vi.spyOn(globalThis, 'fetch').mockResolvedValue(
    new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } }),
  );
}

describe('UpdateGate (web)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    resetAppUpdate();
  });

  it('blocks the app with "Update required" when a new build is deployed', async () => {
    const fetchSpy = mockVersion({ version: __APP_VERSION__, build: 'newbuild1' });
    render(<UpdateGate />);
    expect(await screen.findByRole('alertdialog', { name: 'Update required' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /update now/i })).toHaveFocus();
    expect(String(fetchSpy.mock.calls[0]?.[0])).toMatch(/^\/version\.json\?t=\d+$/);
  });

  it('stays hidden when the server runs this build', async () => {
    const fetchSpy = mockVersion({ version: __APP_VERSION__, build: __BUILD_ID__ });
    render(<UpdateGate />);
    await waitFor(() => expect(fetchSpy).toHaveBeenCalled());
    expect(screen.queryByTestId('update-gate')).not.toBeInTheDocument();
  });

  it('stays hidden when version.json is missing (SPA fallback HTML)', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('<!doctype html>', { status: 200, headers: { 'content-type': 'text/html' } }));
    render(<UpdateGate />);
    await waitFor(() => expect(fetchSpy).toHaveBeenCalled());
    expect(screen.queryByTestId('update-gate')).not.toBeInTheDocument();
  });
});
