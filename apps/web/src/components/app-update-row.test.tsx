import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';

const native = vi.hoisted(() => ({
  platform: 'android' as 'web' | 'android' | 'ios',
  installed: '1.1.0',
  get: vi.fn(),
  request: vi.fn(),
}));

vi.mock('@capacitor/core', () => ({
  Capacitor: { getPlatform: () => native.platform, isNativePlatform: () => native.platform !== 'web' },
  CapacitorHttp: { get: native.get, request: native.request },
}));
vi.mock('@capacitor/app', () => ({ App: { getInfo: async () => ({ version: native.installed }) } }));

import { checkForAppUpdate, resetAppUpdate } from '@/app/app-update';
import { AppUpdateRow } from './app-update-row';

function useLatest(version: string, apkStatus = 200) {
  native.get.mockResolvedValue({ status: 200, data: { version, build: 'abc1234' } });
  native.request.mockResolvedValue({ status: apkStatus });
}

describe('AppUpdateRow', () => {
  beforeEach(() => {
    native.platform = 'android';
    native.get.mockReset();
    native.request.mockReset();
    resetAppUpdate();
  });
  afterEach(() => {
    vi.restoreAllMocks();
    resetAppUpdate();
  });

  it('Android: "Check for updates" confirms the latest version', async () => {
    useLatest('1.1.0');
    render(<AppUpdateRow />);
    fireEvent.click(screen.getByRole('button', { name: /check for updates/i }));
    expect(await screen.findByText('You’re on the latest version (1.1.0)')).toBeInTheDocument();
    expect(screen.getByText('v1.1.0')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /download update/i })).not.toBeInTheDocument();
  });

  it('Android: offers the download with install steps and opens it outside the WebView', async () => {
    useLatest('1.2.0');
    render(<AppUpdateRow />);
    fireEvent.click(screen.getByRole('button', { name: /check for updates/i }));
    expect(await screen.findByText('Version 1.2.0 is available')).toBeInTheDocument();
    const link = screen.getByRole('link', { name: /download update/i });
    expect(link).toHaveAttribute('href', 'https://github.com/rangadegymnasium/Rangade-Gymnasium/releases/download/v1.2.0/rangade-gymnasium.apk');
    const steps = screen.getByRole('list', { name: /how to install/i });
    expect(within(steps).getByText(/install unknown apps/i)).toBeInTheDocument();
    expect(within(steps).getByText(/more details → install anyway/i)).toBeInTheDocument();

    const assign = vi.fn();
    const original = window.location;
    Object.defineProperty(window, 'location', { configurable: true, value: { ...original, assign } });
    try {
      fireEvent.click(link);
    } finally {
      Object.defineProperty(window, 'location', { configurable: true, value: original });
    }
    expect(assign).toHaveBeenCalledWith(link.getAttribute('href'));
  });

  it('Android: says the release is still publishing when its APK is not up yet', async () => {
    useLatest('1.2.0', 404);
    render(<AppUpdateRow />);
    fireEvent.click(screen.getByRole('button', { name: /check for updates/i }));
    expect(await screen.findByText(/version 1\.2\.0 is being published/i)).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /download update/i })).not.toBeInTheDocument();
  });

  it('shows a retryable error when the check fails', async () => {
    native.get.mockRejectedValue(new Error('offline'));
    render(<AppUpdateRow />);
    fireEvent.click(screen.getByRole('button', { name: /check for updates/i }));
    expect(await screen.findByText(/couldn’t check for updates/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /check for updates/i })).toBeEnabled();
  });

  it('Web: shows the bundle version and "Reload to update" when a newer build is live', async () => {
    native.platform = 'web';
    resetAppUpdate();
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ version: '9.0.0', build: 'otherbuild' }), { status: 200, headers: { 'content-type': 'application/json' } }),
    );
    render(<AppUpdateRow />);
    expect(screen.getByText(`v${__APP_VERSION__}`)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /check for updates/i }));
    if (__BUILD_ID__ === 'dev') {
      expect(await screen.findByText(/latest version/i)).toBeInTheDocument();
    } else {
      expect(await screen.findByRole('button', { name: /reload to update/i })).toBeInTheDocument();
      expect(screen.getByText('A newer version is available')).toBeInTheDocument();
    }
  });

  it('iOS: version only, no update check', async () => {
    native.platform = 'ios';
    resetAppUpdate();
    render(<AppUpdateRow />);
    await checkForAppUpdate();
    await waitFor(() => expect(screen.getByText('v1.1.0')).toBeInTheDocument());
    expect(screen.queryByRole('button', { name: /check for updates/i })).not.toBeInTheDocument();
    expect(native.get).not.toHaveBeenCalled();
  });
});
