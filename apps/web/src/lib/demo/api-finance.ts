import { ApiError } from '@/lib/api/errors';
import type { AppApi } from '@/lib/api/types';
import { addDaysToDate, financialYearFor, formatDate, gymToday } from '@/lib/dates';
import { formatInvoiceNumber, formatReceiptNumber } from '@/lib/invoice-number';
import {
  calculateExtension,
  calculateFreeze,
  changeDatesProblem,
  computeMembershipEndDate,
  planEndDateForStart,
  shiftedDueDate,
} from '@/lib/membership';
import { computeInvoiceTotals, formatINR } from '@/lib/money';
import type {
  Invoice,
  InvoiceTotals,
  Membership,
  MembershipInput,
  MembershipPlan,
  Payment,
  PaymentInput,
  PaymentMode,
  PaymentTotals,
  PlanInput,
  Receipt,
} from '@/types/domain';
import {
  activeInvoiceFor,
  addAudit,
  assertAmount,
  commit,
  currentProfile,
  db,
  newId,
  nowIso,
  paginate,
  requireAdmin,
} from './helpers';
import { demoRedeemCoupon } from './api-coupons';
import { cancelPendingFeeReminders, queueNotification } from './notifications';
import type { DemoDb, DemoProfile } from './types';

function nextInvoiceNumber(database: DemoDb, day: string): { fy: string; number: string } {
  const fy = financialYearFor(day);
  const next = (database.counters.invoice[fy] ?? 0) + 1;
  database.counters.invoice[fy] = next;
  return { fy, number: formatInvoiceNumber(database.gym.invoice_prefix, fy, next) };
}

function nextReceiptNumber(database: DemoDb, day: string): { fy: string; number: string } {
  const fy = financialYearFor(day);
  const next = (database.counters.receipt[fy] ?? 0) + 1;
  database.counters.receipt[fy] = next;
  return { fy, number: formatReceiptNumber(database.gym.invoice_prefix, fy, next) };
}

function invoiceForMembership(database: DemoDb, membership: Membership, invoiceDate = gymToday()): Invoice {
  const existing = activeInvoiceFor(database, membership.id);
  if (existing) return existing;
  const member = database.members.find((candidate) => candidate.id === membership.member_id);
  if (!member) throw new ApiError('NOT_FOUND', 'Member record not found.');
  const { fy, number } = nextInvoiceNumber(database, invoiceDate);
  const invoice: Invoice = {
    id: newId(),
    gym_id: database.gym.id,
    member_id: member.id,
    membership_id: membership.id,
    invoice_no: number,
    financial_year: fy,
    invoice_date: invoiceDate,
    status: 'finalised',
    member_name_snapshot: member.full_name,
    member_phone_snapshot: member.phone,
    member_address_snapshot: member.address,
    plan_name_snapshot: membership.plan_name,
    service_period_start: membership.start_date,
    service_period_end: membership.end_date,
    taxable_minor: membership.total_minor - membership.tax_minor,
    discount_minor: membership.discount_minor,
    tax_rate_bps:
      membership.total_minor - membership.tax_minor > 0
        ? Math.round((membership.tax_minor / (membership.total_minor - membership.tax_minor)) * 10_000)
        : 0,
    tax_minor: membership.tax_minor,
    total_minor: membership.total_minor,
    amount_paid_minor: 0,
    balance_minor: membership.total_minor,
    due_date: membership.due_date,
    pdf_path: null,
    finalised_at: nowIso(),
    cancelled_at: null,
    cancellation_reason: null,
    created_at: nowIso(),
    member_code: member.member_code,
  };
  database.invoices.push(invoice);
  membership.invoice = invoice;
  membership.paid_minor = 0;
  membership.outstanding_minor = invoice.total_minor;
  return invoice;
}

