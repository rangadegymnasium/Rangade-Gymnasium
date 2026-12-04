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
import { TASK_TYPE_LABEL, staffKeys } from './shared';

/**
 * Approved follow-up reasons (DSD 6.1 "use approved text only"). Staff pick from this list; free text is limited to an
 * internal note that is never sent to the member.
 */
const APPROVED_REASONS: Record<Exclude<TaskType, 'payment_follow_up'>, string[]> = {
  renewal_follow_up: ['Remind member that the membership is ending soon', 'Member asked about renewing the membership', 'Member asked about rejoining'],
  support_request: ['Member needs help signing in to the app', 'Member asked to update contact details', 'Member asked for a copy of a receipt'],
  general: ['Member asked for a call back from the gym owner', 'Member left an item at the gym', 'Member asked about gym timings'],
};

type FollowUpType = keyof typeof APPROVED_REASONS;

const schema = z.object({
  task_type: z.enum(['renewal_follow_up', 'support_request', 'general'], { message: 'Choose a category.' }),
  title: z.string().min(1, 'Choose a reason.'),
  due_date: z
    .string()
    .min(1, 'Choose a due date.')
    .refine((v) => v >= gymToday(), 'The due date can’t be in the past.'),
  priority: z.enum(['low', 'normal', 'high']),
  description: z.string().trim().max(300, 'Keep the note under 300 characters.').optional(),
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
      notify.success('Follow-up created', 'It’s now in your task list.');
      void qc.invalidateQueries({ queryKey: staffKeys.tasks });
      void qc.invalidateQueries({ queryKey: staffKeys.member(memberId) });
      onOpenChange(false);
    },
    onError: (e) => notify.error('Follow-up not created', userMessageForError(e)),
  });

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      dismissible={!create.isPending}
      title="Start a follow-up"
      description={`For ${memberName}. The task is assigned to you.`}
      footer={
        <>
          <Button variant="secondary" onClick={() => onOpenChange(false)} disabled={create.isPending}>
            Cancel
          </Button>
          <Button type="submit" form="staff-followup-form" loading={create.isPending} loadingText="Saving…">
            Create follow-up
          </Button>
        </>
      }
    >
      <form id="staff-followup-form" noValidate className="space-y-4 pb-2" onSubmit={handleSubmit((v) => once(() => create.mutateAsync(v)))}>
        <Select
          label="Category"
          required
          options={(Object.keys(APPROVED_REASONS) as FollowUpType[]).map((k) => ({ value: k, label: TASK_TYPE_LABEL[k] }))}
          {...register('task_type', { onChange: () => setValue('title', '') })}
          error={errors.task_type?.message}
        />
        <Select
          label="Reason"
          required
          placeholder="Choose an approved reason"
          options={(APPROVED_REASONS[type] ?? []).map((r) => ({ value: r, label: r }))}
          {...register('title')}
          error={errors.title?.message}
          hint="Only approved wording is used for follow-ups."
        />
        <div className="grid grid-cols-2 gap-3">
          <DateInput label="Due date" required min={gymToday()} {...register('due_date')} error={errors.due_date?.message} />
          <Select
            label="Priority"
            options={[
              { value: 'low', label: 'Low' },
              { value: 'normal', label: 'Normal' },
              { value: 'high', label: 'High' },
            ]}
            {...register('priority')}
          />
        </div>
        <Textarea
          label="Internal note"
          optional
          rows={2}
          maxLength={300}
          {...register('description')}
          error={errors.description?.message}
          hint="Seen by gym staff only, never sent to the member. Don’t include health or payment details."
        />
      </form>
    </Dialog>
  );
}
