import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { QrCode } from 'lucide-react';
import { api } from '@/lib/api/client';
import { userMessageForError } from '@/lib/api/errors';
import { formatDate } from '@/lib/dates';
import { computeInvoiceTotals, formatINR } from '@/lib/money';
import { useOnlineStatus } from '@/hooks/useOnlineStatus';
import { useSingleFlight } from '@/hooks/useSingleFlight';
import { CouponField } from '@/components/coupon-field';
import { Button, EmptyState, ErrorState, Notice, RadioGroup, Skeleton, toast } from '@/components/ui';
import type { CouponQuote } from '@/types/coupons';
import type { MembershipPlan } from '@/types/domain';
import type { UpiOrder, UpiOrderKind } from '@/types/upi';
import { upiKeys } from './upi-order-panel';

function planLength(plan: MembershipPlan): string {
  if (plan.duration_days) return `${plan.duration_days} days`;
  return plan.duration_months === 1 ? '1 month' : `${plan.duration_months} months`;
}

export interface PlanCheckoutProps {
  /** Staff/admin desk orders: the member being charged. Members leave it empty. */
  memberId?: string | null;
  kind: UpiOrderKind;
  /** Shown under the plan list, e.g. "Starts after your current plan ends on 12 Jan". */
  startHint?: React.ReactNode;
  onCreated: (order: UpiOrder) => void;
  submitLabel?: string;
  disabled?: boolean;
}

