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
import { publicAppUrl } from '@/app/config';
import { useOnlineStatus } from '@/hooks/useOnlineStatus';
import { Button, Card, Input, Notice, RadioGroup, toast } from '@/components/ui';
import type { Gym, GymSettings } from '@/types/domain';
import type { WhatsappSettings } from '@/types/whatsapp';
import { gymQueryKey, gymUpdateInput } from '../settings/gym-settings';

const E164 = /^\+[1-9]\d{7,14}$/;

const schema = z.object({
  whatsapp_mode: z.enum(['own_click', 'cloud_api', 'disabled']),
  whatsapp_own_number: z.string().trim(),
  invoice_link_days: z.number({ message: 'Enter a number of days' }).int('Use whole days').min(1, 'At least 1 day').max(365, 'At most 365 days'),
  portal_url: z.string().trim().refine((v) => v === '' || /^https:\/\/[A-Za-z0-9.-]+(:\d{1,5})?$/.test(v.replace(/\/+$/, '')), 'Enter the web address members open, starting with https:// and without a path, e.g. https://rangade-gymnasium.vercel.app'),
}).superRefine((v, ctx) => {
  const number = normaliseNumber(v.whatsapp_own_number);
  if (number && !E164.test(number)) {
    ctx.addIssue({ code: 'custom', path: ['whatsapp_own_number'], message: 'Use international format, e.g. +919876543210' });
  }
  if (v.whatsapp_mode === 'own_click' && !number) {
    ctx.addIssue({ code: 'custom', path: ['whatsapp_own_number'], message: 'Enter the gym’s WhatsApp number to use the WhatsApp queue' });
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
      toast.success('WhatsApp settings saved', { description: 'The change has been recorded in the audit log.' });
    },
  });
  const mode = watch('whatsapp_mode');

  return (
    <Card as="section" className="mb-4">
      <h2 className="font-display text-lg font-bold text-fg">WhatsApp</h2>
      <p className="mb-4 text-sm text-muted">Reminders and invoices go out from the gym’s own WhatsApp number. Members’ opt-outs, pauses and payments are always checked first, and messages never include health information.</p>
      <form noValidate onSubmit={handleSubmit((v) => save.mutate(v))} className="space-y-5">
        <RadioGroup
          name="whatsapp_mode"
          label="How should WhatsApp messages be sent?"
          required
          value={mode}
          onChange={(v) => setValue('whatsapp_mode', v as Values['whatsapp_mode'], { shouldDirty: true, shouldValidate: true })}
          options={[
            {
              value: 'own_click',
              label: 'From the gym’s WhatsApp, one tap per message (recommended)',
              description: 'Each morning the app prepares the reminders. Staff open the WhatsApp queue, tap “Open WhatsApp”, press Send, then “Mark sent”. Works with the normal WhatsApp or WhatsApp Business app — no extra account or cost.',
            },
            {
              value: 'cloud_api',
              label: 'Automatically, through the WhatsApp Business Platform',
              description: 'The same number is registered with Meta’s Cloud API and messages are sent without anyone tapping. Needs approved message templates and provider setup by your developer.',
            },
            {
              value: 'disabled',
              label: 'Don’t send WhatsApp messages',
              description: 'No WhatsApp reminders are prepared. Email reminders (if set up) still work.',
            },
          ]}
          error={errors.whatsapp_mode?.message}
        />
        <div className="grid gap-4 sm:grid-cols-2">
          <Input label="Gym WhatsApp number" type="tel" inputMode="tel" autoComplete="tel" placeholder="+919876543210"
            hint="The number members already know. International format; a 10-digit Indian mobile is accepted."
            required={mode === 'own_click'} {...register('whatsapp_own_number')} error={errors.whatsapp_own_number?.message} />
          <Input label="Invoice link valid for (days)" type="number" inputMode="numeric" required
            hint="Shared invoice links stop working after this. You can also withdraw a link."
            {...register('invoice_link_days', { valueAsNumber: true })} error={errors.invoice_link_days?.message} />
          <Input label="App address for links" type="url" inputMode="url" placeholder={publicAppUrl} optional containerClassName="sm:col-span-2"
            hint={`The web address members open for shared invoices and {{invoice_link}} in reminders. If empty, shared invoices use ${publicAppUrl} and {{invoice_link}} stays blank — fill it in so both always work.`}
            {...register('portal_url')} error={errors.portal_url?.message} />
        </div>
        {mode === 'own_click' && (
          <Notice tone="info" icon={<MessageCircle />} title="Before you start">
            Saving this mode with the gym number switches on the default WhatsApp message templates (no Meta approval is needed for this mode). Review the wording or switch any off under Reminders → Templates, and sign in to the gym’s WhatsApp on the phone or computer used at the desk.{' '}
            <Link to="/admin/whatsapp" className="inline-flex min-h-11 items-center font-semibold underline">Open the WhatsApp queue</Link>
          </Notice>
        )}
        {save.error ? <Notice tone="danger">{userMessageForError(save.error)}</Notice> : null}
        <div className="flex flex-wrap items-center gap-2">
          <Button type="submit" loading={save.isPending} loadingText="Saving…" disabled={!online || !isDirty}>Save changes</Button>
          {isDirty && <Button type="button" variant="ghost" onClick={() => reset()} disabled={save.isPending}>Discard changes</Button>}
          {!online && <span className="text-xs text-muted">You’re offline — nothing will be saved.</span>}
        </div>
      </form>
    </Card>
  );
}
