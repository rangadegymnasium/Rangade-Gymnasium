import { supabaseApi as api } from '@/lib/api/supabase';
import type { CreateMemberInput, MembershipPlan, PlanInput } from '@/types/domain';
import { invitedUsers, signInAsOwner, sql, today, uniquePhone } from './harness';

export function memberInput(overrides: Partial<CreateMemberInput> = {}): CreateMemberInput {
  return {
    full_name: 'Integration Member',
    phone: uniquePhone(),
    emergency_contact_name: 'Emergency Contact',
    emergency_contact_phone: uniquePhone(),
    joined_on: today(),
    preferred_channel: 'whatsapp',
    ...overrides,
  };
}

export async function createMember(overrides: Partial<CreateMemberInput> = {}) {
  signInAsOwner();
  return (await api.members.create(memberInput(overrides))).member;
}

let planSeq = 0;
export async function createPlan(overrides: Partial<PlanInput> = {}): Promise<MembershipPlan> {
  signInAsOwner();
  planSeq += 1;
  return api.plans.save({
    name: `IT Monthly ${process.pid}-${planSeq}`,
    plan_type: 'monthly',
    duration_months: 1,
    duration_days: null,
    price_minor: 150000,
    tax_rate_bps: 0,
    tax_inclusive: false,
    freeze_allowed: true,
    max_freeze_days: 30,
    grace_days: 3,
    is_active: true,
    ...overrides,
  });
}

/** Member with an activated portal login (emulated invite + real member_create). */
export async function createMemberWithLogin(name = 'Portal Member') {
  const email = `member.${uniquePhone()}@it.test`;
  const member = await createMember({ full_name: name, email, create_login: true });
  const userId = invitedUsers.get(email);
  if (!userId) throw new Error('invite emulation did not run');
  return { member, userId, email };
}

let staffSeq = 0;
export async function createStaffWithLogin(name = 'Desk Staff') {
  signInAsOwner();
  staffSeq += 1;
  const email = `staff.${process.pid}.${staffSeq}.${uniquePhone()}@it.test`;
  const staff = await api.staff.create({
    full_name: name, phone: uniquePhone(), email, designation: 'Front desk', joining_date: sql(`select ((now() at time zone 'Asia/Kolkata')::date - 30)::text`), create_login: true,
  });
  return { staff, userId: staff.user_id, email };
}
