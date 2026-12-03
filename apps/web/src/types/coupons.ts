/** Discount coupons (owner decision 5). Money is integer paise; dates are Asia/Kolkata YYYY-MM-DD. */

export type CouponKind = 'percent' | 'flat';
export type CouponAppliesTo = 'new' | 'renewal' | 'both';
/** Purchase kind a coupon is quoted for. */
export type CouponPurchaseKind = 'new' | 'renewal';
export type CouponStatus = 'active' | 'inactive' | 'expired' | 'scheduled' | 'exhausted';

export type CouponReasonCode =
  | 'not_found'
  | 'inactive'
  | 'not_started'
  | 'expired'
  | 'kind_not_allowed'
  | 'plan_not_allowed'
  | 'min_amount_not_met'
  | 'max_redemptions_reached'
  | 'per_member_limit_reached'
  | 'no_discount';

export interface Coupon {
  id: string;
  gym_id: string;
  code: string;
  description: string | null;
  kind: CouponKind;
  /** Basis points: 1000 = 10%. Set only for percent coupons. */
  percent_bps: number | null;
  /** Flat discount in paise. Set only for flat coupons. */
  amount_minor: number | null;
  max_discount_minor: number | null;
  min_amount_minor: number;
  valid_from: string | null;
  valid_to: string | null;
  max_redemptions: number | null;
  per_member_limit: number | null;
  /** null = every plan. */
  plan_ids: string[] | null;
  applies_to: CouponAppliesTo;
  active: boolean;
  created_by: string | null;
  created_at: string;
  updated_by: string | null;
  updated_at: string;
  redemption_count: number;
  discount_given_minor: number;
  status: CouponStatus;
}

export interface CouponInput {
  code: string;
  description?: string | null;
  kind: CouponKind;
  percent_bps?: number | null;
  amount_minor?: number | null;
  max_discount_minor?: number | null;
  min_amount_minor?: number;
  valid_from?: string | null;
  valid_to?: string | null;
  max_redemptions?: number | null;
  per_member_limit?: number | null;
  plan_ids?: string[] | null;
  applies_to: CouponAppliesTo;
  active?: boolean;
}

export interface CouponFilters {
  search?: string;
  status?: CouponStatus | 'all';
  page?: number;
  page_size?: number;
}

/** Server quote (coupon_quote). The client only displays it; the server re-validates on redemption. */
export interface CouponQuote {
  valid: boolean;
  reason: string | null;
  reason_code?: CouponReasonCode | null;
  coupon_id: string | null;
  code: string;
  /** Plan price before tax. */
  base_minor: number;
  discount_minor: number;
  /** base_minor - discount_minor (before tax). */
  amount_minor: number;
  tax_minor?: number;
  /** Payable including tax. */
  total_minor?: number;
  description?: string | null;
}

export interface CouponQuoteRequest {
  code: string;
  plan_id: string;
  /** Required for staff/admin quotes of an existing member; members may omit (server uses their own). */
  member_id?: string | null;
  kind: CouponPurchaseKind;
}

export interface CouponRedemption {
  id: string;
  coupon_id: string;
  member_id: string;
  member_name: string;
  member_code: string;
  plan_id: string | null;
  plan_name: string | null;
  kind: CouponPurchaseKind;
  reference: string;
  base_minor: number;
  discount_minor: number;
  redeemed_at: string;
  redeemed_by_name: string | null;
  reversed_at: string | null;
  reversal_reason: string | null;
}
