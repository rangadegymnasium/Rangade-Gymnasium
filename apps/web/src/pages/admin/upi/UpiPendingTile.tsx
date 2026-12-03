import { useQuery } from '@tanstack/react-query';
import { QrCode } from 'lucide-react';
import { api } from '@/lib/api/client';
import { MetricCard } from '@/components/ui';
import { upiKeys } from '@/components/upi/upi-order-panel';

/** Dashboard tile: "UPI payments awaiting verification" (deep-links to the queue). */
export function UpiPendingTile() {
  const count = useQuery({ queryKey: upiKeys.pending, queryFn: () => api.upi.pendingCount(), refetchInterval: 60_000 });
  const submitted = count.data?.submitted ?? 0;
  return (
    <MetricCard
      label="UPI payments awaiting verification"
      value={count.isError ? '—' : submitted}
      icon={<QrCode />}
      tone={submitted > 0 ? 'warn' : 'default'}
      hint={count.data ? `${count.data.pending} unpaid order${count.data.pending === 1 ? '' : 's'} open` : 'Check UTRs in your UPI app'}
      to="/admin/payments/upi?status=submitted"
      linkLabel="Open UPI queue"
      loading={count.isPending}
    />
  );
}
