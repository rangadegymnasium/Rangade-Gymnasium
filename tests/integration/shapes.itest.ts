import { beforeAll, describe, expect, it } from 'vitest';
import { supabaseApi as api } from '@/lib/api/supabase';
import { createMemberWithLogin, createPlan, createStaffWithLogin } from './fixtures';
import { signInAs, signInAsOwner, signOut, today, uniquePhone } from './harness';
import { requiredKeys } from './ts-shapes';

/**
 * Response shape contract: every non-optional property of the TypeScript type
 * the adapter promises must be present in what the RPC actually returns
 * (value may be null where the type allows it). Missing keys are reported as
 * `Type.key (rpc)`.
 */
describe('RPC response shapes match apps/web/src/types', () => {
  const keys = requiredKeys();
  const samples: { type: string; via: string; value: unknown }[] = [];
  const add = (type: string, via: string, value: unknown) => {
    if (Array.isArray(value)) { if (value.length) samples.push({ type, via, value: value[0] }); return; }
    samples.push({ type, via, value });
  };

  beforeAll(async () => {
    signInAsOwner();
    const plan = await createPlan({ price_minor: 110000 });
    const portal = await createMemberWithLogin('Shape Portal');
    const member = portal.member;
    const { userId: staffUser } = await createStaffWithLogin('Shape Staff');
    signInAsOwner();
    add('Member', 'member_create', member);
    add('MembershipPlan', 'plan_save', plan);
    add('MembershipPlan', 'plans.list', await api.plans.list());
    const ms = await api.memberships.create({ member_id: member.id, plan_id: plan.id, start_date: today(), create_invoice: true });
    add('Membership', 'membership_get', ms);
    add('Invoice', 'membership_get.invoice', ms.invoice);
    const pay = await api.payments.record({ member_id: member.id, membership_id: ms.id, invoice_id: ms.invoice!.id, amount_minor: 10000, mode: 'cash', received_at: new Date().toISOString() });
    add('Payment', 'payment_record', pay);
    add('Payment', 'payments_list', (await api.payments.list({})).rows);
    add('Invoice', 'invoices_list', (await api.invoices.list({})).rows);
    add('Invoice', 'invoice_get', await api.invoices.get(ms.invoice!.id));
    add('Membership', 'membership_list', (await api.memberships.list({})).rows);
    add('Membership', 'memberships_for_member', await api.memberships.forMember(member.id));
    add('MemberListItem', 'members_list', (await api.members.list({})).rows);
    add('MemberDetail', 'member_get', await api.members.get(member.id));
    add('MemberDuplicate', 'members_duplicates', await api.members.duplicates(member.phone));
    add('MemberNote', 'member_note_add', await api.members.addNote(member.id, 'Shape note'));
    add('InvoiceAdjustment', 'invoice_adjustment_create', await api.invoices.createAdjustment({ invoice_id: ms.invoice!.id, adjustment_type: 'debit_note', amount_minor: 1000, reason: 'Locker fee added' }));
    add('InvoiceAdjustment', 'invoice_adjustments_list', await api.invoices.adjustmentsList());
    await api.payments.flagDispute(pay.id, 'Shape dispute');
    add('PaymentReviewItem', 'payments_review_queue', await api.payments.reviewQueue());
    add('StaffProfile', 'staff_list', await api.staff.list());
    add('Task', 'task_create', await api.tasks.create({ member_id: member.id, task_type: 'general', title: 'Shape task', due_date: today() }));
    add('Task', 'task_list', await api.tasks.list());
    add('HealthDeclaration', 'health_declaration_submit', await api.health.submit(member.id, { emergency_contact_name: 'Shape Contact', emergency_contact_phone: uniquePhone(), privacy_acknowledged: true }));
    add('HealthAccessLogEntry', 'health_access_log_list', await api.health.accessLog());
    add('PrivacyRequest', 'privacy_request_create', await api.privacy.create(member.id, 'correction', 'Fix my name spelling'));
    add('NotificationTemplate', 'notification_templates_list', await api.notifications.templates());
    add('NotificationPreferences', 'notification_preferences_get', await api.notifications.preferences(member.id));
    add('ReminderRule', 'reminder_rules_list', await api.notifications.rules());
    add('AuditLog', 'settings_audit', (await api.settings.audit({})).rows);
    add('Gym', 'settings_gym', await api.settings.gym());
    add('DashboardData', 'dashboard_data', await api.dashboard());
    add('AuthSessionState', 'app_bootstrap', await api.bootstrap());
    add('AttendanceSettings', 'attendance_settings_get', await api.attendance.settings());
    const coupon = await api.coupons.save({ code: `SHAPE${process.pid % 10000}`, kind: 'flat', amount_minor: 5000, applies_to: 'both' });
    add('Coupon', 'coupon_save', coupon);
    add('Coupon', 'coupons_list', (await api.coupons.list()).rows);
    add('CouponQuote', 'coupon_quote', await api.coupons.quote({ code: coupon.code, plan_id: plan.id, member_id: member.id, kind: 'new' }));
    add('ImportBatch', 'import_batches_list', await api.imports.batches());
    add('ReportResult', 'report_run', await api.reports.run('fee_collection', {}));
    add('PublicSiteSettings', 'public_site_settings_get', await api.publicSite.settings());
    add('UpiPendingCount', 'upi_pending_count', await api.upi.pendingCount());
    add('WhatsappQueueSummary', 'whatsapp_queue_counts', await api.whatsapp.summary());
    const link = await api.invoiceShare.create(ms.invoice!.id, 3);
    add('InvoiceShareLinkCreated', 'invoice_share_link_create', link);
    add('InvoiceShareLink', 'invoice_share_links_list', await api.invoiceShare.list(ms.invoice!.id));

    signInAs(staffUser);
    add('AttendanceToday', 'attendance_today', await api.attendance.today());
    add('AttendanceRecord', 'attendance_check_in', await api.attendance.checkIn());
    add('StaffMemberSummary', 'staff_member_summary', await api.members.staffSummary(member.id));

    signInAs(portal.userId);
    add('MemberPortalSummary', 'member_portal_summary', await api.memberPortal.summary());
    add('Payment', 'member_portal_payments', await api.memberPortal.payments());
    add('Invoice', 'member_portal_invoices', await api.memberPortal.invoices());
    add('Membership', 'member_portal_history', await api.memberPortal.membershipHistory());

    signOut();
    add('PublicSiteProfile', 'public_site_profile', await api.publicSite.profile());
    add('PublicInvoice', 'invoice_public_get', await api.invoiceShare.publicGet(link.token));
    signInAsOwner();
  });

  it('every sampled response carries the required keys of its type', () => {
    expect(samples.length).toBeGreaterThan(45);
    expect(keys.get('Member')!.length).toBeGreaterThan(15);
    expect(keys.get('Member')).not.toContain('privacy_notice_version');
    const missing: string[] = [];
    for (const sample of samples) {
      const required = keys.get(sample.type);
      expect(required, `no interface ${sample.type}`).toBeDefined();
      const value = sample.value as Record<string, unknown> | null;
      if (value === null || typeof value !== 'object') { missing.push(`${sample.type} (${sample.via}): got ${String(value)}`); continue; }
      for (const key of required!) if (!(key in value)) missing.push(`${sample.type}.${key} (${sample.via})`);
    }
    expect(missing).toEqual([]);
  });
});
