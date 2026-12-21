import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const native = vi.hoisted(() => ({
  platform: 'web' as 'web' | 'android' | 'ios',
  installed: '1.1.0',
  get: vi.fn(),
  request: vi.fn(),
}));

vi.mock('@capacitor/core', () => ({
  Capacitor: { getPlatform: () => native.platform, isNativePlatform: () => native.platform !== 'web' },
  CapacitorHttp: { get: native.get, request: native.request },
}));
vi.mock('@capacitor/app', () => ({ App: { getInfo: async () => ({ version: native.installed }) } }));

import { checkForAppUpdate, getAppUpdateState, openExternalUrl, resetAppUpdate } from './app-update';

function mockWeb(body: unknown, contentType = 'application/json') {
  return vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': contentType } }));
}

describe('app update store', () => {
  beforeEach(() => {
    native.platform = 'web';
    native.installed = '1.1.0';
    native.get.mockReset();
    native.request.mockReset();
  });
  afterEach(() => {
    vi.restoreAllMocks();
    resetAppUpdate();
  });

  describe('web', () => {
    beforeEach(() => resetAppUpdate());

    it('reports this bundle as installed before any check', () => {
      expect(getAppUpdateState()).toMatchObject({ platform: 'web', installedVersion: __APP_VERSION__, installedBuild: __BUILD_ID__, status: 'idle' });
    });

    it('is up to date when the server runs this build', async () => {
      mockWeb({ version: __APP_VERSION__, build: __BUILD_ID__ });
      const result = await checkForAppUpdate();
      expect(result).toMatchObject({ status: 'up-to-date', latestVersion: __APP_VERSION__, apkUrl: null });
      expect(result.checkedAt).toEqual(expect.any(Number));
    });

    it('reports an update when another build is deployed (test builds have a real build id)', async () => {
      mockWeb({ version: '9.0.0', build: 'otherbuild' });
      const result = await checkForAppUpdate();
      // 'dev' local builds never ask to reload.
      expect(result.status).toBe(__BUILD_ID__ === 'dev' ? 'up-to-date' : 'update-available');
      expect(result.latestBuild).toBe('otherbuild');
    });

    it('reports an error when version.json is missing or the network fails', async () => {
      mockWeb('<!doctype html>', 'text/html');
      expect((await checkForAppUpdate()).status).toBe('error');
      vi.spyOn(globalThis, 'fetch').mockRejectedValue(new TypeError('offline'));
      expect((await checkForAppUpdate()).status).toBe('error');
    });

    it('shares one request between concurrent checks', async () => {
      const spy = mockWeb({ version: __APP_VERSION__, build: __BUILD_ID__ });
      const [a, b] = await Promise.all([checkForAppUpdate(), checkForAppUpdate()]);
      expect(spy).toHaveBeenCalledTimes(1);
      expect(a).toBe(b);
    });
  });

  describe('android', () => {
    beforeEach(() => {
      native.platform = 'android';
      resetAppUpdate();
    });

    it('is up to date when the live version is not newer', async () => {
      native.get.mockResolvedValue({ status: 200, data: { version: '1.1.0', build: 'abc1234' } });
      const result = await checkForAppUpdate();
      expect(result).toMatchObject({ platform: 'android', installedVersion: '1.1.0', latestVersion: '1.1.0', status: 'up-to-date', apkUrl: null });
      expect(native.request).not.toHaveBeenCalled();
    });

    it('offers the APK once the newer release has it attached', async () => {
      native.get.mockResolvedValue({ status: 200, data: JSON.stringify({ version: '1.2.0', build: 'def5678' }) });
      native.request.mockResolvedValue({ status: 200 });
      const result = await checkForAppUpdate();
      expect(result).toMatchObject({
        status: 'update-available',
        installedVersion: '1.1.0',
        latestVersion: '1.2.0',
        apkUrl: 'https://github.com/rangadegymnasium/Rangade-Gymnasium/releases/download/v1.2.0/rangade-gymnasium.apk',
      });
      expect(native.request).toHaveBeenCalledWith(expect.objectContaining({ method: 'HEAD', url: result.apkUrl }));
    });

    it('waits (update-pending) while the release APK is not downloadable yet', async () => {
      native.get.mockResolvedValue({ status: 200, data: { version: '1.2.0', build: 'def5678' } });
      native.request.mockResolvedValue({ status: 404 });
      expect((await checkForAppUpdate()).status).toBe('update-pending');
    });

    it('keeps a found update when a later check fails (the forced gate stays up)', async () => {
      native.get.mockResolvedValueOnce({ status: 200, data: { version: '1.2.0', build: 'def5678' } });
      native.request.mockResolvedValue({ status: 200 });
      expect((await checkForAppUpdate()).status).toBe('update-available');
      native.get.mockRejectedValueOnce(new Error('offline'));
      expect((await checkForAppUpdate()).status).toBe('update-available');
    });

    it('keeps the forced gate in pending state while a newer APK is publishing', async () => {
      native.get.mockResolvedValue({ status: 200, data: { version: '1.2.0', build: 'def5678' } });
      native.request.mockResolvedValue({ status: 404 });
      expect((await checkForAppUpdate()).status).toBe('update-pending');
      native.get.mockRejectedValueOnce(new Error('offline'));
      expect((await checkForAppUpdate()).status).toBe('update-pending');
    });

    it('reports an error when the server is unreachable', async () => {
      native.get.mockResolvedValue({ status: 503, data: '' });
      expect((await checkForAppUpdate()).status).toBe('error');
    });

    it('opens downloads through a top-level navigation the native shell hands to the OS', () => {
      const assign = vi.fn();
      const open = vi.spyOn(window, 'open').mockImplementation(() => null);
      const original = window.location;
      Object.defineProperty(window, 'location', { configurable: true, value: { ...original, assign } });
      try {
        openExternalUrl('https://example.test/app.apk');
      } finally {
        Object.defineProperty(window, 'location', { configurable: true, value: original });
      }
      expect(assign).toHaveBeenCalledWith('https://example.test/app.apk');
      expect(open).not.toHaveBeenCalled();
    });
  });

  it('iOS shows the version only and never checks', async () => {
    native.platform = 'ios';
    resetAppUpdate();
    const spy = vi.spyOn(globalThis, 'fetch');
    const result = await checkForAppUpdate();
    expect(result.status).toBe('unsupported');
    expect(spy).not.toHaveBeenCalled();
    expect(native.get).not.toHaveBeenCalled();
  });
});
