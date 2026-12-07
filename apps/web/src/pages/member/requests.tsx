import type React from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { LifeBuoy, RefreshCcw } from 'lucide-react';
import { api } from '@/lib/api/client';
import { userMessageForError } from '@/lib/api/errors';
import { formatDate, timeAgo } from '@/lib/dates';
import { T, translate, useT } from '@/lib/i18n';
import { Button, EmptyState, ErrorState, ListItem, Notice, Sheet, Skeleton, StatusChip, Textarea, cn, toast } from '@/components/ui';
import type { Task } from '@/types/domain';
import { useSingleFlight } from '@/hooks/useSingleFlight';
import { memberKeys, requestStatusLabel, requestTypeLabel, useMemberRequests } from './shared';

export const renewalSchema = z.object({
  message: z.string().trim().min(3, { error: () => translate('member.requests.messageTooShort') }).max(1000, { error: () => translate('member.requests.messageTooLong') }),
});
type RenewalValues = z.infer<typeof renewalSchema>;

export function hasOpenRenewal(tasks: Task[] | undefined): Task | undefined {
  return tasks?.find((t) => t.task_type === 'renewal_follow_up' && (t.status === 'open' || t.status === 'in_progress' || t.status === 'escalated'));
}

export function useRenewalRequest(onDone?: () => void) {
  const qc = useQueryClient();
  const t = useT();
  return useMutation({
    mutationFn: (message: string) => api.memberPortal.requestRenewal(message),
    meta: { silentError: true },
    onSuccess: () => {
      toast.success(t('member.requests.renewalSent'), { description: t('member.requests.renewalSentHint') });
      void qc.invalidateQueries({ queryKey: memberKeys.requests });
      void qc.invalidateQueries({ queryKey: memberKeys.summary });
      void qc.invalidateQueries({ queryKey: memberKeys.notifications });
      onDone?.();
    },
  });
}

/** Bottom sheet with the renewal request form (no online payment — the gym follows up). */
export function RenewalRequestSheet({ open, onOpenChange, context }: { open: boolean; onOpenChange: (open: boolean) => void; context?: React.ReactNode }) {
  const t = useT();
  const { register, handleSubmit, reset, formState: { errors } } = useForm<RenewalValues>({
    resolver: zodResolver(renewalSchema),
    defaultValues: { message: '' },
  });
  const renewal = useRenewalRequest(() => {
    reset();
    onOpenChange(false);
  });
  const once = useSingleFlight();
  return (
    <Sheet
      open={open}
      onOpenChange={onOpenChange}
      side="bottom"
      title={t('member.membership.requestRenewal')}
      description={t('member.requests.sheetDescription')}
      dismissible={!renewal.isPending}
      footer={
        <>
          <Button variant="secondary" onClick={() => onOpenChange(false)} disabled={renewal.isPending}>{t('common.cancel')}</Button>
          <Button type="submit" form="renewal-form" loading={renewal.isPending} loadingText={t('member.requests.sending')}>{t('member.requests.send')}</Button>
        </>
      }
    >
      <form id="renewal-form" noValidate onSubmit={handleSubmit((v) => once(() => renewal.mutateAsync(v.message.trim())))} className="space-y-4 pb-2">
        {context}
        <Textarea
          label={t('member.requests.messageLabel')}
          required
          rows={4}
          placeholder={t('member.requests.messagePlaceholder')}
          {...register('message')}
          error={errors.message?.message}
        />
        {renewal.isError && <Notice tone="danger" title={t('member.requests.notSent')}>{userMessageForError(renewal.error)}</Notice>}
      </form>
    </Sheet>
  );
}

/** Member's renewal/support requests with status. */
export function RequestList({ limit }: { limit?: number }) {
  const t = useT();
  const requests = useMemberRequests();
  if (requests.isPending) {
    return (
      <div className="space-y-3 p-4" role="status" aria-label={t('member.requests.loading')}>
        {[0, 1].map((i) => <Skeleton key={i} className="h-12" />)}
      </div>
    );
  }
  if (requests.isError) return <ErrorState compact error={requests.error} title={t('member.requests.loadError')} onRetry={() => void requests.refetch()} retrying={requests.isRefetching} />;
  const rows = [...requests.data].sort((a, b) => b.created_at.localeCompare(a.created_at)).slice(0, limit);
  if (rows.length === 0) return <EmptyState compact title={t('member.requests.empty')} description={t('member.requests.emptyHint')} icon={<LifeBuoy />} />;
  return (
    <ul className="divide-y divide-line">
      {rows.map((task) => (
        <li key={task.id}>
          <ListItem
            className="min-h-[4.5rem]"
            leading={
              <span aria-hidden className={cn('flex size-12 items-center justify-center rounded-2xl bg-surface-raised [&>svg]:size-5', task.task_type === 'renewal_follow_up' ? 'text-brand' : 'text-teal')}>
                {task.task_type === 'renewal_follow_up' ? <RefreshCcw /> : <LifeBuoy />}
              </span>
            }
            title={requestTypeLabel(task.task_type)}
            subtitle={
              <>
                {t('member.requests.sentAgo', { ago: timeAgo(task.created_at) })}
                {task.completed_at ? <> · <T k="member.requests.resolvedOn" values={{ date: <span className="tabular">{formatDate(task.completed_at)}</span> }} /></> : null}
              </>
            }
            trailing={<StatusChip status={task.status} kind="request" label={requestStatusLabel(task.status)} />}
          />
        </li>
      ))}
    </ul>
  );
}
