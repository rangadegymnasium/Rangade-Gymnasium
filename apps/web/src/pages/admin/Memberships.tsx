import { useState } from 'react';
import { useQuery, keepPreviousData } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { Plus } from 'lucide-react';
import { api } from '@/lib/api/client';
import { formatINR } from '@/lib/money';
import { formatDate } from '@/lib/dates';
import {
  Button,
  DataTable,
  FilterBar,
  ListItem,
  PageHeader,
  PermissionDenied,
  Select,
  StatusChip,
  Tabs,
  type DataTableColumn,
} from '@/components/ui';
import type { Membership, MembershipStatus } from '@/types/domain';
import { useDebouncedUrlSearch, usePermissions, useUrlFilters } from './finance/shared';
import { PlanCatalogue } from './finance/PlanCatalogue';
import {
  ExtendDialog,
  FreezeDialog,
  HoldDialog,
  MembershipPeriodDialog,
  MembershipSheet,
  type MembershipAction,
} from './finance/MembershipDialogs';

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

export default function AdminMemberships() {
  const perms = usePermissions();
  const { values, set } = useUrlFilters({ tab: 'periods', q: '', status: 'all', page: '1', new: '' });
  const [search, setSearch] = useDebouncedUrlSearch(values.q, (q) => set({ q }));
  const page = Math.max(1, Number(values.page) || 1);
  const activeCount = (values.q ? 1 : 0) + (values.status !== 'all' ? 1 : 0);
  const reset = () => set({ q: '', status: 'all' });

  const [selected, setSelected] = useState<Membership | null>(null);
  const [action, setAction] = useState<{ kind: MembershipAction; membership: Membership } | null>(null);
  const creating = values.new === '1';

  const list = useQuery({
    queryKey: ['memberships', 'list', values.q, values.status, page],
    queryFn: () => api.memberships.list({ search: values.q || undefined, status: values.status === 'all' ? undefined : values.status, page, page_size: PAGE_SIZE }),
    placeholderData: keepPreviousData,
    enabled: values.tab === 'periods',
  });
  // Plan details (freeze rules) for the freeze dialog.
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
        actions={values.tab === 'periods'
          ? <Button leftIcon={<Plus aria-hidden className="size-4" />} onClick={() => set({ new: '1' })}>New membership</Button>
          : undefined}
      />
      <Tabs
        label="Membership sections"
        value={values.tab}
        onValueChange={(tab) => set({ tab })}
        items={[{ value: 'periods', label: 'Membership periods' }, { value: 'plans', label: 'Plan catalogue' }]}
        className="mb-4"
      />

      {values.tab === 'plans' ? (
        <PlanCatalogue canManage={perms.isAdmin} />
      ) : (
        <div className="space-y-4">
          <FilterBar
            search={{ value: search, onChange: setSearch, placeholder: 'Member name, mobile or ID', label: 'Search memberships' }}
            activeCount={activeCount}
            onClear={() => { reset(); setSearch(''); }}
          >
            <Select aria-label="Membership status" value={values.status} onChange={(e) => set({ status: e.target.value })} className="sm:w-48"
              options={[{ value: 'all', label: 'All statuses' }, ...STATUS_OPTIONS]} />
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

      {creating && <MembershipPeriodDialog onClose={() => set({ new: '' })} />}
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
    </div>
  );
}
