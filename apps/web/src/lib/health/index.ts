import { Capacitor } from '@capacitor/core';
import { Preferences } from '@capacitor/preferences';
import { Health, type HealthDataType } from '@capgo/capacitor-health';
import { format } from 'date-fns';
import { addDaysToDate } from '@/lib/dates';
import type { StepsSource } from '@/types/activity';

/**
 * The phone's built-in health store (@capgo/capacitor-health): Android Health Connect and Apple HealthKit.
 * We read daily step totals and read/write water (Health Connect "Hydration", HealthKit "dietaryWater").
 * Permission is asked ONLY from requestPermissions(), i.e. when the member taps "Connect …"; never at start-up.
 * In a browser everything here reports `unsupported` and the Activity page falls back to manual entry.
 *
 * Days are device-local calendar days (members' phones are on IST, the gym's business timezone).
 */

export type HealthPlatform = Extract<StepsSource, 'health_connect' | 'healthkit'>;

export type HealthAvailability =
  /** Ready to ask for permission / read. */
  | 'available'
  /** Browser or desktop: no native health store. */
  | 'unsupported'
  /** Android: Health Connect is missing (Android 8–13) — offer the Play Store listing. */
  | 'not_installed'
  /** Android: Health Connect is installed but must be updated first. */
  | 'update_required'
  /** iOS: health data is not available on this device (e.g. some iPads). */
  | 'unavailable';

export interface HealthPermissions {
  steps: boolean;
  /** Writing water. */
  water: boolean;
}

export const HEALTH_CONNECT_PACKAGE = 'com.google.android.apps.healthdata';
export const HEALTH_CONNECT_PLAY_URL = `https://play.google.com/store/apps/details?id=${HEALTH_CONNECT_PACKAGE}`;

const READ: HealthDataType[] = ['steps', 'dietaryWater'];
const WRITE: HealthDataType[] = ['dietaryWater'];
const CONNECTED_KEY = 'rg.health.connected';
const LAST_LOGGED_KEY = 'rg.health.stepsLoggedThrough';

export function healthPlatform(): HealthPlatform | null {
  if (!Capacitor.isNativePlatform()) return null;
  const platform = Capacitor.getPlatform();
  if (platform === 'android') return 'health_connect';
  if (platform === 'ios') return 'healthkit';
  return null;
}

export async function isAvailable(): Promise<HealthAvailability> {
  const platform = healthPlatform();
  if (!platform) return 'unsupported';
  try {
    const result = await Health.isAvailable();
    if (result.available) return 'available';
    if (platform === 'healthkit') return 'unavailable';
    return /update/i.test(result.reason ?? '') ? 'update_required' : 'not_installed';
  } catch {
    return platform === 'healthkit' ? 'unavailable' : 'not_installed';
  }
}

/** Shows the platform's permission sheet. Call only from a user tap. Remembers the connection on success. */
export async function requestPermissions(): Promise<HealthPermissions> {
  const status = await Health.requestAuthorization({ read: READ, write: WRITE });
  const platform = healthPlatform();
  // HealthKit never reveals whether READ access was granted (privacy): a completed sheet counts as connected.
  const steps = platform === 'healthkit' ? true : status.readAuthorized.includes('steps');
  const water = status.writeAuthorized.includes('dietaryWater');
  if (steps || water) await setConnected(true);
  return { steps, water };
}

/** Current grants without prompting. On iOS read access is unknowable, so `steps` follows the saved connection. */
export async function checkPermissions(): Promise<HealthPermissions> {
  const status = await Health.checkAuthorization({ read: READ, write: WRITE });
  const steps = healthPlatform() === 'healthkit' ? await isConnected() : status.readAuthorized.includes('steps');
  return { steps, water: status.writeAuthorized.includes('dietaryWater') };
}

export async function isConnected(): Promise<boolean> {
  if (!healthPlatform()) return false;
  try {
    return (await Preferences.get({ key: CONNECTED_KEY })).value === 'yes';
  } catch {
    return false;
  }
}

export async function setConnected(connected: boolean): Promise<void> {
  if (connected) await Preferences.set({ key: CONNECTED_KEY, value: 'yes' });
  else await Preferences.remove({ key: CONNECTED_KEY });
}

/** Android: Health Connect's own settings (manage or re-grant permissions). */
export async function openHealthSettings(): Promise<void> {
  await Health.openHealthConnectSettings();
}

/** Start of a YYYY-MM-DD day in the device's timezone. */
export function localDayStart(day: string): Date {
  const [y, m, d] = day.split('-').map(Number) as [number, number, number];
  return new Date(y, m - 1, d);
}

export function localDayOf(iso: string): string {
  return format(new Date(iso), 'yyyy-MM-dd');
}

async function readDaily(dataType: HealthDataType, from: string, to: string): Promise<{ day: string; value: number }[]> {
  const { samples } = await Health.queryAggregated({
    dataType,
    startDate: localDayStart(from).toISOString(),
    endDate: localDayStart(addDaysToDate(to, 1)).toISOString(),
    bucket: 'day',
    aggregation: 'sum',
  });
  const totals = new Map<string, number>();
  for (const sample of samples ?? []) {
    const day = localDayOf(sample.startDate);
    if (day < from || day > to) continue;
    const value = Number(sample.values?.sum ?? sample.value);
    if (Number.isFinite(value)) totals.set(day, (totals.get(day) ?? 0) + value);
  }
  return [...totals.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([day, value]) => ({ day, value }));
}

/** Daily step totals (inclusive range, YYYY-MM-DD), oldest first. Health Connect merges sources (phone, watch). */
export async function readDailySteps(from: string, to: string): Promise<{ day: string; steps: number }[]> {
  return (await readDaily('steps', from, to)).map(({ day, value }) => ({ day, steps: Math.max(0, Math.round(value)) }));
}

/** Daily water totals in ml (inclusive range), oldest first, from every app writing to the health store. */
export async function readWater(from: string, to: string): Promise<{ day: string; ml: number }[]> {
  return (await readDaily('dietaryWater', from, to)).map(({ day, value }) => ({ day, ml: Math.max(0, Math.round(value * 1000)) }));
}

/** Saves one drink to the health store (litres there). A one-minute interval: Health Connect needs end > start. */
export async function writeWater(ml: number, at: Date = new Date()): Promise<void> {
  if (!Number.isFinite(ml) || ml <= 0) return;
  await Health.saveSample({
    dataType: 'dietaryWater',
    value: ml / 1000,
    unit: 'liter',
    startDate: at.toISOString(),
    endDate: new Date(at.getTime() + 60_000).toISOString(),
  });
}

/** The newest finished day already logged to the gym server from this device for this account, or null. */
export async function getLastLoggedDay(accountId: string): Promise<string | null> {
  try {
    const value = (await Preferences.get({ key: `${LAST_LOGGED_KEY}.${accountId}` })).value;
    return value && /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : null;
  } catch {
    return null;
  }
}

export async function setLastLoggedDay(accountId: string, day: string): Promise<void> {
  await Preferences.set({ key: `${LAST_LOGGED_KEY}.${accountId}`, value: day });
}
