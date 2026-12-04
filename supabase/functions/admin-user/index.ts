import { errorResponse, jsonResponse, readJson, requestOrigin, ResponseError, serve, verifyGymAdmin } from '../_shared/http.ts';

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

    if (action === 'invite') {
      const role = body.role as InviteRole;
      const email = String(body.email ?? '').trim().toLowerCase();
      const displayName = String(body.display_name ?? '').trim().slice(0, 120);
      const phone = String(body.phone ?? '').trim().slice(0, 20);
      if (!['staff', 'member'].includes(role)) throw new ResponseError(400, 'Only staff and member accounts can be invited here.');
      if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) throw new ResponseError(400, 'Enter a valid email address.');
      if (displayName.length < 2) throw new ResponseError(400, 'Enter the account holder’s name.');

      const { data: invited, error: inviteError } = await client.auth.admin.inviteUserByEmail(email, {
        redirectTo: `${requestOrigin(request).replace(/\/$/, '')}/activate-account`,
        data: { display_name: displayName, gym_id: profile.gym_id },
      });
      if (inviteError || !invited.user) throw new ResponseError(409, inviteError?.message || 'The invitation could not be created.');

      const { error: profileError } = await client.from('profiles').insert({
        id: invited.user.id,
        gym_id: profile.gym_id,
        email,
        display_name: displayName,
        phone: phone || null,
        account_status: 'invited',
      });
      if (profileError) {
        // Do not leave an orphan Auth user that could later be invited into another gym.
        await client.auth.admin.deleteUser(invited.user.id).catch(() => undefined);
        throw new ResponseError(500, 'The invitation could not be linked to a gym profile. Retry the invitation.');
      }
      await audit('account.invited', invited.user.id, { role });
      return jsonResponse({ user_id: invited.user.id });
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
      const permissions = { health_access: false, export_reports: false, manage_payments: false, reverse_payments: false, manage_staff: false, manage_settings: false, manage_roles: false };
      const { error: roleError } = await client.from('user_roles').upsert({
        user_id: userId, gym_id: profile.gym_id, role, permissions, assigned_by: profile.id,
      });
      if (roleError) throw new ResponseError(500, 'The account role could not be activated.');
      const { error: activateError } = await client.from('profiles').update({ account_status: 'active' }).eq('id', userId);
      if (activateError) throw new ResponseError(500, 'The account profile could not be activated.');
      await audit('account.activated', userId, { role });
      return jsonResponse({ user_id: userId, activated: true });
    }

    if (action === 'delete_unlinked') {
      const userId = accountId(body.user_id);
      const [{ data: target }, { data: member }, { data: staff }, { data: role }] = await Promise.all([
        client.from('profiles').select('id, gym_id, account_status').eq('id', userId).eq('gym_id', profile.gym_id).maybeSingle(),
        client.from('members').select('id').eq('auth_user_id', userId).maybeSingle(),
        client.from('staff_profiles').select('id').eq('user_id', userId).maybeSingle(),
        client.from('user_roles').select('user_id').eq('user_id', userId).maybeSingle(),
      ]);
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

    if (action === 'invite_member_login') {
      // Invites a login for an existing member. Auth sends the invitation to the
      // member's stored email, so the address is verified when they accept it.
      const memberId = accountId(body.member_id, 'Member ID is required.');
      const { data: member } = await client.from('members')
        .select('id, gym_id, full_name, phone, email, auth_user_id').eq('id', memberId).eq('gym_id', profile.gym_id).maybeSingle();
      if (!member) throw new ResponseError(404, 'Member record not found.');
      if (member.auth_user_id) throw new ResponseError(409, 'This member already has a login.');
      const email = String(member.email ?? '').trim().toLowerCase();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) throw new ResponseError(400, 'Add a valid email address to the member record first.');
      const { data: invited, error: inviteError } = await client.auth.admin.inviteUserByEmail(email, {
        redirectTo: `${requestOrigin(request).replace(/\/$/, '')}/activate-account`,
        data: { display_name: member.full_name, gym_id: profile.gym_id },
      });
      if (inviteError || !invited.user) throw new ResponseError(409, inviteError?.message || 'The invitation could not be created.');
      const { error: profileError } = await client.from('profiles').insert({
        id: invited.user.id, gym_id: profile.gym_id, email, display_name: member.full_name,
        phone: member.phone || null, account_status: 'invited',
      });
      if (profileError) {
        await client.auth.admin.deleteUser(invited.user.id).catch(() => undefined);
        throw new ResponseError(500, 'The invitation could not be linked to a gym profile.');
      }
      const { error: linkError } = await client.rpc('member_link_login', {
        p_member_id: memberId, p_user_id: invited.user.id, p_actor: profile.id,
      });
      if (linkError) {
        await client.from('profiles').delete().eq('id', invited.user.id);
        await client.auth.admin.deleteUser(invited.user.id).catch(() => undefined);
        throw new ResponseError(409, linkError.hint || 'The member login could not be linked.');
      }
      // Profile stays `invited` until the member accepts; activation follows the existing flow.
      return jsonResponse({ member_id: memberId, user_id: invited.user.id });
    }

    if (action === 'resend_invite') {
      const userId = accountId(body.user_id);
      const { data: target } = await client.from('profiles')
        .select('id, email, display_name, account_status').eq('id', userId).eq('gym_id', profile.gym_id).maybeSingle();
      if (!target) throw new ResponseError(404, 'Account not found.');
      const { data: authUser } = await client.auth.admin.getUserById(userId);
      // Only a pending invitation can be re-sent: never re-open a suspended or
      // deactivated login, or one whose owner already set a password.
      const pending = target.account_status === 'invited'
        || (target.account_status === 'active' && !authUser?.user?.email_confirmed_at && !authUser?.user?.last_sign_in_at);
      if (!pending) throw new ResponseError(409, 'This login is already activated or is not active.');
      const { error: resendError } = await client.auth.admin.inviteUserByEmail(target.email, {
        redirectTo: `${requestOrigin(request).replace(/\/$/, '')}/activate-account`,
        data: { display_name: target.display_name, gym_id: profile.gym_id },
      });
      if (resendError) throw new ResponseError(409, resendError.message || 'The invitation could not be re-sent.');
      await audit('account.invite_resent', userId);
      return jsonResponse({ user_id: userId, resent: true });
    }

    throw new ResponseError(400, 'Unknown account action.');
  } catch (error) {
    return errorResponse(error);
  }
});
