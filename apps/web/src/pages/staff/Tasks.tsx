import { useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, CalendarClock, CheckCircle2, ListChecks, Play } from 'lucide-react';
import { api } from '@/lib/api/client';
import { userMessageForError } from '@/lib/api/errors';
import { daysUntil, formatDate, gymToday, relativeDaysLabel } from '@/lib/dates';
import { Button, Card, Chip, ConfirmDialog, EmptyState, ErrorState, LoadingState, PageHeader, PermissionDenied, StatusChip, Tabs, cn, notify } from '@/components/ui';
import type { Task, TaskStatus } from '@/types/domain';
import { TASK_TYPE_LABEL, staffKeys } from './shared';

type View = 'open' | 'escalated' | 'done';
const VIEW_STATUSES: Record<View, TaskStatus[]> = {
  open: ['open', 'in_progress'],
  escalated: ['escalated'],
  done: ['completed', 'cancelled'],
};

type Pending = { task: Task; action: 'complete' | 'escalate' } | null;

export default function StaffTasks() {
  const qc = useQueryClient();
  const [params, setParams] = useSearchParams();
  const view = (['open', 'escalated', 'done'].includes(params.get('view') ?? '') ? params.get('view') : 'open') as View;
  const [pending, setPending] = useState<Pending>(null);
  const today = gymToday();

  const query = useQuery({ queryKey: staffKeys.tasks, queryFn: () => api.tasks.list({ status: 'all' }) });

  const update = useMutation({
    mutationFn: ({ id, status }: { id: string; status: TaskStatus }) => api.tasks.updateStatus(id, status),
    onSuccess: (task) => {
      void qc.invalidateQueries({ queryKey: staffKeys.tasks });
      void qc.invalidateQueries({ queryKey: staffKeys.member(task.member_id) });
    },
  });

  const counts = useMemo(() => {
    const rows = query.data ?? [];
    return {
      open: rows.filter((t) => VIEW_STATUSES.open.includes(t.status)).length,
      escalated: rows.filter((t) => t.status === 'escalated').length,
      done: rows.filter((t) => VIEW_STATUSES.done.includes(t.status)).length,
    };
  }, [query.data]);

  const rows = useMemo(() => {
    const list = (query.data ?? []).filter((t) => VIEW_STATUSES[view].includes(t.status));
    return view === 'done'
      ? list.sort((a, b) => (b.completed_at ?? b.due_date).localeCompare(a.completed_at ?? a.due_date))
      : list.sort((a, b) => a.due_date.localeCompare(b.due_date) || (b.priority === 'high' ? 1 : 0) - (a.priority === 'high' ? 1 : 0));
  }, [query.data, view]);

  const groups = useMemo(() => {
    if (view === 'done') return [{ key: 'done', title: 'Recently closed', items: rows }];
    return [
      { key: 'overdue', title: 'Overdue', items: rows.filter((t) => t.due_date < today) },
      { key: 'today', title: 'Due today', items: rows.filter((t) => t.due_date === today) },
      { key: 'upcoming', title: 'Upcoming', items: rows.filter((t) => t.due_date > today) },
    ].filter((g) => g.items.length > 0);
  }, [rows, today, view]);

  const start = (t: Task) => {
    if (update.isPending) return;
    update.mutate(
      { id: t.id, status: 'in_progress' },
      { onSuccess: () => notify.success('Task started'), onError: (e) => notify.error('Task not updated', userMessageForError(e)) },
    );
  };

  return (
    <div className="space-y-5">
      <PageHeader title="Tasks" description="Your assigned follow-ups, by due date." />

      <Tabs
        label="Task status"
        variant="pill"
        value={view}
        onValueChange={(v) => setParams(v === 'open' ? {} : { view: v }, { replace: true })}
        items={[
          { value: 'open', label: 'Open', count: query.isSuccess ? counts.open : undefined },
          { value: 'escalated', label: 'Escalated', count: query.isSuccess ? counts.escalated : undefined },
          { value: 'done', label: 'Done', count: query.isSuccess ? counts.done : undefined },
        ]}
      />

      {query.isPending ? (
        <LoadingState label="Loading tasks" />
      ) : query.isError ? (
        (query.error as { code?: string } | null)?.code === 'FORBIDDEN' ? (
          <PermissionDenied />
        ) : (
          <ErrorState error={query.error} onRetry={() => void query.refetch()} retrying={query.isRefetching} />
        )
      ) : groups.length === 0 ? (
        <EmptyState
          icon={<ListChecks />}
          title={view === 'open' ? 'No open follow-ups' : view === 'escalated' ? 'Nothing escalated' : 'No closed tasks yet'}
          description={view === 'open' ? 'You’re all caught up. Start a follow-up from a member’s summary.' : undefined}
        />
      ) : (
        groups.map((g) => (
          <section key={g.key} aria-labelledby={`group-${g.key}`} className="space-y-3">
            <h2 id={`group-${g.key}`} className={cn('font-display text-base font-semibold', g.key === 'overdue' && 'text-danger-fg')}>
              {g.title} <span className="text-sm font-medium text-muted tabular">({g.items.length})</span>
            </h2>
            <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
            {g.items.map((t) => (
              <TaskCard
                key={t.id}
                task={t}
                today={today}
                busy={update.isPending && update.variables?.id === t.id}
                onStart={() => start(t)}
                onComplete={() => setPending({ task: t, action: 'complete' })}
                onEscalate={() => setPending({ task: t, action: 'escalate' })}
              />
            ))}
            </div>
          </section>
        ))
      )}

      <ConfirmDialog
        open={pending !== null}
        onOpenChange={(o) => !o && setPending(null)}
        title={pending?.action === 'complete' ? 'Mark as completed?' : 'Escalate to the gym owner?'}
        description={
          pending?.action === 'complete'
            ? 'Confirm the follow-up is done. It moves to the Done list.'
            : 'The gym owner will see this task in their follow-up queue and decide the next step.'
        }
        confirmLabel={pending?.action === 'complete' ? 'Mark completed' : 'Escalate'}
        requireReason={false}
        onConfirm={async () => {
          if (!pending) return;
          try {
            await update.mutateAsync({ id: pending.task.id, status: pending.action === 'complete' ? 'completed' : 'escalated' });
            notify.success(pending.action === 'complete' ? 'Task completed' : 'Task escalated');
          } catch (e) {
            notify.error('Task not updated', userMessageForError(e));
            throw e;
          }
        }}
      >
        {pending && (
          <p className="text-sm">
            <span className="font-semibold">{pending.task.member_name ?? 'Member'}</span> — {pending.task.title}
          </p>
        )}
      </ConfirmDialog>
    </div>
  );
}

