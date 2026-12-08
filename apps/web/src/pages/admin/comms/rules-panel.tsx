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
import { getLanguage, translate, translateIn, useT, type TKey } from '@/lib/i18n';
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
  const expiry = rule.trigger_key.startsWith('membership_rejoin') || rule.trigger_key === 'membership_expired';
  if (rule.offset_days === 0) return translate(expiry ? 'adminComms.rules.onExpiry' : 'adminComms.rules.onDue');
  const count = Math.abs(rule.offset_days);
  if (rule.offset_days < 0) return translate(expiry ? 'adminComms.rules.beforeExpiry' : 'adminComms.rules.beforeDue', { count });
  return translate(expiry ? 'adminComms.rules.afterExpiry' : 'adminComms.rules.afterDue', { count });
}

const msg = (key: TKey) => ({ error: () => translateIn(getLanguage(), key) });

const ruleSchema = z
  .object({
    trigger_key: z.string().min(1, msg('adminComms.rules.chooseCategory')),
    label: z.string().trim().min(3, msg('adminComms.rules.nameShort')).max(80, msg('adminComms.shared.nameMax80')),
    offset_days: z.number(msg('adminComms.shared.enterDays')).int(msg('adminComms.shared.wholeDays')).min(-30, msg('adminComms.rules.maxBefore')).max(60, msg('adminComms.rules.maxAfter')),
    send_time: z.string().regex(/^\d{2}:\d{2}$/, msg('adminComms.rules.chooseSendTime')),
    channel_whatsapp: z.boolean(),
    channel_email: z.boolean(),
    enabled: z.boolean(),
    is_marketing: z.boolean(),
  })
  .refine((v) => v.channel_whatsapp || v.channel_email, { ...msg('adminComms.rules.chooseChannel'), path: ['channel_email'] })
  .refine((v) => v.trigger_key !== 'membership_rejoin_final' || (v.offset_days >= 15 && v.offset_days <= 30), {
    ...msg('adminComms.rules.finalWindow'),
    path: ['offset_days'],
  })
  .refine((v) => !['membership_due_4d', 'membership_due_3d'].includes(v.trigger_key) || v.offset_days < 0, {
    ...msg('adminComms.rules.advanceBefore'),
    path: ['offset_days'],
  });

type RuleForm = z.infer<typeof ruleSchema>;

