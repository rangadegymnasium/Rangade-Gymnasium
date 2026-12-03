import { ApiError } from '@/lib/api/errors';
import type { CouponsApi } from '@/lib/api/modules/coupons';
import { COUPON_CODE_PATTERN, evaluateCoupon, normaliseCouponCode } from '@/lib/coupons';
import { addDaysToDate, gymToday } from '@/lib/dates';
import type { Coupon, CouponInput, CouponPurchaseKind, CouponQuote, CouponRedemption, CouponStatus } from '@/types/coupons';
import { addAudit, commit, currentProfile, db, newId, nowIso, paginate, permissionsFor } from './helpers';
import type { DemoDb, DemoProfile } from './types';

/** Stored coupon (derived fields are computed on read). */
type StoredCoupon = Omit<Coupon, 'redemption_count' | 'discount_given_minor' | 'status'>;
type StoredRedemption = Omit<CouponRedemption, 'member_name' | 'member_code' | 'plan_name' | 'redeemed_by_name'> & {
  redeemed_by: string | null;
};
type CouponDb = DemoDb & { coupons?: StoredCoupon[]; coupon_redemptions?: StoredRedemption[] };

function seedCoupons(database: DemoDb): StoredCoupon[] {
  const now = nowIso();
  const today = gymToday();
  const owner = database.profiles.find((profile) => profile.role === 'admin')?.id ?? null;
  const common = {
    gym_id: database.gym.id, created_by: owner, updated_by: owner, created_at: now, updated_at: now,
    plan_ids: null, per_member_limit: 1, max_redemptions: null, valid_from: null, valid_to: null, active: true,
  };
  return [
    { ...common, id: newId(), code: 'WELCOME10', description: 'New joiners: 10% off (up to ₹1,000)', kind: 'percent',
      percent_bps: 1000, amount_minor: null, max_discount_minor: 100000, min_amount_minor: 0, applies_to: 'new' },
    { ...common, id: newId(), code: 'RENEW500', description: '₹500 off renewals of ₹1,000 or more', kind: 'flat',
      percent_bps: null, amount_minor: 50000, max_discount_minor: null, min_amount_minor: 100000, applies_to: 'renewal',
      per_member_limit: null },
    { ...common, id: newId(), code: 'FESTIVE15', description: 'Festive offer, first 50 members', kind: 'percent',
      percent_bps: 1500, amount_minor: null, max_discount_minor: 300000, min_amount_minor: 0, applies_to: 'both',
      max_redemptions: 50, valid_from: today, valid_to: addDaysToDate(today, 30) },
  ];
}

function store(database: DemoDb): { coupons: StoredCoupon[]; redemptions: StoredRedemption[] } {
  const extended = database as CouponDb;
  if (!Array.isArray(extended.coupons)) extended.coupons = seedCoupons(database);
  if (!Array.isArray(extended.coupon_redemptions)) extended.coupon_redemptions = [];
  return { coupons: extended.coupons, redemptions: extended.coupon_redemptions };
}

function activeRedemptions(database: DemoDb, couponId: string): StoredRedemption[] {
  return store(database).redemptions.filter((row) => row.coupon_id === couponId && !row.reversed_at);
}

function toCoupon(database: DemoDb, coupon: StoredCoupon): Coupon {
  const active = activeRedemptions(database, coupon.id);
  const today = gymToday();
  let status: CouponStatus = 'active';
  if (!coupon.active) status = 'inactive';
  else if (coupon.valid_to && coupon.valid_to < today) status = 'expired';
  else if (coupon.valid_from && coupon.valid_from > today) status = 'scheduled';
  else if (coupon.max_redemptions != null && active.length >= coupon.max_redemptions) status = 'exhausted';
  return {
    ...coupon,
    redemption_count: active.length,
    discount_given_minor: active.reduce((sum, row) => sum + row.discount_minor, 0),
    status,
  };
}

function requireManageCoupons(database: DemoDb): DemoProfile {
  const profile = currentProfile(database);
  if (profile.role === 'member' || !permissionsFor(profile).manage_coupons) {
    throw new ApiError('FORBIDDEN', 'You do not have permission to manage coupons.');
  }
  return profile;
}

