-- Production adapter support and final account / delivery authorization checks.

create or replace function current_gym_id()
returns uuid
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select gym_id from profiles
  where id = auth.uid() and account_status = 'active';
$$;

create or replace function current_role_name()
returns user_role
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select ur.role from user_roles ur
  join profiles p on p.id = ur.user_id
  where ur.user_id = auth.uid() and p.account_status = 'active';
$$;

create or replace function is_admin()
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1 from user_roles ur join profiles p on p.id = ur.user_id
    where ur.user_id = auth.uid() and ur.role = 'admin' and p.account_status = 'active'
  );
$$;

create or replace function is_staff()
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1 from user_roles ur join profiles p on p.id = ur.user_id
    where ur.user_id = auth.uid() and ur.role = 'staff' and p.account_status = 'active'
  );
$$;

create or replace function is_member()
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1 from user_roles ur join profiles p on p.id = ur.user_id
    where ur.user_id = auth.uid() and ur.role = 'member' and p.account_status = 'active'
  );
$$;

create or replace function assert_admin()
returns uuid
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
begin
  if not is_admin() then perform app_error('FORBIDDEN', 'Only an active gym admin can perform this action.'); end if;
  return auth.uid();
end;
$$;

create or replace function assert_staff_or_admin()
returns uuid
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
begin
  if not (is_admin() or is_staff()) then perform app_error('FORBIDDEN', 'You do not have permission to perform this action.'); end if;
  return auth.uid();
end;
$$;

-- A deactivated member loses their login as well as their member portal access.
create or replace function member_deactivate(p_member_id uuid, p_reason text)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_member members;
begin
  perform assert_admin();
  if length(trim(coalesce(p_reason, ''))) < 5 then
    perform app_error('VALIDATION', 'Add a short reason for deactivating this member.');
  end if;
  select * into v_member from members where id = p_member_id and gym_id = current_gym_id() for update;
  if v_member.id is null then perform app_error('NOT_FOUND', 'Member record not found.'); end if;
  update members set status = 'cancelled', deactivated_at = now(), updated_by = auth.uid()
    where id = p_member_id;
  update notification_outbox set status = 'cancelled', cancelled_at = now(), cancel_reason = 'Member record deactivated.'
    where member_id = p_member_id and status = 'scheduled';
  if v_member.auth_user_id is not null then
    update profiles set account_status = 'deactivated' where id = v_member.auth_user_id;
    delete from user_roles where user_id = v_member.auth_user_id;
  end if;
  perform write_audit('member.deactivated', 'member', p_member_id, p_reason, jsonb_build_object('member_code', v_member.member_code));
end;
$$;

-- Removing the role mapping makes an already-issued access token powerless.
create or replace function staff_deactivate(p_staff_id uuid, p_reason text)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_staff staff_profiles;
begin
  perform assert_admin();
  if length(trim(coalesce(p_reason, ''))) < 5 then perform app_error('VALIDATION', 'A reason is required to deactivate a staff account.'); end if;
  select * into v_staff from staff_profiles where id = p_staff_id and gym_id = current_gym_id() for update;
  if v_staff.id is null then perform app_error('NOT_FOUND', 'Staff profile not found.'); end if;
  update staff_profiles set employment_status = 'deactivated', updated_by = auth.uid() where id = p_staff_id;
  update profiles set account_status = 'deactivated' where id = v_staff.user_id;
  delete from user_roles where user_id = v_staff.user_id;
  perform write_audit('staff.deactivated', 'staff_profile', p_staff_id, p_reason, jsonb_build_object('staff_code', v_staff.staff_code));
end;
$$;

