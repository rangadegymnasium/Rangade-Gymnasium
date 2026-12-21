import { useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { keepPreviousData, useMutation, useQuery } from '@tanstack/react-query';
import { Download, MessageCircle, UserPlus } from 'lucide-react';
import { api } from '@/lib/api/client';
import { useAuth } from '@/app/auth-context';
import { useDebouncedValue } from '@/hooks/useDebouncedValue';
import { formatINR } from '@/lib/money';
import { formatDate, relativeDaysLabel } from '@/lib/dates';
import { displayPhone } from '@/lib/phone';
import { GYM_FACTS } from '@/lib/gym-facts';
import { buildWhatsappLink, canSendWhatsapp, handleWhatsappLinkClick } from '@/lib/whatsapp';
import { userMessageForError } from '@/lib/api/errors';
import { useT } from '@/lib/i18n';
import { GradientButton } from '@/components/member-ui';
import {
  Avatar,
  Button,
  DataTable,
  DateInput,
  FilterBar,
  ListItem,
  PageHeader,
  Select,
  StatusChip,
  buttonStyles,
  toast,
  type DataTableColumn,
  type SortState,
} from '@/components/ui';
import type { MemberFilters, MemberListItem, MemberStatus } from '@/types/domain';
import { MEMBERSHIP_STATE_KEY, MEMBERSHIP_STATE_OPTIONS, MEMBER_STATUS_KEY, MEMBER_STATUS_OPTIONS, downloadText } from './members/shared';

const PAGE_SIZE = 25;
type ServerSort = NonNullable<MemberFilters['sort']>;
type MembershipState = NonNullable<MemberFilters['membership_state']>;

const SORT_BY_COLUMN: Record<string, ServerSort> = { name: 'name', expiry: 'expiry', outstanding: 'outstanding', joined: 'newest' };
const COLUMN_BY_SORT: Record<ServerSort, SortState> = {
  name: { id: 'name', direction: 'asc' },
  expiry: { id: 'expiry', direction: 'asc' },
  outstanding: { id: 'outstanding', direction: 'desc' },
  newest: { id: 'joined', direction: 'desc' },
};

const FILTER_KEYS = ['status', 'plan', 'membership', 'has_outstanding', 'joined_from', 'joined_to', 'expiry_from', 'expiry_to'] as const;

const BALANCE_OPTIONS = [
  { value: '1', labelKey: 'adminMembers.list.withBalance' },
  { value: '0', labelKey: 'adminMembers.list.noBalance' },
] as const;

/** Reads `?has_outstanding=1|0` (dashboard tiles); `?dues=1` is accepted as an older alias. */
function parseHasOutstanding(params: URLSearchParams): boolean | undefined {
  const raw = params.get('has_outstanding') ?? params.get('dues');
  if (raw === '1' || raw === 'true') return true;
  if (raw === '0' || raw === 'false') return false;
  return undefined;
}

function isMemberStatus(value: string | null): value is MemberStatus {
  return MEMBER_STATUS_OPTIONS.some((o) => o.value === value);
}
function isMembershipState(value: string | null): value is MembershipState {
  return MEMBERSHIP_STATE_OPTIONS.some((o) => o.value === value);
}
function isSort(value: string | null): value is ServerSort {
  return value === 'name' || value === 'expiry' || value === 'outstanding' || value === 'newest';
}

export default function AdminMembers() {
  const t = useT();
  const { user } = useAuth();
  const canExport = Boolean(user?.permissions.export_reports);
  const canWhatsapp = canSendWhatsapp(user);
  const [params, setParams] = useSearchParams();

  // The admin top bar navigates to ?q=; keep the box in local state and debounce into the URL.
  const urlQuery = params.get('q') ?? '';
  const [search, setSearch] = useState(urlQuery);
  const debouncedSearch = useDebouncedValue(search, 300);
  useEffect(() => setSearch(urlQuery), [urlQuery]);
  useEffect(() => {
    if (debouncedSearch === urlQuery) return;
    update({ q: debouncedSearch || null });
  }, [debouncedSearch]);

  const statusParam = params.get('status');
  const membershipParam = params.get('membership');
  const sortParam = params.get('sort');
  const page = Math.max(1, Number(params.get('page')) || 1);
  const hasOutstanding = parseHasOutstanding(params);

  const filters: MemberFilters = useMemo(
    () => ({
      search: urlQuery.trim() || undefined,
      status: isMemberStatus(statusParam) ? statusParam : 'all',
      plan_id: params.get('plan') || undefined,
      membership_state: isMembershipState(membershipParam) ? membershipParam : undefined,
      joined_from: params.get('joined_from') || undefined,
      joined_to: params.get('joined_to') || undefined,
      expiry_from: params.get('expiry_from') || undefined,
      expiry_to: params.get('expiry_to') || undefined,
      has_outstanding: hasOutstanding,
      sort: isSort(sortParam) ? sortParam : 'newest',
      page,
      page_size: PAGE_SIZE,
    }),
    [urlQuery, statusParam, membershipParam, sortParam, page, hasOutstanding, params],
  );

  const members = useQuery({
    queryKey: ['members', filters],
    queryFn: () => api.members.list(filters),
    placeholderData: keepPreviousData,
  });
  const plans = useQuery({ queryKey: ['plans', { includeInactive: true }], queryFn: () => api.plans.list(true) });

  function update(next: Record<string, string | null>, resetPage = true) {
    setParams(
      (prev) => {
        const out = new URLSearchParams(prev);
        for (const [key, value] of Object.entries(next)) {
          if (value) out.set(key, value);
          else out.delete(key);
        }
        if (resetPage && !('page' in next)) out.delete('page');
        return out;
      },
      { replace: true },
    );
  }

  function expiredRenewalMessage(member: MemberListItem): string {
    const renewUrl = `${GYM_FACTS.siteUrl}/member/buy`;
    if (member.plan_name && member.membership_end_date) {
      return `Hi ${member.full_name}, your ${member.plan_name} membership at ${GYM_FACTS.name} (${member.member_code}) ended on ${formatDate(member.membership_end_date)}. Please renew it when convenient to continue your workouts without interruption.\n\nRenew here: ${renewUrl}`;
    }
    return `Hi ${member.full_name}, your membership at ${GYM_FACTS.name} (${member.member_code}) has expired. Please renew it when convenient to continue your workouts.\n\nRenew here: ${renewUrl}`;
  }

  function ExpiredRenewalWhatsappAction({ member, compact = false }: { member: MemberListItem; compact?: boolean }) {
    const t = useT();
    const link = buildWhatsappLink(member.phone, expiredRenewalMessage(member));
    if (!link) return <span className="text-xs text-muted">{compact ? '' : t('adminMembers.list.invalidMobile')}</span>;
    const label = t('adminMembers.list.sendExpiredRenewal', { name: member.full_name });
    return (
      <a
        href={link.url}
        target="_blank"
        rel="noopener noreferrer"
        aria-label={label}
        title={label}
        onClick={(event) => handleWhatsappLinkClick(event, link.url)}
        className={buttonStyles({
          variant: 'ghost',
          size: 'sm',
        }) + ' size-10 shrink-0 rounded-full p-0 text-glow-mint hover:bg-mint/15 hover:text-glow-mint'}
      >
        <MessageCircle aria-hidden className="size-[18px]" />
      </a>
    );
  }

  const activeCount = FILTER_KEYS.filter((k) => params.get(k)).length + (params.get('dues') && !params.get('has_outstanding') ? 1 : 0) + (urlQuery ? 1 : 0);
  function clearAll() {
    setSearch('');
    setParams(new URLSearchParams(sortParam ? { sort: sortParam } : {}), { replace: true });
  }

  const exportCsv = useMutation({
    mutationFn: () =>
      api.reports.exportCsv('member_register', {
        status: filters.status !== 'all' ? filters.status : undefined,
        plan_id: filters.plan_id,
        from: filters.joined_from,
        to: filters.joined_to,
      }),
    onSuccess: (file) => {
      downloadText(file.content, file.filename);
      toast.success(t('adminMembers.list.exported'), { description: t('adminMembers.list.exportedDescription') });
    },
    onError: (error) => toast.error(t('adminMembers.list.exportFailed'), { description: userMessageForError(error) }),
  });

  const columns: DataTableColumn<MemberListItem>[] = [
    {
      id: 'name',
      header: t('adminMembers.list.columns.member'),
      sortable: true,
      cell: (r) => (
        <div className="flex items-center gap-3">
          <Avatar name={r.full_name} size="sm" />
          <div className="min-w-0">
            <Link to={`/admin/members/${r.id}`} className="block truncate font-semibold text-fg hover:underline" onClick={(e) => e.stopPropagation()}>
              {r.full_name}
            </Link>
            <div className="whitespace-nowrap text-xs tabular text-muted">{r.member_code}</div>
          </div>
        </div>
      ),
    },
    { id: 'mobile', header: t('adminMembers.list.columns.mobile'), hideBelow: 'lg', cell: (r) => <span className="tabular whitespace-nowrap">{displayPhone(r.phone)}</span> },
    { id: 'plan', header: t('adminMembers.list.columns.plan'), hideBelow: 'md', cell: (r) => r.plan_name ?? <span className="text-muted">{t('adminMembers.common.noPlan')}</span> },
    { id: 'status', header: t('adminMembers.list.columns.status'), cell: (r) => <StatusChip status={r.status} kind="member" /> },
    { id: 'joined', header: t('adminMembers.list.columns.joined'), sortable: true, hideBelow: 'xl', cell: (r) => <span className="tabular whitespace-nowrap">{formatDate(r.joined_on)}</span> },
    {
      id: 'expiry',
      header: t('adminMembers.list.columns.expiry'),
      sortable: true,
      hideBelow: 'md',
      cell: (r) =>
        r.membership_end_date ? (
          <div className="whitespace-nowrap">
            <div className="tabular">{formatDate(r.membership_end_date)}</div>
            <div className={`text-xs tabular ${r.days_remaining !== null && r.days_remaining < 0 ? 'text-danger-fg' : r.days_remaining !== null && r.days_remaining <= 7 ? 'text-warn-fg' : 'text-muted'}`}>
              {relativeDaysLabel(r.days_remaining)}
            </div>
          </div>
        ) : (
          <span className="text-muted">—</span>
        ),
    },
    {
      id: 'outstanding',
      header: t('adminMembers.list.columns.outstanding'),
      sortable: true,
      numeric: true,
      cell: (r) => <span className={r.outstanding_minor > 0 ? 'font-semibold text-danger-fg' : 'text-muted'}>{formatINR(r.outstanding_minor)}</span>,
    },
    ...(canWhatsapp
      ? [{
          id: 'whatsapp',
          header: t('adminMembers.list.columns.whatsapp'),
          numeric: true,
          hideBelow: 'md',
          cell: (r: MemberListItem) => r.status === 'expired' ? <ExpiredRenewalWhatsappAction member={r} /> : <span className="text-muted">—</span>,
        } satisfies DataTableColumn<MemberListItem>]
      : []),
  ];

  const sort = COLUMN_BY_SORT[filters.sort ?? 'newest'];
  function onSortChange(next: SortState | null) {
    // The server sorts in one fixed direction per key; clicking the active column returns to "newest first".
    const key = next && next.id !== sort.id ? SORT_BY_COLUMN[next.id] : undefined;
    update({ sort: key && key !== 'newest' ? key : null });
  }

  const statusOptions = MEMBER_STATUS_OPTIONS.map((o) => ({ value: o.value, label: t(MEMBER_STATUS_KEY[o.value]) }));
  const membershipOptions = MEMBERSHIP_STATE_OPTIONS.map((o) => ({ value: o.value, label: t(MEMBERSHIP_STATE_KEY[o.value]) }));
  const balanceOptions = BALANCE_OPTIONS.map((o) => ({ value: o.value, label: t(o.labelKey) }));
  const planOptions = (plans.data ?? []).map((p) => ({ value: p.id, label: p.is_active ? p.name : t('adminMembers.list.inactivePlan', { name: p.name }) }));

  return (
    <div>
      <PageHeader
        title={t('adminMembers.list.title')}
        description={t('adminMembers.list.description')}
        actions={
          <>
            {canExport && (
              <Button variant="secondary" leftIcon={<Download aria-hidden className="size-4" />} loading={exportCsv.isPending} loadingText={t('adminMembers.list.exporting')} onClick={() => exportCsv.mutate()}>
                {t('adminMembers.list.exportCsv')}
              </Button>
            )}
            <GradientButton to="/admin/members/new" className="min-h-11 w-auto px-5 text-sm [&>svg]:size-4">
              <UserPlus aria-hidden /> {t('adminMembers.common.registerMember')}
            </GradientButton>
          </>
        }
      />

      <FilterBar
        search={{ value: search, onChange: setSearch, placeholder: t('adminMembers.list.searchPlaceholder'), label: t('adminMembers.list.searchLabel') }}
        activeCount={activeCount}
        onClear={clearAll}
      >
        <Select aria-label={t('adminMembers.list.statusLabel')} value={filters.status === 'all' ? '' : filters.status} onChange={(e) => update({ status: e.target.value || null })} placeholder={t('adminMembers.list.allStatuses')} options={statusOptions} className="sm:w-44" />
        <Select aria-label={t('adminMembers.list.membershipLabel')} value={filters.membership_state ?? ''} onChange={(e) => update({ membership: e.target.value || null })} placeholder={t('adminMembers.list.anyMembership')} options={membershipOptions} className="sm:w-56" />
        <Select aria-label={t('adminMembers.list.balanceLabel')} value={hasOutstanding === undefined ? '' : hasOutstanding ? '1' : '0'} onChange={(e) => update({ has_outstanding: e.target.value || null, dues: null })} placeholder={t('adminMembers.list.anyBalance')} options={balanceOptions} className="sm:w-48" />
        <Select aria-label={t('adminMembers.list.planLabel')} value={filters.plan_id ?? ''} onChange={(e) => update({ plan: e.target.value || null })} placeholder={plans.isPending ? t('adminMembers.list.loadingPlans') : t('adminMembers.list.allPlans')} options={planOptions} className="sm:w-48" />
        <fieldset className="grid min-w-0 grid-cols-2 gap-2 sm:flex sm:items-end">
          <legend className="mb-1 text-xs font-medium text-muted">{t('adminMembers.list.joinedBetween')}</legend>
          <DateInput aria-label={t('adminMembers.list.joinedFrom')} value={filters.joined_from ?? ''} onChange={(e) => update({ joined_from: e.target.value || null })} className="sm:w-40" containerClassName="min-w-0" />
          <DateInput aria-label={t('adminMembers.list.joinedTo')} value={filters.joined_to ?? ''} min={filters.joined_from} onChange={(e) => update({ joined_to: e.target.value || null })} className="sm:w-40" containerClassName="min-w-0" />
        </fieldset>
        <fieldset className="grid min-w-0 grid-cols-2 gap-2 sm:flex sm:items-end">
          <legend className="mb-1 text-xs font-medium text-muted">{t('adminMembers.list.expiringBetween')}</legend>
          <DateInput aria-label={t('adminMembers.list.expiryFrom')} value={filters.expiry_from ?? ''} onChange={(e) => update({ expiry_from: e.target.value || null })} className="sm:w-40" containerClassName="min-w-0" />
          <DateInput aria-label={t('adminMembers.list.expiryTo')} value={filters.expiry_to ?? ''} min={filters.expiry_from} onChange={(e) => update({ expiry_to: e.target.value || null })} className="sm:w-40" containerClassName="min-w-0" />
        </fieldset>
      </FilterBar>

      <p className="sr-only" aria-live="polite">
        {members.data ? t('adminMembers.list.found', { count: members.data.total }) : ''}
      </p>

      <DataTable
        caption={t('adminMembers.list.caption')}
        columns={columns}
        rows={members.data?.rows}
        getRowId={(r) => r.id}
        loading={members.isPending}
        error={members.error}
        onRetry={() => void members.refetch()}
        sort={sort}
        onSortChange={onSortChange}
        pagination={{ page, pageSize: PAGE_SIZE, total: members.data?.total ?? 0, onPageChange: (p) => update({ page: p > 1 ? String(p) : null }, false) }}
        rowHref={(r) => `/admin/members/${r.id}`}
        emptyTitle={activeCount > 0 ? t('adminMembers.list.emptyFilteredTitle') : t('adminMembers.list.emptyTitle')}
        emptyDescription={activeCount > 0 ? t('adminMembers.list.emptyFilteredDescription') : t('adminMembers.list.emptyDescription')}
        emptyAction={
          activeCount > 0 ? (
            <Button variant="secondary" onClick={clearAll}>{t('common.clearFilters')}</Button>
          ) : (
            <Link to="/admin/members/new" className={buttonStyles({ variant: 'primary' })}>{t('adminMembers.common.registerMember')}</Link>
          )
        }
        renderMobileRow={(r) => (
          <ListItem
            to={`/admin/members/${r.id}`}
            leading={<Avatar name={r.full_name} size="sm" />}
            title={r.full_name}
            subtitle={<span className="tabular"><span className="whitespace-nowrap">{r.member_code}</span> · {r.plan_name ?? t('adminMembers.common.noPlan')}{r.membership_end_date ? ` · ${t('adminMembers.common.endsOn', { date: formatDate(r.membership_end_date) })}` : ''}</span>}
            trailing={
              r.status === 'expired' && canWhatsapp ? (
                <span className="flex items-center gap-2">
                  <ExpiredRenewalWhatsappAction member={r} compact />
                  <span className="flex flex-col items-end gap-1">
                    <StatusChip status={r.status} kind="member" />
                    {r.outstanding_minor > 0 && <span className="text-xs font-semibold tabular text-danger-fg">{formatINR(r.outstanding_minor)}</span>}
                  </span>
                </span>
              ) : (
                <span className="flex flex-col items-end gap-1">
                  <StatusChip status={r.status} kind="member" />
                  {r.outstanding_minor > 0 && <span className="text-xs font-semibold tabular text-danger-fg">{formatINR(r.outstanding_minor)}</span>}
                </span>
              )
            }
          />
        )}
      />
    </div>
  );
}
