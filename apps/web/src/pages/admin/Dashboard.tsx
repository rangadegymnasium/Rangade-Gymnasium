import { useQuery } from '@tanstack/react-query';
import { api } from '@/lib/api/client';
import { formatINR } from '@/lib/money';
import { PageTitle, StatCard, Card } from '@/components/ui';

export default function AdminDashboard() {
  const { data } = useQuery({ queryKey: ['dashboard'], queryFn: () => api.dashboard() });
  const t = data?.totals;
  return (
    <div>
      <PageTitle title="Dashboard" subtitle="Live gym position" />
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatCard label="Active members" value={t?.active_members ?? 0} />
        <StatCard label="Expiring soon" value={t?.expiring_memberships ?? 0} />
        <StatCard label="Expired" value={t?.expired_memberships ?? 0} />
        <StatCard label="Total members" value={t?.total_members ?? 0} />
        <StatCard label="Fees due" value={formatINR(t?.fees_due_minor ?? 0)} />
        <StatCard label="Outstanding" value={formatINR(t?.outstanding_minor ?? 0)} />
        <StatCard label="Collected this month" value={formatINR(t?.collected_this_month_minor ?? 0)} />
        <StatCard label="Staff present" value={`${t?.staff_present_today ?? 0}/${t?.staff_total ?? 0}`} />
      </div>
      <div className="mt-6 grid gap-4 lg:grid-cols-2">
        <Card>
          <h2 className="mb-3 font-display text-lg font-bold">Overdue members</h2>
          <div className="space-y-2">
            {(data?.overdue_members ?? []).slice(0, 8).map((m) => (
              <div key={m.member_id} className="flex items-center justify-between text-sm">
                <div>
                  <div className="font-medium">{m.member_name}</div>
                  <div className="text-xs text-adminmuted">{m.member_code} · {m.plan_name}</div>
                </div>
                <div className="text-right">
                  <div className="font-semibold">{formatINR(m.outstanding_minor)}</div>
                  <div className="text-xs text-danger">{m.days_overdue}d overdue</div>
                </div>
              </div>
            ))}
            {!data?.overdue_members?.length && <div className="text-sm text-adminmuted">No overdue members.</div>}
          </div>
        </Card>
        <Card>
          <h2 className="mb-3 font-display text-lg font-bold">Recent payments</h2>
          <div className="space-y-2">
            {(data?.recent_payments ?? []).slice(0, 8).map((p) => (
              <div key={p.id} className="flex items-center justify-between text-sm">
                <div>
                  <div className="font-medium">{p.member_name}</div>
                  <div className="text-xs text-adminmuted">{p.mode} · {p.receipt_no}</div>
                </div>
                <div className="font-semibold">{formatINR(p.amount_minor)}</div>
              </div>
            ))}
            {!data?.recent_payments?.length && <div className="text-sm text-adminmuted">No payments yet.</div>}
          </div>
        </Card>
      </div>
    </div>
  );
}
