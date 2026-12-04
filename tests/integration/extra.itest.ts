import { describe, expect, it } from 'vitest';
import { supabaseApi as api } from '@/lib/api/supabase';
import { ApiError } from '@/lib/api/errors';
import { createMember, createMemberWithLogin, createPlan, createStaffWithLogin } from './fixtures';
import { signInAs, signInAsOwner, sql, today } from './harness';

describe('role-scoped reads and remaining admin operations', () => {
  it('plans.list (direct table read) works for staff and members (UPI checkout, member registration)', async () => {
    const plan = await createPlan({ price_minor: 70000 });
    const { userId: staffUser } = await createStaffWithLogin('Plan Reader Staff');
    const { userId: memberUser } = await createMemberWithLogin('Plan Reader Member');
    signInAs(staffUser);
    expect((await api.plans.list()).map((p) => p.id)).toContain(plan.id);
    signInAs(memberUser);
    expect((await api.plans.list()).map((p) => p.id)).toContain(plan.id);
    signInAsOwner();
  });

  it('notification preferences, pause/resume, rule save, retry/cancel and WhatsApp skip', async () => {
    signInAsOwner();
    const member = await createMember({ full_name: 'Notify Ops Member', whatsapp_enabled: true, service_updates: true, payment_reminders: true });
    const prefs = await api.notifications.savePreferences(member.id, { whatsapp_enabled: true, email_enabled: false, service_updates: true, payment_reminders: false, rejoining_marketing: false });
    expect(prefs.payment_reminders).toBe(false);
    const until = sql(`select ((now() at time zone 'Asia/Kolkata')::date + 10)::text`);
    await api.notifications.pauseMember(member.id, until, 'Member travelling');
    expect((await api.notifications.pausedMembers()).map((p) => p.member_id)).toContain(member.id);
    await api.notifications.resumeMember(member.id);
    expect((await api.notifications.pausedMembers()).map((p) => p.member_id)).not.toContain(member.id);

    const rules = await api.notifications.rules();
    const rule = rules.find((r) => r.trigger_key === 'membership_due_3d')!;
    const savedRule = await api.notifications.saveRule({ ...rule, send_time: '10:30' });
    expect(savedRule.send_time.startsWith('10:30')).toBe(true);

    // A fee reminder in the own-number queue can be skipped; its attempts are readable.
    const tpl = (await api.notifications.templates()).find((t) => t.channel === 'whatsapp' && t.template_key === 'membership_due_4d')!;
    await api.notifications.saveTemplate({ ...tpl, is_active: true });
    const shortPlan = await createPlan({ plan_type: 'custom', duration_months: 0, duration_days: 5, price_minor: 40000 });
    const due = await createMember({ full_name: 'Skip Queue Member', whatsapp_enabled: true, payment_reminders: true, service_updates: true });
    await api.memberships.create({ member_id: due.id, plan_id: shortPlan.id, start_date: today(), create_invoice: true });
    await api.notifications.runScheduler();
    const queue = await api.whatsapp.queue({ search: 'Skip Queue Member' });
    const queued = queue.rows.find((r) => r.member_id === due.id);
    expect(queued, JSON.stringify(queue)).toBeDefined();
    const skipped = await api.whatsapp.skip(queued!.id, 'Member already reminded in person');
    expect(skipped.status).toBe('cancelled');
    expect(Array.isArray(await api.notifications.attempts(queued!.id))).toBe(true);
    // retry of a cancelled row: either re-queues or is refused with a typed error
    await api.notifications.retry(queued!.id).catch((e: unknown) => expect(e).toBeInstanceOf(ApiError));
  });

  // KNOWN BACKEND BUG (REQUESTS.md "IT-1"): member_create queues the welcome while the new
  // member is still 'enquiry' (the membership is created in the next registration step);
  // in own_click mode notification_outbox_whatsapp_route -> whatsapp_manual_apply cancels it
  // at insert time ("Member record is no longer active."), so no welcome ever reaches the queue.
  // Remove `.fails` once the correctness section fixes it.
  it('registration welcome (member then membership, as MemberRegistration does) reaches the own-number queue', async () => {
    signInAsOwner();
    const welcome = (await api.notifications.templates()).find((t) => t.channel === 'whatsapp' && t.template_key === 'welcome')!;
    await api.notifications.saveTemplate({ ...welcome, is_active: true });
    const plan = await createPlan();
    const member = await createMember({ full_name: 'Welcome Queue Member', whatsapp_enabled: true, service_updates: true });
    await api.memberships.create({ member_id: member.id, plan_id: plan.id, start_date: today(), create_invoice: true });
    const queue = await api.whatsapp.queue({ search: 'Welcome Queue Member' });
    expect(queue.rows.some((r) => r.member_id === member.id && r.category === 'welcome')).toBe(true);
  });

  it('report PDF export and UPI list counts', async () => {
    signInAsOwner();
    const pdf = await api.reports.exportPdf('member_register', { from: `${today().slice(0, 4)}-01-01`, to: today() });
    expect(pdf.blob.size).toBeGreaterThan(500);
    const upi = await api.upi.list({ status: 'all' });
    expect(upi.counts).toBeDefined();
    const coupons = await api.coupons.list({ status: 'active' });
    expect(Array.isArray(coupons.rows)).toBe(true);
    const plan = await createPlan();
    await api.plans.deactivate(plan.id);
    expect((await api.plans.list()).map((p) => p.id)).not.toContain(plan.id);
    expect((await api.plans.list(true)).map((p) => p.id)).toContain(plan.id);
  });
});
