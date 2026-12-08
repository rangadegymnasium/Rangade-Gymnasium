import { useEffect } from 'react';
import { Link } from 'react-router-dom';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { MessageCircle } from 'lucide-react';
import { api } from '@/lib/api/client';
import { userMessageForError } from '@/lib/api/errors';
import { whatsappModeOf } from '@/lib/whatsapp';
import { getLanguage, translate, translateIn, useT, type TKey } from '@/lib/i18n';
import { publicAppUrl } from '@/app/config';
import { useOnlineStatus } from '@/hooks/useOnlineStatus';
import { Button, Card, Input, Notice, RadioGroup, toast } from '@/components/ui';
import type { Gym, GymSettings } from '@/types/domain';
import type { WhatsappSettings } from '@/types/whatsapp';
import { gymQueryKey, gymUpdateInput } from '../settings/gym-settings';

const E164 = /^\+[1-9]\d{7,14}$/;

const msg = (key: TKey) => ({ error: () => translateIn(getLanguage(), key) });

const schema = z.object({
  whatsapp_mode: z.enum(['own_click', 'cloud_api', 'disabled']),
  whatsapp_own_number: z.string().trim(),
  invoice_link_days: z.number(msg('adminComms.shared.enterDays')).int(msg('adminComms.shared.wholeDays')).min(1, msg('adminComms.shared.atLeastDay')).max(365, msg('adminComms.waSettings.atMost365')),
  portal_url: z.string().trim().refine((v) => v === '' || /^https:\/\/[A-Za-z0-9.-]+(:\d{1,5})?$/.test(v.replace(/\/+$/, '')), msg('adminComms.waSettings.portalUrl')),
}).superRefine((v, ctx) => {
  const number = normaliseNumber(v.whatsapp_own_number);
  if (number && !E164.test(number)) {
    ctx.addIssue({ code: 'custom', path: ['whatsapp_own_number'], message: translate('adminComms.waSettings.format') });
  }
  if (v.whatsapp_mode === 'own_click' && !number) {
    ctx.addIssue({ code: 'custom', path: ['whatsapp_own_number'], message: translate('adminComms.waSettings.numberNeeded') });
  }
});
type Values = z.infer<typeof schema>;

/** Accepts 10-digit Indian mobiles and spaces/dashes; returns E.164 or ''. */
export function normaliseNumber(input: string): string {
  const compact = input.replace(/[\s()-]/g, '');
  if (/^[6-9]\d{9}$/.test(compact)) return `+91${compact}`;
  if (/^91[6-9]\d{9}$/.test(compact)) return `+${compact}`;
  return compact;
}

function toValues(gym: Gym): Values {
  const s = gym.settings as GymSettings & WhatsappSettings;
  return {
    whatsapp_mode: whatsappModeOf(s),
    whatsapp_own_number: s.whatsapp_own_number ?? '',
    invoice_link_days: typeof s.invoice_link_days === 'number' ? s.invoice_link_days : 30,
    portal_url: s.portal_url ?? '',
  };
}

