import { errorResponse, handleOptions, jsonResponse, requestOrigin, ResponseError, serviceClient, verifyGymAdmin } from '../_shared/http.ts';

type InviteRole = 'staff' | 'member';

Deno.serve(async (request) => {
  const options = handleOptions(request);
  if (options) return options;
  try {
    if (request.method !== 'POST') throw new ResponseError(405, 'Method not allowed.');
    const { client, profile } = await verifyGymAdmin(request);
    const body = await request.json() as Record<string, unknown>;
    const action = body.action;

    if (action === 'invite') {
      const role = body.role as InviteRole;
      const email = String(body.email ?? '').trim().toLowerCase();
      const displayName = String(body.display_name ?? '').trim();
      const phone = String(body.phone ?? '').trim();
      if (!['staff', 'member'].includes(role)) throw new ResponseError(400, 'Only staff and member accounts can be invited here.');
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) throw new ResponseError(400, 'Enter a valid email address.');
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
        throw new ResponseError(500, 'The invitation could not be linked to a gym profile. Check Auth and Profiles before retrying.');
      }
      return jsonResponse({ user_id: invited.user.id });
    }

    if (action === 'activate') {
      const userId = String(body.user_id ?? '');
      const role = body.role as InviteRole;
      if (!userId || !['staff', 'member'].includes(role)) throw new ResponseError(400, 'Account activation details are invalid.');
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
      return jsonResponse({ user_id: userId, activated: true });
    }

    if (action === 'delete_unlinked') {
      const userId = String(body.user_id ?? '');
      if (!userId) throw new ResponseError(400, 'Account ID is required.');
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
      return jsonResponse({ user_id: userId, deleted: true });
    }

    throw new ResponseError(400, 'Unknown account action.');
  } catch (error) {
    return errorResponse(error);
  }
});
