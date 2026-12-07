import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { ArrowRight, Hourglass, QrCode } from 'lucide-react';
import { api } from '@/lib/api/client';
import { formatINR } from '@/lib/money';
import { useT } from '@/lib/i18n';
import { upiKeys } from '@/components/upi/upi-order-panel';
import { useUpiConfig } from '@/components/upi/use-upi-config';

/**
 * "Buy / Renew membership" entry for the member Home and Membership screens.
 * Hidden when the gym has not enabled UPI; resumes an open order when there is one.
 */
export function BuyMembershipCta({ hasMembership }: { hasMembership: boolean }) {
  const t = useT();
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
        className="focus-ring flex items-center gap-3 rounded-[28px] border border-white/5 bg-surface p-3 pr-4 transition-colors hover:bg-surface-raised"
      >
        <span aria-hidden className="flex size-14 shrink-0 items-center justify-center rounded-2xl bg-surface-raised text-brand">
          {awaiting ? <Hourglass className="size-6" /> : <QrCode className="size-6" />}
        </span>
        <span className="min-w-0 flex-1">
          <span className="block font-display text-lg font-semibold">{awaiting ? t('member.upi.awaiting') : t('member.upi.finish')}</span>
          <span className="block truncate text-sm text-muted">
            {order.plan_name} · <span className="tabular">{formatINR(order.amount_minor)}</span> · <span className="tabular">{order.order_ref}</span>
          </span>
        </span>
        <span aria-hidden className="flex size-11 shrink-0 items-center justify-center rounded-full bg-brand text-ink"><ArrowRight className="size-5" /></span>
      </Link>
    );
  }

  // Primary call to action in the reference style: full-width mint→peach pill, ink text (AA on the gradient).
  return (
    <Link
      to="/member/buy"
      className="focus-ring flex items-center gap-4 rounded-[28px] bg-member-glow p-4 pr-5 text-ink transition-[filter] hover:brightness-105"
    >
      <span aria-hidden className="flex size-12 shrink-0 items-center justify-center rounded-full bg-[#1E1E1E]/90 text-glow-peach"><QrCode className="size-6" /></span>
      <span className="min-w-0 flex-1">
        <span className="block font-display text-lg font-semibold">{hasMembership ? t('member.upi.renew') : t('member.upi.buy')}</span>
        <span className="block text-sm font-medium text-ink/80">{t('member.upi.payByUpi')}</span>
      </span>
      <ArrowRight aria-hidden className="size-5 shrink-0" />
    </Link>
  );
}