function TaskCard({
  task: t,
  today,
  busy,
  onStart,
  onComplete,
  onEscalate,
}: {
  task: Task;
  today: string;
  busy: boolean;
  onStart: () => void;
  onComplete: () => void;
  onEscalate: () => void;
}) {
  const days = daysUntil(t.due_date, today);
  const overdue = days !== null && days < 0 && !['completed', 'cancelled'].includes(t.status);
  const actionable = t.status === 'open' || t.status === 'in_progress';
  const hintId = `reschedule-hint-${t.id}`;
  return (
    <Card as="article" className="rounded-3xl" aria-label={`${t.member_name ?? 'Member'}: ${t.title}`}>
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <Link to={`/staff/members/${t.member_id}`} className="focus-ring flex min-h-11 items-center rounded font-display text-base font-semibold hover:underline">
            <span className="truncate">{t.member_name ?? 'Member'}</span>
          </Link>
          {t.member_code && <p className="text-xs text-muted tabular">{t.member_code}</p>}
        </div>
        <StatusChip status={t.status} kind="task" />
      </div>

      <div className="mt-3 flex flex-wrap items-center gap-2">
        <Chip tone="info">{TASK_TYPE_LABEL[t.task_type]}</Chip>
        {t.priority === 'high' && <StatusChip status="high" label="High priority" />}
        <span className={cn('inline-flex items-center gap-1 text-xs font-semibold tabular', overdue ? 'text-danger-fg' : 'text-muted')}>
          {overdue ? <AlertTriangle aria-hidden className="size-3.5" /> : <CalendarClock aria-hidden className="size-3.5" />}
          {['completed', 'cancelled'].includes(t.status) && t.completed_at
            ? `Closed ${formatDate(t.completed_at, 'dd MMM')}`
            : `Due ${formatDate(t.due_date, 'dd MMM')} · ${relativeDaysLabel(days)}`}
        </span>
      </div>

      <p className="mt-3 text-sm font-medium">{t.title}</p>
      {t.description && <p className="mt-1 whitespace-pre-line text-sm text-muted">{t.description}</p>}

      {actionable && (
        <>
          <div className="mt-4 grid grid-cols-2 gap-2">
            {t.status === 'open' ? (
              <Button variant="secondary" onClick={onStart} loading={busy} leftIcon={<Play aria-hidden className="size-4" />}>
                Start
              </Button>
            ) : (
              <Button onClick={onComplete} disabled={busy} leftIcon={<CheckCircle2 aria-hidden className="size-4" />}>
                Complete
              </Button>
            )}
            <Button variant="outline" onClick={onEscalate} disabled={busy} leftIcon={<AlertTriangle aria-hidden className="size-4" />}>
              Escalate
            </Button>
            {t.status === 'open' && (
              <Button variant="ghost" onClick={onComplete} disabled={busy} className="col-span-2" leftIcon={<CheckCircle2 aria-hidden className="size-4" />}>
                Mark completed
              </Button>
            )}
            <Button variant="ghost" disabled aria-describedby={hintId} className="col-span-2" leftIcon={<CalendarClock aria-hidden className="size-4" />}>
              Reschedule
            </Button>
          </div>
          <p id={hintId} className="mt-1 text-center text-xs text-muted">
            To change the due date, ask the gym owner or escalate the task.
          </p>
        </>
      )}
    </Card>
  );
}
