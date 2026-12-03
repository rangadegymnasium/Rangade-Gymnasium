import { useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Ban, History, RotateCcw } from 'lucide-react';
import { api } from '@/lib/api/client';
import { userMessageForError } from '@/lib/api/errors';
import { formatDateTime } from '@/lib/dates';
import { useDebouncedValue } from '@/hooks/useDebouncedValue';
import { useOnlineStatus } from '@/hooks/useOnlineStatus';
import {
  Button,
  Chip,
  ConfirmDialog,
  DataTable,
  DateInput,
  DescriptionList,
  EmptyState,
  ErrorState,
  FilterBar,
  LoadingState,
  Notice,
  Select,
  Sheet,
  StatusChip,
  toast,
  type DataTableColumn,
} from '@/components/ui';
import type { NotificationCategory, NotificationChannel, NotificationFilters, NotificationStatus } from '@/types/domain';
import {
  FAILURE_KIND_LABEL,
  OUTBOX_STATUSES,
  TEMPLATE_KEYS,
  canCancel,
  canRetry,
  categoryLabel,
  failureKind,
  outboxStatusLabel,
  retryBlockedReason,
  type OutboxRow,
} from './template-utils';

const PAGE_SIZE = 25;
const FILTER_KEYS = ['q', 'channel', 'status', 'failure', 'category', 'member_id', 'from', 'to'] as const;
type FailureFilter = NonNullable<NotificationFilters['failure_kind']>;
const FAILURE_OPTIONS: Array<{ value: FailureFilter; label: string }> = [
  { value: 'all', label: 'Any failure type' },
  { value: 'transient', label: 'Temporary failure' },
  { value: 'permanent', label: 'Permanent failure' },
  { value: 'ambiguous', label: 'Outcome unclear' },
  { value: 'suppressed', label: 'Skipped' },
];

export const outboxQueryKey = ['outbox'] as const;

