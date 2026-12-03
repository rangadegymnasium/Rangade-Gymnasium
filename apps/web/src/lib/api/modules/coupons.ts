import type { Paged } from '@/types/domain';
import type { Coupon, CouponFilters, CouponInput, CouponQuote, CouponQuoteRequest, CouponRedemption } from '@/types/coupons';

/** Coupons API namespace (api.coupons). */
export interface CouponsApi {
  list(filters?: CouponFilters): Promise<Paged<Coupon>>;
  /** Create (no id) or update. Requires manage_coupons. */
  save(input: CouponInput, id?: string): Promise<Coupon>;
  setActive(id: string, active: boolean, reason: string): Promise<Coupon>;
  redemptions(couponId: string): Promise<CouponRedemption[]>;
  /** Display-only quote; admins/staff for any member, members for themselves. */
  quote(request: CouponQuoteRequest): Promise<CouponQuote>;
}

type Rpc = <T>(name: string, args?: Record<string, unknown>) => Promise<T>;

export function createSupabaseCouponsApi(rpc: Rpc): CouponsApi {
  return {
    async list(filters = {}) {
      const page = await rpc<Paged<Coupon>>('coupons_list', { p_filters: filters });
      return { rows: page?.rows ?? [], total: page?.total ?? 0, page: page?.page ?? 1, page_size: page?.page_size ?? 25 };
    },
    save: (input, id) => rpc<Coupon>('coupon_save', { p_payload: id ? { ...input, id } : input }),
    setActive: (id, active, reason) => rpc<Coupon>('coupon_set_active', { p_coupon_id: id, p_active: active, p_reason: reason }),
    async redemptions(couponId) {
      return (await rpc<CouponRedemption[]>('coupon_redemptions_list', { p_coupon_id: couponId })) ?? [];
    },
    quote: (request) =>
      rpc<CouponQuote>('coupon_quote', {
        p_code: request.code,
        p_plan_id: request.plan_id,
        p_member_id: request.member_id ?? null,
        p_kind: request.kind,
      }),
  };
}
