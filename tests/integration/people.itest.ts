import { beforeAll, describe, expect, it } from 'vitest';
import { supabaseApi as api } from '@/lib/api/supabase';
import { ApiError } from '@/lib/api/errors';
import { parseImportCsv } from '@/lib/imports/csv';
import type { MembershipPlan } from '@/types/domain';
import { createMember, createMemberWithLogin, createPlan, createStaffWithLogin } from './fixtures';
import { signInAs, signInAsOwner, sql, today, uniquePhone } from './harness';

const expectError = async (promise: Promise<unknown>, code?: string) => {
  const error = await promise.then(() => null, (e: unknown) => e);
  expect(error, 'expected the call to be rejected').toBeInstanceOf(ApiError);
  if (code) expect((error as ApiError).code).toBe(code);
};

describe('staff and attendance', () => {
  it('creates staff, self check-in/out, admin views and corrections', async () => {
    const { staff, userId } = await createStaffWithLogin('Attendance Staff');
    expect(staff.staff_code).toBeTruthy();
    expect((await api.staff.list()).map((s) => s.id)).toContain(staff.id);
    const updated = await api.staff.update(staff.id, { full_name: 'Attendance Staff', phone: staff.phone, email: staff.email, designation: 'Trainer', joining_date: staff.joining_date });
    expect(updated.designation).toBe('Trainer');

    signInAs(userId);
    const state = await api.bootstrap();
    expect(state.user?.role).toBe('staff');
    expect(state.staff?.id).toBe(staff.id);
    const before = await api.attendance.today();
    expect(before.staff?.id).toBe(staff.id);
    const checkIn = await api.attendance.checkIn();
    expect(checkIn.check_in_at).toBeTruthy();
    await expectError(api.attendance.checkIn());
    const checkOut = await api.attendance.checkOut();
    expect(checkOut.check_out_at).toBeTruthy();
    const mine = await api.attendance.history();
    expect(mine.map((r) => r.id)).toContain(checkIn.id);
    expect(await api.attendance.mySummary(today().slice(0, 7))).toBeTruthy();
    await expectError(api.attendance.daily(today()), 'FORBIDDEN');

    signInAsOwner();
    const daily = await api.attendance.daily(today());
    expect(daily.map((r) => r.staff_id)).toContain(staff.id);
    const monthly = await api.attendance.monthly(today().slice(0, 7), staff.id);
    expect(monthly.length).toBe(1);
    const corrected = await api.attendance.correct({ attendance_id: checkIn.id, status: 'present', reason: 'Biometric clock was late' });
    expect(corrected.is_corrected).toBe(true);
    expect((await api.attendance.corrections(checkIn.id)).length).toBe(1);
    const yesterday = sql(`select ((now() at time zone 'Asia/Kolkata')::date - 1)::text`);
    const manual = await api.attendance.createManual({ staff_id: staff.id, attendance_date: yesterday, status: 'leave', reason: 'Approved sick leave' });
    expect(manual.status).toBe('leave');
    expect(Array.isArray(await api.attendance.exceptions())).toBe(true);
    const settings = await api.attendance.settings();
    const saved = await api.attendance.saveSettings({ ...settings, late_after: '09:30' });
    expect(saved.late_after).toBe('09:30');

    const perms = await api.staff.updatePermissions(userId, { health_access: true }, 'Covers the front desk');
    expect(perms.permissions.health_access).toBe(true);
    await api.staff.deactivate(staff.id, 'Left the gym');
    expect((await api.staff.list()).find((s) => s.id === staff.id)?.employment_status).toBe('deactivated');
  });
});