function createMembershipRecord(
  database: DemoDb,
  profile: DemoProfile,
  input: MembershipInput,
  renewedFromId: string | null = null,
): Membership {
  const member = database.members.find((candidate) => candidate.id === input.member_id);
  if (!member) throw new ApiError('NOT_FOUND', 'Member record not found.');
  if (member.status === 'cancelled') throw new ApiError('CONFLICT', 'A cancelled member cannot be assigned a membership.');
  const plan = database.plans.find((candidate) => candidate.id === input.plan_id);
  if (!plan) throw new ApiError('NOT_FOUND', 'Membership plan not found.');
  if (!plan.is_active) throw new ApiError('CONFLICT', 'This membership plan is inactive.');
  const startDate = input.start_date;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(startDate)) throw new ApiError('VALIDATION', 'Enter a valid start date.');
  const endDate = computeMembershipEndDate(startDate, plan);
  const dueDate = input.due_date || startDate;
  if (dueDate < startDate || dueDate > endDate) {
    throw new ApiError('VALIDATION', 'The due date must fall within the membership period.');
  }
  let discount = input.discount_minor ?? 0;
  if (discount < 0 || discount > plan.price_minor) {
    throw new ApiError('VALIDATION', 'Discount cannot exceed the plan price.');
  }
  const membershipId = newId();
  const overlap = database.memberships.find(
    (candidate) =>
      candidate.member_id === member.id &&
      candidate.status !== 'cancelled' &&
      candidate.start_date <= endDate &&
      candidate.end_date >= startDate,
  );
  if (overlap) {
    throw new ApiError('CONFLICT', `This member already has a membership covering ${formatDate(startDate)} – ${formatDate(endDate)}.`);
  }
  const couponCode = input.coupon_code?.trim();
  if (couponCode) {
    if (discount > 0) throw new ApiError('VALIDATION', 'Use either a manual discount or a coupon, not both.');
    discount = demoRedeemCoupon(database, profile, {
      code: couponCode,
      planId: plan.id,
      memberId: member.id,
      kind: renewedFromId ? 'renewal' : 'new',
      reference: `membership:${membershipId}`,
    }).discount_minor;
  }
  const totals = computeInvoiceTotals({
    priceMinor: plan.price_minor,
    discountMinor: discount,
    taxRateBps: plan.tax_rate_bps,
    taxInclusive: plan.tax_inclusive,
  });
  const membership: Membership = {
    id: membershipId,
    gym_id: database.gym.id,
    member_id: member.id,
    plan_id: plan.id,
    plan_name: plan.name,
    start_date: startDate,
    end_date: endDate,
    due_date: dueDate,
    price_minor: plan.price_minor,
    discount_minor: totals.discountMinor,
    tax_minor: totals.taxMinor,
    total_minor: totals.totalMinor,
    status: startDate > gymToday() ? 'upcoming' : 'active',
    freeze_start: null,
    freeze_end: null,
    extension_days: 0,
    grace_days: plan.grace_days,
    renewed_from_id: renewedFromId,
    notes: input.notes?.trim() || null,
    created_at: nowIso(),
    updated_at: nowIso(),
    member_name: member.full_name,
    member_code: member.member_code,
    invoice: null,
    paid_minor: 0,
    outstanding_minor: totals.totalMinor,
    days_remaining: null,
    effective_status: 'active',
  };
  database.memberships.push(membership);
  addAudit(database, renewedFromId ? 'membership.renewed' : 'membership.created', 'membership', membership.id, {
    context: {
      member_id: member.id,
      plan_id: plan.id,
      start_date: startDate,
      end_date: endDate,
      total_minor: totals.totalMinor,
      renewed_from_id: renewedFromId,
    },
    profile,
  });
  if (input.create_invoice !== false) {
    const invoice = invoiceForMembership(database, membership);
    addAudit(database, 'invoice.finalised', 'invoice', invoice.id, {
      context: { invoice_no: invoice.invoice_no, total_minor: invoice.total_minor, membership_id: membership.id },
      profile,
    });
  }
  commit(database);
  return database.memberships.find((candidate) => candidate.id === membership.id) ?? membership;
}

