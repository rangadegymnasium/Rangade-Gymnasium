import { useCallback, useSyncExternalStore } from 'react';
import { App as CapApp } from '@capacitor/app';
import { Capacitor, CapacitorHttp } from '@capacitor/core';
import { GYM_FACTS } from '@/lib/gym-facts';
import { VERSION_PATH, apkUrl, nativeUpdateCandidate, parseRemoteVersion, webUpdateRequired, type RemoteVersion } from './update-check';

/**
 * Shared "is there a newer app?" store (I/O side of update-check.ts). Used by the blocking UpdateGate and by the
 * "App version" row on every role's profile/account screen, so both always agree on what is installed and what is live.
 *
 *  - Android: installed = CapApp.getInfo().version; latest = live site's /version.json (native HTTP, no CORS);
 *    "update-available" only once that release's APK is downloadable on GitHub ("update-pending" before that).
 *  - Web / PWA: installed = this bundle's version + build; "update-available" when the server runs another build.
 *  - iOS: no distribution channel yet, version only ("unsupported").
 */

export type AppPlatform = 'web' | 'android' | 'ios';
export type UpdateStatus = 'idle' | 'checking' | 'up-to-date' | 'update-available' | 'update-pending' | 'error' | 'unsupported';

export interface AppUpdateState {
  platform: AppPlatform;
  /** App version the user is running (Android: from the APK; web: this bundle). Null until Android reports it. */
  installedVersion: string | null;
  /** Web bundle build id (commit); null on native. */
  installedBuild: string | null;
  latestVersion: string | null;
  latestBuild: string | null;
  status: UpdateStatus;
  /** Android only: direct download of the newer release's APK (set when status is update-available / update-pending). */
  apkUrl: string | null;
  checkedAt: number | null;
}

const ATTEMPT_KEY = 'rg-update-attempt';
const HTTP_TIMEOUT = 10_000;

function currentPlatform(): AppPlatform {
  const p = Capacitor.getPlatform();
  return p === 'android' || p === 'ios' ? p : 'web';
}

function initialState(): AppUpdateState {
  const platform = currentPlatform();
  return {
    platform,
    installedVersion: platform === 'web' ? __APP_VERSION__ : null,
    installedBuild: platform === 'web' ? __BUILD_ID__ : null,
    latestVersion: null,
    latestBuild: null,
    status: platform === 'ios' ? 'unsupported' : 'idle',
    apkUrl: null,
    checkedAt: null,
  };
}

let state: AppUpdateState = initialState();
let inFlight: Promise<AppUpdateState> | null = null;
const listeners = new Set<() => void>();

function setState(patch: Partial<AppUpdateState>) {
  state = { ...state, ...patch };
  listeners.forEach((l) => l());
}

export function getAppUpdateState(): AppUpdateState {
  return state;
}

