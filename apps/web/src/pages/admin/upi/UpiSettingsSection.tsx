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

const schema = z
  .object({
    upi_enabled: z.boolean(),
    upi_vpa: z.string().trim().max(321).refine((v) => v === '' || isValidVpa(v), 'Enter a valid UPI ID, for example rangadegym@okicici'),
    upi_payee_name: z.string().trim().max(50, 'Use at most 50 characters')
      .refine((v) => v === '' || /^[A-Za-z0-9 .&'()/-]{2,50}$/.test(v), 'Use 2-50 letters, digits, spaces or . & \' ( ) / -'),
    upi_order_expiry_minutes: z.number({ message: 'Enter minutes' }).int('Whole minutes only').min(5, 'At least 5 minutes').max(1440, 'At most 1440 minutes (24 hours)'),
  })
  .refine((v) => !v.upi_enabled || (v.upi_vpa !== '' && v.upi_payee_name !== ''), {
    message: 'Enter the UPI ID and payee name before enabling UPI payments',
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
      toast.success('UPI settings saved', { description: 'The change has been recorded in the audit log.' });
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
      <h2 className="font-display text-lg font-bold text-fg">UPI payments</h2>
      <p className="mb-4 text-sm text-muted">
        Members can buy or renew in the app and the desk can show a QR. Each order gets a QR for the exact amount. There is no payment gateway:
        you confirm every payment by checking its UTR in your UPI app or bank statement under Payments → UPI verification.
      </p>
      <Notice tone="info" title="Use a business / merchant UPI ID" className="mb-4">
        A merchant UPI ID (for example from PhonePe Business, Google Pay for Business, Paytm for Business or your bank’s current account)
        keeps gym collections separate from personal money, gives settlement reports for matching UTRs, and avoids personal-account limits on many incoming payments.
      </Notice>
      <form noValidate onSubmit={handleSubmit((values) => save.mutate(values))} className="space-y-4">
        <Switch label="Accept UPI payments in the app" description="Shows “Buy / Renew membership” to members and desk orders to staff" {...register('upi_enabled')} />
        {errors.upi_enabled?.message && <p role="alert" className="text-sm text-danger-fg">{errors.upi_enabled.message}</p>}
        <div className="grid gap-4 sm:grid-cols-2">
          <Input label="UPI ID (VPA)" required placeholder="rangadegym@okicici" autoComplete="off" autoCapitalize="none" spellCheck={false}
            {...register('upi_vpa')} error={errors.upi_vpa?.message} hint="Payments go to this ID. Double-check it with a ₹1 test." />
          <Input label="Payee name" required maxLength={50} {...register('upi_payee_name')} error={errors.upi_payee_name?.message}
            hint="As registered with the UPI ID; shown in the payer’s app" />
          <Input label="Unpaid orders expire after (minutes)" type="number" required min={5} max={1440}
            {...register('upi_order_expiry_minutes', { valueAsNumber: true })} error={errors.upi_order_expiry_minutes?.message}
            hint="Default 30. Expired orders cannot take a UTR." />
        </div>

        <div className="rounded-card border border-line p-4">
          <h3 className="font-semibold text-fg">Test QR (₹1.00)</h3>
          <p className="mb-3 text-sm text-muted">Scan with your own phone before switching on. Check the payee name, then cancel or pay ₹1 to confirm the money reaches the right account. This test is not recorded.</p>
          {testUri ? (
            <UpiQr uri={testUri} size={180} orderRef="RGP-TEST01" label={`Test UPI QR for ₹1 to ${payee}`} />
          ) : (
            <p className="text-sm text-muted">Enter a valid UPI ID and payee name to preview the QR.</p>
          )}
        </div>

        {save.error ? <Notice tone="danger">{userMessageForError(save.error)}</Notice> : null}
        <div className="flex flex-wrap items-center gap-2">
          <Button type="submit" loading={save.isPending} loadingText="Saving…" disabled={!online || !isDirty}>Save changes</Button>
          {isDirty && <Button type="button" variant="ghost" onClick={() => reset(toValues(gym))} disabled={save.isPending}>Discard changes</Button>}
          {!online && <span className="text-xs text-muted">You’re offline — nothing will be saved.</span>}
        </div>
      </form>
    </Card>
  );
}