export const demoPlansApi: AppApi['plans'] = {
  async list(includeInactive = false) {
    const database = db();
    const profile = currentProfile(database);
    if (profile.role === 'admin') {
      return database.plans
        .filter((plan) => includeInactive || plan.is_active)
        .sort((a, b) => a.price_minor - b.price_minor);
    }
    return database.plans.filter((plan) => plan.is_active).sort((a, b) => a.price_minor - b.price_minor);
  },

  async save(input: PlanInput, id?: string) {
    const database = db();
    const profile = requireAdmin(database);
    if (input.price_minor <= 0) throw new ApiError('VALIDATION', 'Plan price must be greater than zero.');
    if (input.plan_type === 'custom' && !input.duration_days) {
      throw new ApiError('VALIDATION', 'Custom plans need a duration in days.');
    }
    if (input.plan_type !== 'custom' && input.duration_months < 1) {
      throw new ApiError('VALIDATION', 'Plan duration must be at least one month.');
    }
    const timestamp = nowIso();
    const values = {
      name: input.name.trim(),
      description: input.description?.trim() || null,
      plan_type: input.plan_type,
      duration_months: input.plan_type === 'custom' ? 0 : input.duration_months,
      duration_days: input.plan_type === 'custom' ? (input.duration_days ?? null) : null,
      price_minor: input.price_minor,
      tax_rate_bps: input.tax_rate_bps,
      tax_inclusive: input.tax_inclusive,
      freeze_allowed: input.freeze_allowed,
      max_freeze_days: input.max_freeze_days,
      grace_days: input.grace_days,
      is_active: input.is_active,
    };
    if (id) {
      const existing = database.plans.find((plan) => plan.id === id);
      if (!existing) throw new ApiError('NOT_FOUND', 'Membership plan not found.');
      const before = { ...existing };
      Object.assign(existing, values, { updated_at: timestamp });
      addAudit(database, 'plan.updated', 'membership_plan', id, {
        context: { before, after: existing },
        profile,
      });
      commit(database);
      return existing;
    }
    const plan: MembershipPlan = {
      id: newId(),
      gym_id: database.gym.id,
      ...values,
      created_at: timestamp,
      updated_at: timestamp,
    };
    database.plans.push(plan);
    addAudit(database, 'plan.created', 'membership_plan', plan.id, {
      context: { name: plan.name, price_minor: plan.price_minor },
      profile,
    });
    commit(database);
    return plan;
  },

  async deactivate(id) {
    const database = db();
    const profile = requireAdmin(database);
    const plan = database.plans.find((candidate) => candidate.id === id);
    if (!plan) throw new ApiError('NOT_FOUND', 'Membership plan not found.');
    plan.is_active = false;
    plan.updated_at = nowIso();
    addAudit(database, 'plan.deactivated', 'membership_plan', id, { context: { name: plan.name }, profile });
    commit(database);
  },
};