export function subscribeAppUpdate(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Test hook: forget results and re-read the platform. */
export function resetAppUpdate(): void {
  state = initialState();
  inFlight = null;
  listeners.forEach((l) => l());
}

async function fetchWebVersion(): Promise<RemoteVersion | null> {
  const res = await fetch(`${VERSION_PATH}?t=${Date.now()}`, { cache: 'no-store', headers: { accept: 'application/json' } });
  if (!res.ok || !(res.headers.get('content-type') ?? '').includes('json')) return null;
  return parseRemoteVersion(await res.json());
}

async function installedNativeVersion(): Promise<string> {
  if (state.installedVersion) return state.installedVersion;
  const version = (await CapApp.getInfo()).version;
  setState({ installedVersion: version });
  return version;
}

async function checkWeb(): Promise<Partial<AppUpdateState>> {
  const remote = await fetchWebVersion();
  if (!remote) return { status: 'error' };
  const local: RemoteVersion = { version: __APP_VERSION__, build: __BUILD_ID__ };
  const newer = webUpdateRequired(local, remote);
  if (!newer) {
    try { sessionStorage.removeItem(ATTEMPT_KEY); } catch { /* ignore */ }
  }
  return { latestVersion: remote.version, latestBuild: remote.build, status: newer ? 'update-available' : 'up-to-date' };
}

async function checkAndroid(): Promise<Partial<AppUpdateState>> {
  const installed = await installedNativeVersion();
  const res = await CapacitorHttp.get({ url: `${GYM_FACTS.siteUrl}${VERSION_PATH}?t=${Date.now()}`, responseType: 'json', connectTimeout: HTTP_TIMEOUT, readTimeout: HTTP_TIMEOUT });
  if (res.status !== 200) return { status: 'error' };
  const body: unknown = typeof res.data === 'string' ? JSON.parse(res.data) : res.data;
  const remote = parseRemoteVersion(body);
  if (!remote) return { status: 'error' };
  const version = nativeUpdateCandidate(installed, remote);
  if (!version) return { latestVersion: remote.version, latestBuild: remote.build, status: 'up-to-date', apkUrl: null };
  const url = apkUrl(version);
  // Show the newer version immediately. The exact release asset may still be publishing,
  // in which case the blocking gate keeps retrying until the download is ready.
  const head = await CapacitorHttp.request({ method: 'HEAD', url, connectTimeout: HTTP_TIMEOUT, readTimeout: HTTP_TIMEOUT });
  const ready = head.status >= 200 && head.status < 300;
  return { latestVersion: version, latestBuild: remote.build, status: ready ? 'update-available' : 'update-pending', apkUrl: url };
}

/**
 * Checks the live server for a newer release. Concurrent calls share one request; an "update-available" result is
 * never downgraded by a later failed (e.g. offline) check, so the forced gate stays up.
 */
export function checkForAppUpdate(): Promise<AppUpdateState> {
  if (state.platform === 'ios') {
    if (!state.installedVersion) {
      void CapApp.getInfo().then((info) => setState({ installedVersion: info.version })).catch(() => undefined);
    }
    return Promise.resolve(state);
  }
  if (inFlight) return inFlight;
  const previous = state.status;
  if (previous !== 'update-available' && previous !== 'update-pending') setState({ status: 'checking' });
  inFlight = (async () => {
    let patch: Partial<AppUpdateState>;
    try {
      patch = state.platform === 'android' ? await checkAndroid() : await checkWeb();
    } catch {
      patch = { status: 'error' };
    }
    if (patch.status === 'error' && (previous === 'update-available' || previous === 'update-pending')) {
      patch = { status: previous, latestVersion: state.latestVersion, latestBuild: state.latestBuild, apkUrl: state.apkUrl };
    }
    setState({ ...patch, checkedAt: Date.now() });
    return state;
  })().finally(() => {
    inFlight = null;
  });
  return inFlight;
}

/**
 * Opens a URL outside the app. In the Capacitor shell a top-level navigation to a foreign https URL is never loaded
 * in the WebView: the bridge hands it to the OS (Intent.ACTION_VIEW), so the browser downloads the APK and Android's
 * installer can open it. window.open is not used there (the WebView drops pop-ups). Web: a new tab.
 */
export function openExternalUrl(url: string): void {
  if (Capacitor.isNativePlatform()) {
    window.location.assign(url);
    return;
  }
  window.open(url, '_blank', 'noopener,noreferrer');
}

/** Web/PWA: activates a waiting service worker (if any), then reloads; a repeat attempt also drops SW caches. */
export async function applyWebUpdate(build: string | null): Promise<void> {
  const key = build ?? 'unknown';
  let repeat = false;
  try {
    repeat = sessionStorage.getItem(ATTEMPT_KEY) === key;
    sessionStorage.setItem(ATTEMPT_KEY, key);
  } catch {
    // storage blocked: still reload
  }
  try {
    const reg = 'serviceWorker' in navigator ? await navigator.serviceWorker.getRegistration() : undefined;
    if (repeat) {
      await reg?.unregister();
      if ('caches' in window) await Promise.all((await caches.keys()).map((k) => caches.delete(k)));
    } else if (reg?.waiting) {
      const changed = new Promise<void>((resolve) => {
        navigator.serviceWorker.addEventListener('controllerchange', () => resolve(), { once: true });
        window.setTimeout(resolve, 3000);
      });
      reg.waiting.postMessage({ type: 'SKIP_WAITING' });
      await changed;
    }
  } catch {
    // fall through to the reload
  }
  window.location.reload();
}

/** React binding: current update state plus a `check()` that queries the server. */
export function useAppUpdate(): AppUpdateState & { check: () => Promise<AppUpdateState> } {
  const snapshot = useSyncExternalStore(subscribeAppUpdate, getAppUpdateState, getAppUpdateState);
  const check = useCallback(() => checkForAppUpdate(), []);
  return { ...snapshot, check };
}
