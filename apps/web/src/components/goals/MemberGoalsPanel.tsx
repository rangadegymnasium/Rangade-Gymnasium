import { useQuery } from '@tanstack/react-query';
import { api } from '@/lib/api/client';
import { ErrorState, LoadingState } from '@/components/ui';
import { useT } from '@/lib/i18n';
import { GoalsReadOnlyList, goalKeys } from '@/pages/member/goals/goal-ui';

/**
 * Read-only list of a member's fitness goals for admin and staff (api.goals.forMember, section 11.11).
 * Weight goals are health information: without the health_access permission they are hidden and counted.
 */
export function MemberGoalsPanel({ memberId }: { memberId: string }) {
  const t = useT();
  const query = useQuery({ queryKey: goalKeys.member(memberId), queryFn: () => api.goals.forMember(memberId) });
  if (query.isPending) return <LoadingState label={t('member.goals.loading')} variant="list" />;
  if (query.isError) {
    return <ErrorState compact error={query.error} title={t('member.goals.loadError')} onRetry={() => void query.refetch()} retrying={query.isRefetching} />;
  }
  return <GoalsReadOnlyList goals={query.data.goals} hiddenCount={query.data.hidden_count} />;
}
