import { beforeAll, describe, expect, it } from 'vitest';
import { supabaseApi as api } from '@/lib/api/supabase';
import { ApiError } from '@/lib/api/errors';
import type { GymUpdateInput } from '@/lib/api/types';
import type { MembershipPlan } from '@/types/domain';
import { createMember, createMemberWithLogin, createPlan } from './fixtures';
import { signInAs, signInAsOwner, signOut, sql, today } from './harness';

async function updateSettings(settings: Record<string, unknown>) {
  const gym = await api.settings.gym();
  const input: GymUpdateInput = {
    legal_name: gym.legal_name, display_name: gym.display_name, address_line1: gym.address_line1,
    address_line2: gym.address_line2 ?? undefined, city: gym.city, state: gym.state, postal_code: gym.postal_code,
    phone: gym.phone, email: gym.email, gst_enabled: gym.gst_enabled, gstin: gym.gstin ?? undefined,
    gst_rate_bps: gym.gst_rate_bps, invoice_prefix: gym.invoice_prefix, settings: settings as GymUpdateInput['settings'],
  };
  return api.settings.updateGym(input);
}

describe('settings, UPI, reminders, WhatsApp queue, invoice share, public site', () => {
  let plan: MembershipPlan;
  beforeAll(async () => {
    signInAsOwner();
    plan = await createPlan({ price_minor: 120000 });
    const gym = await updateSettings({ portal_url: 'https://gym.example.test', upi_enabled: true, upi_vpa: 'rangade@okaxis', upi_payee_name: 'Rangade Gymnasium', whatsapp_own_number: '+919800000001' } as Record<string, unknown>);
    expect((gym.settings as unknown as Record<string, unknown>).upi_vpa).toBe('rangade@okaxis');
  });

  it('dashboard and settings reads work for the owner', async () => {
    signInAsOwner();
    const dashboard = await api.dashboard();
    expect(dashboard).toHaveProperty('totals');
    const audit = await api.settings.audit({ page: 1, page_size: 10 });
    expect(audit.rows.length).toBeGreaterThan(0);
    expect(Array.isArray(await api.settings.securityEvents())).toBe(true);
  });

  it('UPI desk order: create -> submit UTR -> verify creates payment, membership and invoice', async () => {
    signInAsOwner();
    const member = await createMember({ full_name: 'UPI Desk Member' });
    const order = await api.upi.create({ member_id: member.id, plan_id: plan.id, kind: 'new', start_date: today() });
    expect(order.status).toBe('pending');
    expect(order.amount_minor).toBe(120000);
    expect(order.vpa).toBe('rangade@okaxis');
    const submitted = await api.upi.submitUtr(order.id, '412345678901');
    expect(submitted.status).toBe('submitted');
    expect((await api.upi.pendingCount()).submitted).toBeGreaterThanOrEqual(1);
    const listed = await api.upi.list({ status: 'submitted' });
    expect(listed.rows.map((r) => r.id)).toContain(order.id);
    const verified = await api.upi.verify(order.id, 'Seen in bank app');
    expect(verified.status).toBe('verified');
    expect(verified.payment_id).toBeTruthy();
    expect(verified.membership_id).toBeTruthy();
    expect(verified.invoice_no).toBeTruthy();
    const invoice = await api.invoices.get(verified.invoice_id!);
    expect(invoice.balance_minor).toBe(0);
    expect((await api.upi.get(order.id)).status).toBe('verified');
  });

  it('UPI member order: member creates and submits, admin rejects; cancel works', async () => {
    const { userId } = await createMemberWithLogin('UPI Portal Member');
    signInAs(userId);
    const order = await api.upi.create({ plan_id: plan.id, kind: 'new' });
    expect(order.created_via).toBe('member');
    const submitted = await api.upi.submitUtr(order.id, '512345678901');
    expect(submitted.status).toBe('submitted');
    const second = await api.upi.create({ plan_id: plan.id, kind: 'new' }).catch((e: unknown) => e);
    // either a new pending order or a conflict with the open one; both are valid contracts
    if (!(second instanceof ApiError)) await api.upi.cancel((second as { id: string }).id);
    signInAsOwner();
    const rejected = await api.upi.reject(order.id, 'UTR not found in statement');
    expect(rejected.status).toBe('rejected');
  });

  it('reminder scheduler queues a WhatsApp reminder that the own-number queue can send or skip', async () => {
    signInAsOwner();
    const shortPlan = await createPlan({ plan_type: 'custom', duration_months: 0, duration_days: 5, price_minor: 50000 });
    const member = await createMember({ full_name: 'Reminder Member', whatsapp_enabled: true, payment_reminders: true, service_updates: true });
    const ms = await api.memberships.create({ member_id: member.id, plan_id: shortPlan.id, start_date: today(), create_invoice: true });
    const daysLeft = Number(sql(`select '${ms.end_date}'::date - (now() at time zone 'Asia/Kolkata')::date`));
    expect(daysLeft).toBe(4);

    // Seeded templates are inactive until the owner turns them on (Settings > Templates).
    const template = (await api.notifications.templates()).find((t) => t.channel === 'whatsapp' && t.template_key === 'membership_due_4d');
    expect(template).toBeDefined();
    const activated = await api.notifications.saveTemplate({ ...template!, is_active: true });
    expect(activated.is_active).toBe(true);

    const rules = await api.notifications.rules();
    expect(rules.find((r) => r.trigger_key === 'membership_due_4d')?.enabled).toBe(true);
    const run = await api.notifications.runScheduler();
    expect(run.queued).toBeGreaterThanOrEqual(1);
    const outbox = await api.notifications.list({ member_id: member.id });
    expect(outbox.rows.some((r) => r.category === 'membership_due_4d')).toBe(true);

    const queue = await api.whatsapp.queue({ search: 'Reminder Member' });
    expect(queue.mode).toBe('own_click');
    const item = queue.rows.find((r) => r.member_id === member.id);
    expect(item, JSON.stringify(queue)).toBeDefined();
    expect(item!.text).toContain('Reminder Member');
    const summary = await api.whatsapp.summary();
    expect(summary.can_send).toBe(true);
    const sent = await api.whatsapp.markSent(item!.id);
    expect(sent.status).toBe('sent');

    const rerun = await api.notifications.runScheduler();
    expect(rerun.queued).toBe(0);
    const status = await api.notifications.refreshStatuses();
    expect(status).toBeTruthy();
    const templates = await api.notifications.templates();
    expect(templates.length).toBeGreaterThan(0);
    const prefs = await api.notifications.preferences(member.id);
    expect(prefs.whatsapp_enabled).toBe(true);
  });

  it('invoice share link: admin creates, anon reads, revoke stops it', async () => {
    signInAsOwner();
    const member = await createMember({ full_name: 'Share Member' });
    const ms = await api.memberships.create({ member_id: member.id, plan_id: plan.id, start_date: today(), create_invoice: true });
    const link = await api.invoiceShare.create(ms.invoice!.id, 7);
    expect(link.token.length).toBeGreaterThan(20);
    expect((await api.invoiceShare.list(ms.invoice!.id)).map((l) => l.id)).toContain(link.id);
    const message = await api.whatsapp.messageForInvoice(ms.invoice!.id);
    expect(message.text).toContain(ms.invoice!.invoice_no);
    expect(message.url.startsWith('https://gym.example.test/')).toBe(true);

    signOut();
    const pub = await api.invoiceShare.publicGet(link.token);
    expect(pub.gym.display_name).toBe('Integration Gym');
    expect(JSON.stringify(pub)).toContain(ms.invoice!.invoice_no);
    expect(JSON.stringify(pub)).not.toContain(member.emergency_contact_phone);
    const bad = await api.invoiceShare.publicGet('not-a-real-token-000000000000000000').catch((e: unknown) => e);
    expect(bad).toBeInstanceOf(ApiError);

    signInAsOwner();
    await api.invoiceShare.revoke(link.id, 'Sent to the wrong number');
    signOut();
    expect(await api.invoiceShare.publicGet(link.token).catch((e: unknown) => e)).toBeInstanceOf(ApiError);
  });

  it('public site settings round-trip and anon profile shows active plans', async () => {
    signInAsOwner();
    const saved = await api.publicSite.saveSettings({ public_show_plans: true, public_opening_hours: '6 AM - 10 PM' });
    expect(saved.public_opening_hours).toBe('6 AM - 10 PM');
    expect((await api.publicSite.settings()).public_show_plans).toBe(true);
    signOut();
    const profile = await api.publicSite.profile();
    expect(profile.opening_hours).toBe('6 AM - 10 PM');
    expect(profile.plans.map((p) => p.name)).toContain(plan.name);
    expect(JSON.stringify(profile)).not.toMatch(/upi_vpa|gstin/);
  });

  it('anon cannot call staff RPCs', async () => {
    signOut();
    const err = await api.members.list({}).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    signInAsOwner();
  });
});
