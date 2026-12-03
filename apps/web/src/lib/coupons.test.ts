import { describe, expect, it } from 'vitest';
import { couponDiscountMinor, evaluateCoupon } from './coupons';
import type { Coupon } from '@/types/coupons';

const base: Coupon = {
  id: 'c1', gym_id: 'g', code: 'SAVE10', description: null, kind: 'percent', percent_bps: 1000, amount_minor: null,
  max_discount_minor: null, min_amount_minor: 0, valid_from: null, valid_to: null, max_redemptions: null,
  per_member_limit: null, plan_ids: null, applies_to: 'both', active: true, created_by: null, created_at: '',
  updated_by: null, updated_at: '', redemption_count: 0, discount_given_minor: 0, status: 'active',
};
const plan = { id: 'p1', price_minor: 150000, tax_rate_bps: 0, tax_inclusive: false };
const ctx = { plan, kind: 'new' as const, today: '2026-12-04', redemptionCount: 0, memberRedemptionCount: 0 };

describe('coupon discount', () => {
  it('floors percent to the paisa and applies the max cap', () => {
    expect(couponDiscountMinor({ ...base, percent_bps: 333 }, 150000)).toBe(4995);
    expect(couponDiscountMinor({ ...base, max_discount_minor: 10000 }, 150000)).toBe(10000);
  });
  it('never takes the payable amount below Rs 1', () => {
    expect(couponDiscountMinor({ ...base, percent_bps: 10000 }, 150000)).toBe(149900);
    expect(couponDiscountMinor({ ...base, kind: 'flat', percent_bps: null, amount_minor: 999999 }, 50000)).toBe(49900);
  });
});

describe('evaluateCoupon', () => {
  it('quotes a valid coupon with tax', () => {
    const q = evaluateCoupon(base, 'save10', { ...ctx, plan: { ...plan, tax_rate_bps: 1800 } });
    expect(q).toMatchObject({ valid: true, discount_minor: 15000, amount_minor: 135000, total_minor: 159300 });
  });
  it.each([
    [{ active: false }, ctx, 'inactive'],
    [{ valid_to: '2026-12-01' }, ctx, 'expired'],
    [{ valid_from: '2026-12-10' }, ctx, 'not_started'],
    [{ applies_to: 'renewal' as const }, ctx, 'kind_not_allowed'],
    [{ plan_ids: ['other'] }, ctx, 'plan_not_allowed'],
    [{ min_amount_minor: 200000 }, ctx, 'min_amount_not_met'],
    [{ max_redemptions: 1 }, { ...ctx, redemptionCount: 1 }, 'max_redemptions_reached'],
    [{ per_member_limit: 1 }, { ...ctx, memberRedemptionCount: 1 }, 'per_member_limit_reached'],
  ])('rejects %o', (patch, context, code) => {
    const q = evaluateCoupon({ ...base, ...patch }, 'SAVE10', context);
    expect(q.valid).toBe(false);
    expect(q.reason_code).toBe(code);
    expect(q.discount_minor).toBe(0);
  });
  it('reports unknown codes', () => {
    expect(evaluateCoupon(null, ' nope ', ctx)).toMatchObject({ valid: false, reason_code: 'not_found', code: 'NOPE' });
  });
});
