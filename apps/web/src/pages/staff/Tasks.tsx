import { useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, CalendarClock, CheckCircle2, ListChecks, Play } from 'lucide-react';
import { api } from '@/lib/api/client';
import { userMessageForError } from '@/lib/api/errors';
import { daysUntil, formatDate, gymToday, relativeDaysLabel } from '@/lib/dates';
import { Button, Card, Chip, ConfirmDialog, EmptyState, ErrorState, LoadingState, PageHeader, PermissionDenied, StatusChip, Tabs, cn, notify } from '@/components/ui';
import type { Task, TaskStatus } from '@/types/domain';
import { useT } from '@/lib/i18n';
import { staffKeys, taskTypeLabel } from './shared';

type View = 'open' | 'escalated' | 'done';
const VIEW_STATUSES: Record<View, TaskStatus[]> = {
  open: ['open', 'in_progress'],
  escalated: ['escalated'],
  done: ['completed', 'cancelled'],
};

type Pending = { task: Task; action: 'complete' | 'escalate' } | null;

export default function StaffTasks() {
  const t = useT();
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
      void qc.invalidateQueries({ queryKey: ['tasks'] });
      void qc.invalidateQueries({ queryKey: staffKeys.member(task.member_id) });
    },
  });

  const escalate = useMutation({
    mutationFn: ({ id, reason }: { id: string; reason: string }) => api.tasks.escalate(id, reason),
    onSuccess: (task) => {
      void qc.invalidateQueries({ queryKey: staffKeys.tasks });
      void qc.invalidateQueries({ queryKey: ['tasks'] });
      void qc.invalidateQueries({ queryKey: staffKeys.member(task.member_id) });
    },
  });

  const counts = useMemo(() => {
    const rows = query.data ?? [];
    return {
      open: rows.filter((task) => VIEW_STATUSES.open.includes(task.status)).length,
      escalated: rows.filter((task) => task.status === 'escalated').length,
      done: rows.filter((task) => VIEW_STATUSES.done.includes(task.status)).length,
    };
  }, [query.data]);

  const rows = useMemo(() => {
    const list = (query.data ?? []).filter((task) => VIEW_STATUSES[view].includes(task.status));
    return view === 'done'
      ? list.sort((a, b) => (b.completed_at ?? b.due_date).localeCompare(a.completed_at ?? a.due_date))
      : list.sort((a, b) => a.due_date.localeCompare(b.due_date) || (b.priority === 'high' ? 1 : 0) - (a.priority === 'high' ? 1 : 0));
  }, [query.data, view]);

  const groups = useMemo(() => {
    if (view === 'done') return [{ key: 'done', title: t('staff.tasks.recentlyClosed'), items: rows }];
    return [
      { key: 'overdue', title: t('staff.tasks.overdue'), items: rows.filter((task) => task.due_date < today) },
      { key: 'today', title: t('staff.tasks.dueToday'), items: rows.filter((task) => task.due_date === today) },
      { key: 'upcoming', title: t('staff.tasks.upcoming'), items: rows.filter((task) => task.due_date > today) },
    ].filter((g) => g.items.length > 0);
  }, [rows, t, today, view]);

  const start = (task: Task) => {
    if (update.isPending) return;
    update.mutate(
      { id: task.id, status: 'in_progress' },
      { onSuccess: () => notify.success(t('staff.tasks.started')), onError: (e) => notify.error(t('staff.tasks.notUpdated'), userMessageForError(e)) },
    );
  };

  return (
    <div className="space-y-5">
      <PageHeader title={t('staff.tasks.title')} description={t('staff.tasks.description')} />

      <Tabs
        label={t('staff.tasks.statusLabel')}
        variant="pill"
        value={view}
        onValueChange={(v) => setParams(v === 'open' ? {} : { view: v }, { replace: true })}
        items={[
          { value: 'open', label: t('staff.tasks.tabOpen'), count: query.isSuccess ? counts.open : undefined },
          { value: 'escalated', label: t('staff.tasks.tabEscalated'), count: query.isSuccess ? counts.escalated : undefined },
          { value: 'done', label: t('staff.tasks.tabDone'), count: query.isSuccess ? counts.done : undefined },
        ]}
      />

      {query.isPending ? (
        <LoadingState label={t('staff.tasks.loading')} />
      ) : query.isError ? (
        (query.error as { code?: string } | null)?.code === 'FORBIDDEN' ? (
          <PermissionDenied />
        ) : (
          <ErrorState error={query.error} onRetry={() => void query.refetch()} retrying={query.isRefetching} />
        )
      ) : groups.length === 0 ? (
        <EmptyState
          icon={<ListChecks />}
          title={view === 'open' ? t('staff.tasks.emptyOpen') : view === 'escalated' ? t('staff.tasks.emptyEscalated') : t('staff.tasks.emptyDone')}
          description={view === 'open' ? t('staff.tasks.emptyOpenBody') : undefined}
        />
      ) : (
        groups.map((g) => (
          <section key={g.key} aria-labelledby={`group-${g.key}`} className="space-y-3">
            <h2 id={`group-${g.key}`} className={cn('font-display text-base font-semibold', g.key === 'overdue' && 'text-danger-fg')}>
              {g.title} <span className="text-sm font-medium text-muted tabular">({g.items.length})</span>
            </h2>
            <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
            {g.items.map((task) => (
              <TaskCard
                key={task.id}
                task={task}
                today={today}
                busy={update.isPending && update.variables?.id === task.id}
                onStart={() => start(task)}
                onComplete={() => setPending({ task, action: 'complete' })}
                onEscalate={() => setPending({ task, action: 'escalate' })}
              />
            ))}
            </div>
          </section>
        ))
      )}

      <ConfirmDialog
        open={pending !== null}
        onOpenChange={(o) => !o && setPending(null)}
        title={pending?.action === 'complete' ? t('staff.tasks.completeTitle') : t('staff.tasks.escalateTitle')}
        description={
          pending?.action === 'complete' ? t('staff.tasks.completeBody') : t('staff.tasks.escalateBody')
        }
        confirmLabel={pending?.action === 'complete' ? t('staff.tasks.markCompleted') : t('staff.tasks.escalate')}
        requireReason={pending?.action === 'escalate'}
        onConfirm={async (reason) => {
          if (!pending) return;
          try {
            if (pending.action === 'complete') {
              await update.mutateAsync({ id: pending.task.id, status: 'completed' });
              notify.success(t('staff.tasks.completed'));
            } else {
              await escalate.mutateAsync({ id: pending.task.id, reason: reason?.trim() || 'Escalated by staff' });
              notify.success(t('staff.tasks.escalated'));
            }
          } catch (e) {
            notify.error(t('staff.tasks.notUpdated'), userMessageForError(e));
            throw e;
          }
        }}
      >
        {pending && (
          <p className="text-sm">
            <span className="font-semibold">{pending.task.member_name ?? t('staff.tasks.member')}</span> — {pending.task.title}
          </p>
        )}
      </ConfirmDialog>
    </div>
  );
}

