import { useQuery } from '@tanstack/react-query';
import { QrCode } from 'lucide-react';
import { api } from '@/lib/api/client';
import { MetricCard } from '@/components/ui';
import { upiKeys } from '@/components/upi/upi-order-panel';
import { useT } from '@/lib/i18n';

/** Dashboard tile: "UPI payments awaiting verification" (deep-links to the queue). */
export function UpiPendingTile() {
  const t = useT();
  const count = useQuery({ queryKey: upiKeys.pending, queryFn: () => api.upi.pendingCount(), refetchInterval: 60_000 });
  const submitted = count.data?.submitted ?? 0;
  return (
    <MetricCard
      label={t('adminFinance.upi.tileLabel')}
      value={count.isError ? '—' : submitted}
      icon={<QrCode />}
      tone={submitted > 0 ? 'warn' : 'default'}
      hint={count.data ? t('adminFinance.upi.unpaidOpen', { count: count.data.pending }) : t('adminFinance.upi.checkUtrs')}
      to="/admin/payments/upi?status=submitted"
      linkLabel={t('adminFinance.upi.openQueue')}
      loading={count.isPending}
    />
  );
}
