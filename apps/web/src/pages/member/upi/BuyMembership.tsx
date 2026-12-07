import { useNavigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { Hourglass, QrCode, Wallet } from 'lucide-react';
import { api } from '@/lib/api/client';
import { formatDate, gymToday } from '@/lib/dates';
import { formatINR } from '@/lib/money';
import { T, useT } from '@/lib/i18n';
import { Card, EmptyState, ErrorState, ListItem, LoadingState, Notice, PageHeader } from '@/components/ui';
import { SectionTitle } from '@/components/member-ui';
import { PlanCheckout, renewalStartHint } from '@/components/upi/plan-checkout';
import { UpiStatusChip, upiKeys } from '@/components/upi/upi-order-panel';
import { useUpiConfig } from '@/components/upi/use-upi-config';
import { usePortalSummary } from '../shared';

/** /member/buy: choose a plan, apply a coupon, create a UPI order. */
export default function MemberBuyMembership() {
  const t = useT();
  const navigate = useNavigate();
  const summary = usePortalSummary();
  const config = useUpiConfig();
  const orders = useQuery({ queryKey: upiKeys.list({ mine: true }), queryFn: () => api.upi.list({ page_size: 10 }) });

  const current = summary.data?.membership ?? null;
  const kind = current ? 'renewal' : 'new';
  const header = (
    <PageHeader
      title={kind === 'renewal' ? t('member.upi.renew') : t('member.upi.buy')}
      description={t('member.upi.buyDescription')}
      backTo="/member/membership"
      backLabel={t('member.membership.title')}
    />
  );

  if (summary.isPending || config.isPending) return <>{header}<LoadingState variant="detail" label={t('member.upi.loadingPlans')} /></>;
  if (summary.isError) return <>{header}<ErrorState error={summary.error} onRetry={() => void summary.refetch()} retrying={summary.isRefetching} /></>;
  if (config.isError) return <>{header}<ErrorState error={config.error} onRetry={() => void config.refetch()} retrying={config.isRefetching} /></>;

  const openOrders = (orders.data?.rows ?? []).filter((order) => order.status === 'pending' || order.status === 'submitted');
  const recent = (orders.data?.rows ?? []).filter((order) => order.status !== 'pending' && order.status !== 'submitted').slice(0, 5);

  return (
    <div className="mx-auto w-full max-w-2xl space-y-6">
      {header}

      {openOrders.length > 0 && (
        <section aria-labelledby="open-upi-orders">
          <SectionTitle id="open-upi-orders">{t('member.upi.openOrders')}</SectionTitle>
          <Card padding="none" className="overflow-hidden rounded-[28px] border-white/5">
            <ul className="divide-y divide-line">
              {openOrders.map((order) => (
                <li key={order.id}>
                  <ListItem
                    to={`/member/upi/${order.id}`}
                    className="min-h-[4.5rem]"
                    leading={<span aria-hidden className="flex size-12 items-center justify-center rounded-2xl bg-surface-raised text-brand"><Hourglass className="size-5" /></span>}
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
        <Notice tone="info" icon={<Wallet />} title={t('member.upi.unavailable')}>
          {t('member.upi.unavailableHint')}
        </Notice>
      ) : (
        <Card className="rounded-[28px] border-white/5">
          {current && (
            <p className="mb-4 text-sm text-muted">
              <T k="member.upi.currentPlan" values={{ plan: <span className="font-medium text-fg">{current.plan_name}</span>, date: <span className="tabular text-fg">{formatDate(current.end_date)}</span> }} />
            </p>
          )}
          <PlanCheckout
            kind={kind}
            startHint={kind === 'renewal' ? renewalStartHint(current?.end_date, gymToday()) : t('member.upi.startHint')}
            onCreated={(order) => navigate(`/member/upi/${order.id}`)}
          />
        </Card>
      )}

      {recent.length > 0 && (
        <section aria-labelledby="past-upi-orders">
          <SectionTitle id="past-upi-orders">{t('member.upi.pastOrders')}</SectionTitle>
          <Card padding="none" className="overflow-hidden rounded-[28px] border-white/5">
            <ul className="divide-y divide-line">
              {recent.map((order) => (
                <li key={order.id}>
                  <ListItem
                    to={`/member/upi/${order.id}`}
                    className="min-h-[4.5rem]"
                    leading={<span aria-hidden className="flex size-12 items-center justify-center rounded-2xl bg-surface-raised text-teal"><QrCode className="size-5" /></span>}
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
      {orders.isError && <EmptyState compact title={t('member.upi.ordersError')} description={t('member.upi.ordersErrorHint')} />}
    </div>
  );
}
