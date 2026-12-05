import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient, keepPreviousData } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { Plus } from 'lucide-react';
import { api } from '@/lib/api/client';
import { formatINR } from '@/lib/money';
import { formatDate, gymToday } from '@/lib/dates';
import {
  Button,
  DataTable,
  DateInput,
  FilterBar,
  ListItem,
  PageHeader,
  PermissionDenied,
  Select,
  StatusChip,
  Tabs,
  notify,
  type DataTableColumn,
} from '@/components/ui';
import type { Membership, MembershipStatus, Task } from '@/types/domain';
import { errorText, useDebouncedUrlSearch, usePermissions, useUrlFilters } from './finance/shared';
import { PlanCatalogue } from './finance/PlanCatalogue';
import {
  ExtendDialog,
  FreezeDialog,
  HoldDialog,
  MembershipPeriodDialog,
  MembershipSheet,
  type MembershipAction,
} from './finance/MembershipDialogs';
import { ChangeDatesDialog } from './finance/ChangeDatesDialog';

const PAGE_SIZE = 25;

const STATUS_OPTIONS: Array<{ value: MembershipStatus; label: string }> = [
  { value: 'active', label: 'Active' },
  { value: 'expiring_soon', label: 'Expiring soon' },
  { value: 'expired', label: 'Expired' },
  { value: 'upcoming', label: 'Upcoming' },
  { value: 'frozen', label: 'Frozen' },
  { value: 'on_hold', label: 'On hold' },
  { value: 'cancelled', label: 'Cancelled' },
];

function daysLabel(m: Membership) {
  const s = m.effective_status ?? m.status;
  if (m.days_remaining === null || s === 'cancelled') return null;
  if (m.days_remaining < 0) return `${Math.abs(m.days_remaining)} day(s) ago`;
  if (m.days_remaining === 0) return 'Ends today';
  return `${m.days_remaining} day(s) left`;
}

const TAB_ALIASES: Record<string, string> = { 'follow-ups': 'followups', follow_ups: 'followups' };
const OPEN_TASK_STATUSES = new Set<Task['status']>(['open', 'in_progress', 'escalated']);