create or replace function membership_get(p_membership_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_membership memberships;
  v_member members;
  v_role user_role;
  v_include_financial boolean;
begin
  select role into v_role from user_roles where user_id = auth.uid();
  select * into v_membership from memberships
    where id = p_membership_id and gym_id = current_gym_id();
  if v_membership.id is null then perform app_error('NOT_FOUND', 'Membership not found.'); end if;
  select * into v_member from members where id = v_membership.member_id;
  if v_role = 'member' and v_member.auth_user_id is distinct from auth.uid() then
    perform app_error('FORBIDDEN', 'You can only view your own membership.');
  end if;
  if v_role not in ('admin', 'staff', 'member') then perform app_error('FORBIDDEN', 'You do not have permission to view this membership.'); end if;
  v_include_financial := v_role = 'admin' or (v_role = 'member' and v_member.auth_user_id = auth.uid());
  return membership_json(v_membership, v_include_financial);
end;
$$;

create or replace function invoice_payments(p_invoice_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_invoice invoices;
  v_member members;
  v_role user_role;
begin
  select role into v_role from user_roles where user_id = auth.uid();
  select * into v_invoice from invoices where id = p_invoice_id and gym_id = current_gym_id();
  if v_invoice.id is null then perform app_error('NOT_FOUND', 'Invoice not found.'); end if;
  select * into v_member from members where id = v_invoice.member_id;
  if v_role = 'staff' or v_role not in ('admin', 'member') then
    perform app_error('FORBIDDEN', 'You do not have permission to view invoice payments.');
  end if;
  if v_role = 'member' and v_member.auth_user_id is distinct from auth.uid() then
    perform app_error('FORBIDDEN', 'You can only view your own invoice payments.');
  end if;
  return coalesce((
    select jsonb_agg(to_jsonb(p) order by p.received_at)
    from payments p where p.invoice_id = p_invoice_id
  ), '[]'::jsonb);
end;
$$;

-- The dispatcher claims through this function immediately before delivery. It
-- rechecks payment, membership, consent, pause state, destination and template.
create or replace function notification_dispatch_context(p_outbox_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_outbox notification_outbox;
  v_member members;
  v_gym gyms;
  v_preferences notification_preferences;
  v_membership memberships;
  v_template notification_templates;
  v_balance integer := 0;
  v_payment payments;
  v_allowed boolean := true;
  v_reason text;
  v_destination text;
begin
  if not is_service_role() then perform app_error('FORBIDDEN', 'Only the notification worker can authorize delivery.'); end if;
  select * into v_outbox from notification_outbox where id = p_outbox_id for update;
  if v_outbox.id is null then perform app_error('NOT_FOUND', 'Notification not found.'); end if;
  if v_outbox.status <> 'processing' then perform app_error('CONFLICT', 'Notification is not claimed for delivery.'); end if;
  select * into v_member from members where id = v_outbox.member_id and gym_id = v_outbox.gym_id;
  select * into v_gym from gyms where id = v_outbox.gym_id;
  select * into v_preferences from notification_preferences where member_id = v_member.id;
  if v_outbox.membership_id is not null then
    select * into v_membership from memberships where id = v_outbox.membership_id;
    select coalesce(sum(balance_minor), 0)::integer into v_balance
      from invoices where membership_id = v_membership.id and status = 'finalised';
  end if;
  select * into v_template from notification_templates
    where gym_id = v_outbox.gym_id and channel::text = v_outbox.channel::text
      and template_key::text = v_outbox.template_key and is_active;

  if v_member.id is null or v_member.status = 'cancelled' then
    v_allowed := false; v_reason := 'Member is no longer active.';
  elsif v_preferences.member_id is null then
    v_allowed := false; v_reason := 'Notification preferences are missing.';
  elsif v_member.preferred_channel = 'none' or v_member.preferred_channel::text <> v_outbox.channel::text then
    v_allowed := false; v_reason := 'Member preference does not allow this channel.';
  elsif v_outbox.channel = 'whatsapp' and (not v_preferences.whatsapp_enabled or v_member.phone is null) then
    v_allowed := false; v_reason := 'WhatsApp is disabled or no mobile number is available.';
  elsif v_outbox.channel = 'email' and (not v_preferences.email_enabled or v_member.email is null) then
    v_allowed := false; v_reason := 'Email is disabled or no email address is available.';
  elsif v_outbox.category::text in ('membership_rejoin_7d', 'membership_rejoin_final')
      and (not v_preferences.rejoining_marketing or not v_preferences.service_updates) then
    v_allowed := false; v_reason := 'Rejoining communication is not permitted.';
  elsif v_outbox.category::text not in ('welcome', 'payment_receipt', 'invoice_ready', 'renewal_confirmed', 'renewal_request', 'membership_rejoin_7d', 'membership_rejoin_final')
      and not v_preferences.payment_reminders then
    v_allowed := false; v_reason := 'Payment reminders are disabled.';
  elsif v_outbox.category::text in ('welcome', 'payment_receipt', 'invoice_ready', 'renewal_confirmed', 'renewal_request')
      and not v_preferences.service_updates then
    v_allowed := false; v_reason := 'Service updates are disabled.';
  elsif v_outbox.category::text not in ('welcome', 'payment_receipt', 'invoice_ready', 'renewal_confirmed', 'renewal_request')
      and v_preferences.paused_until is not null and v_preferences.paused_until >= business_today() then
    v_allowed := false; v_reason := 'Member reminders are paused.';
  elsif v_outbox.category::text not in ('welcome', 'payment_receipt', 'invoice_ready', 'renewal_confirmed', 'renewal_request')
      and (v_membership.id is null or v_membership.status in ('cancelled', 'frozen', 'on_hold', 'upcoming') or v_balance <= 0) then
    v_allowed := false; v_reason := 'Membership or outstanding balance no longer requires a reminder.';
  elsif v_outbox.category::text not in ('welcome', 'payment_receipt', 'invoice_ready', 'renewal_confirmed', 'renewal_request')
      and exists (
        select 1 from memberships newer
        where newer.member_id = v_member.id and newer.id <> v_membership.id
          and newer.status <> 'cancelled' and newer.start_date > v_membership.end_date
      ) then
    v_allowed := false; v_reason := 'A later membership period has replaced this cycle.';
  elsif v_outbox.category = 'payment_receipt' and not exists (
        select 1 from payments p
        where p.member_id = v_member.id and p.status = 'paid'
          and p.id::text = split_part(v_outbox.cycle_key, ':', 2)
      ) then
    v_allowed := false; v_reason := 'The related payment is no longer recorded as paid.';
  elsif v_template.id is null then
    v_allowed := false; v_reason := 'No active template is configured for this message.';
  elsif v_outbox.channel = 'whatsapp' and (v_template.approved_at is null or nullif(v_template.provider_template_name, '') is null) then
    v_allowed := false; v_reason := 'The WhatsApp template has not been approved by the provider.';
  end if;

  v_destination := case when v_outbox.channel = 'whatsapp' then v_member.phone else v_member.email end;
  select * into v_payment from payments
    where id::text = split_part(v_outbox.cycle_key, ':', 2) and member_id = v_member.id;
  return jsonb_build_object(
    'eligible', v_allowed,
    'reason', v_reason,
    'destination', v_destination,
    'category', v_outbox.category,
    'channel', v_outbox.channel,
    'template_key', v_outbox.template_key,
    'member_name', v_member.full_name,
    'member_code', v_member.member_code,
    'plan_name', v_membership.plan_name_snapshot,
    'due_date', v_membership.due_date,
    'expiry_date', v_membership.end_date,
    'outstanding_minor', v_balance,
    'payment_amount_minor', v_payment.amount_minor,
    'payment_mode', v_payment.mode,
    'receipt_no', v_payment.receipt_no,
    'gym_name', v_gym.display_name,
    'support_phone', coalesce(v_gym.settings ->> 'support_phone', v_gym.phone),
    'support_email', coalesce(v_gym.settings ->> 'support_email', v_gym.email),
    'template', case when v_template.id is null then null else to_jsonb(v_template) end
  );
end;
$$;

-- Avoid duplicate locking syntax in the original dispatcher claim query.
create or replace function notification_claim_due(p_limit integer default 20)
returns setof notification_outbox
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if not is_service_role() then perform app_error('FORBIDDEN', 'Only the reminder worker can claim notifications.'); end if;
  -- A worker may have died after a provider accepted a message but before the
  -- result was saved. Mark those jobs failed for human reconciliation; never
  -- resend an outcome that is unknown to avoid duplicate customer messages.
  with stale as (
    select id, attempts + 1 as attempt_number
    from notification_outbox
    where status = 'processing' and locked_at < now() - interval '10 minutes'
    for update skip locked
  ), attempts_logged as (
    insert into notification_attempts (outbox_id, provider, attempt_number, result, error_code, error_message)
    select id, 'worker', attempt_number, 'ambiguous', 'AMBIGUOUS', 'Delivery result was not saved before the worker stopped.'
    from stale
    returning outbox_id
  )
  update notification_outbox o
  set status = 'failed', attempts = least(o.max_attempts, o.attempts + 1),
      last_error = 'Delivery result is unknown. Check the provider before retrying.',
      locked_at = null, locked_by = null
  where o.id in (select outbox_id from attempts_logged);
  return query
  with due as (
    select id from notification_outbox
    where status = 'scheduled' and scheduled_at <= now()
      and (next_attempt_at is null or next_attempt_at <= now())
    order by scheduled_at
    limit greatest(1, least(100, p_limit))
    for update skip locked
  )
  update notification_outbox o
  set status = 'processing', locked_at = now(), locked_by = 'service'
  from due where o.id = due.id
  returning o.*;
end;
$$;

drop policy if exists health_select on health_declarations;
create policy health_select on health_declarations for select to authenticated
  using (
    gym_id = current_gym_id()
    and (has_health_access() or exists (
      select 1 from members m where m.id = health_declarations.member_id and m.auth_user_id = auth.uid()
    ))
  );

revoke execute on function membership_get(uuid) from public, anon;
revoke execute on function invoice_payments(uuid) from public, anon;
revoke execute on function notification_dispatch_context(uuid) from public, anon, authenticated;
grant execute on function membership_get(uuid) to authenticated;
grant execute on function invoice_payments(uuid) to authenticated;
grant execute on function notification_dispatch_context(uuid) to service_role;
grant execute on function notification_claim_due(integer) to service_role;