function TaskCard({
  task,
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
  const t = useT();
  const days = daysUntil(task.due_date, today);
  const overdue = days !== null && days < 0 && !['completed', 'cancelled'].includes(task.status);
  const actionable = task.status === 'open' || task.status === 'in_progress';
  const hintId = `reschedule-hint-${task.id}`;
  return (
    <Card as="article" className="rounded-3xl" aria-label={`${task.member_name ?? t('staff.tasks.member')}: ${task.title}`}>
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <Link to={`/staff/members/${task.member_id}`} className="focus-ring flex min-h-11 items-center rounded font-display text-base font-semibold hover:underline">
            <span className="truncate">{task.member_name ?? t('staff.tasks.member')}</span>
          </Link>
          {task.member_code && <p className="text-xs text-muted tabular">{task.member_code}</p>}
        </div>
        <StatusChip status={task.status} kind="task" />
      </div>

      <div className="mt-3 flex flex-wrap items-center gap-2">
        <Chip tone="info">{taskTypeLabel(task.task_type)}</Chip>
        {task.priority === 'high' && <StatusChip status="high" label={t('staff.tasks.highPriority')} />}
        <span className={cn('inline-flex items-center gap-1 text-xs font-semibold tabular', overdue ? 'text-danger-fg' : 'text-muted')}>
          {overdue ? <AlertTriangle aria-hidden className="size-3.5" /> : <CalendarClock aria-hidden className="size-3.5" />}
          {['completed', 'cancelled'].includes(task.status) && task.completed_at
            ? t('staff.tasks.closedOn', { date: formatDate(task.completed_at, 'dd MMM') })
            : t('staff.tasks.dueOn', { date: formatDate(task.due_date, 'dd MMM'), relative: relativeDaysLabel(days) })}
        </span>
      </div>

      <p className="mt-3 text-sm font-medium">{task.title}</p>
      {task.description && <p className="mt-1 whitespace-pre-line text-sm text-muted">{task.description}</p>}

      {actionable && (
        <>
          <div className="mt-4 grid grid-cols-2 gap-2">
            {task.status === 'open' ? (
              <Button variant="secondary" onClick={onStart} loading={busy} leftIcon={<Play aria-hidden className="size-4" />}>
                {t('staff.tasks.start')}
              </Button>
            ) : (
              <Button onClick={onComplete} disabled={busy} leftIcon={<CheckCircle2 aria-hidden className="size-4" />}>
                {t('staff.tasks.complete')}
              </Button>
            )}
            <Button variant="outline" onClick={onEscalate} disabled={busy} leftIcon={<AlertTriangle aria-hidden className="size-4" />}>
              {t('staff.tasks.escalate')}
            </Button>
            {task.status === 'open' && (
              <Button variant="ghost" onClick={onComplete} disabled={busy} className="col-span-2" leftIcon={<CheckCircle2 aria-hidden className="size-4" />}>
                {t('staff.tasks.markCompleted')}
              </Button>
            )}
            <Button variant="ghost" disabled aria-describedby={hintId} className="col-span-2" leftIcon={<CalendarClock aria-hidden className="size-4" />}>
              {t('staff.tasks.reschedule')}
            </Button>
          </div>
          <p id={hintId} className="mt-1 text-center text-xs text-muted">
            {t('staff.tasks.rescheduleHint')}
          </p>
        </>
      )}
    </Card>
  );
}