export function RulesPanel() {
  const qc = useQueryClient();
  const t = useT();
  const online = useOnlineStatus();
  const q = useQuery({ queryKey: rulesQueryKey, queryFn: () => api.notifications.rules() });
  const [editing, setEditing] = useState<ReminderRule | null>(null);

  const toggle = useMutation({
    mutationFn: (rule: ReminderRule) => api.notifications.saveRule({ ...rule, enabled: !rule.enabled }),
    meta: { silentError: true },
    onSuccess: (rule) => {
      toast.success(rule.enabled ? t('adminComms.rules.turnedOn') : t('adminComms.rules.turnedOff'), { description: rule.label });
      void qc.invalidateQueries({ queryKey: rulesQueryKey });
    },
    onError: (error) => toast.error(t('adminComms.rules.toggleFailed'), { description: userMessageForError(error) }),
  });

  const missing = DEFAULT_REMINDER_RULES.filter((seed) => !q.data?.some((r) => r.trigger_key === seed.trigger_key));

  function newRule(seed?: (typeof DEFAULT_REMINDER_RULES)[number]) {
    const base = seed ?? DEFAULT_REMINDER_RULES[0]!;
    setEditing({ id: '', ...base, enabled: false, sort_order: (q.data?.length ?? 0) + 1 });
  }

  return (
    <div className="space-y-4">
      <Notice tone="info" title={t('adminComms.rules.approvalTitle')}>
        {t('adminComms.rules.approvalBody')}
      </Notice>

      <Card as="section" padding="none">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line p-4">
          <div>
            <h2 className="font-display text-[1.25rem] font-medium leading-tight text-fg">{t('adminComms.rules.scheduleTitle')}</h2>
            <p className="text-sm text-muted">{t('adminComms.rules.scheduleIntro')}</p>
          </div>
          <Button variant="secondary" onClick={() => newRule(missing[0])} leftIcon={<Plus aria-hidden className="size-4" />} disabled={!online}>{t('adminComms.rules.addRule')}</Button>
        </div>
        <QueryState query={q} isEmpty={(d) => d.length === 0} loading={<LoadingState label={t('adminComms.rules.loading')} className="p-4" />}
          empty={<EmptyState compact title={t('adminComms.rules.empty')} description={t('adminComms.rules.emptyHint')} action={<Button onClick={() => newRule()}>{t('adminComms.rules.addFirst')}</Button>} />}>
          {(rules) => (
            <ul className="divide-y divide-line">
              {[...rules].sort((a, b) => a.sort_order - b.sort_order).map((rule) => (
                <li key={rule.id} className="flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-semibold text-fg">{rule.label}</span>
                      {rule.is_marketing && <Chip tone="warn"><Megaphone aria-hidden className="size-3" />{t('adminComms.rules.needsConsent')}</Chip>}
                    </div>
                    <p className="mt-0.5 text-sm text-muted">
                      {describeOffset(rule)} · <span className="tabular">{rule.send_time}</span> · {[rule.channel_whatsapp && t('adminComms.shared.whatsapp'), rule.channel_email && t('adminComms.shared.email')].filter(Boolean).join(' + ') || t('adminComms.rules.noChannel')}
                    </p>
                    <p className="text-xs text-muted">{categoryLabel(rule.trigger_key)}</p>
                  </div>
                  <div className="flex items-center gap-3">
                    <Switch
                      label={rule.enabled ? t('adminComms.rules.on') : t('adminComms.rules.off')}
                      aria-label={rule.enabled ? t('adminComms.rules.turnOff', { name: rule.label }) : t('adminComms.rules.turnOn', { name: rule.label })}
                      checked={rule.enabled}
                      disabled={!online || (toggle.isPending && toggle.variables?.id === rule.id)}
                      onChange={() => toggle.mutate(rule)}
                    />
                    <Button size="sm" variant="ghost" onClick={() => setEditing(rule)} leftIcon={<Pencil aria-hidden className="size-4" />}>{t('adminComms.shared.edit')}</Button>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </QueryState>
        {q.data && missing.length > 0 && (
          <div className="border-t border-line p-4 text-sm text-muted">
            {t('adminComms.rules.notSetUp')}{' '}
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
  const t = useT();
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
      toast.success(t('adminComms.rules.saved'));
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
      title={isNew ? t('adminComms.rules.newTitle') : t('adminComms.rules.editTitle')}
      description={t('adminComms.rules.dialogDescription')}
      footer={<>
        <Button variant="secondary" onClick={onClose} disabled={save.isPending}>{t('common.cancel')}</Button>
        <Button type="submit" form="rule-form" loading={save.isPending} loadingText={t('adminComms.rules.saving')} disabled={!online}>{t('adminComms.rules.save')}</Button>
      </>}
    >
      <form id="rule-form" noValidate className="space-y-4" onSubmit={handleSubmit((values) => save.mutate(values))}>
        <Select label={t('adminComms.rules.category')} required disabled={!isNew} {...register('trigger_key', {
          onChange: (e: React.ChangeEvent<HTMLSelectElement>) => setValue('is_marketing', MARKETING.includes(e.target.value as NotificationCategory)),
        })} options={RULE_CATEGORIES.map((k) => ({ value: k.category, label: categoryLabel(k.category) }))} error={errors.trigger_key?.message} />
        <Input label={t('adminComms.rules.name')} required {...register('label')} error={errors.label?.message} />
        <div className="grid gap-4 sm:grid-cols-2">
          <Input label={t('adminComms.rules.days')} required type="number" inputMode="numeric" hint={t('adminComms.rules.daysHint')} {...register('offset_days', { valueAsNumber: true })} error={errors.offset_days?.message} />
          <DateInput type="time" label={t('adminComms.rules.sendTime')} required {...register('send_time')} error={errors.send_time?.message} />
        </div>
        <fieldset>
          <legend className="mb-1 text-sm font-medium text-fg">{t('adminComms.rules.channels')}</legend>
          <Checkbox label={t('adminComms.shared.whatsapp')} description={t('adminComms.rules.waHint')} {...register('channel_whatsapp')} />
          <Checkbox label={t('adminComms.shared.email')} description={t('adminComms.rules.emailHint')} {...register('channel_email')} error={errors.channel_email?.message} />
        </fieldset>
        <Checkbox label={t('adminComms.rules.marketing')} description={t('adminComms.rules.marketingHint')} disabled={MARKETING.includes(trigger as NotificationCategory)} {...register('is_marketing')} />
        <Switch label={t('adminComms.rules.enabled')} {...register('enabled')} />
        {save.isError && <Notice tone="danger">{userMessageForError(save.error)}</Notice>}
      </form>
    </Dialog>
  );
}

const atMost = (count: number) => ({ error: () => translate('adminComms.shared.atMost', { count }) });
const policySchema = z.object({
  overdue_repeat_days: z.number(msg('adminComms.shared.enterNumber')).int().min(1, msg('adminComms.shared.atLeastDay')).max(30, msg('adminComms.policy.atMost30')),
  overdue_max_reminders: z.number(msg('adminComms.shared.enterNumber')).int().min(1, msg('adminComms.shared.atLeastOne')).max(10, atMost(10)),
  overdue_stop: z.enum(['paid', 'paid_or_expired_30d', 'paid_or_max']),
  max_delivery_attempts: z.number(msg('adminComms.shared.enterNumber')).int().min(1, msg('adminComms.shared.atLeastOne')).max(5, atMost(5)),
  reminder_send_time: z.string().regex(/^\d{2}:\d{2}$/, msg('adminComms.shared.chooseTime')),
});

function OverduePolicyCard() {
  const qc = useQueryClient();
  const t = useT();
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
      toast.success(t('adminComms.policy.saved'));
    },
    onError: (error) => toast.error(t('adminComms.policy.saveFailed'), { description: userMessageForError(error) }),
  });

  return (
    <Card as="section">
      <h2 className="font-display text-[1.25rem] font-medium leading-tight text-fg">{t('adminComms.policy.title')}</h2>
      <p className="mb-4 text-sm text-muted">{t('adminComms.policy.intro')}</p>
      <QueryState query={gymQ} loading={<LoadingState label={t('adminComms.policy.loading')} />}>
        {() => (
          <form noValidate onSubmit={handleSubmit((v) => save.mutate(v))} className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            <Input label={t('adminComms.policy.repeat')} type="number" required {...register('overdue_repeat_days', { valueAsNumber: true })} error={errors.overdue_repeat_days?.message} />
            <Input label={t('adminComms.policy.max')} type="number" required {...register('overdue_max_reminders', { valueAsNumber: true })} error={errors.overdue_max_reminders?.message} />
            <Select label={t('adminComms.policy.stop')} required {...register('overdue_stop')} error={errors.overdue_stop?.message} options={[
              { value: 'paid_or_max', label: t('adminComms.policy.stopPaidOrMax') },
              { value: 'paid_or_expired_30d', label: t('adminComms.policy.stopPaidOrExpired') },
              { value: 'paid', label: t('adminComms.policy.stopPaid') },
            ]} />
            <Input label={t('adminComms.policy.attempts')} type="number" required hint={t('adminComms.policy.attemptsHint')} {...register('max_delivery_attempts', { valueAsNumber: true })} error={errors.max_delivery_attempts?.message} />
            <DateInput type="time" label={t('adminComms.policy.sendTime')} required {...register('reminder_send_time')} error={errors.reminder_send_time?.message} />
            <div className="flex items-end">
              <Button type="submit" loading={save.isPending} loadingText={t('adminComms.rules.saving')} disabled={!online || !isDirty}>{t('adminComms.policy.save')}</Button>
            </div>
          </form>
        )}
      </QueryState>
    </Card>
  );
}
