import { useEffect } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api/client';
import { userMessageForError } from '@/lib/api/errors';
import { addDaysToDate, gymToday } from '@/lib/dates';
import { Button, DateInput, Dialog, Select, Textarea, notify } from '@/components/ui';
import type { TaskType } from '@/types/domain';
import { useSingleFlight } from '@/hooks/useSingleFlight';
import { translate, translateIn, useT, type TKey } from '@/lib/i18n';
import { staffKeys, taskTypeLabel } from './shared';

/**
 * Approved follow-up reasons (DSD 6.1 "use approved text only"). Staff pick from this list; free text is limited to an
 * internal note that is never sent to the member. The saved task title is always the English wording (it is data the
 * owner and other staff read); only the option label follows the app language.
 */
const APPROVED_REASONS = {
  renewal_follow_up: ['staff.followUp.reasons.renewalEnding', 'staff.followUp.reasons.renewalAsked', 'staff.followUp.reasons.rejoin'],
  support_request: ['staff.followUp.reasons.signIn', 'staff.followUp.reasons.contact', 'staff.followUp.reasons.receipt'],
  general: ['staff.followUp.reasons.callBack', 'staff.followUp.reasons.leftItem', 'staff.followUp.reasons.timings'],
} as const satisfies Record<Exclude<TaskType, 'payment_follow_up'>, readonly TKey[]>;

type FollowUpType = keyof typeof APPROVED_REASONS;

const schema = z.object({
  task_type: z.enum(['renewal_follow_up', 'support_request', 'general'], { error: () => translate('staff.followUp.errors.category') }),
  title: z.string().min(1, { error: () => translate('staff.followUp.errors.reason') }),
  due_date: z
    .string()
    .min(1, { error: () => translate('staff.followUp.errors.dueDate') })
    .refine((v) => v >= gymToday(), { error: () => translate('staff.followUp.errors.past') }),
  priority: z.enum(['low', 'normal', 'high']),
  description: z.string().trim().max(300, { error: () => translate('staff.followUp.errors.noteTooLong') }).optional(),
});
type FormValues = z.infer<typeof schema>;

export function FollowUpDialog({
  open,
  onOpenChange,
  memberId,
  membershipId,
  memberName,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  memberId: string;
  membershipId?: string | null;
  memberName: string;
}) {
  const t = useT();
  const qc = useQueryClient();
  const once = useSingleFlight();
  const defaults: FormValues = { task_type: 'renewal_follow_up', title: '', due_date: addDaysToDate(gymToday(), 1), priority: 'normal', description: '' };
  const {
    register,
    handleSubmit,
    watch,
    setValue,
    reset,
    formState: { errors },
  } = useForm<FormValues>({ resolver: zodResolver(schema), defaultValues: defaults });

  useEffect(() => {
    if (open) reset(defaults);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const type = watch('task_type') as FollowUpType;
  const create = useMutation({
    mutationFn: (v: FormValues) =>
      api.tasks.create({
        member_id: memberId,
        membership_id: v.task_type === 'renewal_follow_up' ? (membershipId ?? null) : null,
        task_type: v.task_type,
        title: v.title,
        description: v.description?.trim() || undefined,
        due_date: v.due_date,
        priority: v.priority,
      }),
    onSuccess: () => {
      notify.success(t('staff.followUp.created'), t('staff.followUp.createdBody'));
      void qc.invalidateQueries({ queryKey: staffKeys.tasks });
      void qc.invalidateQueries({ queryKey: staffKeys.member(memberId) });
      onOpenChange(false);
    },
    onError: (e) => notify.error(t('staff.followUp.notCreated'), userMessageForError(e)),
  });

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      dismissible={!create.isPending}
      title={t('staff.followUp.title')}
      description={t('staff.followUp.description', { name: memberName })}
      footer={
        <>
          <Button variant="secondary" onClick={() => onOpenChange(false)} disabled={create.isPending}>
            {t('common.cancel')}
          </Button>
          <Button type="submit" form="staff-followup-form" loading={create.isPending} loadingText={t('common.saving')}>
            {t('staff.followUp.create')}
          </Button>
        </>
      }
    >
      <form id="staff-followup-form" noValidate className="space-y-4 pb-2" onSubmit={handleSubmit((v) => once(() => create.mutateAsync(v)))}>
        <Select
          label={t('staff.followUp.category')}
          required
          options={(Object.keys(APPROVED_REASONS) as FollowUpType[]).map((k) => ({ value: k, label: taskTypeLabel(k) }))}
          {...register('task_type', { onChange: () => setValue('title', '') })}
          error={errors.task_type?.message}
        />
        <Select
          label={t('staff.followUp.reason')}
          required
          placeholder={t('staff.followUp.reasonPlaceholder')}
          options={(APPROVED_REASONS[type] ?? []).map((key) => ({ value: translateIn('en', key), label: t(key) }))}
          {...register('title')}
          error={errors.title?.message}
          hint={t('staff.followUp.reasonHint')}
        />
        <div className="grid grid-cols-2 gap-3">
          <DateInput label={t('staff.followUp.dueDate')} required min={gymToday()} {...register('due_date')} error={errors.due_date?.message} />
          <Select
            label={t('staff.followUp.priority')}
            options={[
              { value: 'low', label: t('staff.followUp.low') },
              { value: 'normal', label: t('staff.followUp.normal') },
              { value: 'high', label: t('staff.followUp.high') },
            ]}
            {...register('priority')}
          />
        </div>
        <Textarea
          label={t('staff.followUp.internalNote')}
          optional
          rows={2}
          maxLength={300}
          {...register('description')}
          error={errors.description?.message}
          hint={t('staff.followUp.internalHint')}
        />
      </form>
    </Dialog>
  );
}
