import { useEffect, useMemo } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api/client';
import { userMessageForError } from '@/lib/api/errors';
import { buildUpiUri, isValidVpa, toUpiAscii } from '@/lib/upi';
import { useOnlineStatus } from '@/hooks/useOnlineStatus';
import { Button, Card, Input, Notice, Switch, toast } from '@/components/ui';
import { UpiQr } from '@/components/upi/upi-qr';
import type { Gym } from '@/types/domain';
import type { UpiSettings } from '@/types/upi';
import { gymQueryKey, gymUpdateInput } from '../settings/gym-settings';
import { translate, useT } from '@/lib/i18n';

const schema = z
  .object({
    upi_enabled: z.boolean(),
    upi_vpa: z.string().trim().max(321).refine((v) => v === '' || isValidVpa(v), { error: () => translate('adminFinance.upi.invalidVpa') }),
    upi_payee_name: z.string().trim().max(50, { error: () => translate('adminFinance.upi.max50') })
      .refine((v) => v === '' || /^[A-Za-z0-9 .&'()/-]{2,50}$/.test(v), { error: () => translate('adminFinance.upi.payeePattern') }),
    upi_order_expiry_minutes: z.number({ error: () => translate('adminFinance.upi.enterMinutes') })
      .int({ error: () => translate('adminFinance.upi.wholeMinutes') })
      .min(5, { error: () => translate('adminFinance.upi.min5') })
      .max(1440, { error: () => translate('adminFinance.upi.max1440') }),
  })
  .refine((v) => !v.upi_enabled || (v.upi_vpa !== '' && v.upi_payee_name !== ''), {
    error: () => translate('adminFinance.upi.needIdFirst'),
    path: ['upi_enabled'],
  });
type Values = z.infer<typeof schema>;

function toValues(gym: Gym): Values {
  const s = gym.settings as unknown as UpiSettings;
  return {
    upi_enabled: Boolean(s.upi_enabled),
    upi_vpa: s.upi_vpa ?? '',
    upi_payee_name: s.upi_payee_name ?? toUpiAscii(gym.display_name, 50),
    upi_order_expiry_minutes: s.upi_order_expiry_minutes ?? 30,
  };
}

/** Settings → UPI payments: the gym's own UPI ID used for dynamic QR orders. */
export function UpiSettingsSection({ gym }: { gym: Gym }) {
  const t = useT();
  const qc = useQueryClient();
  const online = useOnlineStatus();
  const { register, handleSubmit, reset, watch, formState: { errors, isDirty } } = useForm<Values>({ resolver: zodResolver(schema), defaultValues: toValues(gym) });
  useEffect(() => { reset(toValues(gym)); }, [gym, reset]);

  const save = useMutation({
    mutationFn: (values: Values) => api.settings.updateGym(gymUpdateInput(gym, {}, {
      upi_enabled: values.upi_enabled,
      upi_vpa: values.upi_vpa || null,
      upi_payee_name: values.upi_payee_name || null,
      upi_order_expiry_minutes: values.upi_order_expiry_minutes,
    } as never)),
    meta: { silentError: true },
    onSuccess: (next) => {
      // Mark the form clean with the saved values right away (the effect below can miss it).
      reset(toValues(next));
      qc.setQueryData(gymQueryKey, next);
      void qc.invalidateQueries({ queryKey: gymQueryKey });
      void qc.invalidateQueries({ queryKey: ['upi'] });
      toast.success(translate('adminFinance.upi.saved'), { description: translate('adminFinance.upi.savedHint') });
    },
  });

  const vpa = watch('upi_vpa');
  const payee = watch('upi_payee_name');
  const testUri = useMemo(() => {
    try {
      return isValidVpa(vpa) && payee.trim().length >= 2
        ? buildUpiUri({ vpa, payeeName: payee, amountMinor: 100, orderRef: 'RGP-TEST01', note: 'Rangade UPI test' })
        : null;
    } catch {
      return null;
    }
  }, [vpa, payee]);

  return (
    <Card as="section" className="mb-4">
      <h2 className="font-display text-[1.25rem] font-medium leading-tight text-fg">{t('adminFinance.upi.settingsTitle')}</h2>
      <p className="mb-4 text-sm text-muted">{t('adminFinance.upi.settingsIntro')}</p>
      <Notice tone="info" title={t('adminFinance.upi.merchantTitle')} className="mb-4">
        {t('adminFinance.upi.merchantBody')}
      </Notice>
      <form noValidate onSubmit={handleSubmit((values) => save.mutate(values))} className="space-y-4">
        <Switch label={t('adminFinance.upi.accept')} description={t('adminFinance.upi.acceptHint')} {...register('upi_enabled')} />
        {errors.upi_enabled?.message && <p role="alert" className="text-sm text-danger-fg">{errors.upi_enabled.message}</p>}
        <div className="grid gap-4 sm:grid-cols-2">
          <Input label={t('adminFinance.upi.vpa')} required placeholder="rangadegym@okicici" autoComplete="off" autoCapitalize="none" spellCheck={false}
            {...register('upi_vpa')} error={errors.upi_vpa?.message} hint={t('adminFinance.upi.vpaHint')} />
          <Input label={t('adminFinance.upi.payee')} required maxLength={50} {...register('upi_payee_name')} error={errors.upi_payee_name?.message}
            hint={t('adminFinance.upi.payeeHint')} />
          <Input label={t('adminFinance.upi.expiry')} type="number" required min={5} max={1440}
            {...register('upi_order_expiry_minutes', { valueAsNumber: true })} error={errors.upi_order_expiry_minutes?.message}
            hint={t('adminFinance.upi.expiryHint')} />
        </div>

        <div className="rounded-card border border-line p-4">
          <h3 className="font-semibold text-fg">{t('adminFinance.upi.testTitle')}</h3>
          <p className="mb-3 text-sm text-muted">{t('adminFinance.upi.testBody')}</p>
          {testUri ? (
            <UpiQr uri={testUri} size={180} orderRef="RGP-TEST01" label={t('adminFinance.upi.testQrLabel', { payee })} />
          ) : (
            <p className="text-sm text-muted">{t('adminFinance.upi.testEmpty')}</p>
          )}
        </div>

        {save.error ? <Notice tone="danger">{userMessageForError(save.error)}</Notice> : null}
        <div className="flex flex-wrap items-center gap-2">
          <Button type="submit" loading={save.isPending} loadingText={t('common.saving')} disabled={!online || !isDirty}>{t('adminFinance.labels.saveChanges')}</Button>
          {isDirty && <Button type="button" variant="ghost" onClick={() => reset(toValues(gym))} disabled={save.isPending}>{t('adminFinance.upi.discard')}</Button>}
          {!online && <span className="text-xs text-muted">{t('adminFinance.upi.offline')}</span>}
        </div>
      </form>
    </Card>
  );
}
