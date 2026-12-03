import type React from 'react';
import { useEffect, useState } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Megaphone, Pencil, Plus } from 'lucide-react';
import { api } from '@/lib/api/client';
import { userMessageForError } from '@/lib/api/errors';
import { DEFAULT_REMINDER_RULES } from '@/lib/reminders';
import { useOnlineStatus } from '@/hooks/useOnlineStatus';
import {
  Button,
  Card,
  Checkbox,
  Chip,
  DateInput,
  Dialog,
  EmptyState,
  Input,
  LoadingState,
  Notice,
  QueryState,
  Select,
  Switch,
  toast,
} from '@/components/ui';
import type { NotificationCategory, ReminderRule } from '@/types/domain';
import { TEMPLATE_KEYS, categoryLabel, readReminderPolicy, type ReminderPolicy } from './template-utils';
import { gymQueryKey, gymUpdateInput } from '../settings/gym-settings';

export const rulesQueryKey = ['reminder-rules'] as const;

const MARKETING: NotificationCategory[] = ['membership_rejoin_7d', 'membership_rejoin_final'];
const RULE_CATEGORIES = TEMPLATE_KEYS.filter((k) => DEFAULT_REMINDER_RULES.some((r) => r.trigger_key === k.category));

function describeOffset(rule: Pick<ReminderRule, 'trigger_key' | 'offset_days'>): string {
  const anchor = rule.trigger_key.startsWith('membership_rejoin') || rule.trigger_key === 'membership_expired' ? 'expiry' : 'due date';
  if (rule.offset_days === 0) return `On the ${anchor}`;
  const days = Math.abs(rule.offset_days);
  return rule.offset_days < 0 ? `${days} ${days === 1 ? 'day' : 'days'} before the ${anchor}` : `${days} ${days === 1 ? 'day' : 'days'} after the ${anchor}`;
}

const ruleSchema = z
  .object({
    trigger_key: z.string().min(1, 'Choose a message category'),
    label: z.string().trim().min(3, 'Give the rule a short name').max(80, 'Keep the name under 80 characters'),
    offset_days: z.number({ message: 'Enter a number of days' }).int('Use whole days').min(-30, 'At most 30 days before').max(60, 'At most 60 days after'),
    send_time: z.string().regex(/^\d{2}:\d{2}$/, 'Choose a send time'),
    channel_whatsapp: z.boolean(),
    channel_email: z.boolean(),
    enabled: z.boolean(),
    is_marketing: z.boolean(),
  })
  .refine((v) => v.channel_whatsapp || v.channel_email, { message: 'Choose at least one channel', path: ['channel_email'] })
  .refine((v) => v.trigger_key !== 'membership_rejoin_final' || (v.offset_days >= 15 && v.offset_days <= 30), {
    message: 'The final follow-up must be 15–30 days after expiry',
    path: ['offset_days'],
  })
  .refine((v) => !['membership_due_4d', 'membership_due_3d'].includes(v.trigger_key) || v.offset_days < 0, {
    message: 'Advance reminders must be before the due date (negative days)',
    path: ['offset_days'],
  });

type RuleForm = z.infer<typeof ruleSchema>;

