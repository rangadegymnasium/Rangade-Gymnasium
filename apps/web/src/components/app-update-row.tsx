import { useEffect, useState } from 'react';
import { Download, RefreshCw, Smartphone } from 'lucide-react';
import { applyWebUpdate, checkForAppUpdate, getAppUpdateState, openExternalUrl, useAppUpdate, type AppUpdateState } from '@/app/app-update';
import { Button, buttonStyles, cn } from '@/components/ui';
import { T, translate, useT } from '@/lib/i18n';

/** Steps shown under "Download update": sideloaded APKs need the browser allowed to install, and Play Protect may warn. */
export function ApkInstallSteps({ className }: { className?: string }) {
  const t = useT();
  return (
    <ol className={cn('mt-4 list-decimal space-y-1.5 pl-5 text-left text-xs leading-relaxed text-muted', className)} aria-label={t('update.steps.label')}>
      <li><T k="update.steps.download" values={{ button: <strong className="text-fg">{t('update.download')}</strong>, file: <span className="whitespace-nowrap">rangade-gymnasium.apk</span> }} /></li>
      <li><T k="update.steps.open" values={{ button: <strong className="text-fg">{t('update.steps.openButton')}</strong> }} /></li>
      <li><T k="update.steps.unknownApps" values={{ setting: <strong className="text-fg">{t('update.steps.unknownAppsSetting')}</strong> }} /></li>
      <li><T k="update.steps.playProtect" values={{ button: <strong className="text-fg">{t('update.steps.playProtectButton')}</strong> }} /></li>
    </ol>
  );
}

/** One-line status for the current update state (also used by the admin account menu). */
export function appUpdateMessage(u: Pick<AppUpdateState, 'platform' | 'status' | 'installedVersion' | 'latestVersion'>): string | null {
  switch (u.status) {
    case 'checking':
      return translate('update.checkingForUpdates');
    case 'up-to-date':
      return translate('update.upToDate', { version: u.installedVersion ?? u.latestVersion ?? '' });
    case 'update-available':
      return u.platform === 'android' ? translate('update.versionAvailable', { version: u.latestVersion ?? '' }) : translate('update.newerAvailable');
    case 'update-pending':
      return translate('update.pending', { version: u.latestVersion ?? '' });
    case 'error':
      return translate('update.error');
    default:
      return null;
  }
}

/**
 * "App version" row with "Check for updates" for the profile/account screens of every role.
 * Android: download the newer APK (opens in the browser). Web: reload to the new build. iOS: version only.
 */
export function AppUpdateRow({ className }: { className?: string }) {
  const update = useAppUpdate();
  const t = useT();
  const [reloading, setReloading] = useState(false);
  const { status, platform, check } = update;

  // Production: check once when the screen opens (the store shares results with the update gate).
  useEffect(() => {
    if (import.meta.env.PROD && getAppUpdateState().status === 'idle') void checkForAppUpdate();
  }, []);

  const message = appUpdateMessage(update);
  const android = platform === 'android';
  const canCheck = platform !== 'ios';
  const showDownload = android && status === 'update-available' && update.apkUrl;
  const showReload = platform === 'web' && status === 'update-available';

  return (
    <section aria-labelledby="app-version-heading" data-testid="app-update-row" className={cn('rounded-3xl border border-line bg-surface p-4 sm:p-5', className)}>
      <div className="flex items-center gap-3">
        <span aria-hidden className="flex size-10 shrink-0 items-center justify-center rounded-full bg-surface-raised text-fg">
          <Smartphone className="size-5" />
        </span>
        <div className="min-w-0 flex-1">
          <h2 id="app-version-heading" className="text-[15px] font-semibold">{t('update.appVersion')}</h2>
          <p className="text-sm text-muted">
            <span className="tabular">{update.installedVersion ? `v${update.installedVersion}` : '—'}</span>
            {platform === 'web' && update.installedBuild && update.installedBuild !== 'dev' && (
              <span className="text-xs"> · {t('update.build')} <span className="tabular">{update.installedBuild.slice(0, 7)}</span></span>
            )}
          </p>
        </div>
        {canCheck && !showDownload && !showReload && (
          <Button size="sm" variant="secondary" className="shrink-0 rounded-full" loading={status === 'checking'} loadingText={t('update.checking')}
            leftIcon={<RefreshCw aria-hidden className="size-4" />} onClick={() => void check()}>
            {t('update.checkForUpdates')}
          </Button>
        )}
      </div>
      <p role="status" aria-live="polite" className={cn('text-sm', message ? 'mt-3' : 'sr-only', status === 'update-available' ? 'font-semibold text-fg' : 'text-muted')}>
        {message}
      </p>
      {showDownload && (
        <>
          <a
            href={update.apkUrl!}
            rel="noopener noreferrer"
            onClick={(e) => { e.preventDefault(); openExternalUrl(update.apkUrl!); }}
            className={cn(buttonStyles({ variant: 'primary', fullWidth: true }), 'mt-3')}
          >
            <Download aria-hidden className="size-5" /> {t('update.download')}
          </a>
          <ApkInstallSteps />
        </>
      )}
      {showReload && (
        <Button className="mt-3" fullWidth loading={reloading} loadingText={t('update.updating')} leftIcon={<RefreshCw aria-hidden className="size-4" />}
          onClick={() => { setReloading(true); void applyWebUpdate(update.latestBuild); }}>
          {t('update.reload')}
        </Button>
      )}
    </section>
  );
}
