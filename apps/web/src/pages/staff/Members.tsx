import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { Search, UserSearch } from 'lucide-react';
import { api } from '@/lib/api/client';
import { formatDate } from '@/lib/dates';
import { useDebouncedValue } from '@/hooks/useDebouncedValue';
import { Avatar, Card, EmptyState, ErrorState, LoadingState, PageHeader, PermissionDenied, SearchInput, StatusChip } from '@/components/ui';
import type { MemberListItem } from '@/types/domain';
import { staffKeys } from './shared';

const MIN_CHARS = 2;

/** Staff-safe projection: drop balances and anything financial before it reaches the cache/UI. */
export type StaffMemberRow = Pick<
  MemberListItem,
  'id' | 'member_code' | 'full_name' | 'phone' | 'status' | 'plan_name' | 'membership_status' | 'membership_end_date' | 'days_remaining'
>;

export function toStaffRow(m: MemberListItem): StaffMemberRow {
  return {
    id: m.id,
    member_code: m.member_code,
    full_name: m.full_name,
    phone: m.phone,
    status: m.status,
    plan_name: m.plan_name,
    membership_status: m.membership_status,
    membership_end_date: m.membership_end_date,
    days_remaining: m.days_remaining,
  };
}

export function memberSummaryPath(row: Pick<StaffMemberRow, 'id'>) {
  return `/staff/members/${row.id}`;
}

export default function StaffMembers() {
  const [params, setParams] = useSearchParams();
  const [term, setTerm] = useState(params.get('q') ?? '');
  const debounced = useDebouncedValue(term.trim(), 300);

  useEffect(() => {
    const next = new URLSearchParams(params);
    if (debounced) next.set('q', debounced);
    else next.delete('q');
    if (next.toString() !== params.toString()) setParams(next, { replace: true });
  }, [debounced, params, setParams]);

  const enabled = debounced.length >= MIN_CHARS;
  const query = useQuery({
    queryKey: staffKeys.memberSearch(debounced),
    queryFn: async () => {
      const page = await api.members.list({ search: debounced, page_size: 25, sort: 'name' });
      return { rows: page.rows.map(toStaffRow), total: page.total };
    },
    enabled,
    placeholderData: keepPreviousData,
  });

  return (
    <div className="mx-auto w-full max-w-3xl space-y-5">
      <PageHeader title="Members" description="Check membership status before granting access." />

      <div role="search">
        <SearchInput value={term} onChange={setTerm} label="Search members by name, mobile or member ID" placeholder="Name, mobile or member ID" autoFocus />
      </div>

      {!enabled ? (
        <EmptyState
          icon={<UserSearch />}
          title="Search for a member"
          description={term.trim().length > 0 ? 'Type at least 2 characters.' : 'Enter a name, a 10-digit mobile number or a member ID such as RG-0012.'}
        />
      ) : query.isPending ? (
        <LoadingState label="Searching members" />
      ) : query.isError ? (
        (query.error as { code?: string } | null)?.code === 'FORBIDDEN' ? (
          <PermissionDenied description="Your account can’t search members. Ask the gym owner if you need access." />
        ) : (
          <ErrorState error={query.error} onRetry={() => void query.refetch()} retrying={query.isRefetching} />
        )
      ) : query.data.rows.length === 0 ? (
        <EmptyState icon={<Search />} title="No members found" description="Check the spelling, mobile number or member ID. Only members you’re permitted to see are shown." />
      ) : (
        <section aria-label="Search results" aria-busy={query.isFetching || undefined}>
          <p className="mb-2 text-xs text-muted tabular" aria-live="polite">
            {query.data.total > query.data.rows.length
              ? `Showing ${query.data.rows.length} of ${query.data.total}. Refine your search to narrow it down.`
              : `${query.data.rows.length} ${query.data.rows.length === 1 ? 'member' : 'members'}`}
          </p>
          <Card padding="none" className="overflow-hidden rounded-3xl">
            <ul className="divide-y divide-line">
              {query.data.rows.map((m) => (
                <li key={m.id}>
                  <MemberRow member={m} />
                </li>
              ))}
            </ul>
          </Card>
        </section>
      )}
    </div>
  );
}

function MemberRow({ member: m }: { member: StaffMemberRow }) {
  const status = m.membership_status ?? (m.status === 'enquiry' ? 'enquiry' : 'no_membership');
  return (
    <Link
      to={memberSummaryPath(m)}
      className="focus-ring flex min-h-16 items-center gap-3 px-4 py-3 transition-colors hover:bg-surface-raised"
    >
      <Avatar name={m.full_name} />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[15px] font-semibold">{m.full_name}</span>
        <span className="mt-0.5 block truncate text-xs text-muted tabular">
          {m.member_code} · {m.phone}
        </span>
      </span>
      <span className="flex shrink-0 flex-col items-end gap-1">
        <StatusChip status={status} kind="membership" label={status === 'no_membership' ? 'No plan' : undefined} />
        <span className="text-xs text-muted tabular">{m.membership_end_date ? `Ends ${formatDate(m.membership_end_date, 'dd MMM yy')}` : '—'}</span>
      </span>
    </Link>
  );
}
