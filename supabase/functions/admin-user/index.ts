import { errorResponse, jsonResponse, readJson, ResponseError, serve, verifyGymAdmin } from '../_shared/http.ts';
import {
  isBlankPassword, isWeakPasswordError, loginEmailForMobile, memberLoginEmailFallback, memberPasswordProblem,
  normaliseMobile, passwordProblem, WEAK_PASSWORD_CONFIG_MESSAGE,
} from '../_shared/logins.ts';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Account ids come from the request body: refuse anything that is not a UUID. */
function accountId(value: unknown, message = 'Account ID is required.'): string {
  const id = String(value ?? '').trim();
  if (!UUID.test(id)) throw new ResponseError(400, message);
  return id;
}

type InviteRole = 'staff' | 'member';

serve(async (request) => {
  try {
    if (request.method !== 'POST') throw new ResponseError(405, 'Method not allowed.');
    const { client, profile } = await verifyGymAdmin(request);
    const body = await readJson(request);
    // Audit rows written here name the verified admin (service-role inserts).
    const audit = (action: string, entityId: string, context?: Record<string, unknown>) =>
      client.from('audit_logs').insert({
        gym_id: profile.gym_id, actor_id: profile.id, actor_role: 'admin',
        action, entity_type: 'profile', entity_id: entityId, context: context ?? null,
      }).then(({ error }) => { if (error) console.error('Audit write failed', action); });
    const action = body.action;

    // Logins are created by the admin with a mobile number + password (no email invitation). Supabase Auth
    // needs an email, so the mobile maps to an internal address that can never receive mail (_shared/logins.ts).
    // Member logins (owner decision 2026-12-05): the password is optional and defaults to the member's
    // registered 10-digit mobile number; staff keep the admin-set letters+numbers rule.
    const createLogin = async (
      mobileInput: unknown, passwordInput: unknown, displayName: string, phone: string | null,
      options: { role: InviteRole; memberMobile?: string | null; memberId?: string },
    ) => {
      const mobile = normaliseMobile(mobileInput);
      if (!mobile) throw new ResponseError(400, 'Enter a valid 10-digit mobile number for the login.');
      let password: string;
      if (options.role === 'member') {
        const memberMobile = options.memberMobile ?? mobile;
        password = isBlankPassword(passwordInput) ? memberMobile : String(passwordInput);
        const problem = memberPasswordProblem(password, memberMobile);
        if (problem) throw new ResponseError(400, problem);
      } else {
        const problem = passwordProblem(passwordInput);
        if (problem) throw new ResponseError(400, problem);
        password = passwordInput as string;
      }
      const attempt = (email: string) => client.auth.admin.createUser({
        email, password, email_confirm: true,
        user_metadata: { display_name: displayName, gym_id: profile.gym_id, login_mobile: mobile },
      });
      const isTaken = (error: { message?: string } | null) => /already|exists|registered/i.test(error?.message ?? '');
      let email = loginEmailForMobile(mobile);
      let { data: created, error: createError } = await attempt(email);
      if (createError && isTaken(createError) && options.memberId) {
        // Family members can share one mobile number: give this member's login its own address.
        email = memberLoginEmailFallback(mobile, options.memberId);
        ({ data: created, error: createError } = await attempt(email));
      }
      if (createError || !created.user) {
        if (isWeakPasswordError(createError)) throw new ResponseError(503, WEAK_PASSWORD_CONFIG_MESSAGE);
        throw new ResponseError(409, isTaken(createError) ? 'This mobile number already has a login. Use another number or reset that login’s password.' : 'The login could not be created. Try again.');
      }
      const { error: profileError } = await client.from('profiles').insert({
        id: created.user.id, gym_id: profile.gym_id, email, display_name: displayName,
        phone: phone || mobile, account_status: 'invited',
      });
      if (profileError) {
        // Do not leave an orphan Auth user behind.
        await client.auth.admin.deleteUser(created.user.id).catch(() => undefined);
        throw new ResponseError(500, 'The login could not be linked to a gym profile. Try again.');
      }
      return created.user.id;
    };

    const activateAccount = async (userId: string, role: InviteRole) => {
      const { data: existingRole } = await client.from('user_roles')
        .select('permissions')
        .eq('user_id', userId)
        .maybeSingle();
      const permissions = (existingRole?.permissions as Record<string, boolean> | null) ?? {};
      const { error: roleError } = await client.from('user_roles').upsert({
        user_id: userId, gym_id: profile.gym_id, role, permissions, assigned_by: profile.id,
      });
      if (roleError) throw new ResponseError(500, 'The account role could not be activated.');
      const { error: activateError } = await client.from('profiles').update({ account_status: 'active' }).eq('id', userId);
      if (activateError) throw new ResponseError(500, 'The account profile could not be activated.');
      await audit('account.activated', userId, { role });
    };

    if (action === 'invite') {
      // LEGACY (v1.0.0 Android app only): "Add staff member" there still sends `invite` with a real email and no
      // password, then calls staff_create + `activate` like today. Keep it working until every phone has updated:
      // send the old activation email; if Auth cannot send mail, create the login with a random password instead
      // so the record is still saved (the admin then sets a password from Staff, or the person uses Forgot password).
      const role = body.role as InviteRole;
      const email = String(body.email ?? '').trim().toLowerCase();
      const displayName = String(body.display_name ?? '').trim().slice(0, 120);
      const phone = String(body.phone ?? '').trim().slice(0, 20) || null;
      if (!['staff', 'member'].includes(role)) throw new ResponseError(400, 'Only staff and member accounts can be invited here.');
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) throw new ResponseError(400, 'Enter a valid email address.');
      if (displayName.length < 2) throw new ResponseError(400, 'Enter the account holder’s name.');
      const metadata = { display_name: displayName, gym_id: profile.gym_id };
      const site = (Deno.env.get('APP_PUBLIC_URL')?.trim() || 'https://rangade-gymnasium.vercel.app').replace(/\/$/, '');
      let userId: string | undefined;
      const invited = await client.auth.admin.inviteUserByEmail(email, { redirectTo: `${site}/activate-account`, data: metadata });
      if (!invited.error && invited.data.user) {
        userId = invited.data.user.id;
      } else {
        if (/already|exists|registered/i.test(invited.error?.message ?? '')) {
          throw new ResponseError(409, 'This email already has a login. Use another email.');
        }
        const bytes = crypto.getRandomValues(new Uint8Array(24));
        const password = `Rg1${btoa(String.fromCharCode(...bytes)).replace(/[^A-Za-z0-9]/g, '')}`;
        const created = await client.auth.admin.createUser({ email, password, email_confirm: true, user_metadata: metadata });
        if (created.error || !created.data.user) {
          throw new ResponseError(409, /already|exists|registered/i.test(created.error?.message ?? '')
            ? 'This email already has a login. Use another email.' : 'The login could not be created. Try again.');
        }
        userId = created.data.user.id;
      }
      const { error: profileError } = await client.from('profiles').insert({
        id: userId, gym_id: profile.gym_id, email, display_name: displayName, phone, account_status: 'invited',
      });
      if (profileError) {
        await client.auth.admin.deleteUser(userId).catch(() => undefined);
        throw new ResponseError(500, 'The login could not be linked to a gym profile. Try again.');
      }
      await audit('account.login_created', userId, { role, legacy_invite: true });
      return jsonResponse({ user_id: userId });
    }

    if (action === 'create_login') {
      // Step 1 of member/staff registration with a login: the record is created next, then `activate`.
      const role = body.role as InviteRole;
      if (!['staff', 'member'].includes(role)) throw new ResponseError(400, 'Only staff and member logins can be created here.');
      const displayName = String(body.display_name ?? '').trim().slice(0, 120);
      if (displayName.length < 2) throw new ResponseError(400, 'Enter the account holder’s name.');
      const phone = String(body.phone ?? '').trim().slice(0, 20) || null;
      const userId = await createLogin(body.mobile ?? body.phone, body.password, displayName, phone, {
        role,
        memberId: typeof body.member_id === 'string' && body.member_id ? body.member_id : (role === 'member' ? crypto.randomUUID() : undefined),
        memberMobile: role === 'member' ? normaliseMobile(body.phone ?? body.mobile) : undefined,
      });
      await audit('account.login_created', userId, { role });
      return jsonResponse({ user_id: userId });
    }

    if (action === 'activate') {
      const userId = accountId(body.user_id, 'Account activation details are invalid.');
      const role = body.role as InviteRole;
      if (!['staff', 'member'].includes(role)) throw new ResponseError(400, 'Account activation details are invalid.');
      const { data: target, error: targetError } = await client.from('profiles')
        .select('id, gym_id, account_status').eq('id', userId).eq('gym_id', profile.gym_id).maybeSingle();
      if (targetError || !target || target.account_status !== 'invited') throw new ResponseError(404, 'The invited account was not found.');
      const linkQuery = role === 'member'
        ? await client.from('members').select('id').eq('auth_user_id', userId).eq('gym_id', profile.gym_id).maybeSingle()
        : await client.from('staff_profiles').select('id').eq('user_id', userId).eq('gym_id', profile.gym_id).maybeSingle();
      if (linkQuery.error || !linkQuery.data) throw new ResponseError(409, 'Create the member or staff record before activating its login.');
      await activateAccount(userId, role);
      return jsonResponse({ user_id: userId, activated: true });
    }

    if (action === 'delete_unlinked') {
      const userId = accountId(body.user_id);
      const [
        { data: target, error: targetError },
        { data: member, error: memberError },
        { data: staff, error: staffError },
        { data: role, error: roleError },
      ] = await Promise.all([
        client.from('profiles').select('id, gym_id, account_status').eq('id', userId).eq('gym_id', profile.gym_id).maybeSingle(),
        client.from('members').select('id').eq('auth_user_id', userId).maybeSingle(),
        client.from('staff_profiles').select('id').eq('user_id', userId).maybeSingle(),
        client.from('user_roles').select('user_id').eq('user_id', userId).maybeSingle(),
      ]);
      if (targetError || memberError || staffError || roleError) {
        throw new ResponseError(500, 'Could not verify the invitation links. Try again.');
      }
      if (!target || target.account_status !== 'invited') throw new ResponseError(404, 'Only an unlinked invitation from this gym can be removed.');
      if (member || staff || role) throw new ResponseError(409, 'The account is already linked to a gym record and cannot be removed.');
      const { error: deleteError } = await client.auth.admin.deleteUser(userId);
      if (deleteError) throw new ResponseError(500, 'The unlinked invitation could not be removed.');
      await audit('account.invite_removed', userId);
      return jsonResponse({ user_id: userId, deleted: true });
    }

    if (action === 'set_status') {
      const userId = accountId(body.user_id, 'Account status details are invalid.');
      const status = String(body.status ?? '');
      const reason = String(body.reason ?? '').trim().slice(0, 500);
      if (!['active', 'suspended', 'deactivated'].includes(status)) throw new ResponseError(400, 'Account status details are invalid.');
      if (reason.length < 5) throw new ResponseError(400, 'Give a reason of at least 5 characters.');
      // The RPC enforces tenant, self-suspension and last-admin rules and
      // writes the audit entry naming the verified admin.
      const { data: result, error: statusError } = await client.rpc('account_set_status', {
        p_user_id: userId, p_status: status, p_reason: reason, p_actor: profile.id,
      });
      if (statusError) throw new ResponseError(409, statusError.hint || statusError.message || 'The account status could not be changed.');
      // Block new sign-ins and refreshes, then end live sessions.
      const { error: banError } = await client.auth.admin.updateUserById(userId, {
        ban_duration: status === 'active' ? 'none' : '876000h',
      });
      if (banError) throw new ResponseError(500, 'The status was saved, but sign-in could not be blocked. Retry this action.');
      let sessionsRevoked = false;
      if (status !== 'active') {
        const { data: revoked, error: revokeError } = await client.rpc('auth_revoke_sessions', { p_user_id: userId });
        if (revokeError) console.error('Session revocation failed', revokeError.code ?? 'unknown');
        sessionsRevoked = revoked === true;
      }
      return jsonResponse({ ...(result as Record<string, unknown>), sessions_revoked: sessionsRevoked });
    }

    if (action === 'revoke_sessions') {
      const userId = accountId(body.user_id);
      const { data: target } = await client.from('profiles').select('id').eq('id', userId).eq('gym_id', profile.gym_id).maybeSingle();
      if (!target) throw new ResponseError(404, 'Account not found.');
      const { data: revoked, error: revokeError } = await client.rpc('auth_revoke_sessions', { p_user_id: userId });
      if (revokeError) throw new ResponseError(500, 'Sessions could not be revoked.');
      await audit('account.sessions_revoked', userId);
      return jsonResponse({ user_id: userId, sessions_revoked: revoked === true });
    }

    if (action === 'create_member_login') {
      // Login for an existing member: their mobile number (or the one given) + a password that defaults to
      // their registered mobile number.
      const memberId = accountId(body.member_id, 'Member ID is required.');
      const { data: member } = await client.from('members')
        .select('id, gym_id, full_name, phone, auth_user_id').eq('id', memberId).eq('gym_id', profile.gym_id).maybeSingle();
      if (!member) throw new ResponseError(404, 'Member record not found.');
      if (member.auth_user_id) throw new ResponseError(409, 'This member already has a login. Reset its password instead.');
      const userId = await createLogin(body.mobile ?? member.phone, body.password, member.full_name, member.phone || null, {
        role: 'member', memberMobile: normaliseMobile(member.phone), memberId,
      });
      const { error: linkError } = await client.rpc('member_link_login', {
        p_member_id: memberId, p_user_id: userId, p_actor: profile.id,
      });
      if (linkError) {
        await client.from('profiles').delete().eq('id', userId);
        await client.auth.admin.deleteUser(userId).catch(() => undefined);
        throw new ResponseError(409, linkError.hint || 'The member login could not be linked.');
      }
      await activateAccount(userId, 'member');
      return jsonResponse({ member_id: memberId, user_id: userId });
    }

    if (action === 'set_password') {
      // Admin sets a new password for a member or staff login (staff cannot change their own: master 11.4).
      // Member logins may be reset to (or set to) the member's registered mobile number.
      const userId = accountId(body.user_id);
      if (userId === profile.id) throw new ResponseError(400, 'Change your own password from your account settings.');
      const [{ data: target }, { data: role }] = await Promise.all([
        client.from('profiles').select('id').eq('id', userId).eq('gym_id', profile.gym_id).maybeSingle(),
        client.from('user_roles').select('role').eq('user_id', userId).eq('gym_id', profile.gym_id).maybeSingle(),
      ]);
      if (!target || !role || !['staff', 'member'].includes(role.role)) throw new ResponseError(404, 'Member or staff login not found.');
      let password: string;
      if (role.role === 'member') {
        const { data: member } = await client.from('members').select('phone')
          .eq('auth_user_id', userId).eq('gym_id', profile.gym_id).maybeSingle();
        const memberMobile = normaliseMobile(member?.phone);
        if (body.reset_to_mobile === true) {
          if (!memberMobile) throw new ResponseError(400, 'This member has no valid 10-digit mobile number on record. Set a custom password instead.');
          password = memberMobile;
        } else {
          const problem = memberPasswordProblem(body.password, memberMobile);
          if (problem) throw new ResponseError(400, problem);
          password = body.password as string;
        }
      } else {
        if (body.reset_to_mobile === true) throw new ResponseError(400, 'Staff passwords cannot be reset to the mobile number. Set a new password instead.');
        const problem = passwordProblem(body.password);
        if (problem) throw new ResponseError(400, problem);
        password = body.password as string;
        const { error: allowError } = await client.rpc('account_password_change_allow', { p_user_id: userId });
        if (allowError) throw new ResponseError(500, 'The password could not be changed. Try again.');
      }
      const { error: updateError } = await client.auth.admin.updateUserById(userId, { password });
      if (updateError) {
        if (isWeakPasswordError(updateError)) throw new ResponseError(503, WEAK_PASSWORD_CONFIG_MESSAGE);
        throw new ResponseError(500, 'The password could not be changed. Try again.');
      }
      // Sign the account out everywhere so the old password's sessions end.
      const { error: revokeError } = await client.rpc('auth_revoke_sessions', { p_user_id: userId });
      if (revokeError) console.error('Session revocation failed', revokeError.code ?? 'unknown');
      await audit('account.password_set_by_admin', userId, { role: role.role, reset_to_mobile: body.reset_to_mobile === true });
      return jsonResponse({ user_id: userId, password_set: true });
    }

    throw new ResponseError(400, 'Unknown account action.');
  } catch (error) {
    return errorResponse(error);
  }
});