export default function AdminMemberships() {
  const perms = usePermissions();
  const { values, set } = useUrlFilters({ tab: 'periods', q: '', status: 'all', plan: '', end_from: '', end_to: '', page: '1', new: '', action: '' });
  const [search, setSearch] = useDebouncedUrlSearch(values.q, (q) => set({ q }));
  const page = Math.max(1, Number(values.page) || 1);
  const tab = TAB_ALIASES[values.tab] ?? values.tab;
  const activeCount = [values.q, values.plan, values.end_from, values.end_to].filter(Boolean).length + (values.status !== 'all' ? 1 : 0);
  const reset = () => set({ q: '', status: 'all', plan: '', end_from: '', end_to: '' });

  const [selected, setSelected] = useState<Membership | null>(null);
  const [action, setAction] = useState<{ kind: MembershipAction; membership: Membership } | null>(null);
  // Dashboard quick action uses `?action=new`; older links use `?new=1`.
  const creating = values.new === '1' || values.action === 'new';
  const closeCreate = () => set({ new: '', action: '' });

  // `?tab=follow-ups` is normalised once so tabs and links agree.
  useEffect(() => {
    if (tab !== values.tab) set({ tab });
  }, [tab, values.tab, set]);

  const filters = {
    search: values.q || undefined,
    status: values.status === 'all' ? undefined : values.status,
    plan_id: values.plan || undefined,
    end_date_from: values.end_from || undefined,
    end_date_to: values.end_to || undefined,
  };
  const list = useQuery({
    queryKey: ['memberships', 'list', filters, page],
    queryFn: () => api.memberships.list({ ...filters, page, page_size: PAGE_SIZE }),
    placeholderData: keepPreviousData,
    enabled: tab === 'periods' && perms.isAdmin,
  });
  // Plan details (freeze rules) for the freeze dialog and the plan filter.
  const plans = useQuery({ queryKey: ['plans', 'catalogue', true], queryFn: () => api.plans.list(true), staleTime: 60_000 });

  if (!perms.isAdmin) {
    return <PermissionDenied description="Memberships and plans are managed by the gym administrator." backTo="/" />;
  }

  const columns: DataTableColumn<Membership>[] = [
    {
      id: 'member', header: 'Member',
      cell: (m) => (
        <div className="min-w-0">
          <Link to={`/admin/members/${m.member_id}`} onClick={(e) => e.stopPropagation()} className="font-medium text-fg hover:underline">{m.member_name ?? '—'}</Link>
          <div className="text-xs text-muted tabular">{m.member_code}</div>
        </div>
      ),
    },
    { id: 'plan', header: 'Plan', hideBelow: 'md', cell: (m) => m.plan_name },
    { id: 'period', header: 'Period', cell: (m) => <span className="whitespace-nowrap tabular">{formatDate(m.start_date)} – {formatDate(m.end_date)}</span> },
    { id: 'due', header: 'Fee due', hideBelow: 'lg', cell: (m) => <span className="tabular">{formatDate(m.due_date)}</span> },
    {
      id: 'status', header: 'Status',
      cell: (m) => (
        <div className="flex flex-col items-start gap-1">
          <StatusChip status={m.effective_status ?? m.status} kind="membership" />
          {daysLabel(m) && <span className="text-xs text-muted tabular">{daysLabel(m)}</span>}
        </div>
      ),
    },
    { id: 'total', header: 'Total', numeric: true, hideBelow: 'lg', cell: (m) => formatINR(m.total_minor) },
    { id: 'paid', header: 'Paid', numeric: true, hideBelow: 'xl', cell: (m) => formatINR(m.paid_minor) },
    {
      id: 'balance', header: 'Balance', numeric: true,
      cell: (m) => m.outstanding_minor > 0
        ? <span className="font-semibold text-warn-fg">{formatINR(m.outstanding_minor)}</span>
        : <StatusChip status="paid" kind="payment" />,
    },
    {
      id: 'actions', header: <span className="sr-only">Actions</span>, align: 'right',
      cell: (m) => (
        <Button size="sm" variant="ghost" onClick={(e) => { e.stopPropagation(); setSelected(m); }} aria-label={`Manage membership for ${m.member_name ?? ''}`}>Manage</Button>
      ),
    },
  ];

  const planFor = (m: Membership) => plans.data?.find((p) => p.id === m.plan_id);

  return (
    <div>
      <PageHeader
        title="Memberships"
        description="Plans, membership periods, renewals and approved exceptions"
        actions={tab === 'periods'
          ? <Button leftIcon={<Plus aria-hidden className="size-4" />} onClick={() => set({ new: '1' })}>New membership</Button>
          : undefined}
      />
      <Tabs
        label="Membership sections"
        value={tab}
        onValueChange={(next) => set({ tab: next })}
        items={[
          { value: 'periods', label: 'Membership periods' },
          { value: 'followups', label: 'Renewal follow-ups' },
          { value: 'plans', label: 'Plan catalogue' },
        ]}
        className="mb-4"
      />

      {tab === 'plans' ? (
        <PlanCatalogue canManage={perms.isAdmin} />
      ) : tab === 'followups' ? (
        <RenewalFollowUps />
      ) : (
        <div className="space-y-4">
          <FilterBar
            search={{ value: search, onChange: setSearch, placeholder: 'Member name, mobile or ID', label: 'Search memberships' }}
            activeCount={activeCount}
            onClear={() => { reset(); setSearch(''); }}
          >
            <Select aria-label="Membership status" value={values.status} onChange={(e) => set({ status: e.target.value })} className="sm:w-48"
              options={[{ value: 'all', label: 'All statuses' }, ...STATUS_OPTIONS]} />
            <Select aria-label="Plan" value={values.plan} onChange={(e) => set({ plan: e.target.value })} className="sm:w-48"
              options={[{ value: '', label: 'All plans' }, ...(plans.data ?? []).map((p) => ({ value: p.id, label: p.is_active ? p.name : `${p.name} (inactive)` }))]} />
            <DateInput aria-label="Ends on or after" value={values.end_from} max={values.end_to || undefined} onChange={(e) => set({ end_from: e.target.value })} className="sm:w-40" />
            <DateInput aria-label="Ends on or before" value={values.end_to} min={values.end_from || undefined} onChange={(e) => set({ end_to: e.target.value })} className="sm:w-40" />
          </FilterBar>
          <DataTable
            caption="Membership periods"
            columns={columns}
            rows={list.data?.rows}
            getRowId={(m) => m.id}
            loading={list.isPending}
            error={list.error}
            onRetry={() => void list.refetch()}
            onRowClick={(m) => setSelected(m)}
            emptyTitle={activeCount > 0 ? 'No memberships match these filters' : 'No memberships yet'}
            emptyDescription={activeCount > 0 ? 'Try clearing the filters.' : 'Assign a plan to a member to start their first membership period.'}
            emptyAction={activeCount > 0 ? <Button variant="secondary" onClick={() => { reset(); setSearch(''); }}>Clear filters</Button> : <Button onClick={() => set({ new: '1' })}>New membership</Button>}
            pagination={{ page, pageSize: PAGE_SIZE, total: list.data?.total ?? 0, onPageChange: (p) => set({ page: String(p) }) }}
            renderMobileRow={(m) => (
              <ListItem
                title={m.member_name ?? '—'}
                subtitle={<span className="tabular">{m.plan_name} · ends {formatDate(m.end_date)}{m.outstanding_minor > 0 ? ` · due ${formatINR(m.outstanding_minor)}` : ''}</span>}
                trailing={<StatusChip status={m.effective_status ?? m.status} kind="membership" />}
                onClick={() => setSelected(m)}
              />
            )}
          />
        </div>
      )}

      {creating && <MembershipPeriodDialog onClose={closeCreate} />}
      {selected && !action && (
        <MembershipSheet
          membership={selected}
          onClose={() => setSelected(null)}
          onAction={(kind) => setAction({ kind, membership: selected })}
        />
      )}
      {action?.kind === 'renew' && <MembershipPeriodDialog renewFrom={action.membership} onClose={() => { setAction(null); setSelected(null); }} />}
      {action?.kind === 'freeze' && <FreezeDialog membership={action.membership} plan={planFor(action.membership)} onClose={() => { setAction(null); setSelected(null); }} />}
      {action?.kind === 'extend' && <ExtendDialog membership={action.membership} onClose={() => { setAction(null); setSelected(null); }} />}
      {action?.kind === 'hold' && <HoldDialog membership={action.membership} onClose={() => { setAction(null); setSelected(null); }} />}
      {action?.kind === 'dates' && (
        <ChangeDatesDialog open membership={action.membership} onOpenChange={(o) => { if (!o) { setAction(null); setSelected(null); } }} />
      )}
    </div>
  );
}

