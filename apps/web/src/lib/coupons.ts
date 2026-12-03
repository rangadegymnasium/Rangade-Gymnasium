import { computeInvoiceTotals, formatINR } from '@/lib/money';
import { formatDate } from '@/lib/dates';
import type { MembershipPlan } from '@/types/domain';
import type { Coupon, CouponPurchaseKind, CouponQuote, CouponReasonCode } from '@/types/coupons';

/** The payable (pre-tax) amount never drops below Rs 1: memberships and invoices need a total above zero. */
export const COUPON_MIN_PAYABLE_MINOR = 100;

export const COUPON_CODE_PATTERN = /^[A-Z0-9][A-Z0-9_-]{2,31}$/;

export function normaliseCouponCode(code: string): string {
  return code.trim().toUpperCase();
}

type CouponTerms = Pick<Coupon, 'kind' | 'percent_bps' | 'amount_minor' | 'max_discount_minor'>;

/** Mirrors coupon_evaluate(): percent floored to the paisa, capped by max discount and the Rs 1 floor. */
export function couponDiscountMinor(coupon: CouponTerms, baseMinor: number): number {
  const base = Math.max(0, Math.round(baseMinor));
  let discount = coupon.kind === 'percent'
    ? Math.floor((base * (coupon.percent_bps ?? 0)) / 10_000)
    : (coupon.amount_minor ?? 0);
  if (coupon.max_discount_minor != null) discount = Math.min(discount, coupon.max_discount_minor);
  return Math.max(0, Math.min(discount, base - COUPON_MIN_PAYABLE_MINOR));
}

export interface CouponEvaluationContext {
  plan: Pick<MembershipPlan, 'id' | 'price_minor' | 'tax_rate_bps' | 'tax_inclusive'>;
  kind: CouponPurchaseKind;
  today: string;
  redemptionCount: number;
  memberRedemptionCount: number;
}

/** Client-side mirror of the server rules, used by the demo adapter and for previews. Never authoritative. */
export function evaluateCoupon(coupon: Coupon | null, code: string, ctx: CouponEvaluationContext): CouponQuote {
  const base = ctx.plan.price_minor;
  let reasonCode: CouponReasonCode | null = null;
  let reason: string | null = null;
  const fail = (rc: CouponReasonCode, message: string) => {
    reasonCode = rc;
    reason = message;
  };
  if (!coupon) fail('not_found', 'This coupon code is not valid.');
  else if (!coupon.active) fail('inactive', 'This coupon is no longer active.');
  else if (coupon.valid_from && coupon.valid_from > ctx.today) fail('not_started', `This coupon is valid from ${formatDate(coupon.valid_from)}.`);
  else if (coupon.valid_to && coupon.valid_to < ctx.today) fail('expired', 'This coupon has expired.');
  else if (coupon.applies_to !== 'both' && coupon.applies_to !== ctx.kind)
    fail('kind_not_allowed', coupon.applies_to === 'new' ? 'This coupon is only for new memberships.' : 'This coupon is only for renewals.');
  else if (coupon.plan_ids && coupon.plan_ids.length > 0 && !coupon.plan_ids.includes(ctx.plan.id))
    fail('plan_not_allowed', 'This coupon does not apply to the selected plan.');
  else if (base < coupon.min_amount_minor) fail('min_amount_not_met', `This coupon needs a plan of at least ${formatINR(coupon.min_amount_minor)}.`);
  else if (coupon.max_redemptions != null && ctx.redemptionCount >= coupon.max_redemptions)
    fail('max_redemptions_reached', 'This coupon has been fully used.');
  else if (coupon.per_member_limit != null && ctx.memberRedemptionCount >= coupon.per_member_limit)
    fail('per_member_limit_reached', 'This coupon has already been used the maximum number of times for this member.');

  let discount = 0;
  if (!reasonCode && coupon) {
    discount = couponDiscountMinor(coupon, base);
    if (discount <= 0) {
      discount = 0;
      fail('no_discount', 'This coupon gives no discount on the selected plan.');
    }
  }
  const totals = computeInvoiceTotals({
    priceMinor: base,
    discountMinor: discount,
    taxRateBps: ctx.plan.tax_rate_bps,
    taxInclusive: ctx.plan.tax_inclusive,
  });
  return {
    valid: reasonCode === null,
    reason,
    reason_code: reasonCode,
    coupon_id: coupon?.id ?? null,
    code: coupon?.code ?? normaliseCouponCode(code),
    base_minor: base,
    discount_minor: discount,
    amount_minor: base - discount,
    tax_minor: totals.taxMinor,
    total_minor: totals.totalMinor,
    description: coupon?.description ?? null,
  };
}

/** Short human label, e.g. "10% off (max ₹1,000.00)" or "₹500.00 off". */
export function describeCouponValue(coupon: CouponTerms): string {
  if (coupon.kind === 'percent') {
    const pct = (coupon.percent_bps ?? 0) / 100;
    const label = `${Number.isInteger(pct) ? pct : pct.toFixed(2)}% off`;
    return coupon.max_discount_minor != null ? `${label} (max ${formatINR(coupon.max_discount_minor)})` : label;
  }
  return `${formatINR(coupon.amount_minor ?? 0)} off`;
}
