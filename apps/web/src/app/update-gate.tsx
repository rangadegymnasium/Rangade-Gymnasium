import { useCallback, useEffect, useRef, useState } from 'react';
import { App as CapApp } from '@capacitor/app';
import { Capacitor, CapacitorHttp } from '@capacitor/core';
import { Download, RefreshCw } from 'lucide-react';
import { BrandLogo } from '@/components/brand-logo';
import { GYM_FACTS } from '@/lib/gym-facts';
import {
  VERSION_PATH,
  apkUrl,
  nativeUpdateCandidate,
  parseRemoteVersion,
  webUpdateRequired,
  type RemoteVersion,
} from './update-check';

const WEB_POLL_MS = 10 * 60 * 1000;
const FOCUS_THROTTLE_MS = 2 * 60 * 1000;
const NATIVE_THROTTLE_MS = 30 * 60 * 1000;
const ATTEMPT_KEY = 'rg-update-attempt';

type Required =
  | { kind: 'web'; version: string; build: string }
  | { kind: 'android'; installed: string; version: string; url: string };

const local: RemoteVersion = { version: __APP_VERSION__, build: __BUILD_ID__ };

async function fetchWebVersion(): Promise<RemoteVersion | null> {
  try {
    const res = await fetch(`${VERSION_PATH}?t=${Date.now()}`, { cache: 'no-store', headers: { accept: 'application/json' } });
    if (!res.ok || !(res.headers.get('content-type') ?? '').includes('json')) return null;
    return parseRemoteVersion(await res.json());
  } catch {
    return null;
  }
}

/** Native: read the live site's version.json and confirm the APK is published (native HTTP: no CORS). */
async function checkAndroid(): Promise<Required | null> {
  try {
    const installed = (await CapApp.getInfo()).version;
    const res = await CapacitorHttp.get({ url: `${GYM_FACTS.siteUrl}${VERSION_PATH}?t=${Date.now()}`, responseType: 'json', connectTimeout: 10_000, readTimeout: 10_000 });
    if (res.status !== 200) return null;
    const body: unknown = typeof res.data === 'string' ? JSON.parse(res.data) : res.data;
    const version = nativeUpdateCandidate(installed, parseRemoteVersion(body));
    if (!version) return null;
    const url = apkUrl(version);
    // Only force once the release workflow has attached the APK — never strand members on a missing download.
    const head = await CapacitorHttp.request({ method: 'HEAD', url, connectTimeout: 10_000, readTimeout: 10_000 });
    return head.status >= 200 && head.status < 300 ? { kind: 'android', installed, version, url } : null;
  } catch {
    return null;
  }
}

/** Activates a waiting service worker (if any), then reloads; a repeat attempt also drops SW caches. */
async function applyWebUpdate(build: string): Promise<void> {
  const repeat = sessionStorage.getItem(ATTEMPT_KEY) === build;
  try {
    sessionStorage.setItem(ATTEMPT_KEY, build);
  } catch {
    // storage blocked: still reload
  }
  try {
    const reg = 'serviceWorker' in navigator ? await navigator.serviceWorker.getRegistration() : undefined;
    if (repeat) {
      await reg?.unregister();
      if ('caches' in window) await Promise.all((await caches.keys()).map((key) => caches.delete(key)));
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

/**
 * Blocks the app with an "Update required" screen when a newer version is released (see update-check.ts).
 * Production builds only; rendered once from App.
 */
export default function UpdateGate() {
  const [required, setRequired] = useState<Required | null>(null);
  const [busy, setBusy] = useState(false);
  const lastCheck = useRef(0);
  const buttonRef = useRef<HTMLButtonElement & HTMLAnchorElement>(null);
  const platform = Capacitor.getPlatform();

  const check = useCallback(async (force = false) => {
    const now = Date.now();
    const throttle = platform === 'web' ? FOCUS_THROTTLE_MS : NATIVE_THROTTLE_MS;
    if (!force && now - lastCheck.current < throttle) return;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
    lastCheck.current = now;
    if (platform === 'android') {
      const result = await checkAndroid();
      if (result) setRequired(result);
    } else if (platform === 'web') {
      const remote = await fetchWebVersion();
      if (remote && webUpdateRequired(local, remote)) setRequired({ kind: 'web', version: remote.version, build: remote.build });
      else if (remote) {
        try { sessionStorage.removeItem(ATTEMPT_KEY); } catch { /* ignore */ }
      }
    }
  }, [platform]);

  useEffect(() => {
    if (platform === 'ios') return;
    void check(true);
    const onVisible = () => { if (document.visibilityState === 'visible') void check(); };
    const onOnline = () => void check(true);
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('online', onOnline);
    const timer = platform === 'web' ? window.setInterval(() => void check(true), WEB_POLL_MS) : undefined;
    return () => {
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('online', onOnline);
      if (timer) window.clearInterval(timer);
    };
  }, [check, platform]);

  useEffect(() => {
    if (required) buttonRef.current?.focus();
  }, [required]);

  if (!required) return null;

  const android = required.kind === 'android';
  return (
    <div
      role="alertdialog"
      aria-modal="true"
      aria-labelledby="update-title"
      aria-describedby="update-body"
      data-testid="update-gate"
      className="theme-dark fixed inset-0 z-[300] flex items-center justify-center bg-canvas/95 px-6 py-[max(1.5rem,env(safe-area-inset-top))] text-fg backdrop-blur-sm"
    >
      <div className="w-full max-w-sm text-center">
        <BrandLogo eager className="mx-auto mb-6 size-28" />
        <h2 id="update-title" className="font-display text-2xl font-bold">Update required</h2>
        <p id="update-body" className="mt-3 text-sm leading-relaxed text-muted">
          {android ? (
            <>A new version of the Rangade Gymnasium app (<span className="tabular">v{required.version}</span>) is available. Download and install it to keep using the app. Your membership and payments are safe — they are stored with the gym, not on this phone.</>
          ) : (
            <>A new version of Rangade Gymnasium is available. Update now to keep using the app — it only takes a moment.</>
          )}
        </p>
        {android ? (
          <>
            <a
              ref={buttonRef}
              href={required.url}
              rel="noopener noreferrer"
              className="focus-ring mt-8 inline-flex min-h-12 w-full items-center justify-center gap-2 rounded-2xl bg-brand px-6 font-semibold text-ink"
            >
              <Download aria-hidden className="size-5" /> Download update
            </a>
            <p className="mt-4 text-xs text-muted">
              Installed <span className="tabular">v{required.installed}</span>. After the download, open the file and tap <strong>Update</strong>. If asked, allow installs from your browser.
            </p>
          </>
        ) : (
          <button
            ref={buttonRef}
            type="button"
            disabled={busy}
            onClick={() => { setBusy(true); void applyWebUpdate(required.build); }}
            className="focus-ring mt-8 inline-flex min-h-12 w-full items-center justify-center gap-2 rounded-2xl bg-brand px-6 font-semibold text-ink disabled:opacity-70"
          >
            <RefreshCw aria-hidden className={busy ? 'size-5 animate-spin' : 'size-5'} /> {busy ? 'Updating…' : 'Update now'}
          </button>
        )}
      </div>
    </div>
  );
}
