import { beforeEach, describe, expect, it } from 'vitest';
import { demoApi, resetDemoDb } from '@/lib/demo';
import { addDaysToDate, gymToday } from '@/lib/dates';
import { planEndDateForStart } from '@/lib/membership';

/** Editable membership and joining dates (owner, 2026-12-05); mirrors membership_change_dates / member_update. */
const MEMBER_INPUT = {
  full_name: 'Dates Test Member',
  phone: '9876505678',
  emergency_contact_name: 'Kin Test',
  emergency_contact_phone: '9876505699',
  joined_on: gymToday(),
  preferred_channel: 'whatsapp' as const,
};

async function setup() {
  await demoApi.auth.signIn('admin@rangadegym.in', 'Admin@123');
  const plans = await demoApi.plans.list(false);
  const plan = plans.find((p) => p.duration_months === 12 && !p.duration_days) ?? plans[0]!;
  const { member } = await demoApi.members.create(MEMBER_INPUT);
  const membership = await demoApi.memberships.create({ member_id: member.id, plan_id: plan.id, start_date: gymToday(), create_invoice: true });
  return { plan, member, membership };
}

describe('demo membership date changes', () => {
  beforeEach(() => resetDemoDb());

  it('moves the period, fills the end from the plan, keeps the issued invoice and audits it', async () => {
    const { plan, membership } = await setup();
    const start = addDaysToDate(gymToday(), -30);
    await expect(demoApi.memberships.changeDates(membership.id, { start_date: start, reason: 'typo' })).rejects.toMatchObject({ code: 'VALIDATION' });

    const updated = await demoApi.memberships.changeDates(membership.id, { start_date: start, reason: 'Registration typo' });
    expect(updated).toMatchObject({ start_date: start, end_date: planEndDateForStart(start, plan), due_date: start });
    const invoices = await demoApi.invoices.list({});
    const invoice = invoices.rows.find((row) => row.membership_id === membership.id);
    expect(invoice?.service_period_start).toBe(gymToday());

    const entered = await demoApi.memberships.changeDates(membership.id, { start_date: start, end_date: addDaysToDate(start, 300), reason: 'Agreed shorter period' });
    expect(entered.end_date).toBe(addDaysToDate(start, 300));
    const audit = await demoApi.settings.audit({});
    expect(audit.rows.filter((row) => row.action === 'membership.dates_changed')).toHaveLength(2);
  });

  it('refuses an overlap with the next period and end before start', async () => {
    const { membership } = await setup();
    await demoApi.memberships.renew(membership.id, { plan_id: membership.plan_id, start_date: addDaysToDate(membership.end_date, 1) });
    await expect(demoApi.memberships.changeDates(membership.id, { start_date: addDaysToDate(gymToday(), 10), reason: 'Move later' }))
      .rejects.toMatchObject({ code: 'CONFLICT' });
    await expect(demoApi.memberships.changeDates(membership.id, { start_date: gymToday(), end_date: addDaysToDate(gymToday(), -1), reason: 'Bad end date' }))
      .rejects.toMatchObject({ code: 'VALIDATION' });
  });

  it('is admin only, and the owner can correct the joining date (not in the future)', async () => {
    const { member, membership } = await setup();
    const joined = addDaysToDate(gymToday(), -30);
    const saved = await demoApi.members.update(member.id, { joined_on: joined });
    expect(saved).toMatchObject({ joined_on: joined, member_code: member.member_code });
    await expect(demoApi.members.update(member.id, { joined_on: addDaysToDate(gymToday(), 1) })).rejects.toMatchObject({ code: 'VALIDATION' });

    await demoApi.auth.signOut();
    await demoApi.auth.signIn('staff@rangadegym.in', 'Staff@123');
    await expect(demoApi.memberships.changeDates(membership.id, { start_date: joined, reason: 'Registration typo' })).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(demoApi.members.update(member.id, { joined_on: addDaysToDate(gymToday(), -60) })).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });
});
