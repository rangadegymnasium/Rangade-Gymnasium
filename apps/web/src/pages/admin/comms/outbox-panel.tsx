import { useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Ban, History, RotateCcw } from 'lucide-react';
import { api } from '@/lib/api/client';
import { userMessageForError } from '@/lib/api/errors';
import { formatDateTime } from '@/lib/dates';
import { T, useT } from '@/lib/i18n';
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
  OUTBOX_STATUSES,
  TEMPLATE_KEYS,
  canCancel,
  canRetry,
  categoryLabel,
  failureKind,
  failureKindLabel,
  outboxStatusLabel,
  retryBlockedReason,
  type OutboxRow,
} from './template-utils';

const PAGE_SIZE = 25;
const FILTER_KEYS = ['q', 'channel', 'status', 'failure', 'category', 'member_id', 'from', 'to'] as const;
type FailureFilter = NonNullable<NotificationFilters['failure_kind']>;
const FAILURE_OPTIONS: FailureFilter[] = ['all', 'transient', 'permanent', 'ambiguous', 'suppressed'];

export const outboxQueryKey = ['outbox'] as const;

export function OutboxPanel() {
  const qc = useQueryClient();
  const t = useT();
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
      toast.success(t('adminComms.outbox.retried'), { description: t('adminComms.outbox.retriedDescription') });
      void refresh();
    },
    onError: (error) => toast.error(t('adminComms.outbox.retryFailed'), { description: userMessageForError(error) }),
  });

  const cancel = useMutation({
    mutationFn: ({ id, reason }: { id: string; reason: string }) => api.notifications.cancel(id, reason),
    meta: { silentError: true },
    onSuccess: () => {
      toast.success(t('adminComms.outbox.cancelled'));
      void refresh();
    },
  });

  const rows: OutboxRow[] | undefined = q.data?.rows;
  const memberLabel = memberId ? rows?.find((r) => r.member_id === memberId) : undefined;

  const columns: DataTableColumn<OutboxRow>[] = [
    {
      id: 'member',
      header: t('adminComms.shared.member'),
      cell: (r) => (
        <div className="min-w-0">
          <div className="font-medium text-fg">{r.member_name ?? '—'}</div>
          <div className="tabular text-xs text-muted">{r.member_code ?? ''}</div>
        </div>
      ),
    },
    { id: 'category', header: t('adminComms.shared.message'), cell: (r) => <span>{categoryLabel(r.category)}</span> },
    { id: 'channel', header: t('adminComms.shared.channel'), hideBelow: 'md', cell: (r) => <Chip tone="info">{r.channel === 'whatsapp' ? t('adminComms.shared.whatsapp') : t('adminComms.shared.email')}</Chip> },
    { id: 'scheduled', header: t('adminComms.shared.scheduled'), hideBelow: 'lg', cell: (r) => <span className="tabular">{formatDateTime(r.scheduled_at)}</span> },
    {
      id: 'status',
      header: t('adminComms.shared.status'),
      cell: (r) => (
        <div>
          <StatusChip status={r.status} kind="reminder" label={outboxStatusLabel(r.status)} />
          {r.status === 'failed' && <div className="mt-1 text-xs text-muted">{failureKindLabel(failureKind(r))}{r.last_error_code ? <span className="tabular"> · {r.last_error_code}</span> : null}</div>}
        </div>
      ),
    },
    { id: 'attempts', header: t('adminComms.outbox.attempts'), numeric: true, hideBelow: 'md', cell: (r) => <span className="tabular">{r.attempts}/{r.max_attempts}</span> },
    {
      id: 'actions',
      header: <span className="sr-only">{t('common.actions')}</span>,
      align: 'right',
      cell: (r) => (
        <div className="flex justify-end gap-1" onClick={(e) => e.stopPropagation()}>
          <Button size="sm" variant="ghost" onClick={() => setSelected(r)} leftIcon={<History aria-hidden className="size-4" />}>{t('adminComms.shared.details')}</Button>
          {canRetry(r) && (
            <Button size="sm" variant="secondary" disabled={!online || (retry.isPending && retry.variables === r.id)} loading={retry.isPending && retry.variables === r.id} onClick={() => retry.mutate(r.id)} leftIcon={<RotateCcw aria-hidden className="size-4" />}>
              {t('adminComms.shared.retry')}
            </Button>
          )}
          {canCancel(r) && (
            <Button size="sm" variant="ghost" disabled={!online} onClick={() => setCancelling(r)} leftIcon={<Ban aria-hidden className="size-4" />}>{t('common.cancel')}</Button>
          )}
        </div>
      ),
    },
  ];

  return (
    <div>
      <FilterBar
        search={{ value: search, onChange: (v) => setParam('q', v), placeholder: t('adminComms.outbox.searchPlaceholder'), label: t('adminComms.outbox.searchLabel') }}
        activeCount={activeCount}
        onClear={clearFilters}
      >
        <Select aria-label={t('adminComms.shared.channel')} className="sm:w-36" value={channel} onChange={(e) => setParam('channel', e.target.value)}
          options={[{ value: 'all', label: t('adminComms.outbox.allChannels') }, { value: 'whatsapp', label: t('adminComms.shared.whatsapp') }, { value: 'email', label: t('adminComms.shared.email') }]} />
        <Select aria-label={t('adminComms.shared.status')} className="sm:w-40" value={status} onChange={(e) => setParam('status', e.target.value)}
          options={[{ value: 'all', label: t('adminComms.outbox.allStatuses') }, ...OUTBOX_STATUSES.map((value) => ({ value, label: outboxStatusLabel(value) }))]} />
        <Select aria-label={t('adminComms.outbox.failureType')} className="sm:w-44" value={failure} onChange={(e) => setParam('failure', e.target.value)}
          options={FAILURE_OPTIONS.map((value) => ({ value, label: value === 'all' ? t('adminComms.failure.any') : failureKindLabel(value) }))} />
        <Select aria-label={t('adminComms.outbox.category')} className="sm:w-56" value={category} onChange={(e) => setParam('category', e.target.value)}
          options={[{ value: 'all', label: t('adminComms.outbox.allCategories') }, ...TEMPLATE_KEYS.map((k) => ({ value: k.category, label: categoryLabel(k.category) }))]} />
        <DateInput aria-label={t('adminComms.outbox.from')} className="sm:w-40" value={from} max={to || undefined} onChange={(e) => setParam('from', e.target.value)} />
        <DateInput aria-label={t('adminComms.outbox.to')} className="sm:w-40" value={to} min={from || undefined} onChange={(e) => setParam('to', e.target.value)} />
      </FilterBar>

      {memberId && (
        <Notice tone="info" className="mb-3" action={<Button size="sm" variant="secondary" onClick={() => setParam('member_id', '')}>{t('adminComms.outbox.showAllMembers')}</Button>}>
          <T k="adminComms.outbox.showingFor" values={{ member: memberLabel ? <>{memberLabel.member_name} <span className="tabular">({memberLabel.member_code})</span></> : t('adminComms.outbox.oneMember') }} />
        </Notice>
      )}

      <DataTable
        caption={t('adminComms.outbox.caption')}
        columns={columns}
        rows={rows}
        getRowId={(r) => r.id}
        loading={q.isPending}
        error={q.isError ? q.error : undefined}
        onRetry={() => void q.refetch()}
        emptyTitle={activeCount ? t('adminComms.outbox.emptyFiltered') : t('adminComms.outbox.empty')}
        emptyDescription={activeCount ? t('adminComms.outbox.emptyFilteredHint') : t('adminComms.outbox.emptyHint')}
        pagination={{ page, pageSize: PAGE_SIZE, total: q.data?.total ?? 0, onPageChange: (p) => setParam('page', String(p)) }}
        onRowClick={(r) => setSelected(r)}
        dense
      />

      <AttemptsSheet item={selected} onClose={() => setSelected(null)} />

      <ConfirmDialog
        open={Boolean(cancelling)}
        onOpenChange={(open) => { if (!open) setCancelling(null); }}
        destructive
        title={t('adminComms.outbox.cancelTitle')}
        description={t('adminComms.outbox.cancelDescription')}
        confirmLabel={t('adminComms.outbox.cancelConfirm')}
        cancelLabel={t('adminComms.outbox.keep')}
        reasonLabel={t('adminComms.outbox.cancelReason')}
        loading={cancel.isPending}
        onConfirm={async (reason) => {
          if (!cancelling) return;
          try {
            await cancel.mutateAsync({ id: cancelling.id, reason });
          } catch (error) {
            toast.error(t('adminComms.outbox.cancelFailed'), { description: userMessageForError(error) });
            throw error;
          }
        }}
      >
        {cancelling && (
          <DescriptionList columns={1} items={[
            { label: t('adminComms.shared.member'), value: `${cancelling.member_name ?? '—'} (${cancelling.member_code ?? ''})` },
            { label: t('adminComms.shared.message'), value: categoryLabel(cancelling.category) },
            { label: t('adminComms.shared.scheduled'), value: <span className="tabular">{formatDateTime(cancelling.scheduled_at)}</span> },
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
  const t = useT();
  return (
    <Sheet open={Boolean(item)} onOpenChange={(open) => { if (!open) onClose(); }} title={t('adminComms.outbox.detailsTitle')} description={item ? `${item.member_name ?? ''} · ${categoryLabel(item.category)}` : undefined}>
      {item && (
        <div className="space-y-5 px-5 pb-6">
          <DescriptionList columns={2} items={[
            { label: t('adminComms.shared.status'), value: <StatusChip status={item.status} kind="reminder" label={outboxStatusLabel(item.status)} /> },
            { label: t('adminComms.shared.channel'), value: item.channel === 'whatsapp' ? t('adminComms.shared.whatsapp') : t('adminComms.shared.email') },
            { label: t('adminComms.shared.scheduled'), value: <span className="tabular">{formatDateTime(item.scheduled_at)}</span> },
            { label: t('adminComms.outbox.sent'), value: <span className="tabular">{formatDateTime(item.sent_at)}</span> },
            { label: t('adminComms.outbox.delivered'), value: <span className="tabular">{formatDateTime(item.delivered_at)}</span> },
            { label: t('adminComms.outbox.attempts'), value: <span className="tabular">{t('adminComms.outbox.attemptsOf', { attempts: item.attempts, max: item.max_attempts })}</span> },
            ...(item.status === 'failed' ? [{ label: t('adminComms.outbox.failureType'), value: failureKindLabel(failureKind(item)) }] : []),
            ...(item.next_attempt_at ? [{ label: t('adminComms.outbox.nextAttempt'), value: <span className="tabular">{formatDateTime(item.next_attempt_at)}</span> }] : []),
            { label: t('adminComms.outbox.template'), value: item.template_key },
            { label: t('adminComms.outbox.billingCycle'), value: <span className="tabular">{item.cycle_key}</span> },
          ]} />
          {item.status === 'cancelled' && item.cancel_reason && <Notice tone="info" title={t('adminComms.outbox.cancelledTitle')}>{item.cancel_reason}</Notice>}
          {item.last_error && <Notice tone="danger" title={t('adminComms.outbox.lastError')}>{item.last_error_code ? <span className="tabular">{item.last_error_code}: </span> : null}{item.last_error}</Notice>}
          {blocked && <Notice tone="warn" title={t('adminComms.outbox.retryUnavailable')}>{blocked}</Notice>}
          <section>
            <h3 className="mb-2 font-display text-base font-semibold text-fg">{t('adminComms.outbox.deliveryAttempts')}</h3>
            {q.isPending ? <LoadingState label={t('adminComms.outbox.loadingAttempts')} /> : q.isError ? (
              <ErrorState compact error={q.error} onRetry={() => void q.refetch()} retrying={q.isRefetching} />
            ) : q.data.length === 0 ? (
              <EmptyState compact title={t('adminComms.outbox.noAttempts')} description={t('adminComms.outbox.noAttemptsHint')} />
            ) : (
              <ol className="space-y-2">
                {q.data.map((a) => (
                  <li key={a.id} className="rounded-2xl border border-line p-3 text-sm">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold text-fg">{t('adminComms.outbox.attemptN', { n: a.attempt_number })}</span>
                      <span className="tabular text-xs text-muted">{formatDateTime(a.attempted_at)}</span>
                    </div>
                    <div className="mt-1 text-muted">{a.provider} · {a.result}</div>
                    {a.provider_message_id && <div className="tabular mt-1 break-all text-xs text-muted">{t('adminComms.outbox.providerId', { id: a.provider_message_id })}</div>}
                    {(a.error_code || a.error_message) && <div className="mt-1 text-xs text-danger-fg">{[a.error_code, a.error_message].filter(Boolean).join(' — ')}</div>}
                  </li>
                ))}
              </ol>
            )}
          </section>
          <p className="text-xs text-muted">{t('adminComms.outbox.contentNote')}</p>
        </div>
      )}
    </Sheet>
  );
}