function quoteFor(database: DemoDb, code: string, planId: string, memberId: string | null, kind: CouponPurchaseKind): CouponQuote {
  const plan = database.plans.find((candidate) => candidate.id === planId);
  if (!plan) throw new ApiError('NOT_FOUND', 'Membership plan not found.');
  const normalised = normaliseCouponCode(code);
  const stored = store(database).coupons.find((coupon) => coupon.code === normalised) ?? null;
  const active = stored ? activeRedemptions(database, stored.id) : [];
  return evaluateCoupon(stored ? toCoupon(database, stored) : null, normalised, {
    plan,
    kind,
    today: gymToday(),
    redemptionCount: active.length,
    memberRedemptionCount: memberId ? active.filter((row) => row.member_id === memberId).length : 0,
  });
}

/**
 * Demo equivalent of coupon_redeem_internal(), used by the demo memberships adapter.
 * Throws VALIDATION when the coupon does not apply; idempotent per (coupon, reference).
 */
export function demoRedeemCoupon(
  database: DemoDb,
  profile: DemoProfile,
  input: { code: string; planId: string; memberId: string; kind: CouponPurchaseKind; reference: string },
): CouponQuote {
  const normalised = normaliseCouponCode(input.code);
  const stored = store(database).coupons.find((coupon) => coupon.code === normalised);
  const existing = stored && activeRedemptions(database, stored.id).find((row) => row.reference === input.reference);
  const quote = quoteFor(database, normalised, input.planId, input.memberId, input.kind);
  if (existing) {
    return { ...quote, valid: true, reason: null, reason_code: null, discount_minor: existing.discount_minor, amount_minor: existing.base_minor - existing.discount_minor };
  }
  if (!quote.valid || !stored) throw new ApiError('VALIDATION', quote.reason ?? 'This coupon cannot be applied.');
  const redemption: StoredRedemption = {
    id: newId(),
    coupon_id: stored.id,
    member_id: input.memberId,
    plan_id: input.planId,
    kind: input.kind,
    reference: input.reference,
    base_minor: quote.base_minor,
    discount_minor: quote.discount_minor,
    redeemed_at: nowIso(),
    redeemed_by: profile.id,
    reversed_at: null,
    reversal_reason: null,
  };
  store(database).redemptions.unshift(redemption);
  addAudit(database, 'coupon.redeemed', 'coupon', stored.id, {
    context: { code: stored.code, member_id: input.memberId, reference: input.reference, discount_minor: quote.discount_minor },
    profile,
  });
  return quote;
}

/** Demo equivalent of coupon_redemption_reverse_internal(). Returns how many redemptions were reversed. */
export function demoReverseCouponRedemption(database: DemoDb, profile: DemoProfile, reference: string, reason: string): number {
  let count = 0;
  for (const row of store(database).redemptions) {
    if (row.reference === reference && !row.reversed_at) {
      row.reversed_at = nowIso();
      row.reversal_reason = reason;
      count += 1;
      addAudit(database, 'coupon.redemption_reversed', 'coupon', row.coupon_id, { reason, context: { reference }, profile });
    }
  }
  return count;
}

function validateInput(database: DemoDb, input: CouponInput, id?: string): Omit<StoredCoupon, 'id' | 'gym_id' | 'created_by' | 'created_at' | 'updated_by' | 'updated_at'> {
  const code = normaliseCouponCode(input.code);
  if (!COUPON_CODE_PATTERN.test(code)) throw new ApiError('VALIDATION', 'Coupon code must be 3-32 letters, digits, - or _.');
  if (input.kind === 'percent' && (!input.percent_bps || input.percent_bps < 1 || input.percent_bps > 10_000)) {
    throw new ApiError('VALIDATION', 'Percent discount must be between 0.01% and 100%.');
  }
  if (input.kind === 'flat' && (!input.amount_minor || input.amount_minor <= 0)) {
    throw new ApiError('VALIDATION', 'Flat discount must be greater than zero.');
  }
  if (input.valid_from && input.valid_to && input.valid_to < input.valid_from) {
    throw new ApiError('VALIDATION', 'The end date must be on or after the start date.');
  }
  if (store(database).coupons.some((coupon) => coupon.code === code && coupon.id !== id)) {
    throw new ApiError('CONFLICT', 'A coupon with this code already exists.');
  }
  const planIds = input.plan_ids?.length ? [...new Set(input.plan_ids)] : null;
  if (planIds?.some((planId) => !database.plans.some((plan) => plan.id === planId))) {
    throw new ApiError('VALIDATION', 'One or more selected plans were not found.');
  }
  return {
    code,
    description: input.description?.trim() || null,
    kind: input.kind,
    percent_bps: input.kind === 'percent' ? input.percent_bps ?? null : null,
    amount_minor: input.kind === 'flat' ? input.amount_minor ?? null : null,
    max_discount_minor: input.max_discount_minor || null,
    min_amount_minor: input.min_amount_minor ?? 0,
    valid_from: input.valid_from || null,
    valid_to: input.valid_to || null,
    max_redemptions: input.max_redemptions || null,
    per_member_limit: input.per_member_limit || null,
    plan_ids: planIds,
    applies_to: input.applies_to,
    active: input.active ?? true,
  };
}

