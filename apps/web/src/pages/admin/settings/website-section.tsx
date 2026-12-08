import { useEffect } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ExternalLink } from 'lucide-react';
import { api } from '@/lib/api/client';
import { userMessageForError } from '@/lib/api/errors';
import { T, getLanguage, translate, translateIn, useT, type TKey } from '@/lib/i18n';
import { useOnlineStatus } from '@/hooks/useOnlineStatus';
import { Button, Card, Input, LoadingState, Notice, QueryState, Switch, Textarea, toast } from '@/components/ui';
import type { PublicSiteSettings, PublicSiteSettingsInput } from '@/types/public-site';

export const publicSiteSettingsKey = ['public-site', 'settings'] as const;

const HTTPS_RE = /^https:\/\/[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?(\.[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?)+(:\d{1,5})?(\/[^\s"<>\\`]*)?$/;
const msg = (key: TKey) => ({ error: () => translateIn(getLanguage(), key) });
const atMostChars = (count: number) => ({ error: () => translate('adminComms.shared.atMostChars', { count }) });
const urlField = z.string().trim().max(500, atMostChars(500))
  .refine((v) => v === '' || HTTPS_RE.test(v), msg('adminComms.website.httpsOnly'));

const schema = z.object({
  public_show_plans: z.boolean(),
  public_opening_hours: z.string().trim().max(300, atMostChars(300)),
  android_apk_url: urlField,
  play_store_url: urlField,
  app_store_url: urlField,
  ios_testflight_url: urlField,
});
type Values = z.infer<typeof schema>;

const toValues = (s: PublicSiteSettings): Values => ({
  public_show_plans: s.public_show_plans,
  public_opening_hours: s.public_opening_hours ?? '',
  android_apk_url: s.android_apk_url ?? '',
  play_store_url: s.play_store_url ?? '',
  app_store_url: s.app_store_url ?? '',
  ios_testflight_url: s.ios_testflight_url ?? '',
});

/** Admin Settings → "Website & apps": public landing page options and app download links. */
export function WebsiteAppsSection() {
  const settings = useQuery({ queryKey: publicSiteSettingsKey, queryFn: () => api.publicSite.settings() });
  const t = useT();
  return (
    <Card as="section" className="mb-4">
      <h2 className="font-display text-[1.25rem] font-medium leading-tight text-fg">{t('adminComms.website.title')}</h2>
      <p className="mb-4 text-sm text-muted">
        {t('adminComms.website.intro')}
      </p>
      <QueryState query={settings} loading={<LoadingState variant="detail" label={t('adminComms.website.loading')} />}>
        {(s) => <WebsiteForm settings={s} />}
      </QueryState>
    </Card>
  );
}

function WebsiteForm({ settings }: { settings: PublicSiteSettings }) {
  const qc = useQueryClient();
  const t = useT();
  const online = useOnlineStatus();
  const { register, handleSubmit, reset, formState: { errors, isDirty } } = useForm<Values>({ resolver: zodResolver(schema), defaultValues: toValues(settings) });
  useEffect(() => { reset(toValues(settings)); }, [settings, reset]);
  const save = useMutation({
    mutationFn: (v: Values) => api.publicSite.saveSettings(v satisfies PublicSiteSettingsInput),
    meta: { silentError: true },
    onSuccess: (next) => {
      reset(toValues(next)); // clean immediately; the settings effect alone can miss it
      qc.setQueryData(publicSiteSettingsKey, next);
      void qc.invalidateQueries({ queryKey: ['public-site'] });
      toast.success(t('adminComms.website.saved'), { description: t('adminComms.shared.auditRecorded') });
    },
  });

  return (
    <form noValidate onSubmit={handleSubmit((v) => save.mutate(v))} className="space-y-5">
      <Switch label={t('adminComms.website.showPlans')} description={t('adminComms.website.showPlansHint')} {...register('public_show_plans')} />
      <Textarea label={t('adminComms.website.hours')} optional rows={3} {...register('public_opening_hours')} error={errors.public_opening_hours?.message}
        hint={t('adminComms.website.hoursHint')} />

      <Notice tone="info">
        <T k="adminComms.website.installNotice" values={{ install: <strong>{t('adminComms.website.installWebApp')}</strong> }} />
      </Notice>

      <div className="grid gap-4 sm:grid-cols-2">
        <Input label={t('adminComms.website.play')} optional type="url" inputMode="url" placeholder="https://play.google.com/store/apps/details?id=…"
          {...register('play_store_url')} error={errors.play_store_url?.message} hint={t('adminComms.website.playHint')} />
        <Input label={t('adminComms.website.apk')} optional type="url" inputMode="url" placeholder="https://…/rangade.apk"
          {...register('android_apk_url')} error={errors.android_apk_url?.message} hint={t('adminComms.website.apkHint')} />
        <Input label={t('adminComms.website.appStore')} optional type="url" inputMode="url" placeholder="https://apps.apple.com/in/app/…"
          {...register('app_store_url')} error={errors.app_store_url?.message} hint={t('adminComms.website.appStoreHint')} />
        <Input label={t('adminComms.website.testflight')} optional type="url" inputMode="url" placeholder="https://testflight.apple.com/join/…"
          {...register('ios_testflight_url')} error={errors.ios_testflight_url?.message} hint={t('adminComms.website.testflightHint')} />
      </div>

      <p className="text-xs text-muted">
        {t('adminComms.website.httpsNote')} <a href="/" target="_blank" rel="noopener noreferrer" className="focus-ring inline-flex min-h-11 items-center gap-1 rounded font-semibold text-fg underline-offset-4 hover:underline">
          {t('adminComms.website.preview')} <ExternalLink aria-hidden className="size-3" /></a>
      </p>

      {save.error ? <Notice tone="danger">{userMessageForError(save.error)}</Notice> : null}
      <div className="flex flex-wrap items-center gap-2">
        <Button type="submit" loading={save.isPending} loadingText={t('common.saving')} disabled={!online || !isDirty}>{t('adminComms.shared.saveChanges')}</Button>
        {isDirty && <Button type="button" variant="ghost" onClick={() => reset()} disabled={save.isPending}>{t('adminComms.shared.discardChanges')}</Button>}
        {!online && <span className="text-xs text-muted">{t('adminComms.shared.offlineNothingSaved')}</span>}
      </div>
    </form>
  );
}