describe('tasks, health and privacy', () => {
  it('task lifecycle', async () => {
    const member = await createMember({ full_name: 'Task Member' });
    const task = await api.tasks.create({ member_id: member.id, task_type: 'general', title: 'Call about locker', due_date: today(), priority: 'normal' });
    expect(task.status).toBe('open');
    expect((await api.tasks.list({ member_id: member.id } as never)).map((t) => t.id)).toContain(task.id);
    const tomorrow = sql(`select ((now() at time zone 'Asia/Kolkata')::date + 1)::text`);
    expect((await api.tasks.reschedule(task.id, tomorrow, 'Member asked to call tomorrow')).due_date).toBe(tomorrow);
    expect((await api.tasks.escalate(task.id, 'Second missed call')).id).toBe(task.id);
    expect((await api.tasks.updateStatus(task.id, 'completed')).status).toBe('completed');
  });

  it('health declaration submit, view logging, flag and review', async () => {
    const member = await createMember({ full_name: 'Health Member' });
    const declaration = await api.health.submit(member.id, {
      injuries: 'Left knee ligament (2024)', emergency_contact_name: 'Spouse', emergency_contact_phone: uniquePhone(), privacy_acknowledged: true,
    });
    expect(declaration.is_current).toBe(true);
    expect((await api.health.list(member.id))[0]!.id).toBe(declaration.id);
    await api.health.flagForReview(declaration.id, 'Needs trainer sign-off');
    await api.health.markReviewed(declaration.id, 'Cleared by owner');
    const log = await api.health.accessLog(member.id);
    expect(log.length).toBeGreaterThan(0);
  });

  it('privacy request create and resolve', async () => {
    const member = await createMember({ full_name: 'Privacy Member' });
    const request = await api.privacy.create(member.id, 'access', 'Member asked for a copy of their data');
    expect(request.status).toBe('open');
    expect((await api.privacy.list({ status: 'pending' })).map((r) => r.id)).toContain(request.id);
    const resolved = await api.privacy.resolve(request.id, 'completed', 'Export handed over at the desk');
    expect(resolved.status).toBe('completed');
  });
});

describe('imports', () => {
  it('validates, commits and undoes a members batch built by the real CSV parser', async () => {
    signInAsOwner();
    const p1 = uniquePhone();
    const p2 = uniquePhone();
    const csv = `full_name,phone,email,joined_on,whatsapp_consent\nImported One,${p1},imp1@it.test,01/06/2023,no\nImported Two,${p2},,15/07/2023,yes\n`;
    const parsed = parseImportCsv('members', csv);
    expect(parsed.fileErrors).toEqual([]);
    const results = await api.imports.validate('members', parsed.rows);
    expect(results).toHaveLength(2);
    expect(results.every((r) => r.ok), JSON.stringify(results)).toBe(true);

    const commit = await api.imports.commit('members', parsed.rows, 'Legacy register (integration)');
    expect(commit.inserted).toBe(2);
    const batches = await api.imports.batches();
    expect(batches.find((b) => b.id === commit.batch_id)?.row_count).toBe(2);
    expect((await api.members.list({ search: 'Imported' })).total).toBe(2);

    const again = await api.imports.validate('members', parsed.rows);
    expect(again.every((r) => r.action === 'skip' || !r.ok || r.warnings.length > 0)).toBe(true);

    const undone = await api.imports.undo(commit.batch_id, 'Wrong file');
    expect(undone.undone_at).toBeTruthy();
    expect((await api.members.list({ search: 'Imported', status: 'all' })).rows.filter((r) => r.status !== 'cancelled')).toHaveLength(0);
  });

  it('rejects a commit with a bad row (all-or-nothing)', async () => {
    signInAsOwner();
    const parsed = parseImportCsv('members', `full_name,phone\nGood Row,${uniquePhone()}\nBad Row,12\n`);
    await expectError(api.imports.commit('members', parsed.rows, 'Bad file'), 'VALIDATION');
    expect((await api.members.list({ search: 'Good Row' })).total).toBe(0);
  });

  it('imports memberships, invoices and payments for an imported member', async () => {
    signInAsOwner();
    const plan: MembershipPlan = await createPlan({ price_minor: 100000 });
    const member = await createMember({ full_name: 'Legacy Finance Member' });
    const ms = parseImportCsv('memberships', `member_code,plan,start_date,price\n${member.member_code},${plan.name},01/11/2026,1000\n`);
    const msCommit = await api.imports.commit('memberships', ms.rows, 'Legacy memberships');
    expect(msCommit.inserted).toBe(1);
    const inv = parseImportCsv('invoices', `invoice_no,invoice_date,member_code,total\nOLD/2026/77,01/11/2026,${member.member_code},1000\n`);
    const invResults = await api.imports.validate('invoices', inv.rows);
    expect(invResults[0]!.ok, JSON.stringify(invResults)).toBe(true);
    expect((await api.imports.commit('invoices', inv.rows, 'Legacy invoices')).inserted).toBe(1);
    const pay = parseImportCsv('payments', `member_code,invoice_no,payment_date,amount,mode\n${member.member_code},OLD/2026/77,02/11/2026,400,cash\n`);
    const payResults = await api.imports.validate('payments', pay.rows);
    expect(payResults[0]!.ok, JSON.stringify(payResults)).toBe(true);
    expect((await api.imports.commit('payments', pay.rows, 'Legacy payments')).inserted).toBe(1);
    const detail = await api.members.get(member.id);
    expect(detail.outstanding_minor).toBe(60000);
  });
});