export function OutboxPanel() {
  const qc = useQueryClient();
  const online = useOnlineStatus();
  const [params, setParams] = useSearchParams();
  const search = params.get('q') ?? '';
  const channel = (params.get('channel') ?? 'all') as NotificationChannel | 'all';
  const status = (params.get('status') ?? 'all') as NotificationStatus | 'all';
  const category = (params.get('category') ?? 'all') as NotificationCategory | 'all';
  const failure = (params.get('failure') ?? 'all') as FailureFilter;
  // Deep link from a member profile: /admin/notifications?member_id=<uuid>
  const memberId = params.get('member_id') ?? '';
  const from = params.get('from') ?? '';
  const to = params.get('to') ?? '';
  const page = Math.max(1, Number(params.get('page') ?? '1') || 1);
  const debouncedSearch = useDebouncedValue(search, 300);

  const [selected, setSelected] = useState<OutboxRow | null>(null);
  const [cancelling, setCancelling] = useState<OutboxRow | null>(null);

  function setParam(key: string, value: string) {
    const next = new URLSearchParams(params);
    if (!value || value === 'all') next.delete(key);
    else next.set(key, value);
    if (key !== 'page') next.delete('page');
    setParams(next, { replace: true });
  }

  function clearFilters() {
    const next = new URLSearchParams(params);
    FILTER_KEYS.forEach((key) => next.delete(key));
    next.delete('page');
    setParams(next, { replace: true });
  }

  const activeCount = FILTER_KEYS.filter((key) => {
    const value = params.get(key);
    return value && value !== 'all';
  }).length;

  const filters: NotificationFilters = {
    search: debouncedSearch || undefined,
    channel,
    status,
    category,
    failure_kind: failure,
    member_id: memberId || undefined,
    from: from || undefined,
    to: to || undefined,
    page,
    page_size: PAGE_SIZE,
  };
  const q = useQuery({
    queryKey: [...outboxQueryKey, filters],
    queryFn: () => api.notifications.list(filters),
    placeholderData: keepPreviousData,
  });

  const refresh = () => qc.invalidateQueries({ queryKey: outboxQueryKey });

  const retry = useMutation({
    mutationFn: (id: string) => api.notifications.retry(id),
    meta: { silentError: true },
    onSuccess: () => {
      toast.success('Message queued for another attempt', { description: 'It will be sent on the next dispatch run.' });
      void refresh();
    },
    onError: (error) => toast.error('Couldn’t retry this message', { description: userMessageForError(error) }),
  });

  const cancel = useMutation({
    mutationFn: ({ id, reason }: { id: string; reason: string }) => api.notifications.cancel(id, reason),
    meta: { silentError: true },
    onSuccess: () => {
      toast.success('Message cancelled');
      void refresh();
    },
  });

  const rows: OutboxRow[] | undefined = q.data?.rows;
  const memberLabel = memberId ? rows?.find((r) => r.member_id === memberId) : undefined;

  const columns: DataTableColumn<OutboxRow>[] = [
    {
      id: 'member',
      header: 'Member',
      cell: (r) => (
        <div className="min-w-0">
          <div className="font-medium text-fg">{r.member_name ?? '—'}</div>
          <div className="tabular text-xs text-muted">{r.member_code ?? ''}</div>
        </div>
      ),
    },
    { id: 'category', header: 'Message', cell: (r) => <span>{categoryLabel(r.category)}</span> },
    { id: 'channel', header: 'Channel', hideBelow: 'md', cell: (r) => <Chip tone="info">{r.channel === 'whatsapp' ? 'WhatsApp' : 'Email'}</Chip> },
    { id: 'scheduled', header: 'Scheduled', hideBelow: 'lg', cell: (r) => <span className="tabular">{formatDateTime(r.scheduled_at)}</span> },
    {
      id: 'status',
      header: 'Status',
      cell: (r) => (
        <div>
          <StatusChip status={r.status} kind="reminder" label={outboxStatusLabel(r.status)} />
          {r.status === 'failed' && <div className="mt-1 text-xs text-muted">{FAILURE_KIND_LABEL[failureKind(r)]}{r.last_error_code ? <span className="tabular"> · {r.last_error_code}</span> : null}</div>}
        </div>
      ),
    },
    { id: 'attempts', header: 'Attempts', numeric: true, hideBelow: 'md', cell: (r) => <span className="tabular">{r.attempts}/{r.max_attempts}</span> },
    {
      id: 'actions',
      header: <span className="sr-only">Actions</span>,
      align: 'right',
      cell: (r) => (
        <div className="flex justify-end gap-1" onClick={(e) => e.stopPropagation()}>
          <Button size="sm" variant="ghost" onClick={() => setSelected(r)} leftIcon={<History aria-hidden className="size-4" />}>Details</Button>
          {canRetry(r) && (
            <Button size="sm" variant="secondary" disabled={!online || (retry.isPending && retry.variables === r.id)} loading={retry.isPending && retry.variables === r.id} onClick={() => retry.mutate(r.id)} leftIcon={<RotateCcw aria-hidden className="size-4" />}>
              Retry
            </Button>
          )}
          {canCancel(r) && (
            <Button size="sm" variant="ghost" disabled={!online} onClick={() => setCancelling(r)} leftIcon={<Ban aria-hidden className="size-4" />}>Cancel</Button>
          )}
        </div>
      ),
    },
  ];

  return (
    <div>
      <FilterBar
        search={{ value: search, onChange: (v) => setParam('q', v), placeholder: 'Member name, mobile or ID', label: 'Search messages by member' }}
        activeCount={activeCount}
        onClear={clearFilters}
      >
        <Select aria-label="Channel" className="sm:w-36" value={channel} onChange={(e) => setParam('channel', e.target.value)}
          options={[{ value: 'all', label: 'All channels' }, { value: 'whatsapp', label: 'WhatsApp' }, { value: 'email', label: 'Email' }]} />
        <Select aria-label="Status" className="sm:w-40" value={status} onChange={(e) => setParam('status', e.target.value)}
          options={[{ value: 'all', label: 'All statuses' }, ...OUTBOX_STATUSES]} />
        <Select aria-label="Failure type" className="sm:w-44" value={failure} onChange={(e) => setParam('failure', e.target.value)}
          options={FAILURE_OPTIONS} />
        <Select aria-label="Message category" className="sm:w-56" value={category} onChange={(e) => setParam('category', e.target.value)}
          options={[{ value: 'all', label: 'All categories' }, ...TEMPLATE_KEYS.map((k) => ({ value: k.category, label: k.label }))]} />
        <DateInput aria-label="Scheduled from" className="sm:w-40" value={from} max={to || undefined} onChange={(e) => setParam('from', e.target.value)} />
        <DateInput aria-label="Scheduled to" className="sm:w-40" value={to} min={from || undefined} onChange={(e) => setParam('to', e.target.value)} />
      </FilterBar>

      {memberId && (
        <Notice tone="info" className="mb-3" action={<Button size="sm" variant="secondary" onClick={() => setParam('member_id', '')}>Show all members</Button>}>
          Showing messages for {memberLabel ? <>{memberLabel.member_name} <span className="tabular">({memberLabel.member_code})</span></> : 'one member'} only.
        </Notice>
      )}

      <DataTable
        caption="Message outbox"
        columns={columns}
        rows={rows}
        getRowId={(r) => r.id}
        loading={q.isPending}
        error={q.isError ? q.error : undefined}
        onRetry={() => void q.refetch()}
        emptyTitle={activeCount ? 'No messages match these filters' : 'No messages yet'}
        emptyDescription={activeCount ? 'Try clearing the filters.' : 'Run the scheduler to queue reminders that are due today.'}
        pagination={{ page, pageSize: PAGE_SIZE, total: q.data?.total ?? 0, onPageChange: (p) => setParam('page', String(p)) }}
        onRowClick={(r) => setSelected(r)}
        dense
      />

      <AttemptsSheet item={selected} onClose={() => setSelected(null)} />

      <ConfirmDialog
        open={Boolean(cancelling)}
        onOpenChange={(open) => { if (!open) setCancelling(null); }}
        destructive
        title="Cancel this message?"
        description="The message will not be sent. The cancellation and your reason are kept in the audit log."
        confirmLabel="Cancel message"
        cancelLabel="Keep message"
        reasonLabel="Reason for cancelling"
        loading={cancel.isPending}
        onConfirm={async (reason) => {
          if (!cancelling) return;
          try {
            await cancel.mutateAsync({ id: cancelling.id, reason });
          } catch (error) {
            toast.error('Couldn’t cancel this message', { description: userMessageForError(error) });
            throw error;
          }
        }}
      >
        {cancelling && (
          <DescriptionList columns={1} items={[
            { label: 'Member', value: `${cancelling.member_name ?? '—'} (${cancelling.member_code ?? ''})` },
            { label: 'Message', value: categoryLabel(cancelling.category) },
            { label: 'Scheduled', value: <span className="tabular">{formatDateTime(cancelling.scheduled_at)}</span> },
          ]} />
        )}
      </ConfirmDialog>
    </div>
  );
}

