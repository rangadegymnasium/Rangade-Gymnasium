import { beforeEach, describe, expect, it } from 'vitest';
import { demoApi, resetDemoDb } from '@/lib/demo';

/** Admin-created logins: login ID = mobile number, password set by the admin (owner decision 2026-12-04). */
async function asAdmin() {
  await demoApi.auth.signIn('admin@rangadegym.in', 'Admin@123');
}

const MEMBER_INPUT = {
  full_name: 'Kiran Login Test',
  phone: '9876501234',
  emergency_contact_name: 'Asha Test',
  emergency_contact_phone: '9876501299',
  joined_on: '2026-12-01',
  preferred_channel: 'whatsapp' as const,
};

describe('demo admin-created mobile logins', () => {
  beforeEach(async () => {
    resetDemoDb();
    await asAdmin();
  });

  it('registers a member with a login (no email) and the member signs in with the mobile number', async () => {
    await expect(demoApi.members.create({ ...MEMBER_INPUT, create_login: true, login_password: 'short1' })).rejects.toMatchObject({ code: 'VALIDATION' });
    const { member } = await demoApi.members.create({ ...MEMBER_INPUT, create_login: true, login_password: 'Gym2026pass' });
    expect(member.email ?? null).toBeNull();
    expect(member.auth_user_id).toBeTruthy();

    await demoApi.auth.signOut();
    await expect(demoApi.auth.signIn('98765 01234', 'wrong-password1')).rejects.toMatchObject({ code: 'UNAUTHENTICATED' });
    const user = await demoApi.auth.signIn('98765 01234', 'Gym2026pass');
    expect(user).toMatchObject({ role: 'member', member_id: member.id });
  });

  it('creates a login for an existing member, rejects a taken mobile, and resets the password', async () => {
    const { member } = await demoApi.members.create(MEMBER_INPUT);
    expect(member.auth_user_id ?? null).toBeNull();
    await expect(demoApi.members.createLogin(member.id, 'short1')).rejects.toMatchObject({ code: 'VALIDATION' });
    const { user_id: userId } = await demoApi.members.createLogin(member.id, 'FirstPass123');
    await expect(demoApi.members.createLogin(member.id, 'FirstPass123')).rejects.toMatchObject({ code: 'CONFLICT' });

    await demoApi.members.setLoginPassword(userId, 'SecondPass456');
    const audit = await demoApi.settings.audit({});
    expect(audit.rows.map((r) => r.action)).toEqual(expect.arrayContaining(['account.login_created', 'account.password_set_by_admin']));

    await demoApi.auth.signOut();
    await expect(demoApi.auth.signIn('9876501234', 'FirstPass123')).rejects.toMatchObject({ code: 'UNAUTHENTICATED' });
    const user = await demoApi.auth.signIn('+91 98765 01234', 'SecondPass456');
    expect(user.role).toBe('member');
  });

  it('member login password defaults to the mobile number; resets can go back to it (owner decision 2026-12-05)', async () => {
    const { member } = await demoApi.members.create({ ...MEMBER_INPUT, create_login: true });
    expect(member.auth_user_id).toBeTruthy();
    // A family member sharing the mobile gets their own login.
    const { member: sibling } = await demoApi.members.create({ ...MEMBER_INPUT, full_name: 'Kiran Sibling Test', allow_duplicate: true, duplicate_override_reason: 'Family member' });
    const { user_id: siblingUser } = await demoApi.members.createLogin(sibling.id);
    expect(siblingUser).toBeTruthy();
    // Digits other than their own mobile still need letters.
    await expect(demoApi.members.setLoginPassword(member.auth_user_id!, '9876500000')).rejects.toMatchObject({ code: 'VALIDATION' });
    await demoApi.members.setLoginPassword(member.auth_user_id!, 'Custom2026pass');
    await demoApi.members.setLoginPassword(member.auth_user_id!, '9876501234');
    await demoApi.members.setLoginPassword(member.auth_user_id!, 'Custom2026pass');
    await demoApi.members.setLoginPassword(member.auth_user_id!);
    // Staff passwords keep the full rule.
    const staff = await demoApi.staff.create({ designation: 'Trainer', joining_date: '2026-12-01', create_login: true, full_name: 'Digits Staff', phone: '9876504444', email: '', password: 'StaffPass111' });
    await expect(demoApi.staff.setLoginPassword(staff.user_id, '9876504444')).rejects.toMatchObject({ code: 'VALIDATION' });

    await demoApi.auth.signOut();
    const user = await demoApi.auth.signIn('9876501234', '9876501234');
    expect(user).toMatchObject({ role: 'member', member_id: member.id });
  });

  it('adds staff with a password and no email; staff sign in by mobile and only the admin resets their password', async () => {
    const base = { designation: 'Trainer', joining_date: '2026-12-01', create_login: true };
    await expect(demoApi.staff.create({ ...base, full_name: 'No Password', phone: '9876502222', email: '' })).rejects.toMatchObject({ code: 'VALIDATION' });
    const first = await demoApi.staff.create({ ...base, full_name: 'Staff One', phone: '9876502222', email: '', password: 'StaffPass111' });
    // A second staff member without an email must not clash on the blank email.
    await demoApi.staff.create({ ...base, full_name: 'Staff Two', phone: '9876503333', email: '', password: 'StaffPass222' });
    await expect(
      demoApi.staff.create({ ...base, full_name: 'Same Mobile', phone: '9876502222', email: '', password: 'StaffPass333' }),
    ).rejects.toMatchObject({ code: 'CONFLICT' });
    // Editing the profile keeps the mobile login working.
    await demoApi.staff.update(first.id, { full_name: 'Staff One', phone: first.phone, email: 'one@example.test', designation: 'Front desk', joining_date: '2026-12-01' });

    await demoApi.staff.setLoginPassword(first.user_id, 'StaffReset999');

    await demoApi.auth.signOut();
    await expect(demoApi.auth.signIn('9876502222', 'StaffPass111')).rejects.toMatchObject({ code: 'UNAUTHENTICATED' });
    const user = await demoApi.auth.signIn('9876502222', 'StaffReset999');
    expect(user.role).toBe('staff');
    await expect(demoApi.auth.changePassword('StaffReset999', 'StaffOwn12345')).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(demoApi.staff.setLoginPassword(first.user_id, 'StaffOwn12345')).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });
});
