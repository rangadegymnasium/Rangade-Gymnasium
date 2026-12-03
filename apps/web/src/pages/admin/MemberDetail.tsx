import { useParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { api } from '@/lib/api/client';
import { formatINR } from '@/lib/money';
import { formatDate, formatDateTime } from '@/lib/dates';
import { PageTitle, Card } from '@/components/ui';

export default function AdminMemberDetail() {
  const { id } = useParams();
  const { data } = useQuery({ queryKey: ['member', id], queryFn: () => api.members.get(id!) });

  if (!data) return <div className="text-adminmuted">Loading…</div>;

  return (
    <div>
      <PageTitle title={data.full_name} subtitle={data.member_code} />
      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <h2 className="mb-2 font-display text-lg font-bold">Profile</h2>
          <dl className="space-y-1 text-sm">
            <div className="flex justify-between"><dt className="text-adminmuted">Phone</dt><dd>{data.phone}</dd></div>
            <div className="flex justify-between"><dt className="text-adminmuted">Email</dt><dd>{data.email ?? '—'}</dd></div>
            <div className="flex justify-between"><dt className="text-adminmuted">Status</dt><dd>{data.status}</dd></div>
            <div className="flex justify-between"><dt className="text-adminmuted">Joined</dt><dd>{formatDate(data.joined_on)}</dd></div>
            <div className="flex justify-between"><dt className="text-adminmuted">Emergency</dt><dd>{data.emergency_contact_name} · {data.emergency_contact_phone}</dd></div>
            <div className="flex justify-between"><dt className="text-adminmuted">Outstanding</dt><dd>{formatINR(data.outstanding_minor)}</dd></div>
            <div className="flex justify-between"><dt className="text-adminmuted">Total paid</dt><dd>{formatINR(data.total_paid_minor)}</dd></div>
          </dl>
        </Card>
        <Card>
          <h2 className="mb-2 font-display text-lg font-bold">Current membership</h2>
          {data.current_membership ? (
            <dl className="space-y-1 text-sm">
              <div className="flex justify-between"><dt className="text-adminmuted">Plan</dt><dd>{data.current_membership.plan_name}</dd></div>
              <div className="flex justify-between"><dt className="text-adminmuted">Start</dt><dd>{formatDate(data.current_membership.start_date)}</dd></div>
              <div className="flex justify-between"><dt className="text-adminmuted">End</dt><dd>{formatDate(data.current_membership.end_date)}</dd></div>
              <div className="flex justify-between"><dt className="text-adminmuted">Due</dt><dd>{formatDate(data.current_membership.due_date)}</dd></div>
              <div className="flex justify-between"><dt className="text-adminmuted">Status</dt><dd>{data.current_membership.effective_status}</dd></div>
              <div className="flex justify-between"><dt className="text-adminmuted">Paid</dt><dd>{formatINR(data.current_membership.paid_minor)}</dd></div>
              <div className="flex justify-between"><dt className="text-adminmuted">Balance</dt><dd>{formatINR(data.current_membership.outstanding_minor)}</dd></div>
            </dl>
          ) : <div className="text-sm text-adminmuted">No active membership.</div>}
        </Card>
      </div>

      <Card className="mt-4">
        <h2 className="mb-2 font-display text-lg font-bold">Memberships</h2>
        <div className="space-y-2">
          {data.memberships.map((m) => (
            <div key={m.id} className="flex justify-between border-b border-adminline/60 py-2 text-sm">
              <div>{m.plan_name} · {formatDate(m.start_date)} → {formatDate(m.end_date)}</div>
              <div>{formatINR(m.total_minor)} · {m.status}</div>
            </div>
          ))}
        </div>
      </Card>

      <Card className="mt-4">
        <h2 className="mb-2 font-display text-lg font-bold">Payments</h2>
        <div className="space-y-2">
          {data.payments.map((p) => (
            <div key={p.id} className="flex justify-between border-b border-adminline/60 py-2 text-sm">
              <div>{formatDateTime(p.received_at)} · {p.mode} · {p.receipt_no}</div>
              <div>{formatINR(p.amount_minor)} · {p.status}</div>
            </div>
          ))}
          {!data.payments.length && <div className="text-sm text-adminmuted">No payments.</div>}
        </div>
      </Card>

      <Card className="mt-4">
        <h2 className="mb-2 font-display text-lg font-bold">Invoices</h2>
        <div className="space-y-2">
          {data.invoices.map((inv) => (
            <div key={inv.id} className="flex justify-between border-b border-adminline/60 py-2 text-sm">
              <div>{inv.invoice_no} · {formatDate(inv.invoice_date)}</div>
              <div>{formatINR(inv.total_minor)} · {inv.status} · balance {formatINR(inv.balance_minor)}</div>
            </div>
          ))}
          {!data.invoices.length && <div className="text-sm text-adminmuted">No invoices.</div>}
        </div>
      </Card>
    </div>
  );
}