export function RulesPanel() {
  const qc = useQueryClient();
  const online = useOnlineStatus();
  const q = useQuery({ queryKey: rulesQueryKey, queryFn: () => api.notifications.rules() });
  const [editing, setEditing] = useState<ReminderRule | null>(null);

  const toggle = useMutation({
    mutationFn: (rule: ReminderRule) => api.notifications.saveRule({ ...rule, enabled: !rule.enabled }),
    meta: { silentError: true },
    onSuccess: (rule) => {
      toast.success(rule.enabled ? 'Reminder turned on' : 'Reminder turned off', { description: rule.label });
      void qc.invalidateQueries({ queryKey: rulesQueryKey });
    },
    onError: (error) => toast.error('Couldn’t change this reminder', { description: userMessageForError(error) }),
  });

  const missing = DEFAULT_REMINDER_RULES.filter((seed) => !q.data?.some((r) => r.trigger_key === seed.trigger_key));

  function newRule(seed?: (typeof DEFAULT_REMINDER_RULES)[number]) {
    const base = seed ?? DEFAULT_REMINDER_RULES[0]!;
    setEditing({ id: '', ...base, enabled: false, sort_order: (q.data?.length ?? 0) + 1 });
  }

  return (
    <div className="space-y-4">
      <Notice tone="info" title="Owner approval needed">
        Timings and channels below are starting points. Confirm the 4-day and 3-day reminders, the overdue cadence and stop condition, and which messages go by WhatsApp or email before switching to live messaging. Times are Asia/Kolkata.
      </Notice>

      <Card as="section" padding="none">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line p-4">
          <div>
            <h2 className="font-display text-lg font-bold text-fg">Reminder schedule</h2>
            <p className="text-sm text-muted">When each message is queued. Paid billing cycles, paused members and opted-out channels are always skipped.</p>
          </div>
          <Button variant="secondary" onClick={() => newRule(missing[0])} leftIcon={<Plus aria-hidden className="size-4" />} disabled={!online}>Add rule</Button>
        </div>
        <QueryState query={q} isEmpty={(d) => d.length === 0} loading={<LoadingState label="Loading reminder rules" className="p-4" />}
          empty={<EmptyState compact title="No reminder rules yet" description="Add the rules the gym owner has approved." action={<Button onClick={() => newRule()}>Add first rule</Button>} />}>
          {(rules) => (
            <ul className="divide-y divide-line">
              {[...rules].sort((a, b) => a.sort_order - b.sort_order).map((rule) => (
                <li key={rule.id} className="flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-semibold text-fg">{rule.label}</span>
                      {rule.is_marketing && <Chip tone="warn"><Megaphone aria-hidden className="size-3" />Needs marketing consent</Chip>}
                    </div>
                    <p className="mt-0.5 text-sm text-muted">
                      {describeOffset(rule)} · <span className="tabular">{rule.send_time}</span> · {[rule.channel_whatsapp && 'WhatsApp', rule.channel_email && 'Email'].filter(Boolean).join(' + ') || 'No channel'}
                    </p>
                    <p className="text-xs text-subtle">{categoryLabel(rule.trigger_key)}</p>
                  </div>
                  <div className="flex items-center gap-3">
                    <Switch
                      label={rule.enabled ? 'On' : 'Off'}
                      aria-label={`${rule.label}: ${rule.enabled ? 'turn off' : 'turn on'}`}
                      checked={rule.enabled}
                      disabled={!online || (toggle.isPending && toggle.variables?.id === rule.id)}
                      onChange={() => toggle.mutate(rule)}
                    />
                    <Button size="sm" variant="ghost" onClick={() => setEditing(rule)} leftIcon={<Pencil aria-hidden className="size-4" />}>Edit</Button>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </QueryState>
        {q.data && missing.length > 0 && (
          <div className="border-t border-line p-4 text-sm text-muted">
            Not set up yet:{' '}
            {missing.map((seed, i) => (
              <span key={seed.trigger_key}>
                {i > 0 && ', '}
                <button type="button" className="focus-ring font-medium text-info-fg underline" onClick={() => newRule(seed)}>{seed.label}</button>
              </span>
            ))}
          </div>
        )}
      </Card>

      <OverduePolicyCard />

      <RuleDialog rule={editing} onClose={() => setEditing(null)} />
    </div>
  );
}

function RuleDialog({ rule, onClose }: { rule: ReminderRule | null; onClose: () => void }) {
  const qc = useQueryClient();
  const online = useOnlineStatus();
  const form = useForm<RuleForm>({ resolver: zodResolver(ruleSchema) });
  const { register, handleSubmit, reset, watch, setValue, formState: { errors } } = form;

  useEffect(() => {
    if (rule) {
      reset({
        trigger_key: rule.trigger_key,
        label: rule.label,
        offset_days: rule.offset_days,
        send_time: rule.send_time.slice(0, 5),
        channel_whatsapp: rule.channel_whatsapp,
        channel_email: rule.channel_email,
        enabled: rule.enabled,
        is_marketing: rule.is_marketing,
      });
    }
  }, [rule, reset]);

  const save = useMutation({
    mutationFn: (values: RuleForm) => api.notifications.saveRule({ ...rule!, ...values, trigger_key: values.trigger_key as NotificationCategory }),
    meta: { silentError: true },
    onSuccess: () => {
      toast.success('Reminder rule saved');
      void qc.invalidateQueries({ queryKey: rulesQueryKey });
      onClose();
    },
  });

  const trigger = watch('trigger_key');
  const isNew = !rule?.id;

  return (
    <Dialog
      open={Boolean(rule)}
      onOpenChange={(open) => { if (!open) onClose(); }}
      dismissible={!save.isPending}
      title={isNew ? 'New reminder rule' : 'Edit reminder rule'}
      description="New rules start switched off until the owner turns them on."
      footer={<>
        <Button variant="secondary" onClick={onClose} disabled={save.isPending}>Cancel</Button>
        <Button type="submit" form="rule-form" loading={save.isPending} loadingText="Saving…" disabled={!online}>Save rule</Button>
      </>}
    >
      <form id="rule-form" noValidate className="space-y-4" onSubmit={handleSubmit((values) => save.mutate(values))}>
        <Select label="Message category" required disabled={!isNew} {...register('trigger_key', {
          onChange: (e: React.ChangeEvent<HTMLSelectElement>) => setValue('is_marketing', MARKETING.includes(e.target.value as NotificationCategory)),
        })} options={RULE_CATEGORIES.map((k) => ({ value: k.category, label: k.label }))} error={errors.trigger_key?.message} />
        <Input label="Rule name" required {...register('label')} error={errors.label?.message} />
        <div className="grid gap-4 sm:grid-cols-2">
          <Input label="Days from due / expiry date" required type="number" inputMode="numeric" hint="Negative = before, positive = after" {...register('offset_days', { valueAsNumber: true })} error={errors.offset_days?.message} />
          <DateInput type="time" label="Send time (IST)" required {...register('send_time')} error={errors.send_time?.message} />
        </div>
        <fieldset>
          <legend className="mb-1 text-sm font-medium text-fg">Channels</legend>
          <Checkbox label="WhatsApp" description="Uses the approved WhatsApp template" {...register('channel_whatsapp')} />
          <Checkbox label="Email" description="Only for members with a valid email address" {...register('channel_email')} error={errors.channel_email?.message} />
        </fieldset>
        <Checkbox label="Treat as marketing" description="Rejoining messages need the member’s marketing permission and are never sent to people who opted out." disabled={MARKETING.includes(trigger as NotificationCategory)} {...register('is_marketing')} />
        <Switch label="Rule is switched on" {...register('enabled')} />
        {save.isError && <Notice tone="danger">{userMessageForError(save.error)}</Notice>}
      </form>
    </Dialog>
  );
}

const policySchema = z.object({
  overdue_repeat_days: z.number({ message: 'Enter a number' }).int().min(1, 'At least 1 day').max(30, 'At most 30 days'),
  overdue_max_reminders: z.number({ message: 'Enter a number' }).int().min(1, 'At least 1').max(10, 'At most 10'),
  overdue_stop: z.enum(['paid', 'paid_or_expired_30d', 'paid_or_max']),
  max_delivery_attempts: z.number({ message: 'Enter a number' }).int().min(1, 'At least 1').max(5, 'At most 5'),
  reminder_send_time: z.string().regex(/^\d{2}:\d{2}$/, 'Choose a time'),
});

function OverduePolicyCard() {
  const qc = useQueryClient();
  const online = useOnlineStatus();
  const gymQ = useQuery({ queryKey: gymQueryKey, queryFn: () => api.settings.gym() });
  const form = useForm<ReminderPolicy>({ resolver: zodResolver(policySchema) });
  const { register, handleSubmit, reset, formState: { errors, isDirty } } = form;

  useEffect(() => {
    if (gymQ.data) reset(readReminderPolicy(gymQ.data.settings));
  }, [gymQ.data, reset]);

  const save = useMutation({
    mutationFn: (policy: ReminderPolicy) => api.settings.updateGym(gymUpdateInput(gymQ.data!, {}, { reminder_policy: policy, reminder_send_time: policy.reminder_send_time })),
    meta: { silentError: true },
    onSuccess: (gym) => {
      qc.setQueryData(gymQueryKey, gym);
      toast.success('Overdue and retry policy saved');
    },
    onError: (error) => toast.error('Couldn’t save the policy', { description: userMessageForError(error) }),
  });

  return (
    <Card as="section">
      <h2 className="font-display text-lg font-bold text-fg">Overdue cadence and retries</h2>
      <p className="mb-4 text-sm text-muted">How often overdue reminders repeat, when they stop, and how many times a temporary delivery failure is retried.</p>
      <QueryState query={gymQ} loading={<LoadingState label="Loading policy" />}>
        {() => (
          <form noValidate onSubmit={handleSubmit((v) => save.mutate(v))} className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            <Input label="Repeat overdue reminder every (days)" type="number" required {...register('overdue_repeat_days', { valueAsNumber: true })} error={errors.overdue_repeat_days?.message} />
            <Input label="Maximum overdue reminders" type="number" required {...register('overdue_max_reminders', { valueAsNumber: true })} error={errors.overdue_max_reminders?.message} />
            <Select label="Stop overdue reminders when" required {...register('overdue_stop')} error={errors.overdue_stop?.message} options={[
              { value: 'paid_or_max', label: 'Paid, or maximum reached' },
              { value: 'paid_or_expired_30d', label: 'Paid, or 30 days after expiry' },
              { value: 'paid', label: 'Only when paid (still capped by maximum)' },
            ]} />
            <Input label="Delivery attempts per message" type="number" required hint="Only temporary failures are retried" {...register('max_delivery_attempts', { valueAsNumber: true })} error={errors.max_delivery_attempts?.message} />
            <DateInput type="time" label="Default send time (IST)" required {...register('reminder_send_time')} error={errors.reminder_send_time?.message} />
            <div className="flex items-end">
              <Button type="submit" loading={save.isPending} loadingText="Saving…" disabled={!online || !isDirty}>Save policy</Button>
            </div>
          </form>
        )}
      </QueryState>
    </Card>
  );
}
