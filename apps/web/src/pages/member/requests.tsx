import type React from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { LifeBuoy, RefreshCcw } from 'lucide-react';
import { api } from '@/lib/api/client';
import { userMessageForError } from '@/lib/api/errors';
import { formatDate, timeAgo } from '@/lib/dates';
import { Button, EmptyState, ErrorState, ListItem, IconBubble, Notice, Sheet, Skeleton, StatusChip, Textarea, toast } from '@/components/ui';
import type { Task } from '@/types/domain';
import { useSingleFlight } from '@/hooks/useSingleFlight';
import { memberKeys, requestStatusLabel, requestTypeLabel, useMemberRequests } from './shared';

export const renewalSchema = z.object({
  message: z.string().trim().min(3, 'Tell us which plan you are interested in').max(1000, 'Keep it under 1000 characters'),
});
type RenewalValues = z.infer<typeof renewalSchema>;

export function hasOpenRenewal(tasks: Task[] | undefined): Task | undefined {
  return tasks?.find((t) => t.task_type === 'renewal_follow_up' && (t.status === 'open' || t.status === 'in_progress' || t.status === 'escalated'));
}

export function useRenewalRequest(onDone?: () => void) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (message: string) => api.memberPortal.requestRenewal(message),
    meta: { silentError: true },
    onSuccess: () => {
      toast.success('Renewal request sent', { description: 'The gym team will contact you to confirm the plan and payment.' });
      void qc.invalidateQueries({ queryKey: memberKeys.requests });
      void qc.invalidateQueries({ queryKey: memberKeys.summary });
      void qc.invalidateQueries({ queryKey: memberKeys.notifications });
      onDone?.();
    },
  });
}

/** Bottom sheet with the renewal request form (no online payment — the gym follows up). */
export function RenewalRequestSheet({ open, onOpenChange, context }: { open: boolean; onOpenChange: (open: boolean) => void; context?: React.ReactNode }) {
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
      title="Request renewal"
      description="Send a request and the gym team will confirm your plan, dates and fee. Payment is made at the gym."
      dismissible={!renewal.isPending}
      footer={
        <>
          <Button variant="secondary" onClick={() => onOpenChange(false)} disabled={renewal.isPending}>Cancel</Button>
          <Button type="submit" form="renewal-form" loading={renewal.isPending} loadingText="Sending…">Send request</Button>
        </>
      }
    >
      <form id="renewal-form" noValidate onSubmit={handleSubmit((v) => once(() => renewal.mutateAsync(v.message.trim())))} className="space-y-4 pb-2">
        {context}
        <Textarea
          label="Message to the gym"
          required
          rows={4}
          placeholder="e.g. I’d like to renew the quarterly plan from next month."
          {...register('message')}
          error={errors.message?.message}
        />
        {renewal.isError && <Notice tone="danger" title="Request not sent">{userMessageForError(renewal.error)}</Notice>}
      </form>
    </Sheet>
  );
}

/** Member's renewal/support requests with status. */
export function RequestList({ limit }: { limit?: number }) {
  const requests = useMemberRequests();
  if (requests.isPending) {
    return (
      <div className="space-y-3 p-4" role="status" aria-label="Loading requests">
        {[0, 1].map((i) => <Skeleton key={i} className="h-12" />)}
      </div>
    );
  }
  if (requests.isError) return <ErrorState compact error={requests.error} title="Couldn’t load your requests" onRetry={() => void requests.refetch()} retrying={requests.isRefetching} />;
  const rows = [...requests.data].sort((a, b) => b.created_at.localeCompare(a.created_at)).slice(0, limit);
  if (rows.length === 0) return <EmptyState compact title="No requests yet" description="Renewal and help requests you send will show here with their status." icon={<LifeBuoy />} />;
  return (
    <ul className="divide-y divide-line">
      {rows.map((task) => (
        <li key={task.id}>
          <ListItem
            leading={<IconBubble tone={task.task_type === 'renewal_follow_up' ? 'accent' : 'info'}>{task.task_type === 'renewal_follow_up' ? <RefreshCcw /> : <LifeBuoy />}</IconBubble>}
            title={requestTypeLabel(task.task_type)}
            subtitle={
              <>
                Sent {timeAgo(task.created_at)}
                {task.completed_at ? <> · resolved <span className="tabular">{formatDate(task.completed_at)}</span></> : null}
              </>
            }
            trailing={<StatusChip status={task.status} kind="request" label={requestStatusLabel(task.status)} />}
          />
        </li>
      ))}
    </ul>
  );
}
