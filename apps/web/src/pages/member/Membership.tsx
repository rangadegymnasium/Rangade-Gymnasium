import { useQuery } from '@tanstack/react-query';
import { api } from '@/lib/api/client';
import { formatINR } from '@/lib/money';
import { formatDate } from '@/lib/dates';
import { PageTitle, Card, Empty } from '@/components/ui';

export default function MemberMembership() {
  const { data } = useQuery({ queryKey: ['portal-memberships'], queryFn: () => api.memberPortal.membershipHistory() });
  return (
    <div>
      <PageTitle title="Membership" subtitle="Your membership history" />
      <Card>
        {!data?.length ? <Empty message="No memberships." /> : (
          <div className="space-y-2">
            {data.map((m) => (
              <div key={m.id} className="rounded-xl border border-surface-line p-3 text-sm">
                <div className="font-medium">{m.plan_name}</div>
                <div className="text-muted">{formatDate(m.start_date)} → {formatDate(m.end_date)} · {m.effective_status}</div>
                <div className="text-muted">{formatINR(m.total_minor)} · paid {formatINR(m.paid_minor)} · balance {formatINR(m.outstanding_minor)}</div>
              </div>
            ))}
          </div>
        )}
      </Card>
    </div>
  );
}