function AttemptsSheet({ item, onClose }: { item: OutboxRow | null; onClose: () => void }) {
  const q = useQuery({
    queryKey: ['outbox-attempts', item?.id],
    queryFn: () => api.notifications.attempts(item!.id),
    enabled: Boolean(item),
  });
  const blocked = item ? retryBlockedReason(item) : null;
  return (
    <Sheet open={Boolean(item)} onOpenChange={(open) => { if (!open) onClose(); }} title="Message details" description={item ? `${item.member_name ?? ''} · ${categoryLabel(item.category)}` : undefined}>
      {item && (
        <div className="space-y-5 px-5 pb-6">
          <DescriptionList columns={2} items={[
            { label: 'Status', value: <StatusChip status={item.status} kind="reminder" label={outboxStatusLabel(item.status)} /> },
            { label: 'Channel', value: item.channel === 'whatsapp' ? 'WhatsApp' : 'Email' },
            { label: 'Scheduled', value: <span className="tabular">{formatDateTime(item.scheduled_at)}</span> },
            { label: 'Sent', value: <span className="tabular">{formatDateTime(item.sent_at)}</span> },
            { label: 'Delivered', value: <span className="tabular">{formatDateTime(item.delivered_at)}</span> },
            { label: 'Attempts', value: <span className="tabular">{item.attempts} of {item.max_attempts}</span> },
            ...(item.status === 'failed' ? [{ label: 'Failure type', value: FAILURE_KIND_LABEL[failureKind(item)] }] : []),
            ...(item.next_attempt_at ? [{ label: 'Next attempt', value: <span className="tabular">{formatDateTime(item.next_attempt_at)}</span> }] : []),
            { label: 'Template', value: item.template_key },
            { label: 'Billing cycle', value: <span className="tabular">{item.cycle_key}</span> },
          ]} />
          {item.status === 'cancelled' && item.cancel_reason && <Notice tone="info" title="Cancelled">{item.cancel_reason}</Notice>}
          {item.last_error && <Notice tone="danger" title="Last error">{item.last_error_code ? <span className="tabular">{item.last_error_code}: </span> : null}{item.last_error}</Notice>}
          {blocked && <Notice tone="warn" title="Retry not available">{blocked}</Notice>}
          <section>
            <h3 className="mb-2 font-display text-base font-semibold text-fg">Delivery attempts</h3>
            {q.isPending ? <LoadingState label="Loading attempts" /> : q.isError ? (
              <ErrorState compact error={q.error} onRetry={() => void q.refetch()} retrying={q.isRefetching} />
            ) : q.data.length === 0 ? (
              <EmptyState compact title="No attempts yet" description="The message has not been sent to a provider." />
            ) : (
              <ol className="space-y-2">
                {q.data.map((a) => (
                  <li key={a.id} className="rounded-xl border border-line p-3 text-sm">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold text-fg">Attempt {a.attempt_number}</span>
                      <span className="tabular text-xs text-muted">{formatDateTime(a.attempted_at)}</span>
                    </div>
                    <div className="mt-1 text-muted">{a.provider} · {a.result}</div>
                    {a.provider_message_id && <div className="tabular mt-1 break-all text-xs text-muted">Provider ID: {a.provider_message_id}</div>}
                    {(a.error_code || a.error_message) && <div className="mt-1 text-xs text-danger-fg">{[a.error_code, a.error_message].filter(Boolean).join(' — ')}</div>}
                  </li>
                ))}
              </ol>
            )}
          </section>
          <p className="text-xs text-muted">Message content is not stored here. Health information is never included in reminders.</p>
        </div>
      )}
    </Sheet>
  );
}
