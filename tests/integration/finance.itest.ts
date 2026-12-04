import { beforeAll, describe, expect, it } from 'vitest';
import { supabaseApi as api } from '@/lib/api/supabase';
import { ApiError } from '@/lib/api/errors';
import { createMember, createPlan } from './fixtures';
import { signInAsOwner, sql, today } from './harness';
import type { MembershipPlan } from '@/types/domain';

const fy = () => {
  const d = new Date(`${today()}T00:00:00`);
  const start = d.getMonth() >= 3 ? d.getFullYear() : d.getFullYear() - 1;
  return `${String(start % 100).padStart(2, '0')}-${String((start + 1) % 100).padStart(2, '0')}`;
};

describe('memberships, payments and invoices', () => {
  let plan: MembershipPlan;
  beforeAll(async () => {
    signInAsOwner();
    plan = await createPlan({ price_minor: 200000 });
  });

  it('lists plans (direct table read) including the new plan', async () => {
    const plans = await api.plans.list();
    expect(plans.map((p) => p.id)).toContain(plan.id);
    const updated = await api.plans.save({ ...plan, description: 'Updated', duration_days: null }, plan.id);
    expect(updated.description).toBe('Updated');
  });

  it('creates a membership with an FY-numbered invoice, records and reverses payments', async () => {
    signInAsOwner();
    const member = await createMember({ full_name: 'Finance Member' });
    const membership = await api.memberships.create({ member_id: member.id, plan_id: plan.id, start_date: today(), create_invoice: true });
    expect(membership.member_id).toBe(member.id);
    expect(membership.total_minor).toBe(200000);
    expect(membership.outstanding_minor).toBe(200000);
    expect(membership.invoice?.invoice_no).toMatch(new RegExp(`^RG/${fy()}/\\d+$`));
    const invoiceId = membership.invoice!.id;

    const payment = await api.payments.record({
      member_id: member.id, membership_id: membership.id, invoice_id: invoiceId,
      amount_minor: 50000, mode: 'cash', received_at: new Date().toISOString(),
    });
    expect(payment.status).toBe('paid');
    expect(payment.receipt_no).toBeTruthy();
    expect((await api.invoices.get(invoiceId)).balance_minor).toBe(150000);

    const receipt = await api.payments.receiptPdf(payment.id);
    expect(receipt.blob.size).toBeGreaterThan(500);
    const invoicePdf = await api.invoices.pdf(invoiceId);
    expect(invoicePdf.filename).toMatch(/\.pdf$/);

    const list = await api.payments.list({ member_id: member.id });
    expect(list.total).toBe(1);
    expect(list.rows[0]!.id).toBe(payment.id);
    expect(list.totals?.paid_minor).toBe(50000);

    const reversed = await api.payments.reverse(payment.id, 'Entered against the wrong member');
    expect(reversed.status).toBe('reversed');
    expect((await api.invoices.get(invoiceId)).balance_minor).toBe(200000);

    const overpay = await api.payments.record({
      member_id: member.id, membership_id: membership.id, invoice_id: invoiceId,
      amount_minor: 999999, mode: 'upi', reference: 'UTR123', received_at: new Date().toISOString(),
    }).catch((e: unknown) => e);
    expect(overpay).toBeInstanceOf(ApiError);
  });

  it('flags and resolves a payment dispute through the review queue', async () => {
    signInAsOwner();
    const member = await createMember({ full_name: 'Dispute Member' });
    const membership = await api.memberships.create({ member_id: member.id, plan_id: plan.id, start_date: today(), create_invoice: true });
    const payment = await api.payments.record({
      member_id: member.id, membership_id: membership.id, invoice_id: membership.invoice!.id,
      amount_minor: 200000, mode: 'card', reference: 'CARD-1', received_at: new Date().toISOString(),
    });
    const flagged = await api.payments.flagDispute(payment.id, 'Bank says charge failed');
    expect(flagged.dispute_status).toBe('open');
    const queue = await api.payments.reviewQueue();
    expect(queue.find((q) => q.id === payment.id)?.review_kind).toBe('disputed');
    const underReview = await api.payments.list({ review_status: 'under_review', member_id: member.id });
    expect(underReview.total).toBe(1);
    const resolved = await api.payments.resolveDispute(payment.id, 'upheld', 'Bank confirmed settlement');
    expect(resolved.dispute_status).toBe('resolved_upheld');
    expect(resolved.status).toBe('paid');
  });

  it('numbers invoices sequentially, cancels one and issues a credit note', async () => {
    signInAsOwner();
    const m1 = await createMember({ full_name: 'Invoice One' });
    const m2 = await createMember({ full_name: 'Invoice Two' });
    const ms1 = await api.memberships.create({ member_id: m1.id, plan_id: plan.id, start_date: today(), create_invoice: true });
    const ms2 = await api.memberships.create({ member_id: m2.id, plan_id: plan.id, start_date: today(), create_invoice: true });
    const n1 = Number(ms1.invoice!.invoice_no.split('/').pop());
    const n2 = Number(ms2.invoice!.invoice_no.split('/').pop());
    expect(n2).toBe(n1 + 1);
    expect(ms1.invoice!.financial_year).toBe(fy());

    const page = await api.invoices.list({ search: 'Invoice One' });
    expect(page.rows.map((r) => r.id)).toContain(ms1.invoice!.id);
    expect(page.totals).toBeDefined();

    const cancelled = await api.invoices.cancel(ms2.invoice!.id, 'Member changed their mind');
    expect(cancelled.status).toBe('cancelled');

    await api.payments.record({
      member_id: m1.id, membership_id: ms1.id, invoice_id: ms1.invoice!.id,
      amount_minor: 200000, mode: 'cash', received_at: new Date().toISOString(),
    });
    const credit = await api.invoices.createAdjustment({ invoice_id: ms1.invoice!.id, adjustment_type: 'credit_note', amount_minor: 50000, reason: 'Goodwill discount after complaint' });
    expect(credit.adjustment_no).toMatch(new RegExp(`^RG/CN/${fy()}/\\d+$`));
    expect(credit.amount_minor).toBe(50000);
    expect((await api.invoices.adjustments(ms1.invoice!.id)).map((a) => a.id)).toContain(credit.id);
    expect((await api.invoices.adjustmentsList({})).map((a) => a.id)).toContain(credit.id);
    const after = await api.invoices.get(ms1.invoice!.id);
    expect(after.credit_minor).toBe(50000);
    expect(after.refund_due_minor).toBe(50000);
  });

  it('renews with a coupon, freezes, extends and holds', async () => {
    signInAsOwner();
    const member = await createMember({ full_name: 'Renewal Member' });
    const first = await api.memberships.create({ member_id: member.id, plan_id: plan.id, start_date: today(), create_invoice: true });
    const coupon = await api.coupons.save({ code: `RENEW${process.pid % 10000}`, kind: 'percent', percent_bps: 1000, applies_to: 'renewal', active: true });
    expect(coupon.status).toBe('active');
    const quote = await api.coupons.quote({ code: coupon.code, plan_id: plan.id, member_id: member.id, kind: 'renewal' });
    expect(quote.valid).toBe(true);
    expect(quote.discount_minor).toBe(20000);

    const renewed = await api.memberships.renew(first.id, { plan_id: plan.id, start_date: sql(`select ('${first.end_date}'::date + 1)::text`), create_invoice: true, coupon_code: coupon.code });
    expect(renewed.renewed_from_id).toBe(first.id);
    expect(renewed.discount_minor).toBe(20000);
    expect(renewed.total_minor).toBe(180000);
    const redemptions = await api.coupons.redemptions(coupon.id);
    expect(redemptions).toHaveLength(1);
    const coupons = await api.coupons.list({ search: coupon.code });
    expect(coupons.rows[0]!.redemption_count).toBe(1);

    const listed = await api.memberships.list({ member_id: member.id });
    expect(listed.total).toBe(2);
    expect(await api.memberships.forMember(member.id)).toHaveLength(2);

    const extended = await api.memberships.extend(renewed.id, 5, 'Gym closed for maintenance');
    expect(extended.extension_days).toBe(5);
    const held = await api.memberships.setHold(first.id, true, 'Payment pending verification');
    expect(held.status).toBe('on_hold');
    await api.memberships.setHold(first.id, false, 'Verified');
    const deactivated = await api.coupons.setActive(coupon.id, false, 'Campaign over');
    expect(deactivated.active).toBe(false);
  });

  it('freezes a membership within the plan limits', async () => {
    signInAsOwner();
    const member = await createMember({ full_name: 'Freeze Member' });
    const ms = await api.memberships.create({ member_id: member.id, plan_id: plan.id, start_date: today(), create_invoice: true });
    const start = sql(`select ((now() at time zone 'Asia/Kolkata')::date + 2)::text`);
    const end = sql(`select ((now() at time zone 'Asia/Kolkata')::date + 6)::text`);
    const frozen = await api.memberships.freeze(ms.id, start, end, 'Travelling for work');
    expect(frozen.freeze_start).toBe(start);
    expect(frozen.freeze_end).toBe(end);
    expect(frozen.end_date > ms.end_date).toBe(true);
  });
});
