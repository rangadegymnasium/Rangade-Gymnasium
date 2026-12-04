import { beforeAll, describe, expect, it } from 'vitest';
import { supabaseApi as api } from '@/lib/api/supabase';
import { ApiError } from '@/lib/api/errors';
import type { Membership, MembershipPlan } from '@/types/domain';
import { createMember, createMemberWithLogin, createPlan, createStaffWithLogin } from './fixtures';
import { signInAs, signInAsOwner, signOut, today } from './harness';

/** Privileged adapter calls must be refused (not silently empty) for lower roles. */
describe('role guards through the real adapter', () => {
  let plan: MembershipPlan;
  let ms: Membership;
  let staffUser: string;
  let memberUser: string;
  let otherMemberId: string;

  beforeAll(async () => {
    plan = await createPlan();
    const m = await createMember({ full_name: 'Guard Target' });
    otherMemberId = m.id;
    signInAsOwner();
    ms = await api.memberships.create({ member_id: m.id, plan_id: plan.id, start_date: today(), create_invoice: true });
    staffUser = (await createStaffWithLogin('Guard Staff')).userId;
    memberUser = (await createMemberWithLogin('Guard Member')).userId;
  });

  const privileged = () => ({
    'payments.record': () => api.payments.record({ member_id: otherMemberId, membership_id: ms.id, invoice_id: ms.invoice!.id, amount_minor: 100, mode: 'cash', received_at: new Date().toISOString() }),
    'payments.list': () => api.payments.list({}),
    'invoices.cancel': () => api.invoices.cancel(ms.invoice!.id, 'guard test'),
    'invoices.createAdjustment': () => api.invoices.createAdjustment({ invoice_id: ms.invoice!.id, adjustment_type: 'credit_note', amount_minor: 100, reason: 'guard test' }),
    'plans.save': () => api.plans.save({ ...plan, description: undefined, name: 'Hacked plan' }, plan.id),
    'coupons.save': () => api.coupons.save({ code: 'GUARD1', kind: 'flat', amount_minor: 100, applies_to: 'both' }),
    'imports.batches': () => api.imports.batches(),
    'imports.commit': () => api.imports.commit('members', [{ row: 2, full_name: 'X Y', phone: '9876500000' }], 'guard'),
    'staff.list': () => api.staff.list(),
    'settings.updateGym': () => api.settings.gym().then((g) => api.settings.updateGym({ ...g, settings: {} } as never)),
    'settings.audit': () => api.settings.audit({}),
    'notifications.runScheduler': () => api.notifications.runScheduler(),
    'members.merge': () => api.members.merge(otherMemberId, otherMemberId, 'guard test'),
    'reports.run fee_collection': () => api.reports.run('fee_collection', {}),
    'upi.verify': () => api.upi.verify('00000000-0000-4000-8000-000000000000'),
    'invoiceShare.create': () => api.invoiceShare.create(ms.invoice!.id),
    'staff.updatePermissions': () => api.staff.updatePermissions(staffUser, { manage_payments: true }),
    'publicSite.saveSettings': () => api.publicSite.saveSettings({ public_show_plans: false }),
  });

  for (const role of ['staff', 'member', 'anon'] as const) {
    it(`${role} is refused every privileged call`, async () => {
      if (role === 'staff') signInAs(staffUser);
      else if (role === 'member') signInAs(memberUser);
      else signOut();
      const allowed: string[] = [];
      for (const [name, call] of Object.entries(privileged())) {
        const result = await call().then(() => 'resolved', (e: unknown) => (e instanceof ApiError ? 'refused' : `threw ${String(e)}`));
        if (result !== 'refused') allowed.push(`${name}: ${result}`);
      }
      signInAsOwner();
      expect(allowed).toEqual([]);
    });
  }
});