export const demoCouponsApi: CouponsApi = {
  async list(filters = {}) {
    const database = db();
    requireManageCoupons(database);
    const search = filters.search?.trim().toLowerCase();
    const rows = store(database).coupons
      .map((coupon) => toCoupon(database, coupon))
      .filter((coupon) => !search || coupon.code.toLowerCase().includes(search) || (coupon.description ?? '').toLowerCase().includes(search))
      .filter((coupon) => !filters.status || filters.status === 'all' || coupon.status === filters.status)
      .sort((a, b) => b.created_at.localeCompare(a.created_at));
    commit(database);
    return paginate(rows, filters.page ?? 1, filters.page_size ?? 25);
  },

  async save(input, id) {
    const database = db();
    const profile = requireManageCoupons(database);
    const values = validateInput(database, input, id);
    const coupons = store(database).coupons;
    let saved: StoredCoupon;
    if (id) {
      const index = coupons.findIndex((coupon) => coupon.id === id);
      if (index < 0) throw new ApiError('NOT_FOUND', 'Coupon not found.');
      const before = coupons[index]!;
      saved = { ...before, ...values, updated_by: profile.id, updated_at: nowIso() };
      coupons[index] = saved;
      addAudit(database, 'coupon.updated', 'coupon', id, { context: { before, after: saved }, profile });
    } else {
      saved = { ...values, id: newId(), gym_id: database.gym.id, created_by: profile.id, created_at: nowIso(), updated_by: profile.id, updated_at: nowIso() };
      coupons.unshift(saved);
      addAudit(database, 'coupon.created', 'coupon', saved.id, { context: { after: saved }, profile });
    }
    commit(database);
    return toCoupon(database, saved);
  },

  async setActive(id, active, reason) {
    const database = db();
    const profile = requireManageCoupons(database);
    if (reason.trim().length < 3) throw new ApiError('VALIDATION', 'Add a short reason.');
    const coupon = store(database).coupons.find((candidate) => candidate.id === id);
    if (!coupon) throw new ApiError('NOT_FOUND', 'Coupon not found.');
    if (coupon.active !== active) {
      coupon.active = active;
      coupon.updated_by = profile.id;
      coupon.updated_at = nowIso();
      addAudit(database, active ? 'coupon.activated' : 'coupon.deactivated', 'coupon', id, { reason: reason.trim(), context: { code: coupon.code }, profile });
    }
    commit(database);
    return toCoupon(database, coupon);
  },

  async redemptions(couponId) {
    const database = db();
    requireManageCoupons(database);
    if (!store(database).coupons.some((coupon) => coupon.id === couponId)) throw new ApiError('NOT_FOUND', 'Coupon not found.');
    return store(database).redemptions
      .filter((row) => row.coupon_id === couponId)
      .map((row) => {
        const member = database.members.find((candidate) => candidate.id === row.member_id);
        return {
          ...row,
          member_name: member?.full_name ?? '',
          member_code: member?.member_code ?? '',
          plan_name: database.plans.find((plan) => plan.id === row.plan_id)?.name ?? null,
          redeemed_by_name: database.profiles.find((profile) => profile.id === row.redeemed_by)?.display_name ?? null,
        };
      });
  },

  async quote(request) {
    const database = db();
    const profile = currentProfile(database);
    if (!['new', 'renewal'].includes(request.kind)) throw new ApiError('VALIDATION', 'Coupon kind must be new or renewal.');
    let memberId = request.member_id ?? null;
    if (profile.role === 'member') {
      memberId = memberId ?? profile.member_id;
      if (!memberId || memberId !== profile.member_id) {
        throw new ApiError('FORBIDDEN', 'You can only check coupons for your own membership.');
      }
    }
    if (memberId && !database.members.some((member) => member.id === memberId)) throw new ApiError('NOT_FOUND', 'Member record not found.');
    if (!request.code.trim()) throw new ApiError('VALIDATION', 'Enter a coupon code.');
    return quoteFor(database, request.code, request.plan_id, memberId, request.kind);
  },
};