describe('reports', () => {
  beforeAll(() => signInAsOwner());
  const types = ['member_register', 'active_members', 'expiring_members', 'expired_members', 'plans', 'fee_collection', 'outstanding_fees',
    'payment_history', 'invoice_register', 'refunds_adjustments', 'payment_disputes', 'staff_attendance', 'notification_history', 'audit_logs'] as const;
  for (const type of types) {
    it(`runs ${type} and exports CSV`, async () => {
      signInAsOwner();
      const filters = type === 'staff_attendance' ? { month: today().slice(0, 7) } : { from: `${today().slice(0, 4)}-01-01`, to: today() };
      const result = await api.reports.run(type, filters);
      expect(Array.isArray(result.columns)).toBe(true);
      expect(Array.isArray(result.rows)).toBe(true);
      const csv = await api.reports.exportCsv(type, filters);
      expect(csv.content.startsWith('﻿')).toBe(true);
    });
  }
  it('staff without export permission cannot run finance reports', async () => {
    const { userId } = await createStaffWithLogin('Report Staff');
    signInAs(userId);
    await expectError(api.reports.run('fee_collection', {}));
    signInAsOwner();
  });
});

describe('member portal isolation', () => {
  it('a member sees only their own data', async () => {
    const plan = await createPlan({ price_minor: 90000 });
    const me = await createMemberWithLogin('Portal Me');
    const other = await createMemberWithLogin('Portal Other');
    signInAsOwner();
    const msMe = await api.memberships.create({ member_id: me.member.id, plan_id: plan.id, start_date: today(), create_invoice: true });
    const msOther = await api.memberships.create({ member_id: other.member.id, plan_id: plan.id, start_date: today(), create_invoice: true });
    await api.payments.record({ member_id: me.member.id, membership_id: msMe.id, invoice_id: msMe.invoice!.id, amount_minor: 10000, mode: 'cash', received_at: new Date().toISOString() });
    const otherPayment = await api.payments.record({ member_id: other.member.id, membership_id: msOther.id, invoice_id: msOther.invoice!.id, amount_minor: 20000, mode: 'cash', received_at: new Date().toISOString() });

    signInAs(me.userId);
    const summary = await api.memberPortal.summary();
    expect(summary.member.id).toBe(me.member.id);
    expect(summary.outstanding_minor).toBe(80000);
    const payments = await api.memberPortal.payments();
    expect(payments.map((p) => p.member_id)).toEqual([me.member.id]);
    const invoices = await api.memberPortal.invoices();
    expect(invoices.map((i) => i.id)).toEqual([msMe.invoice!.id]);
    expect((await api.memberPortal.membershipHistory()).map((m) => m.id)).toEqual([msMe.id]);
    expect(Array.isArray(await api.memberPortal.notifications())).toBe(true);

    await expectError(api.members.get(other.member.id));
    await expectError(api.invoices.get(msOther.invoice!.id));
    await expectError(api.payments.receiptPdf(otherPayment.id));
    await expectError(api.members.list({}));
    await expectError(api.payments.list({}));
    await expectError(api.memberships.forMember(other.member.id));
    const ownInvoice = await api.invoices.get(msMe.invoice!.id);
    expect(ownInvoice.id).toBe(msMe.invoice!.id);

    await api.memberPortal.updateProfile({ emergency_contact_name: 'New Contact', emergency_contact_phone: uniquePhone(), preferred_channel: 'whatsapp', address: 'Nalasopara East' });
    await api.memberPortal.updatePreferences({ whatsapp_enabled: true, email_enabled: false, service_updates: true, payment_reminders: true, rejoining_marketing: false });
    const renewal = await api.memberPortal.requestRenewal('Please renew my plan');
    expect(renewal.member_id).toBe(me.member.id);
    const support = await api.memberPortal.supportRequest('Locker', 'My locker key is lost');
    expect(support.member_id).toBe(me.member.id);
    const privacy = await api.memberPortal.submitPrivacyRequest('access', 'Send my data');
    expect((await api.memberPortal.privacyRequests()).map((r) => r.id)).toContain(privacy.id);
    const quote = await api.coupons.quote({ code: 'NOPE123', plan_id: plan.id, kind: 'renewal' });
    expect(quote.valid).toBe(false);

    signInAsOwner();
    const after = await api.members.get(me.member.id);
    expect(after.address).toBe('Nalasopara East');
  });
});
