import { useEffect } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api/client';
import { useT } from '@/lib/i18n';
import { Card, ErrorState, LoadingState, PageHeader, buttonStyles } from '@/components/ui';
import { UpiOrderPanel, upiKeys } from '@/components/upi/upi-order-panel';
import { memberKeys } from '../shared';

/** /member/upi/:id: pay an order (QR / UPI app), enter the UTR, follow verification. */
export default function MemberUpiOrder() {
  const t = useT();
  const { id = '' } = useParams();
  const qc = useQueryClient();
  const order = useQuery({
    queryKey: upiKeys.order(id),
    queryFn: () => api.upi.get(id),
    enabled: Boolean(id),
    // While the gym is verifying, check back every 30 s (cheap single-row RPC).
    refetchInterval: (query) => (query.state.data?.status === 'submitted' ? 30_000 : false),
  });
  const status = order.data?.status;
  const verified = status === 'verified';
  useEffect(() => {
    if (!status || status === 'pending') return;
    // Any change the gym made (verified / rejected / expired) also changes the Home "open order" card and the
    // order lists, which otherwise kept saying "awaiting verification" until their cache went stale.
    void qc.invalidateQueries({ queryKey: upiKeys.list({ status: 'open', mine: true }) });
    void qc.invalidateQueries({ queryKey: upiKeys.list({ mine: true }) });
    if (!verified) return;
    // The membership, invoice and receipt changed: refresh the member screens.
    for (const key of [memberKeys.summary, memberKeys.memberships, memberKeys.payments, memberKeys.invoices]) {
      void qc.invalidateQueries({ queryKey: key });
    }
  }, [status, verified, qc]);

  const header = <PageHeader title={t('member.upi.orderTitle')} backTo="/member/buy" backLabel={t('member.upi.buyRenew')} />;
  if (order.isPending) return <>{header}<LoadingState variant="detail" label={t('member.upi.loadingOrder')} /></>;
  if (order.isError) return <>{header}<ErrorState error={order.error} title={t('member.upi.orderError')} onRetry={() => void order.refetch()} retrying={order.isRefetching} /></>;

  const data = order.data;
  return (
    <div className="mx-auto w-full max-w-xl space-y-6">
      {header}
      <Card className="rounded-[28px]">
        <UpiOrderPanel
          order={data}
          audience="member"
          onChanged={(next) => qc.setQueryData(upiKeys.order(next.id), next)}
          onExpired={() => void order.refetch()}
          invoiceHref={data.invoice_id ? `/member/invoices/${data.invoice_id}` : null}
        />
      </Card>
      {(data.status === 'rejected' || data.status === 'expired' || data.status === 'cancelled') && (
        <Link to="/member/buy" className={buttonStyles({ variant: 'primary', size: 'lg', fullWidth: true })}>{t('member.upi.newOrder')}</Link>
      )}
    </div>
  );
}