export const demoMembershipsApi: AppApi['memberships'] = {
  async list(filters) {
    const database = db();
    requireAdmin(database);
    const query = filters.search?.trim().toLowerCase() ?? '';
    let rows = [...database.memberships].sort((a, b) => b.start_date.localeCompare(a.start_date));
    if (filters.member_id) rows = rows.filter((membership) => membership.member_id === filters.member_id);
    if (filters.plan_id) rows = rows.filter((membership) => membership.plan_id === filters.plan_id);
    if (filters.end_date_from) rows = rows.filter((membership) => membership.end_date >= filters.end_date_from!);
    if (filters.end_date_to) rows = rows.filter((membership) => membership.end_date <= filters.end_date_to!);
    if (filters.status && filters.status !== 'all') {
      rows = rows.filter((membership) => membership.effective_status === filters.status);
    }
    if (query) {
      rows = rows.filter((membership) => {
        const member = database.members.find((candidate) => candidate.id === membership.member_id);
        return (
          membership.plan_name.toLowerCase().includes(query) ||
          (member?.full_name.toLowerCase().includes(query) ?? false) ||
          (member?.member_code.toLowerCase().includes(query) ?? false)
        );
      });
    }
    return paginate(rows, filters.page ?? 1, filters.page_size ?? 20);
  },

  async forMember(memberId) {
    const database = db();
    const profile = currentProfile(database);
    if (profile.role === 'member' && profile.member_id !== memberId) {
      throw new ApiError('FORBIDDEN', 'You can only view your own membership history.');
    }
    if (profile.role === 'staff') {
      // Staff can see status and dates, not financial fields.
      return database.memberships
        .filter((membership) => membership.member_id === memberId)
        .sort((a, b) => b.start_date.localeCompare(a.start_date))
        .map((membership) => ({ ...membership, paid_minor: 0, outstanding_minor: 0, invoice: null }));
    }
    return database.memberships
      .filter((membership) => membership.member_id === memberId)
      .sort((a, b) => b.start_date.localeCompare(a.start_date));
  },

  async create(input) {
    const database = db();
    const profile = requireAdmin(database);
    return createMembershipRecord(database, profile, input);
  },

  async renew(id, input) {
    const database = db();
    const profile = requireAdmin(database);
    const previous = database.memberships.find((membership) => membership.id === id);
    if (!previous) throw new ApiError('NOT_FOUND', 'Membership not found.');
    const startDate = input.start_date || addDaysToDate(previous.end_date, 1);
    return createMembershipRecord(
      database,
      profile,
      { ...input, member_id: previous.member_id, start_date: startDate },
      previous.id,
    );
  },

  async freeze(id, freezeStart, freezeEnd, reason) {
    const database = db();
    const profile = requireAdmin(database);
    if (!reason.trim()) throw new ApiError('VALIDATION', 'A reason is required for a freeze.');
    const membership = database.memberships.find((candidate) => candidate.id === id);
    if (!membership) throw new ApiError('NOT_FOUND', 'Membership not found.');
    if (!['active', 'expiring_soon', 'upcoming'].includes(membership.effective_status)) {
      throw new ApiError('CONFLICT', 'Only an active or upcoming membership can be frozen.');
    }
    const plan = database.plans.find((candidate) => candidate.id === membership.plan_id);
    if (!plan) throw new ApiError('NOT_FOUND', 'Plan not found.');
    const before = { ...membership };
    const result = calculateFreeze(membership, plan, freezeStart, freezeEnd);
    membership.end_date = result.end_date;
    membership.freeze_start = result.freeze_start;
    membership.freeze_end = result.freeze_end;
    membership.status = 'frozen';
    membership.updated_at = nowIso();
    const cancelled = cancelPendingFeeReminders(database, membership.id, 'Membership freeze applied; reminder schedule recalculated.');
    addAudit(database, 'membership.frozen', 'membership', membership.id, {
      reason,
      context: { before, after: membership, freeze_days: result.freeze_days, cancelled_reminders: cancelled },
      profile,
    });
    commit(database);
    return database.memberships.find((candidate) => candidate.id === id) ?? membership;
  },

  async extend(id, days, reason, amountMinor, discountMinor = 0) {
    const database = db();
    const profile = requireAdmin(database);
    if (!reason.trim()) throw new ApiError('VALIDATION', 'A reason is required for an extension.');
    assertAmount(amountMinor, 'Add-on amount');
    if (discountMinor < 0 || discountMinor > amountMinor) throw new ApiError('VALIDATION', 'Discount cannot be more than the add-on amount.');
    const membership = database.memberships.find((candidate) => candidate.id === id);
    if (!membership) throw new ApiError('NOT_FOUND', 'Membership not found.');
    if (membership.status === 'cancelled') throw new ApiError('CONFLICT', 'A cancelled membership cannot be extended.');
    const before = { ...membership };
    membership.end_date = calculateExtension(membership.end_date, days);
    membership.extension_days += days;
    const netMinor = amountMinor - discountMinor;
    membership.total_minor += netMinor;
    membership.updated_at = nowIso();
    const invoice = invoiceForMembership(database, membership);
    invoice.debit_minor = (invoice.debit_minor ?? 0) + amountMinor;
    invoice.credit_minor = (invoice.credit_minor ?? 0) + discountMinor;
    invoice.balance_minor = Math.max(0, invoice.total_minor + invoice.debit_minor - (invoice.credit_minor ?? 0) - invoice.amount_paid_minor);
    membership.outstanding_minor = invoice.balance_minor;
    const cancelled = cancelPendingFeeReminders(database, membership.id, 'Membership extension applied; reminder schedule recalculated.');
    addAudit(database, 'membership.extended', 'membership', membership.id, {
      reason,
      context: { before, after: membership, extension_days: days, cancelled_reminders: cancelled },
      profile,
    });
    commit(database);
    return database.memberships.find((candidate) => candidate.id === id) ?? membership;
  },

  async setHold(id, onHold, reason) {
    const database = db();
    const profile = requireAdmin(database);
    if (!reason.trim()) throw new ApiError('VALIDATION', 'A reason is required to change a hold.');
    const membership = database.memberships.find((candidate) => candidate.id === id);
    if (!membership) throw new ApiError('NOT_FOUND', 'Membership not found.');
    membership.status = onHold ? 'on_hold' : 'active';
    membership.updated_at = nowIso();
    const cancelled = onHold
      ? cancelPendingFeeReminders(database, membership.id, 'Membership placed on hold.')
      : 0;
    addAudit(database, onHold ? 'membership.held' : 'membership.hold_released', 'membership', membership.id, {
      reason,
      context: { cancelled_reminders: cancelled },
      profile,
    });
    commit(database);
    return database.memberships.find((candidate) => candidate.id === id) ?? membership;
  },

  async changeDates(id, input) {
    const database = db();
    const profile = requireAdmin(database);
    const reason = input.reason?.trim() ?? '';
    if (reason.length < 5) throw new ApiError('VALIDATION', 'Enter a reason for the date change (at least 5 characters).');
    const isDate = (value: string | undefined) => Boolean(value && /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(`${value}T00:00:00Z`)));
    if (!isDate(input.start_date) || (input.end_date !== undefined && input.end_date !== '' && !isDate(input.end_date))) {
      throw new ApiError('VALIDATION', 'Enter dates as YYYY-MM-DD.');
    }
    const membership = database.memberships.find((candidate) => candidate.id === id);
    if (!membership) throw new ApiError('NOT_FOUND', 'Membership not found.');
    const plan = database.plans.find((candidate) => candidate.id === membership.plan_id);
    if (!plan) throw new ApiError('NOT_FOUND', 'Membership plan not found.');
    const start = input.start_date;
    const end = input.end_date || planEndDateForStart(start, plan, membership.extension_days);
    const problem = changeDatesProblem(membership, start, end);
    if (problem) {
      throw new ApiError(membership.status === 'cancelled' || membership.freeze_start || membership.freeze_end ? 'CONFLICT' : 'VALIDATION', problem);
    }
    const overlap = database.memberships.some((other) => other.id !== membership.id && other.member_id === membership.member_id
      && other.status !== 'cancelled' && other.start_date <= end && other.end_date >= start);
    if (overlap) throw new ApiError('CONFLICT', 'This member already has a membership covering the selected period.');
    const before = { start_date: membership.start_date, end_date: membership.end_date, due_date: membership.due_date, status: membership.status };
    membership.due_date = shiftedDueDate(membership, start, end);
    membership.start_date = start;
    membership.end_date = end;
    membership.updated_at = nowIso();
    // Issued invoices are legal documents and keep their printed service period; drafts follow the new dates.
    const kept: string[] = [];
    for (const invoice of database.invoices.filter((candidate) => candidate.membership_id === membership.id)) {
      if (invoice.status === 'draft') {
        invoice.service_period_start = start;
        invoice.service_period_end = end;
      } else {
        kept.push(invoice.invoice_no);
      }
    }
    const cancelled = cancelPendingFeeReminders(database, membership.id, 'Membership dates changed; reminder schedule recalculated.');
    addAudit(database, 'membership.dates_changed', 'membership', membership.id, {
      reason,
      context: {
        old: before,
        new: { start_date: start, end_date: end, due_date: membership.due_date },
        end_date_source: input.end_date ? 'entered' : 'plan',
        invoices_unchanged: kept,
        reminders_cancelled: cancelled,
      },
      profile,
    });
    commit(database); // re-derives effective status and days remaining in place
    return membership;
  },
};

