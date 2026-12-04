import { useNavigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { QrCode, Wallet } from 'lucide-react';
import { api } from '@/lib/api/client';
import { formatDate, gymToday } from '@/lib/dates';
import { formatINR } from '@/lib/money';
import { Card, EmptyState, ErrorState, ListItem, LoadingState, Notice, PageHeader, SectionHeader } from '@/components/ui';
import { PlanCheckout, renewalStartHint } from '@/components/upi/plan-checkout';
import { UpiStatusChip, upiKeys } from '@/components/upi/upi-order-panel';
import { useUpiConfig } from '@/components/upi/use-upi-config';
import { usePortalSummary } from '../shared';

/** /member/buy: choose a plan, apply a coupon, create a UPI order. */
export default function MemberBuyMembership() {
  const navigate = useNavigate();
  const summary = usePortalSummary();
  const config = useUpiConfig();
  const orders = useQuery({ queryKey: upiKeys.list({ mine: true }), queryFn: () => api.upi.list({ page_size: 10 }) });

  const current = summary.data?.membership ?? null;
  const kind = current ? 'renewal' : 'new';
  const header = (
    <PageHeader
      title={kind === 'renewal' ? 'Renew membership' : 'Buy a membership'}
      description="Pay by UPI. The gym confirms your payment before your membership is updated."
      backTo="/member/membership"
      backLabel="Membership"
    />
  );

  if (summary.isPending || config.isPending) return <>{header}<LoadingState variant="detail" label="Loading plans" /></>;
  if (summary.isError) return <>{header}<ErrorState error={summary.error} onRetry={() => void summary.refetch()} retrying={summary.isRefetching} /></>;
  if (config.isError) return <>{header}<ErrorState error={config.error} onRetry={() => void config.refetch()} retrying={config.isRefetching} /></>;

  const openOrders = (orders.data?.rows ?? []).filter((order) => order.status === 'pending' || order.status === 'submitted');
  const recent = (orders.data?.rows ?? []).filter((order) => order.status !== 'pending' && order.status !== 'submitted').slice(0, 5);

  return (
    <div className="mx-auto w-full max-w-2xl space-y-6">
      {header}

      {openOrders.length > 0 && (
        <section aria-labelledby="open-upi-orders">
          <SectionHeader title={<span id="open-upi-orders">Your open UPI orders</span>} />
          <Card padding="none" className="overflow-hidden rounded-[28px]">
            <ul className="divide-y divide-line">
              {openOrders.map((order) => (
                <li key={order.id}>
                  <ListItem
                    to={`/member/upi/${order.id}`}
                    title={<>{order.plan_name} · <span className="tabular">{formatINR(order.amount_minor)}</span></>}
                    subtitle={<span className="tabular">{order.order_ref}</span>}
                    trailing={<UpiStatusChip status={order.status} />}
                  />
                </li>
              ))}
            </ul>
          </Card>
        </section>
      )}

      {!config.data.enabled ? (
        <Notice tone="info" icon={<Wallet />} title="Online payment is not available">
          Please pay at the front desk. The gym has not set up UPI payments in the app yet.
        </Notice>
      ) : (
        <Card className="rounded-[28px]">
          {current && (
            <p className="mb-4 text-sm text-muted">
              Current plan <span className="font-medium text-fg">{current.plan_name}</span>, ends <span className="tabular text-fg">{formatDate(current.end_date)}</span>.
            </p>
          )}
          <PlanCheckout
            kind={kind}
            startHint={kind === 'renewal' ? renewalStartHint(current?.end_date, gymToday()) : 'Your membership starts on the day you enter the payment’s UTR, once the gym verifies it.'}
            onCreated={(order) => navigate(`/member/upi/${order.id}`)}
          />
        </Card>
      )}

      {recent.length > 0 && (
        <section aria-labelledby="past-upi-orders">
          <SectionHeader title={<span id="past-upi-orders">Earlier UPI orders</span>} />
          <Card padding="none" className="overflow-hidden rounded-[28px]">
            <ul className="divide-y divide-line">
              {recent.map((order) => (
                <li key={order.id}>
                  <ListItem
                    to={`/member/upi/${order.id}`}
                    leading={<QrCode aria-hidden className="size-5 text-muted" />}
                    title={<>{order.plan_name} · <span className="tabular">{formatINR(order.amount_minor)}</span></>}
                    subtitle={<span className="tabular">{order.order_ref} · {formatDate(order.created_at)}</span>}
                    trailing={<UpiStatusChip status={order.status} />}
                  />
                </li>
              ))}
            </ul>
          </Card>
        </section>
      )}
      {orders.isError && <EmptyState compact title="Couldn’t load your UPI orders" description="Pull to refresh or try again later." />}
    </div>
  );
}
