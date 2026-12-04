import { beforeAll, describe, expect, it } from 'vitest';
import { supabaseApi as api } from '@/lib/api/supabase';
import type { Member, Membership, MembershipPlan } from '@/types/domain';
import { createMember, createPlan } from './fixtures';
import { signInAsOwner, sql } from './harness';

/**
 * Every filter key the UI sends must change the result. An RPC that ignores
 * (or misspells) a key returns the unfiltered set: invisible in demo mode.
 */
const d = (offset: number) => sql(`select ((now() at time zone 'Asia/Kolkata')::date + ${offset})::text`);

describe('list filters are honoured by the RPCs', () => {
  let plan: MembershipPlan;
  let other: MembershipPlan;
  let paid: Member;
  let owing: Member;
  let old: Member;
  let msPaid: Membership;
  let msOwing: Membership;
  const tag = `Flt${process.pid}`;

  beforeAll(async () => {
    signInAsOwner();
    plan = await createPlan({ price_minor: 100000 });
    other = await createPlan({ price_minor: 300000, plan_type: 'quarterly', duration_months: 3 });
    paid = await createMember({ full_name: `${tag} Paid`, joined_on: d(-200) });
    owing = await createMember({ full_name: `${tag} Owing`, joined_on: d(-10) });
    old = await createMember({ full_name: `${tag} Lapsed`, joined_on: d(-400) });
    await createMember({ full_name: `${tag} NoPlan`, joined_on: d(-5) });
    msPaid = await api.memberships.create({ member_id: paid.id, plan_id: plan.id, start_date: d(-25), create_invoice: true });
    msOwing = await api.memberships.create({ member_id: owing.id, plan_id: other.id, start_date: d(-1), create_invoice: true });
    await api.memberships.create({ member_id: old.id, plan_id: plan.id, start_date: d(-100), create_invoice: true });
    await api.payments.record({ member_id: paid.id, membership_id: msPaid.id, invoice_id: msPaid.invoice!.id, amount_minor: 100000, mode: 'upi', reference: 'UTR-FLT', received_at: new Date().toISOString() });
    await api.payments.record({ member_id: owing.id, membership_id: msOwing.id, invoice_id: msOwing.invoice!.id, amount_minor: 1000, mode: 'cash', received_at: new Date().toISOString() });
    await api.notifications.refreshStatuses();
  });

  const names = (rows: { full_name?: string; member_name?: string }[]) => rows.map((r) => (r.full_name ?? r.member_name ?? '').replace(`${tag} `, '')).sort();

  it('members_list', async () => {
    const all = await api.members.list({ search: tag, page_size: 50 });
    expect(all.total).toBe(4);
    expect(names((await api.members.list({ search: tag, plan_id: other.id })).rows)).toEqual(['Owing']);
    expect(names((await api.members.list({ search: tag, membership_state: 'none' })).rows)).toEqual(['NoPlan']);
    expect(names((await api.members.list({ search: tag, membership_state: 'expired' })).rows)).toEqual(['Lapsed']);
    expect(names((await api.members.list({ search: tag, membership_state: 'expiring' })).rows)).toEqual(['Paid']);
    expect(names((await api.members.list({ search: tag, has_outstanding: true })).rows)).toEqual(['Lapsed', 'Owing']);
    expect(names((await api.members.list({ search: tag, has_outstanding: false })).rows)).toEqual(['NoPlan', 'Paid']);
    expect(names((await api.members.list({ search: tag, joined_from: d(-15), joined_to: d(0) })).rows)).toEqual(['NoPlan', 'Owing']);
    expect(names((await api.members.list({ search: tag, expiry_from: d(0), expiry_to: d(10) })).rows)).toEqual(['Paid']);
    expect((await api.members.list({ search: tag, sort: 'outstanding' })).rows[0]!.full_name).toBe(`${tag} Owing`);
    expect((await api.members.list({ search: tag, sort: 'expiry' })).rows.length).toBe(4);
    expect((await api.members.list({ search: tag, status: 'enquiry' })).rows.map((r) => r.status)).toEqual(['enquiry']);
  });

  it('membership_list', async () => {
    expect((await api.memberships.list({ search: tag, plan_id: other.id })).rows.map((m) => m.id)).toEqual([msOwing.id]);
    expect((await api.memberships.list({ member_id: paid.id })).rows.map((m) => m.id)).toEqual([msPaid.id]);
    expect((await api.memberships.list({ search: tag, end_date_from: d(0), end_date_to: d(10) })).rows.map((m) => m.id)).toEqual([msPaid.id]);
    const expired = await api.memberships.list({ search: tag, status: 'expired' });
    expect(expired.rows.map((m) => m.member_id)).toEqual([old.id]);
  });

  it('payments_list', async () => {
    const both = await api.payments.list({ search: tag });
    expect(both.total).toBe(2);
    expect((await api.payments.list({ search: tag, mode: 'upi' })).rows.map((p) => p.member_id)).toEqual([paid.id]);
    expect((await api.payments.list({ search: tag, member_id: owing.id })).rows.map((p) => p.member_id)).toEqual([owing.id]);
    expect((await api.payments.list({ search: tag, from: d(1), to: d(5) })).total).toBe(0);
    expect((await api.payments.list({ search: 'UTR-FLT' })).total).toBe(1);
    expect((await api.payments.list({ search: tag, status: 'reversed' })).total).toBe(0);
    expect(both.totals?.count).toBe(2);
    expect(both.totals?.by_mode?.upi).toBe(100000);
  });

  it('invoices_list and adjustments filters', async () => {
    expect((await api.invoices.list({ member_id: owing.id })).rows.map((i) => i.member_id)).toEqual([owing.id]);
    expect((await api.invoices.list({ search: tag, status: 'cancelled' })).total).toBe(0);
    expect((await api.invoices.list({ search: tag, from: d(1), to: d(9) })).total).toBe(0);
    const all = await api.invoices.list({ search: tag });
    expect(all.total).toBe(3);
    expect(all.totals?.count).toBe(3);
    await api.invoices.createAdjustment({ invoice_id: msPaid.invoice!.id, adjustment_type: 'credit_note', amount_minor: 1000, reason: 'Filter credit note' });
    expect((await api.invoices.adjustmentsList({ member_id: paid.id })).length).toBe(1);
    expect((await api.invoices.adjustmentsList({ member_id: owing.id })).length).toBe(0);
    expect((await api.invoices.adjustmentsList({ member_id: paid.id, type: 'debit_note' })).length).toBe(0);
  });

  it('tasks, privacy, audit, coupons, upi filters', async () => {
    await api.tasks.create({ member_id: paid.id, task_type: 'general', title: 'Flt task A', due_date: d(0) });
    const b = await api.tasks.create({ member_id: owing.id, task_type: 'payment_follow_up', title: 'Flt task B', due_date: d(0) });
    expect((await api.tasks.list({ member_id: owing.id })).map((t) => t.id)).toEqual([b.id]);
    expect((await api.tasks.list({ member_id: owing.id, task_type: 'general' })).length).toBe(0);
    await api.tasks.updateStatus(b.id, 'completed');
    expect((await api.tasks.list({ member_id: owing.id, status: 'open' })).length).toBe(0);

    const req = await api.privacy.create(paid.id, 'correction', 'Filter privacy');
    expect((await api.privacy.list({ member_id: paid.id })).map((r) => r.id)).toEqual([req.id]);
    expect((await api.privacy.list({ member_id: owing.id })).length).toBe(0);
    expect((await api.privacy.list({ member_id: paid.id, status: 'completed' })).length).toBe(0);

    const audit = await api.settings.audit({ action: 'payment', page_size: 100 });
    expect(audit.rows.length).toBeGreaterThan(0);
    expect(audit.rows.every((r) => r.action.startsWith('payment'))).toBe(true);
    const byEntity = await api.settings.audit({ entity_type: 'member', entity_id: paid.id, page_size: 100 });
    expect(byEntity.rows.length).toBeGreaterThan(0);
    expect(byEntity.rows.every((r) => r.entity_id === paid.id)).toBe(true);

    const code = `FLT${process.pid % 100000}`;
    await api.coupons.save({ code, kind: 'flat', amount_minor: 1000, applies_to: 'both', active: false });
    expect((await api.coupons.list({ search: code })).total).toBe(1);
    expect((await api.coupons.list({ search: code, status: 'active' })).total).toBe(0);
    expect((await api.coupons.list({ search: code, status: 'inactive' })).total).toBe(1);

    const upiAll = await api.upi.list({ member_id: paid.id });
    expect(upiAll.total).toBe(0);
  });
});