/** Settings → WhatsApp (owner decisions 1 and 2). Server-side validation lives in settings_update. */
export function WhatsappSettingsSection({ gym }: { gym: Gym }) {
  const qc = useQueryClient();
  const t = useT();
  const online = useOnlineStatus();
  const { register, handleSubmit, reset, watch, setValue, formState: { errors, isDirty } } = useForm<Values>({
    resolver: zodResolver(schema),
    defaultValues: toValues(gym),
  });
  useEffect(() => { reset(toValues(gym)); }, [gym, reset]);
  const save = useMutation({
    meta: { silentError: true },
    mutationFn: (v: Values) => api.settings.updateGym(gymUpdateInput(gym, {}, {
      whatsapp_mode: v.whatsapp_mode,
      whatsapp_own_number: normaliseNumber(v.whatsapp_own_number) || null,
      invoice_link_days: v.invoice_link_days,
      portal_url: v.portal_url.replace(/\/+$/, '') || undefined,
    } as Partial<GymSettings>)),
    onSuccess: (saved) => {
      // Mark the form clean with the saved values right away (the gym effect alone can miss it).
      reset(toValues(saved));
      qc.setQueryData(gymQueryKey, saved);
      void qc.invalidateQueries({ queryKey: gymQueryKey });
      void qc.invalidateQueries({ queryKey: ['whatsapp-queue'] });
      toast.success(t('adminComms.waSettings.saved'), { description: t('adminComms.shared.auditRecorded') });
    },
  });
  const mode = watch('whatsapp_mode');

  return (
    <Card as="section" className="mb-4">
      <h2 className="font-display text-[1.25rem] font-medium leading-tight text-fg">{t('adminComms.shared.whatsapp')}</h2>
      <p className="mb-4 text-sm text-muted">{t('adminComms.waSettings.intro')}</p>
      <form noValidate onSubmit={handleSubmit((v) => save.mutate(v))} className="space-y-5">
        <RadioGroup
          name="whatsapp_mode"
          label={t('adminComms.waSettings.modeLabel')}
          required
          value={mode}
          onChange={(v) => setValue('whatsapp_mode', v as Values['whatsapp_mode'], { shouldDirty: true, shouldValidate: true })}
          options={[
            {
              value: 'own_click',
              label: t('adminComms.waSettings.ownClick'),
              description: t('adminComms.waSettings.ownClickHint'),
            },
            {
              value: 'cloud_api',
              label: t('adminComms.waSettings.cloud'),
              description: t('adminComms.waSettings.cloudHint'),
            },
            {
              value: 'disabled',
              label: t('adminComms.waSettings.disabled'),
              description: t('adminComms.waSettings.disabledHint'),
            },
          ]}
          error={errors.whatsapp_mode?.message}
        />
        <div className="grid gap-4 sm:grid-cols-2">
          <Input label={t('adminComms.waSettings.number')} type="tel" inputMode="tel" autoComplete="tel" placeholder="+919876543210"
            hint={t('adminComms.waSettings.numberHint')}
            required={mode === 'own_click'} {...register('whatsapp_own_number')} error={errors.whatsapp_own_number?.message} />
          <Input label={t('adminComms.waSettings.linkDays')} type="number" inputMode="numeric" required
            hint={t('adminComms.waSettings.linkDaysHint')}
            {...register('invoice_link_days', { valueAsNumber: true })} error={errors.invoice_link_days?.message} />
          <Input label={t('adminComms.waSettings.appAddress')} type="url" inputMode="url" placeholder={publicAppUrl} optional containerClassName="sm:col-span-2"
            hint={t('adminComms.waSettings.appAddressHint', { token: '{{invoice_link}}', url: publicAppUrl })}
            {...register('portal_url')} error={errors.portal_url?.message} />
        </div>
        {mode === 'own_click' && (
          <Notice tone="info" icon={<MessageCircle />} title={t('adminComms.waSettings.beforeStart')}>
            {t('adminComms.waSettings.beforeStartBody')}{' '}
            <Link to="/admin/whatsapp" className="inline-flex min-h-11 items-center font-semibold underline">{t('adminComms.waSettings.openQueue')}</Link>
          </Notice>
        )}
        {save.error ? <Notice tone="danger">{userMessageForError(save.error)}</Notice> : null}
        <div className="flex flex-wrap items-center gap-2">
          <Button type="submit" loading={save.isPending} loadingText={t('common.saving')} disabled={!online || !isDirty}>{t('adminComms.shared.saveChanges')}</Button>
          {isDirty && <Button type="button" variant="ghost" onClick={() => reset()} disabled={save.isPending}>{t('adminComms.shared.discardChanges')}</Button>}
          {!online && <span className="text-xs text-muted">{t('adminComms.shared.offlineNothingSaved')}</span>}
        </div>
      </form>
    </Card>
  );
}
