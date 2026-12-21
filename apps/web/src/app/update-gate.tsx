import { useCallback, useEffect, useRef, useState } from 'react';
import { Download, RefreshCw } from 'lucide-react';
import { BrandLogo } from '@/components/brand-logo';
import { ApkInstallSteps } from '@/components/app-update-row';
import { T, useT } from '@/lib/i18n';
import { applyWebUpdate, checkForAppUpdate, openExternalUrl, useAppUpdate } from './app-update';

const WEB_POLL_MS = 10 * 60 * 1000;
const FOCUS_THROTTLE_MS = 2 * 60 * 1000;
const NATIVE_THROTTLE_MS = 30 * 60 * 1000;
const PENDING_POLL_MS = 30 * 1000;

/**
 * Blocks the app with an "Update required" screen when a newer version is released (see update-check.ts and
 * app-update.ts): Android once the newer release's APK is downloadable, web/PWA when another build is deployed.
 * Production builds only; rendered once from App.
 */
export default function UpdateGate() {
  const update = useAppUpdate();
  const t = useT();
  const [busy, setBusy] = useState(false);
  const lastCheck = useRef(0);
  const buttonRef = useRef<HTMLButtonElement & HTMLAnchorElement>(null);
  const { platform } = update;

  const check = useCallback(async (force = false) => {
    const now = Date.now();
    const throttle = platform === 'web' ? FOCUS_THROTTLE_MS : NATIVE_THROTTLE_MS;
    if (!force && now - lastCheck.current < throttle) return;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
    lastCheck.current = now;
    await checkForAppUpdate();
  }, [platform]);

  useEffect(() => {
    if (platform === 'ios') return;
    void check(true);
    const onVisible = () => { if (document.visibilityState === 'visible') void check(); };
    const onOnline = () => void check(true);
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('online', onOnline);
    const timer = platform === 'web'
      ? window.setInterval(() => void check(true), WEB_POLL_MS)
      : platform === 'android'
        ? window.setInterval(() => void check(true), update.status === 'update-pending' ? PENDING_POLL_MS : NATIVE_THROTTLE_MS)
        : undefined;
    return () => {
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('online', onOnline);
      if (timer) window.clearInterval(timer);
    };
  }, [check, platform, update.status]);

  const android = platform === 'android';
  const required = update.status === 'update-available'
    ? (!android || Boolean(update.apkUrl))
    : android && update.status === 'update-pending';

  useEffect(() => {
    if (required) buttonRef.current?.focus();
  }, [required]);

  if (!required) return null;

  return (
    <div
      role="alertdialog"
      aria-modal="true"
      aria-labelledby="update-title"
      aria-describedby="update-body"
      data-testid="update-gate"
      className="theme-dark fixed inset-0 z-[300] flex items-center justify-center overflow-y-auto bg-canvas/95 px-6 py-[max(1.5rem,env(safe-area-inset-top))] text-fg backdrop-blur-sm"
    >
      <div className="w-full max-w-sm text-center">
        <BrandLogo eager className="mx-auto mb-6 size-28" />
        <h2 id="update-title" className="font-display text-2xl font-bold">{t('update.requiredTitle')}</h2>
        <p id="update-body" className="mt-3 text-sm leading-relaxed text-muted">
          {android ? (
            <T k="update.requiredAndroid" values={{ version: <span className="tabular">v{update.latestVersion}</span> }} />
          ) : (
            t('update.requiredWeb')
          )}
        </p>
        {android && update.status === 'update-available' && update.apkUrl ? (
          <>
            <a
              ref={buttonRef}
              href={update.apkUrl}
              rel="noopener noreferrer"
              onClick={(e) => { e.preventDefault(); openExternalUrl(update.apkUrl!); }}
              className="focus-ring mt-8 inline-flex min-h-12 w-full items-center justify-center gap-2 rounded-2xl bg-brand px-6 font-semibold text-ink"
            >
              <Download aria-hidden className="size-5" /> {t('update.download')}
            </a>
            <ApkInstallSteps />
            <p className="mt-4 text-xs text-muted">
              <T k="update.installed" values={{ version: <span className="tabular">v{update.installedVersion}</span> }} />
            </p>
          </>
        ) : android && update.status === 'update-pending' ? (
          <>
            <p className="mt-6 rounded-2xl border border-line bg-surface-raised px-4 py-3 text-sm text-muted">
              {t('update.pending', { version: update.latestVersion ?? '' })}
            </p>
            <button
              ref={buttonRef}
              type="button"
              disabled={busy}
              onClick={() => { setBusy(true); void check(true).finally(() => setBusy(false)); }}
              className="focus-ring mt-8 inline-flex min-h-12 w-full items-center justify-center gap-2 rounded-2xl bg-brand px-6 font-semibold text-ink disabled:opacity-70"
            >
              <RefreshCw aria-hidden className={busy ? 'size-5 animate-spin' : 'size-5'} />
              {busy ? t('update.checking') : t('update.checkForUpdates')}
            </button>
          </>
        ) : (
          <button
            ref={buttonRef}
            type="button"
            disabled={busy}
            onClick={() => { setBusy(true); void applyWebUpdate(update.latestBuild); }}
            className="focus-ring mt-8 inline-flex min-h-12 w-full items-center justify-center gap-2 rounded-2xl bg-brand px-6 font-semibold text-ink disabled:opacity-70"
          >
            <RefreshCw aria-hidden className={busy ? 'size-5 animate-spin' : 'size-5'} /> {busy ? t('update.updating') : t('update.updateNow')}
          </button>
        )}
      </div>
    </div>
  );
}