export const demoPaymentsApi: Omit<AppApi['payments'], 'flagDispute' | 'resolveDispute' | 'reviewQueue'> = {
  async list(filters) {
    const database = db();
    requireAdmin(database);
    const query = filters.search?.trim().toLowerCase() ?? '';
    let rows = [...database.payments].sort((a, b) => b.received_at.localeCompare(a.received_at));
    if (filters.mode && filters.mode !== 'all') rows = rows.filter((payment) => payment.mode === filters.mode);
    if (filters.status && filters.status !== 'all') {
      rows = rows.filter((payment) => payment.status === filters.status
        || (filters.status === 'disputed' && payment.dispute_status === 'open'));
    }
    const underReview = (payment: Payment) => payment.dispute_status === 'open' || payment.status === 'disputed';
    if (filters.review_status === 'under_review') rows = rows.filter(underReview);
    if (filters.review_status === 'clear') rows = rows.filter((payment) => !underReview(payment));
    if (filters.member_id) rows = rows.filter((payment) => payment.member_id === filters.member_id);
    if (filters.from) rows = rows.filter((payment) => payment.received_at.slice(0, 10) >= filters.from!);
    if (filters.to) rows = rows.filter((payment) => payment.received_at.slice(0, 10) <= filters.to!);
    if (query) {
      const digits = query.replace(/\D/g, '');
      rows = rows.filter((payment) => {
        const member = database.members.find((candidate) => candidate.id === payment.member_id);
        return (
          (member?.full_name.toLowerCase().includes(query) ?? false) ||
          (member?.member_code.toLowerCase().includes(query) ?? false) ||
          (payment.receipt_no?.toLowerCase().includes(query) ?? false) ||
          (payment.reference?.toLowerCase().includes(query) ?? false) ||
          (digits.length >= 3 && (member?.phone.replace(/\D/g, '').includes(digits) ?? false))
        );
      });
    }
    const sum = (list: Payment[]) => list.reduce((total, payment) => total + payment.amount_minor, 0);
    const paid = rows.filter((payment) => payment.status === 'paid');
    const byMode: Partial<Record<PaymentMode, number>> = {};
    for (const payment of paid) byMode[payment.mode] = (byMode[payment.mode] ?? 0) + payment.amount_minor;
    const totals: PaymentTotals = {
      count: rows.length, sum_minor: sum(rows), paid_minor: sum(paid),
      reversed_minor: sum(rows.filter((payment) => payment.status === 'reversed')),
      under_review_count: rows.filter(underReview).length, by_mode: byMode,
    };
    return { ...paginate(rows, filters.page ?? 1, filters.page_size ?? 20), totals };
  },

  async record(input: PaymentInput) {
    const database = db();
    const profile = requireAdmin(database);
    assertAmount(input.amount_minor, 'Payment');
    const allowedModes = (database.gym.settings as unknown as Record<string, unknown>).payment_modes;
    if (Array.isArray(allowedModes) && allowedModes.length > 0 && !allowedModes.includes(input.mode)) {
      throw new ApiError('VALIDATION', 'This payment mode is not enabled for the gym. Choose an allowed mode.');
    }
    const membership = database.memberships.find((candidate) => candidate.id === input.membership_id);
    if (!membership) throw new ApiError('NOT_FOUND', 'Membership not found.');
    if (membership.member_id !== input.member_id) {
      throw new ApiError('VALIDATION', 'The membership does not belong to this member.');
    }
    if (membership.status === 'cancelled') throw new ApiError('CONFLICT', 'A cancelled membership cannot receive payments.');
    const invoice = activeInvoiceFor(database, membership.id);
    if (!invoice) throw new ApiError('CONFLICT', 'Issue a membership invoice before recording a payment.');
    if (invoice.balance_minor <= 0) throw new ApiError('CONFLICT', 'This invoice is already settled.');
    if (input.amount_minor > invoice.balance_minor) {
      throw new ApiError(
        'VALIDATION',
        `Payment cannot exceed the outstanding balance of ${formatINR(invoice.balance_minor)}.`,
      );
    }
    if (input.mode !== 'cash' && !input.reference?.trim()) {
      throw new ApiError('VALIDATION', 'A transaction or reference ID is required for this payment mode.');
    }
    const member = database.members.find((candidate) => candidate.id === membership.member_id);
    if (!member) throw new ApiError('NOT_FOUND', 'Member record not found.');
    const receivedDate = input.received_at.slice(0, 10);
    if (receivedDate > gymToday()) throw new ApiError('VALIDATION', 'Payment date cannot be in the future.');
    const { number: receiptNo } = nextReceiptNumber(database, receivedDate);
    const payment: Payment = {
      id: newId(),
      gym_id: database.gym.id,
      member_id: member.id,
      membership_id: membership.id,
      invoice_id: invoice.id,
      receipt_no: receiptNo,
      amount_minor: input.amount_minor,
      mode: input.mode,
      reference: input.reference?.trim() || null,
      status: 'paid',
      received_at: new Date(`${receivedDate}T12:00:00+05:30`).toISOString(),
      notes: input.notes?.trim() || null,
      recorded_by: profile.id,
      recorded_by_name: profile.display_name,
      reversed_at: null,
      reversal_reason: null,
      created_at: nowIso(),
      member_name: member.full_name,
      member_code: member.member_code,
      membership_plan_name: membership.plan_name,
    };
    database.payments.push(payment);
    const receipt: Receipt = {
      id: newId(),
      receipt_no: receiptNo,
      payment_id: payment.id,
      member_id: member.id,
      invoice_id: invoice.id,
      amount_minor: payment.amount_minor,
      issued_at: payment.received_at,
      member_name: member.full_name,
      pdf_path: null,
    };
    database.receipts.push(receipt);

    const paidTotal = database.payments
      .filter((candidate) => candidate.invoice_id === invoice.id && candidate.status === 'paid')
      .reduce((total, candidate) => total + candidate.amount_minor, 0);
    invoice.amount_paid_minor = Math.min(invoice.total_minor, paidTotal);
    invoice.balance_minor = invoice.total_minor - invoice.amount_paid_minor;
    membership.paid_minor = invoice.amount_paid_minor;
    membership.outstanding_minor = invoice.balance_minor;

    let cancelled = 0;
    if (invoice.balance_minor === 0) {
      cancelled = cancelPendingFeeReminders(database, membership.id, 'Payment settled this billing cycle.', true);
    }
    const scheduledAt = nowIso();
    for (const channel of ['whatsapp', 'email'] as const) {
      queueNotification(database, {
        memberId: member.id,
        membershipId: membership.id,
        category: 'payment_receipt',
        channel,
        scheduledAt,
        cycleKey: `${membership.id}:${payment.id}`,
      });
      queueNotification(database, {
        memberId: member.id,
        membershipId: membership.id,
        category: 'invoice_ready',
        channel,
        scheduledAt,
        cycleKey: `${membership.id}:${invoice.id}`,
      });
    }
    addAudit(database, 'payment.recorded', 'payment', payment.id, {
      context: {
        member_id: member.id,
        invoice_id: invoice.id,
        amount_minor: payment.amount_minor,
        mode: payment.mode,
        receipt_no: receiptNo,
        balance_after: invoice.balance_minor,
        cancelled_reminders: cancelled,
      },
      profile,
    });
    commit(database);
    return database.payments.find((candidate) => candidate.id === payment.id) ?? payment;
  },

  async reverse(id, reason) {
    const database = db();
    const profile = requireAdmin(database);
    if (reason.trim().length < 5) throw new ApiError('VALIDATION', 'A reason is required to reverse a payment.');
    const payment = database.payments.find((candidate) => candidate.id === id);
    if (!payment) throw new ApiError('NOT_FOUND', 'Payment not found.');
    if (payment.status !== 'paid') throw new ApiError('CONFLICT', 'Only a completed payment can be reversed.');
    payment.status = 'reversed';
    payment.reversed_at = nowIso();
    payment.reversal_reason = reason.trim();
    const invoice = payment.invoice_id ? database.invoices.find((candidate) => candidate.id === payment.invoice_id) : null;
    if (invoice) {
      const paidTotal = database.payments
        .filter((candidate) => candidate.invoice_id === invoice.id && candidate.status === 'paid')
        .reduce((total, candidate) => total + candidate.amount_minor, 0);
      invoice.amount_paid_minor = Math.min(invoice.total_minor, paidTotal);
      invoice.balance_minor = invoice.total_minor - invoice.amount_paid_minor;
      const membership = database.memberships.find((candidate) => candidate.id === invoice.membership_id);
      if (membership) {
        membership.paid_minor = invoice.amount_paid_minor;
        membership.outstanding_minor = invoice.balance_minor;
        if (invoice.balance_minor > 0) {
          const existingTask = database.tasks.find(
            (task) => task.membership_id === membership.id && task.task_type === 'payment_follow_up' && task.status === 'open',
          );
          if (!existingTask) {
            const staff = database.staff.find((candidate) => candidate.employment_status === 'active');
            database.tasks.push({
              id: newId(),
              gym_id: database.gym.id,
              member_id: payment.member_id,
              member_name: database.members.find((candidate) => candidate.id === payment.member_id)?.full_name,
              member_code: database.members.find((candidate) => candidate.id === payment.member_id)?.member_code,
              membership_id: membership.id,
              assigned_to: staff?.user_id ?? null,
              assignee_name: staff?.full_name,
              task_type: 'payment_follow_up',
              title: 'Review reversed payment and outstanding balance',
              description: `Payment ${payment.receipt_no ?? payment.id} was reversed. ${formatINR(invoice.balance_minor)} is outstanding again.`,
              due_date: addDaysToDate(gymToday(), 1),
              status: 'open',
              priority: 'high',
              created_at: nowIso(),
              completed_at: null,
            });
          }
        }
      }
    }
    addAudit(database, 'payment.reversed', 'payment', payment.id, {
      reason: reason.trim(),
      context: {
        amount_minor: payment.amount_minor,
        receipt_no: payment.receipt_no,
        invoice_id: payment.invoice_id,
      },
      profile,
    });
    commit(database);
    return payment;
  },

  async receiptPdf(id) {
    const database = db();
    const profile = currentProfile(database);
    const payment = database.payments.find((candidate) => candidate.id === id);
    if (!payment) throw new ApiError('NOT_FOUND', 'Payment record not found.');
    if (profile.role !== 'admin' && !(profile.role === 'member' && profile.member_id === payment.member_id)) {
      throw new ApiError('FORBIDDEN', 'You do not have permission to view this receipt.');
    }
    const member = database.members.find((candidate) => candidate.id === payment.member_id);
    if (!member) throw new ApiError('NOT_FOUND', 'Member record not found.');
    const invoice = database.invoices.find((candidate) => candidate.id === payment.invoice_id) ?? null;
    const { buildReceiptPdf } = await import('@/lib/pdf/receipt-pdf');
    const bytes = await buildReceiptPdf({ gym: database.gym, payment, invoice, member });
    return {
      blob: new Blob([bytes as unknown as BlobPart], { type: 'application/pdf' }),
      filename: `${payment.receipt_no?.replaceAll('/', '-') ?? payment.id}.pdf`,
    };
  },
};

