import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { ArrowRight, Hourglass, QrCode } from 'lucide-react';
import { api } from '@/lib/api/client';
import { formatINR } from '@/lib/money';
import { upiKeys } from '@/components/upi/upi-order-panel';
import { useUpiConfig } from '@/components/upi/use-upi-config';

/**
 * "Buy / Renew membership" entry for the member Home and Membership screens.
 * Hidden when the gym has not enabled UPI; resumes an open order when there is one.
 */
export function BuyMembershipCta({ hasMembership }: { hasMembership: boolean }) {
  const config = useUpiConfig();
  const enabled = Boolean(config.data?.enabled);
  const open = useQuery({
    queryKey: upiKeys.list({ status: 'open', mine: true }),
    queryFn: () => api.upi.list({ status: 'open', page_size: 1 }),
    enabled,
    staleTime: 30_000,
  });
  if (!enabled) return null;
  const order = open.data?.rows[0];

  if (order) {
    const awaiting = order.status === 'submitted';
    return (
      <Link
        to={`/member/upi/${order.id}`}
        className="focus-ring flex items-center gap-4 rounded-[28px] border border-line bg-surface p-5 transition-colors hover:bg-surface-raised"
      >
        <span aria-hidden className="flex size-12 shrink-0 items-center justify-center rounded-2xl bg-warn/20 text-warn-fg">
          {awaiting ? <Hourglass className="size-6" /> : <QrCode className="size-6" />}
        </span>
        <span className="min-w-0 flex-1">
          <span className="block font-display text-lg font-semibold">{awaiting ? 'UPI payment awaiting verification' : 'Finish your UPI payment'}</span>
          <span className="block truncate text-sm text-muted">
            {order.plan_name} · <span className="tabular">{formatINR(order.amount_minor)}</span> · <span className="tabular">{order.order_ref}</span>
          </span>
        </span>
        <ArrowRight aria-hidden className="size-5 shrink-0 text-muted" />
      </Link>
    );
  }

  return (
    <Link
      to="/member/buy"
      className="focus-ring flex items-center gap-4 rounded-[28px] border border-line bg-surface p-5 transition-colors hover:bg-surface-raised"
    >
      <span aria-hidden className="flex size-12 shrink-0 items-center justify-center rounded-2xl bg-brand text-ink"><QrCode className="size-6" /></span>
      <span className="min-w-0 flex-1">
        <span className="block font-display text-lg font-semibold">{hasMembership ? 'Renew membership' : 'Buy a membership'}</span>
        <span className="block text-sm text-muted">Pay by UPI from your phone</span>
      </span>
      <ArrowRight aria-hidden className="size-5 shrink-0 text-muted" />
    </Link>
  );
}