/** Plan picker + coupon + order summary; creates a UPI payment order (server prices it). */
export function PlanCheckout({ memberId, kind, startHint, onCreated, submitLabel = 'Continue to pay by UPI', disabled }: PlanCheckoutProps) {
  const online = useOnlineStatus();
  const qc = useQueryClient();
  const plans = useQuery({ queryKey: ['plans', 'active'], queryFn: () => api.plans.list(false) });
  const [planId, setPlanId] = useState<string>('');
  const [quote, setQuote] = useState<CouponQuote | null>(null);
  const [planError, setPlanError] = useState<string | null>(null);
  const [couponCode, setCouponCode] = useState('');
  const [couponError, setCouponError] = useState<string | null>(null);
  const once = useSingleFlight();

  const activePlans = useMemo(() => (plans.data ?? []).filter((plan) => plan.is_active), [plans.data]);
  useEffect(() => {
    if (!planId && activePlans.length === 1) setPlanId(activePlans[0]!.id);
  }, [activePlans, planId]);
  const plan = activePlans.find((candidate) => candidate.id === planId) ?? null;

  const discount = quote?.valid ? quote.discount_minor : 0;
  const totals = plan
    ? computeInvoiceTotals({ priceMinor: plan.price_minor, discountMinor: discount, taxRateBps: plan.tax_rate_bps, taxInclusive: plan.tax_inclusive })
    : null;

  const create = useMutation({
    mutationFn: () => api.upi.create({
      plan_id: planId,
      kind,
      ...(memberId ? { member_id: memberId } : {}),
      ...(quote?.valid ? { coupon_code: quote.code } : {}),
    }),
    meta: { silentError: true },
    onSuccess: (order) => {
      qc.setQueryData(upiKeys.order(order.id), order);
      void qc.invalidateQueries({ queryKey: upiKeys.all });
      toast.success(`Order ${order.order_ref} created`, { description: 'Scan the QR or open your UPI app to pay.' });
      onCreated(order);
    },
  });

  if (plans.isPending) {
    return (
      <div role="status" className="space-y-3">
        <span className="sr-only">Loading plans…</span>
        {[0, 1, 2].map((index) => <Skeleton key={index} className="h-16" />)}
      </div>
    );
  }
  if (plans.isError) return <ErrorState error={plans.error} title="Couldn’t load plans" onRetry={() => void plans.refetch()} retrying={plans.isRefetching} />;
  if (activePlans.length === 0) return <EmptyState title="No plans are on sale right now" description="Please contact the front desk." />;

  return (
    <form
      noValidate
      className="space-y-5"
      onSubmit={(event) => {
        event.preventDefault();
        if (!planId) { setPlanError('Choose a plan'); return; }
        // A typed coupon must be settled first: submitting during the 400 ms debounce (or with a code the server
        // rejected) used to create the order silently at full price.
        if (couponCode && !quote) { setCouponError('The coupon hasn’t been confirmed yet. Wait for the check to finish, or clear it to pay the full price.'); return; }
        if (couponCode && !quote?.valid) { setCouponError('This coupon can’t be used. Clear it to pay the full price, or enter a different code.'); return; }
        once(() => create.mutateAsync());
      }}
    >
      <RadioGroup
        name="plan"
        label="Choose a plan"
        required
        value={planId}
        onChange={(value) => { setPlanId(value); setPlanError(null); }}
        error={planError}
        options={activePlans.map((candidate) => ({
          value: candidate.id,
          label: `${candidate.name} · ${formatINR(candidate.price_minor)}`,
          description: [planLength(candidate), candidate.tax_rate_bps > 0 ? `+ ${candidate.tax_rate_bps / 100}% tax${candidate.tax_inclusive ? ' included' : ''}` : null, candidate.description]
            .filter(Boolean).join(' · '),
        }))}
      />
      {startHint ? <p className="text-sm text-muted">{startHint}</p> : null}

      <CouponField planId={planId || null} memberId={memberId ?? null} kind={kind} onQuote={setQuote}
        onCodeChange={(code) => { setCouponCode(code); setCouponError(null); }} disabled={disabled} />
      {couponError ? <Notice tone="warn">{couponError}</Notice> : null}

      {plan && totals && (
        <section aria-label="Order summary" className="rounded-2xl bg-surface-sunken p-4">
          <dl className="space-y-1.5 text-sm">
            <div className="flex justify-between"><dt className="text-muted">{plan.name}</dt><dd className="tabular">{formatINR(plan.price_minor)}</dd></div>
            {totals.discountMinor > 0 && (
              <div className="flex justify-between"><dt className="text-muted">Coupon {quote?.code}</dt><dd className="tabular text-positive-fg">− {formatINR(totals.discountMinor)}</dd></div>
            )}
            {totals.taxMinor > 0 && (
              <div className="flex justify-between"><dt className="text-muted">Tax{plan.tax_inclusive ? ' (included)' : ''}</dt><dd className="tabular">{formatINR(totals.taxMinor)}</dd></div>
            )}
            <div className="flex justify-between border-t border-line pt-2 text-base font-semibold">
              <dt>Total</dt><dd className="font-display tabular">{formatINR(totals.totalMinor, { showPaise: true })}</dd>
            </div>
          </dl>
          <p className="mt-2 text-xs text-muted">The gym’s server confirms the final amount when the order is created.</p>
        </section>
      )}

      {create.error ? <Notice tone="danger">{userMessageForError(create.error)}</Notice> : null}
      <Button type="submit" size="lg" fullWidth loading={create.isPending} loadingText="Creating order…" disabled={!online || disabled}
        leftIcon={<QrCode aria-hidden className="size-5" />}>
        {submitLabel}
      </Button>
      {!online && <p className="text-xs text-muted">You’re offline. Nothing has been created.</p>}
    </form>
  );
}

export function renewalStartHint(endDate: string | null | undefined, today: string): string | null {
  if (!endDate) return null;
  return endDate >= today
    ? `Your new period starts on ${formatDate(addOneDay(endDate))}, the day after your current plan ends.`
    : 'Your new period starts on the day you enter the payment’s UTR, once the gym verifies it.';
}

function addOneDay(date: string): string {
  const value = new Date(`${date}T00:00:00Z`);
  value.setUTCDate(value.getUTCDate() + 1);
  return value.toISOString().slice(0, 10);
}
