import { useQuery } from '@tanstack/react-query';
import { api } from '@/lib/api/client';
import { useAuth } from '@/app/auth-context';
import { formatINR } from '@/lib/money';
import { formatDate } from '@/lib/dates';
import { PageTitle, Card, StatCard } from '@/components/ui';

export default function MemberHome() {
  const { user } = useAuth();
  const { data } = useQuery({ queryKey: ['portal-summary'], queryFn: () => api.memberPortal.summary() });
  const m = data?.membership;
  return (
    <div>
      <PageTitle title={`Hello, ${user?.display_name}`} subtitle="Your membership" />
      <div className="grid grid-cols-2 gap-3">
        <StatCard label="Status" value={m?.effective_status ?? '—'} />
        <StatCard label="Days remaining" value={data?.days_remaining ?? '—'} />
        <StatCard label="Ends" value={formatDate(m?.end_date)} />
        <StatCard label="Outstanding" value={formatINR(data?.outstanding_minor ?? 0)} />
      </div>
      <Card className="mt-4">
        <h2 className="mb-2 font-display text-lg font-bold">Plan</h2>
        {m ? (
          <div className="text-sm">
            <div>{m.plan_name}</div>
            <div className="text-muted">{formatDate(m.start_date)} → {formatDate(m.end_date)}</div>
          </div>
        ) : <div className="text-sm text-muted">No active membership.</div>}
      </Card>
      <Card className="mt-4">
        <h2 className="mb-2 font-display text-lg font-bold">Recent payments</h2>
        <div className="text-sm text-muted">{data?.recent_payment ? `${formatINR(data.recent_payment.amount_minor)} on ${formatDate(data.recent_payment.received_at)}` : 'No payments yet.'}</div>
      </Card>
    </div>
  );
}