/** Open renewal follow-up tasks (created by the scheduler for expiring/expired members). */
function RenewalFollowUps() {
  const qc = useQueryClient();
  const today = gymToday();
  const tasks = useQuery({
    queryKey: ['tasks', 'renewal-follow-ups'],
    // Open work only (closed follow-ups are filtered out below anyway); the server caps the list.
    queryFn: () => api.tasks.list({ status: 'active', task_type: 'renewal_follow_up', limit: 1000 }),
  });
  const complete = useMutation({
    mutationFn: (id: string) => api.tasks.updateStatus(id, 'completed'),
    meta: { silentError: true },
    onSuccess: () => {
      notify.success('Follow-up marked done');
      void qc.invalidateQueries({ queryKey: ['tasks'] });
      void qc.invalidateQueries({ queryKey: ['dashboard'] });
    },
    onError: (error) => notify.error('Couldn’t update the follow-up', errorText(error)),
  });
  const rows = (tasks.data ?? []).filter((t) => OPEN_TASK_STATUSES.has(t.status)).sort((a, b) => a.due_date.localeCompare(b.due_date));

  const columns: DataTableColumn<Task>[] = [
    {
      id: 'member', header: 'Member',
      cell: (t) => (
        <div className="min-w-0">
          <Link to={`/admin/members/${t.member_id}`} className="font-medium text-fg hover:underline">{t.member_name ?? '—'}</Link>
          <div className="text-xs text-muted tabular">{t.member_code}</div>
        </div>
      ),
    },
    { id: 'title', header: 'Follow-up', hideBelow: 'md', cell: (t) => <span className="line-clamp-2">{t.title}</span> },
    {
      id: 'due', header: 'Due',
      cell: (t) => <span className={t.due_date < today ? 'tabular font-semibold text-danger-fg' : 'tabular'}>{formatDate(t.due_date)}</span>,
    },
    { id: 'assignee', header: 'Assigned to', hideBelow: 'lg', cell: (t) => <span className="text-muted">{t.assignee_name ?? 'Unassigned'}</span> },
    { id: 'status', header: 'Status', cell: (t) => <StatusChip status={t.status} kind="task" /> },
    {
      id: 'actions', header: <span className="sr-only">Actions</span>, align: 'right',
      cell: (t) => (
        <Button size="sm" variant="secondary" loading={complete.isPending && complete.variables === t.id} disabled={complete.isPending}
          onClick={() => complete.mutate(t.id)}>Mark done</Button>
      ),
    },
  ];

  return (
    <DataTable
      caption="Renewal follow-ups"
      columns={columns}
      rows={tasks.data ? rows : undefined}
      getRowId={(t) => t.id}
      loading={tasks.isPending}
      error={tasks.error}
      onRetry={() => void tasks.refetch()}
      emptyTitle="No renewal follow-ups"
      emptyDescription="Follow-ups appear here when a membership is about to expire or has expired."
      pageSize={PAGE_SIZE}
      renderMobileRow={(t) => (
        <ListItem
          title={t.member_name ?? '—'}
          subtitle={<span className="tabular">{t.title} · due {formatDate(t.due_date)}</span>}
          trailing={<StatusChip status={t.status} kind="task" />}
        />
      )}
    />
  );
}
