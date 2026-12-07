import { beforeEach, describe, expect, it, vi } from 'vitest';

const native = vi.hoisted(() => ({ platform: 'android', isNative: true }));
const plugin = vi.hoisted(() => ({
  isAvailable: vi.fn(),
  requestAuthorization: vi.fn(),
  checkAuthorization: vi.fn(),
  queryAggregated: vi.fn(),
  saveSample: vi.fn(),
  openHealthConnectSettings: vi.fn(),
}));
const prefs = vi.hoisted(() => new Map<string, string>());

vi.mock('@capacitor/core', () => ({
  Capacitor: { isNativePlatform: () => native.isNative, getPlatform: () => native.platform },
}));
vi.mock('@capgo/capacitor-health', () => ({ Health: plugin }));
vi.mock('@capacitor/preferences', () => ({
  Preferences: {
    get: async ({ key }: { key: string }) => ({ value: prefs.get(key) ?? null }),
    set: async ({ key, value }: { key: string; value: string }) => void prefs.set(key, value),
    remove: async ({ key }: { key: string }) => void prefs.delete(key),
  },
}));

import * as health from './index';
import { logCompletedDays } from './step-log';

const bucket = (day: string, sum: number) => ({ startDate: health.localDayStart(day).toISOString(), endDate: '', value: sum, values: { sum }, unit: 'count' });

beforeEach(() => {
  native.platform = 'android';
  native.isNative = true;
  prefs.clear();
  Object.values(plugin).forEach((fn) => fn.mockReset());
});

describe('health wrapper', () => {
  it('reports unsupported in a browser without touching the plugin', async () => {
    native.isNative = false;
    native.platform = 'web';
    expect(health.healthPlatform()).toBeNull();
    expect(await health.isAvailable()).toBe('unsupported');
    expect(await health.isConnected()).toBe(false);
    expect(plugin.isAvailable).not.toHaveBeenCalled();
  });

  it('maps Health Connect availability', async () => {
    plugin.isAvailable.mockResolvedValueOnce({ available: true });
    expect(await health.isAvailable()).toBe('available');
    plugin.isAvailable.mockResolvedValueOnce({ available: false, reason: 'Health Connect needs an update.' });
    expect(await health.isAvailable()).toBe('update_required');
    plugin.isAvailable.mockResolvedValueOnce({ available: false, reason: 'Health Connect is unavailable on this device.' });
    expect(await health.isAvailable()).toBe('not_installed');
    native.platform = 'ios';
    plugin.isAvailable.mockResolvedValueOnce({ available: false });
    expect(await health.isAvailable()).toBe('unavailable');
  });

  it('asks for steps (read) and water (read/write) and remembers the connection', async () => {
    plugin.requestAuthorization.mockResolvedValue({ readAuthorized: ['steps', 'dietaryWater'], readDenied: [], writeAuthorized: ['dietaryWater'], writeDenied: [] });
    expect(await health.requestPermissions()).toEqual({ steps: true, water: true });
    expect(plugin.requestAuthorization).toHaveBeenCalledWith({ read: ['steps', 'dietaryWater'], write: ['dietaryWater'] });
    expect(await health.isConnected()).toBe(true);
  });

  it('reports a denied Android step permission', async () => {
    plugin.requestAuthorization.mockResolvedValue({ readAuthorized: [], readDenied: ['steps'], writeAuthorized: [], writeDenied: ['dietaryWater'] });
    expect(await health.requestPermissions()).toEqual({ steps: false, water: false });
    expect(await health.isConnected()).toBe(false);
  });

  it('reads daily step totals by local day', async () => {
    plugin.queryAggregated.mockResolvedValue({ samples: [bucket('2026-12-05', 4000.4), bucket('2026-12-06', 8123), bucket('2026-12-08', 1)] });
    expect(await health.readDailySteps('2026-12-05', '2026-12-06')).toEqual([
      { day: '2026-12-05', steps: 4000 },
      { day: '2026-12-06', steps: 8123 },
    ]);
    expect(plugin.queryAggregated).toHaveBeenCalledWith(expect.objectContaining({
      dataType: 'steps', bucket: 'day', aggregation: 'sum',
      startDate: health.localDayStart('2026-12-05').toISOString(), endDate: health.localDayStart('2026-12-07').toISOString(),
    }));
  });

  it('reads and writes water in litres on the platform, ml in the app', async () => {
    plugin.queryAggregated.mockResolvedValue({ samples: [bucket('2026-12-06', 1.25)] });
    expect(await health.readWater('2026-12-06', '2026-12-06')).toEqual([{ day: '2026-12-06', ml: 1250 }]);
    const at = new Date('2026-12-07T04:00:00Z');
    await health.writeWater(250, at);
    expect(plugin.saveSample).toHaveBeenCalledWith({
      dataType: 'dietaryWater', value: 0.25, unit: 'liter', startDate: at.toISOString(), endDate: '2026-12-07T04:01:00.000Z',
    });
    await health.writeWater(0);
    expect(plugin.saveSample).toHaveBeenCalledTimes(1);
  });
});

describe('logCompletedDays', () => {
  it('logs finished days once per account and skips work when already done', async () => {
    plugin.queryAggregated.mockResolvedValue({ samples: [bucket('2026-12-05', 6000), bucket('2026-12-06', 7000), bucket('2026-12-07', 3000)] });
    const logSteps = vi.fn().mockResolvedValue({ logged: 2, ignored: 0 });
    expect(await logCompletedDays('user-1', { logSteps }, health, '2026-12-07')).toBe(2);
    expect(logSteps).toHaveBeenCalledWith([
      { day: '2026-12-05', steps: 6000, source: 'health_connect' },
      { day: '2026-12-06', steps: 7000, source: 'health_connect' },
    ]);
    expect(await health.getLastLoggedDay('user-1')).toBe('2026-12-06');
    // same day again: no health read, no server call
    plugin.queryAggregated.mockClear();
    expect(await logCompletedDays('user-1', { logSteps }, health, '2026-12-07')).toBe(0);
    expect(plugin.queryAggregated).not.toHaveBeenCalled();
    expect(logSteps).toHaveBeenCalledTimes(1);
    // another account on the same phone starts fresh
    expect(await health.getLastLoggedDay('user-2')).toBeNull();
  });

  it('does nothing in a browser', async () => {
    native.isNative = false;
    const logSteps = vi.fn();
    expect(await logCompletedDays('user-1', { logSteps }, health, '2026-12-07')).toBe(0);
    expect(logSteps).not.toHaveBeenCalled();
  });
});
