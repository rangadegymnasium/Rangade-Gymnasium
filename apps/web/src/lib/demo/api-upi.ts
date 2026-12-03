import { ApiError } from '@/lib/api/errors';
import { addDaysToDate, gymToday } from '@/lib/dates';
import { computeInvoiceTotals } from '@/lib/money';
import { isValidUtr, normalizeUtr } from '@/lib/upi';
import type { CouponQuote, CouponQuoteRequest } from '@/types/coupons';
import type { UpiApi, UpiOrder, UpiOrderStatus, UpiSettings } from '@/types/upi';
import { demoMembershipsApi, demoPaymentsApi } from './api-finance';
import { addAudit, commit, currentMembershipFor, currentProfile, db, newId, nowIso, paginate, permissionsFor } from './helpers';
import type { DemoDb, DemoProfile } from './types';

/**
 * Demo (local, development-only) adapter for api.upi. Orders live in their own
 * localStorage key so the shared demo DB shape is unchanged. Verification
 * reuses the demo membership and payment adapters, like the SQL reuses
 * membership_create / payment_record.
 */
const STORAGE_KEY = 'rangade.demo.upi.v1';
const REF_ALPHABET = '23456789ABCDEFGHJKMNPQRSTVWXYZ';
const DEMO_VPA = 'rangade.demo@okicici';

let orders: UpiOrder[] | null = null;

function load(): UpiOrder[] {
  if (orders) return orders;
  orders = [];
  try {
    const raw = typeof window !== 'undefined' ? window.localStorage.getItem(STORAGE_KEY) : null;
    if (raw) {
      const parsed = JSON.parse(raw) as unknown;
      if (Array.isArray(parsed)) orders = parsed as UpiOrder[];
    }
  } catch {
    orders = [];
  }
  return orders;
}

function save(): void {
  try {
    if (typeof window !== 'undefined') window.localStorage.setItem(STORAGE_KEY, JSON.stringify(orders ?? []));
  } catch {
    // Storage full or unavailable: keep the in-memory copy.
  }
}

function upiSettings(database: DemoDb): Required<UpiSettings> {
  const settings = database.gym.settings as unknown as UpiSettings;
  return {
    // Demo default: enabled with a clearly fake UPI ID so the flow can be tried.
    upi_enabled: settings.upi_enabled ?? true,
    upi_vpa: settings.upi_vpa ?? DEMO_VPA,
    upi_payee_name: settings.upi_payee_name ?? database.gym.display_name,
    upi_order_expiry_minutes: settings.upi_order_expiry_minutes ?? 30,
  };
}

function newRef(): string {
  let ref = 'RGP-';
  for (let index = 0; index < 6; index += 1) ref += REF_ALPHABET[Math.floor(Math.random() * REF_ALPHABET.length)];
  return load().some((order) => order.order_ref === ref) ? newRef() : ref;
}

function expireDue(): void {
  const now = Date.now();
  let changed = false;
  for (const order of load()) {
    if (order.status === 'pending' && Date.parse(order.expires_at) <= now) {
      order.status = 'expired';
      order.expired_at = nowIso();
      order.updated_at = order.expired_at;
      changed = true;
    }
  }
  if (changed) save();
}

function canVerify(profile: DemoProfile): boolean {
  const permissions = permissionsFor(profile) as unknown as Record<string, boolean | undefined>;
  return profile.role === 'admin' && permissions.verify_upi_payments !== false;
}

function visibleTo(profile: DemoProfile, order: UpiOrder): boolean {
  if (profile.role === 'admin') return true;
  if (profile.role === 'member') return order.member_id === profile.member_id;
  return order.created_by_name === profile.display_name && order.created_via === 'desk';
}

function forActor(orderId: string): { database: DemoDb; profile: DemoProfile; order: UpiOrder } {
  const database = db();
  const profile = currentProfile(database);
  expireDue();
  const order = load().find((candidate) => candidate.id === orderId);
  if (!order) throw new ApiError('NOT_FOUND', 'Payment order not found.');
  if (!visibleTo(profile, order)) {
    throw new ApiError('FORBIDDEN', profile.role === 'staff' ? 'You can only open desk orders you created.' : 'You can only view your own payment orders.');
  }
  return { database, profile, order };
}

function view(profile: DemoProfile, order: UpiOrder): UpiOrder {
  return profile.role === 'member' ? { ...order, member_phone: null, verify_note: null } : { ...order };
}

