import { useEffect } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ExternalLink } from 'lucide-react';
import { api } from '@/lib/api/client';
import { userMessageForError } from '@/lib/api/errors';
import { useOnlineStatus } from '@/hooks/useOnlineStatus';
import { Button, Card, Input, LoadingState, Notice, QueryState, Switch, Textarea, toast } from '@/components/ui';
import type { PublicSiteSettings, PublicSiteSettingsInput } from '@/types/public-site';

export const publicSiteSettingsKey = ['public-site', 'settings'] as const;

const HTTPS_RE = /^https:\/\/[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?(\.[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?)+(:\d{1,5})?(\/[^\s"<>\\`]*)?$/;
const urlField = z.string().trim().max(500, 'At most 500 characters')
  .refine((v) => v === '' || HTTPS_RE.test(v), 'Enter a full https:// link (http and other links are not allowed)');

const schema = z.object({
  public_show_plans: z.boolean(),
  public_opening_hours: z.string().trim().max(300, 'At most 300 characters'),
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
  return (
    <Card as="section" className="mb-4">
      <h2 className="font-display text-lg font-bold text-fg">Website &amp; apps</h2>
      <p className="mb-4 text-sm text-muted">
        What visitors see on the public website (the home page before sign-in), and where the Android and iPhone download buttons point.
      </p>
      <QueryState query={settings} loading={<LoadingState variant="detail" label="Loading website settings" />}>
        {(s) => <WebsiteForm settings={s} />}
      </QueryState>
    </Card>
  );
}

function WebsiteForm({ settings }: { settings: PublicSiteSettings }) {
  const qc = useQueryClient();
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
      toast.success('Website settings saved', { description: 'The change has been recorded in the audit log.' });
    },
  });

  return (
    <form noValidate onSubmit={handleSubmit((v) => save.mutate(v))} className="space-y-5">
      <Switch label="Show plan prices on the website" description="Lists active plans with name, duration and price. Turn off to show no prices publicly." {...register('public_show_plans')} />
      <Textarea label="Opening hours" optional rows={3} {...register('public_opening_hours')} error={errors.public_opening_hours?.message}
        hint="Shown exactly as typed, e.g. “Mon–Sat 6:00 am–10:00 pm, Sunday closed”. Leave empty to show “Call us for timings”." />

      <Notice tone="info">
        Until a store or APK link is set, visitors get the <strong>install web app</strong> option instead: Android browsers show an
        “Install app” button, and iPhone visitors see “Add to Home Screen” steps. The buttons also show “Google Play — coming soon” /
        “App Store — coming soon”.
      </Notice>

      <div className="grid gap-4 sm:grid-cols-2">
        <Input label="Google Play listing" optional type="url" inputMode="url" placeholder="https://play.google.com/store/apps/details?id=…"
          {...register('play_store_url')} error={errors.play_store_url?.message} hint="Preferred Android button when set." />
        <Input label="Android APK download" optional type="url" inputMode="url" placeholder="https://…/rangade.apk"
          {...register('android_apk_url')} error={errors.android_apk_url?.message} hint="Direct APK link; shown as a secondary link once Google Play is set." />
        <Input label="App Store listing" optional type="url" inputMode="url" placeholder="https://apps.apple.com/in/app/…"
          {...register('app_store_url')} error={errors.app_store_url?.message} hint="Preferred iPhone button when set." />
        <Input label="iPhone beta (TestFlight)" optional type="url" inputMode="url" placeholder="https://testflight.apple.com/join/…"
          {...register('ios_testflight_url')} error={errors.ios_testflight_url?.message} hint="Used when no App Store link is set." />
      </div>

      <p className="text-xs text-muted">
        Only https:// links are accepted. <a href="/" target="_blank" rel="noopener noreferrer" className="focus-ring inline-flex min-h-11 items-center gap-1 rounded font-semibold text-fg underline-offset-4 hover:underline">
          Preview the website <ExternalLink aria-hidden className="size-3" /></a>
      </p>

      {save.error ? <Notice tone="danger">{userMessageForError(save.error)}</Notice> : null}
      <div className="flex flex-wrap items-center gap-2">
        <Button type="submit" loading={save.isPending} loadingText="Saving…" disabled={!online || !isDirty}>Save changes</Button>
        {isDirty && <Button type="button" variant="ghost" onClick={() => reset()} disabled={save.isPending}>Discard changes</Button>}
        {!online && <span className="text-xs text-muted">You’re offline — nothing will be saved.</span>}
      </div>
    </form>
  );
}