export const demoInvoicesApi: Omit<AppApi['invoices'], 'adjustments' | 'createAdjustment' | 'adjustmentsList'> = {
  async list(filters) {
    const database = db();
    requireAdmin(database);
    const query = filters.search?.trim().toLowerCase() ?? '';
    let rows = [...database.invoices].sort((a, b) => b.invoice_date.localeCompare(a.invoice_date));
    if (filters.status && filters.status !== 'all') rows = rows.filter((invoice) => invoice.status === filters.status);
    if (filters.member_id) rows = rows.filter((invoice) => invoice.member_id === filters.member_id);
    if (filters.from) rows = rows.filter((invoice) => invoice.invoice_date >= filters.from!);
    if (filters.to) rows = rows.filter((invoice) => invoice.invoice_date <= filters.to!);
    if (query) {
      rows = rows.filter((invoice) => {
        const member = database.members.find((candidate) => candidate.id === invoice.member_id);
        return (
          invoice.invoice_no.toLowerCase().includes(query) ||
          invoice.member_name_snapshot.toLowerCase().includes(query) ||
          (member?.member_code.toLowerCase().includes(query) ?? false) ||
          invoice.plan_name_snapshot.toLowerCase().includes(query)
        );
      });
    }
    const live = rows.filter((invoice) => invoice.status !== 'cancelled');
    const add = (pick: (invoice: Invoice) => number) => live.reduce((total, invoice) => total + pick(invoice), 0);
    const totals: InvoiceTotals = {
      count: rows.length,
      total_minor: add((invoice) => invoice.total_minor),
      tax_minor: add((invoice) => invoice.tax_minor),
      paid_minor: add((invoice) => invoice.amount_paid_minor),
      balance_minor: add((invoice) => invoice.balance_minor),
      credit_minor: add((invoice) => invoice.credit_minor ?? 0),
      cancelled_count: rows.length - live.length,
    };
    return { ...paginate(rows, filters.page ?? 1, filters.page_size ?? 20), totals };
  },

  async get(id) {
    const database = db();
    const profile = currentProfile(database);
    const invoice = database.invoices.find((candidate) => candidate.id === id);
    if (!invoice) throw new ApiError('NOT_FOUND', 'Invoice not found.');
    if (profile.role === 'member' && profile.member_id !== invoice.member_id) {
      throw new ApiError('FORBIDDEN', 'You can only view your own invoices.');
    }
    if (profile.role === 'staff') throw new ApiError('FORBIDDEN', 'Staff cannot view invoices.');
    return invoice;
  },

  async pdf(id) {
    const database = db();
    const profile = currentProfile(database);
    const invoice = database.invoices.find((candidate) => candidate.id === id);
    if (!invoice) throw new ApiError('NOT_FOUND', 'Invoice not found.');
    if (profile.role === 'member' && profile.member_id !== invoice.member_id) {
      throw new ApiError('FORBIDDEN', 'You can only download your own invoices.');
    }
    if (profile.role === 'staff') throw new ApiError('FORBIDDEN', 'Staff cannot download invoices.');
    const member = database.members.find((candidate) => candidate.id === invoice.member_id);
    const payments = database.payments.filter((payment) => payment.invoice_id === invoice.id);
    const { buildInvoicePdf } = await import('@/lib/pdf/invoice-pdf');
    const bytes = await buildInvoicePdf({ gym: database.gym, invoice, payments, memberEmail: member?.email });
    addAudit(database, 'invoice.downloaded', 'invoice', invoice.id, {
      context: { invoice_no: invoice.invoice_no, format: 'pdf' },
      profile,
    });
    commit(database);
    return {
      blob: new Blob([bytes as unknown as BlobPart], { type: 'application/pdf' }),
      filename: `${invoice.invoice_no.replaceAll('/', '-')}.pdf`,
    };
  },

  async cancel(id, reason) {
    const database = db();
    const profile = requireAdmin(database);
    if (reason.trim().length < 5) throw new ApiError('VALIDATION', 'A reason is required to cancel an invoice.');
    const invoice = database.invoices.find((candidate) => candidate.id === id);
    if (!invoice) throw new ApiError('NOT_FOUND', 'Invoice not found.');
    if (invoice.status !== 'finalised') throw new ApiError('CONFLICT', 'Only a finalised invoice can be cancelled.');
    if (database.payments.some((payment) => payment.invoice_id === invoice.id && payment.status === 'paid')) {
      throw new ApiError('CONFLICT', 'Reverse the recorded payments or issue a credit note before cancelling this invoice.');
    }
    invoice.status = 'cancelled';
    invoice.cancelled_at = nowIso();
    invoice.cancellation_reason = reason.trim();
    addAudit(database, 'invoice.cancelled', 'invoice', invoice.id, {
      reason: reason.trim(),
      context: {
        invoice_no: invoice.invoice_no,
        total_minor: invoice.total_minor,
        amount_paid_minor: invoice.amount_paid_minor,
        note: 'Finalised invoice preserved; cancellation recorded as a new state.',
      },
      profile,
    });
    commit(database);
    return invoice;
  },
};