function assertUtrUnused(database: DemoDb, utr: string, excludeId: string): void {
  const usedByOrder = load().some(
    (order) => order.id !== excludeId && order.utr === utr && (order.status === 'submitted' || order.status === 'verified'),
  );
  const usedByPayment = database.payments.some(
    (payment) => payment.mode === 'upi' && payment.reference === utr && payment.status !== 'reversed',
  );
  if (usedByOrder || usedByPayment) {
    throw new ApiError('CONFLICT', 'This UTR has already been used for another payment. Check the 12-digit UTR in your UPI app.');
  }
}

export function createDemoUpiApi(deps: { quoteCoupon?: (request: CouponQuoteRequest) => Promise<CouponQuote> } = {}): UpiApi {
  return {
    async create(input) {
      const database = db();
      const profile = currentProfile(database);
      const settings = upiSettings(database);
      if (!settings.upi_enabled || !settings.upi_vpa || !settings.upi_payee_name) {
        throw new ApiError('CONFLICT', 'UPI payments are not enabled for this gym yet.');
      }
      const memberId = profile.role === 'member' ? profile.member_id : input.member_id;
      if (profile.role === 'member' && input.member_id && input.member_id !== profile.member_id) {
        throw new ApiError('FORBIDDEN', 'You can only buy a membership for yourself.');
      }
      if (!memberId) throw new ApiError('VALIDATION', 'Choose a member.');
      const member = database.members.find((candidate) => candidate.id === memberId);
      if (!member) throw new ApiError('NOT_FOUND', 'Member record not found.');
      if (member.status === 'cancelled') throw new ApiError('CONFLICT', 'This member record is closed.');
      const plan = database.plans.find((candidate) => candidate.id === input.plan_id);
      if (!plan) throw new ApiError('NOT_FOUND', 'Membership plan not found.');
      if (!plan.is_active) throw new ApiError('CONFLICT', 'This membership plan is no longer offered.');
      expireDue();
      if (load().filter((order) => order.member_id === member.id && order.status === 'pending').length >= 3) {
        throw new ApiError('CONFLICT', 'There are already 3 unpaid orders for this member. Pay or cancel one first.');
      }
      const previous = currentMembershipFor(database, member.id);
      if (input.kind === 'renewal' && !previous) {
        throw new ApiError('VALIDATION', 'There is no membership to renew. Choose a new membership instead.');
      }
      const today = gymToday();
      let startDate = input.kind === 'renewal' && previous
        ? [addDaysToDate(previous.end_date, 1), today].sort().at(-1)!
        : today;
      if (input.start_date) startDate = input.start_date;
      let discount = 0;
      let couponCode: string | null = null;
      if (input.coupon_code?.trim()) {
        if (!deps.quoteCoupon) throw new ApiError('VALIDATION', 'Coupons are not available in this demo.');
        const quote = await deps.quoteCoupon({ code: input.coupon_code.trim(), plan_id: plan.id, member_id: member.id, kind: input.kind });
        if (!quote.valid) throw new ApiError('VALIDATION', quote.reason ?? 'This coupon cannot be applied.');
        discount = quote.discount_minor;
        couponCode = quote.code;
      }
      const totals = computeInvoiceTotals({
        priceMinor: plan.price_minor,
        discountMinor: discount,
        taxRateBps: plan.tax_rate_bps,
        taxInclusive: plan.tax_inclusive,
      });
      const createdAt = nowIso();
      const order: UpiOrder = {
        id: newId(),
        order_ref: newRef(),
        member_id: member.id,
        member_name: member.full_name,
        member_code: member.member_code,
        member_phone: member.phone,
        plan_id: plan.id,
        plan_name: plan.name,
        kind: input.kind,
        renew_from_membership_id: input.kind === 'renewal' ? previous?.id ?? null : null,
        start_date: startDate,
        end_date: null,
        base_minor: plan.price_minor,
        coupon_code: couponCode,
        discount_minor: totals.discountMinor,
        taxable_minor: totals.taxableMinor,
        tax_rate_bps: plan.tax_rate_bps,
        tax_inclusive: plan.tax_inclusive,
        tax_minor: totals.taxMinor,
        amount_minor: totals.totalMinor,
        currency: 'INR',
        vpa: settings.upi_vpa,
        payee_name: settings.upi_payee_name,
        status: 'pending',
        utr: null,
        expires_at: new Date(Date.now() + settings.upi_order_expiry_minutes * 60_000).toISOString(),
        submitted_at: null,
        submitted_by_name: null,
        verified_at: null,
        verified_by_name: null,
        verify_note: null,
        rejected_at: null,
        rejected_reason: null,
        cancelled_at: null,
        expired_at: null,
        payment_id: null,
        membership_id: null,
        invoice_id: null,
        invoice_no: null,
        receipt_no: null,
        created_via: profile.role === 'member' ? 'member' : 'desk',
        created_by_name: profile.display_name,
        created_at: createdAt,
        updated_at: createdAt,
      };
      load().unshift(order);
      save();
      addAudit(database, 'upi_order.created', 'payment_order', order.id, {
        context: { order_ref: order.order_ref, amount_minor: order.amount_minor, created_via: order.created_via },
        profile,
      });
      commit(database);
      return view(profile, order);
    },

    async submitUtr(orderId, utr) {
      const { database, profile, order } = forActor(orderId);
      const clean = normalizeUtr(utr);
      if (!isValidUtr(clean)) throw new ApiError('VALIDATION', 'Enter the 12-digit UTR (UPI reference number) from your UPI app.');
      if (order.status === 'submitted' && order.utr === clean) return view(profile, order);
      if (order.status === 'expired') {
        throw new ApiError('CONFLICT', 'This order expired before a UTR was entered. If you already paid, show the UTR at the front desk.');
      }
      if (order.status !== 'pending') throw new ApiError('CONFLICT', 'A UTR can only be entered for an unpaid order.');
      assertUtrUnused(database, clean, order.id);
      Object.assign(order, { status: 'submitted' as UpiOrderStatus, utr: clean, submitted_at: nowIso(), submitted_by_name: profile.display_name, updated_at: nowIso() });
      save();
      addAudit(database, 'upi_order.utr_submitted', 'payment_order', order.id, { context: { order_ref: order.order_ref, utr: clean }, profile });
      commit(database);
      return view(profile, order);
    },

    async verify(orderId, note) {
      const database = db();
      const profile = currentProfile(database);
      if (!canVerify(profile)) throw new ApiError('FORBIDDEN', 'You do not have permission to verify UPI payments.');
      const { order } = forActor(orderId);
      if (order.status === 'verified') throw new ApiError('CONFLICT', 'This UPI payment is already verified.');
      if (order.status !== 'submitted' || !order.utr) throw new ApiError('CONFLICT', 'Only orders with a submitted UTR can be verified.');
      assertUtrUnused(database, order.utr, order.id);
      const notes = `UPI order ${order.order_ref}${order.coupon_code ? ` (coupon ${order.coupon_code})` : ''}`;
      // Like upi_order_verify: the member paid when they entered the UTR, so the period never starts earlier.
      const submittedDay = order.submitted_at ? gymToday(new Date(order.submitted_at)) : order.start_date;
      const startDate = submittedDay > order.start_date ? submittedDay : order.start_date;
      // Coupon orders redeem the coupon inside the same step (coupon_redeem_internal), like the server.
      const input = {
        plan_id: order.plan_id,
        start_date: startDate,
        ...(order.coupon_code ? { coupon_code: order.coupon_code } : { discount_minor: order.discount_minor }),
        notes,
        create_invoice: true,
      };
      const membership = order.kind === 'renewal' && order.renew_from_membership_id
        ? await demoMembershipsApi.renew(order.renew_from_membership_id, input)
        : await demoMembershipsApi.create({ ...input, member_id: order.member_id });
      if (membership.total_minor !== order.amount_minor) {
        throw new ApiError('CONFLICT', 'The membership total no longer matches the amount paid. Reject this order or record the payment manually.');
      }
      const payment = await demoPaymentsApi.record({
        member_id: order.member_id,
        membership_id: membership.id,
        amount_minor: order.amount_minor,
        mode: 'upi',
        reference: order.utr,
        received_at: order.submitted_at ?? nowIso(),
        notes: `UPI order ${order.order_ref} verified${note?.trim() ? `: ${note.trim()}` : ''}`,
      });
      const fresh = db();
      const invoice = fresh.invoices.find((candidate) => candidate.membership_id === membership.id && candidate.status !== 'cancelled');
      Object.assign(order, {
        status: 'verified' as UpiOrderStatus,
        verified_at: nowIso(),
        verified_by_name: profile.display_name,
        verify_note: note?.trim() || null,
        payment_id: payment.id,
        membership_id: membership.id,
        invoice_id: invoice?.id ?? null,
        invoice_no: invoice?.invoice_no ?? null,
        receipt_no: payment.receipt_no ?? null,
        end_date: membership.end_date,
        updated_at: nowIso(),
      });
      save();
      addAudit(fresh, 'upi_order.verified', 'payment_order', order.id, {
        reason: note?.trim() || null,
        context: { order_ref: order.order_ref, utr: order.utr, payment_id: payment.id },
        profile,
      });
      commit(fresh);
      return view(profile, order);
    },

    async reject(orderId, reason) {
      const database = db();
      const profile = currentProfile(database);
      if (!canVerify(profile)) throw new ApiError('FORBIDDEN', 'You do not have permission to reject UPI payments.');
      if (reason.trim().length < 5) throw new ApiError('VALIDATION', 'Give a reason of at least 5 characters. The member will see it.');
      const { order } = forActor(orderId);
      if (order.status !== 'pending' && order.status !== 'submitted') {
        throw new ApiError('CONFLICT', 'Only unpaid or submitted orders can be rejected.');
      }
      Object.assign(order, { status: 'rejected' as UpiOrderStatus, rejected_at: nowIso(), rejected_reason: reason.trim(), updated_at: nowIso() });
      save();
      addAudit(database, 'upi_order.rejected', 'payment_order', order.id, { reason: reason.trim(), context: { order_ref: order.order_ref }, profile });
      commit(database);
      return view(profile, order);
    },

    async cancel(orderId) {
      const { database, profile, order } = forActor(orderId);
      if (order.status !== 'pending') {
        throw new ApiError('CONFLICT', 'Only unpaid orders can be cancelled. Submitted payments are verified or rejected by the gym.');
      }
      Object.assign(order, { status: 'cancelled' as UpiOrderStatus, cancelled_at: nowIso(), updated_at: nowIso() });
      save();
      addAudit(database, 'upi_order.cancelled', 'payment_order', order.id, { context: { order_ref: order.order_ref }, profile });
      commit(database);
      return view(profile, order);
    },

    async get(orderId) {
      const { profile, order } = forActor(orderId);
      return view(profile, order);
    },

    async list(filters = {}) {
      const database = db();
      const profile = currentProfile(database);
      expireDue();
      const search = filters.search?.trim().toLowerCase();
      const scope = load().filter((order) =>
        visibleTo(profile, order)
        && (!filters.member_id || order.member_id === filters.member_id)
        && (!filters.created_via || order.created_via === filters.created_via)
        && (!filters.from || order.created_at.slice(0, 10) >= filters.from)
        && (!filters.to || order.created_at.slice(0, 10) <= filters.to)
        && (!search
          || order.order_ref.toLowerCase().includes(search)
          || (order.utr ?? '').includes(search)
          || order.member_name.toLowerCase().includes(search)
          || order.member_code.toLowerCase().includes(search)));
      const counts = { pending: 0, submitted: 0, verified: 0, rejected: 0, expired: 0, cancelled: 0 };
      for (const order of scope) counts[order.status] += 1;
      const status = filters.status ?? 'all';
      const rank = (order: UpiOrder) => (order.status === 'submitted' ? 0 : order.status === 'pending' ? 1 : 2);
      const rows = scope
        .filter((order) => status === 'all' || order.status === status || (status === 'open' && (order.status === 'pending' || order.status === 'submitted')))
        .sort((a, b) => rank(a) - rank(b)
          || (rank(a) === 0 ? (a.submitted_at ?? '').localeCompare(b.submitted_at ?? '') : b.created_at.localeCompare(a.created_at)))
        .map((order) => view(profile, order));
      return { ...paginate(rows, filters.page ?? 1, filters.page_size ?? 25), counts };
    },

    async pendingCount() {
      const database = db();
      const profile = currentProfile(database);
      if (profile.role === 'member') throw new ApiError('FORBIDDEN', 'You do not have permission to perform this action.');
      expireDue();
      const mine = load().filter((order) => visibleTo(profile, order));
      return {
        submitted: mine.filter((order) => order.status === 'submitted').length,
        pending: mine.filter((order) => order.status === 'pending').length,
        can_verify: canVerify(profile),
      };
    },
  };
}
