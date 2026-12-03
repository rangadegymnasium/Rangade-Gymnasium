-- Capture communication consent at registration and keep payment reminders
-- separate from membership lifecycle notices.

alter table notification_preferences alter column whatsapp_enabled set default false;
alter table notification_preferences alter column email_enabled set default false;
alter table notification_preferences alter column service_updates set default false;
alter table notification_preferences alter column payment_reminders set default false;

-- Preferences created by the previous schema defaults did not represent a
-- recorded choice. Reset only those with no recorded consent evidence.
update notification_preferences p set
  whatsapp_enabled = case when exists (
    select 1 from consent_records c where c.subject_id = p.member_id and c.purpose = 'notification_channel' and c.channel = 'whatsapp' and c.choice
  ) then p.whatsapp_enabled else false end,
  email_enabled = case when exists (
    select 1 from consent_records c where c.subject_id = p.member_id and c.purpose = 'notification_channel' and c.channel = 'email' and c.choice
  ) then p.email_enabled else false end,
  service_updates = case when exists (
    select 1 from consent_records c where c.subject_id = p.member_id and c.purpose = 'service_updates' and c.choice
  ) then p.service_updates else false end,
  payment_reminders = case when exists (
    select 1 from consent_records c where c.subject_id = p.member_id and c.purpose = 'payment_reminders' and c.choice
  ) then p.payment_reminders else false end,
  rejoining_marketing = case when exists (
    select 1 from consent_records c where c.subject_id = p.member_id and c.purpose = 'rejoining_marketing' and c.choice
  ) then p.rejoining_marketing else false end;

create or replace function member_create(p_payload jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_profile profiles;
  v_role user_role;
  v_phone text;
  v_emergency text;
  v_duplicates jsonb;
  v_allow boolean := coalesce((p_payload ->> 'allow_duplicate')::boolean, false);
  v_joined date := coalesce(nullif(p_payload ->> 'joined_on', '')::date, business_today());
  v_year integer := extract(year from coalesce(nullif(p_payload ->> 'joined_on', '')::date, business_today()))::integer;
  v_prefix text;
  v_seq bigint;
  v_member members;
  v_invited_profile profiles;
  v_whatsapp boolean := coalesce((p_payload ->> 'whatsapp_enabled')::boolean, false);
  v_email boolean := coalesce((p_payload ->> 'email_enabled')::boolean, false);
  v_email_address text := nullif(lower(trim(p_payload ->> 'email')), '');
  v_service boolean := coalesce((p_payload ->> 'service_updates')::boolean, false);
  v_payments boolean := coalesce((p_payload ->> 'payment_reminders')::boolean, false);
  v_marketing boolean := coalesce((p_payload ->> 'rejoining_marketing')::boolean, false);
begin
  select * into v_profile from profiles where id = auth.uid();
  if v_profile.id is null then perform app_error('UNAUTHENTICATED', 'Please sign in to continue.'); end if;
  if v_profile.account_status <> 'active' then perform app_error('FORBIDDEN', 'This account is not active. Contact the gym owner.'); end if;
  v_role := current_role_name();
  if v_role is null or v_role not in ('admin', 'staff') then perform app_error('FORBIDDEN', 'You do not have permission to add members.'); end if;
  if length(trim(coalesce(p_payload ->> 'full_name', ''))) < 2 then
    perform app_error('VALIDATION', 'Enter the member’s full name.');
  end if;
  if length(trim(coalesce(p_payload ->> 'emergency_contact_name', ''))) < 2 then
    perform app_error('VALIDATION', 'Enter an emergency contact name.');
  end if;
  if v_email_address is not null and v_email_address !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]{2,}$' then
    perform app_error('VALIDATION', 'Enter a valid email address.');
  end if;
  v_phone := normalise_phone(p_payload ->> 'phone');
  v_emergency := normalise_phone(p_payload ->> 'emergency_contact_phone');
  if v_role = 'staff' and coalesce((p_payload ->> 'create_login')::boolean, false) then
    perform app_error('FORBIDDEN', 'Only the gym owner can create a member login.');
  end if;
  if coalesce((p_payload ->> 'create_login')::boolean, false)
     and (nullif(trim(p_payload ->> 'email'), '') is null or nullif(p_payload ->> 'auth_user_id', '') is null) then
    perform app_error('VALIDATION', 'A member login needs a verified email invitation.');
  end if;
  if nullif(p_payload ->> 'auth_user_id', '') is not null then
    if not coalesce((p_payload ->> 'create_login')::boolean, false) or v_role <> 'admin' then
      perform app_error('FORBIDDEN', 'Only an admin can link a newly invited member login.');
    end if;
    select * into v_invited_profile from profiles
    where id = (p_payload ->> 'auth_user_id')::uuid and gym_id = v_profile.gym_id
      and account_status = 'invited' and lower(email) = lower(trim(p_payload ->> 'email'));
    if v_invited_profile.id is null then
      perform app_error('CONFLICT', 'The invited member login does not match this gym and email address.');
    end if;
  end if;
  v_duplicates := members_duplicates(v_phone, null);
  if jsonb_array_length(v_duplicates) > 0 and not v_allow then
    perform app_error('DUPLICATE_MEMBER', 'A member with this mobile number already exists. Review the duplicate before continuing.', v_duplicates);
  end if;
  select coalesce(settings ->> 'member_id_prefix', 'RG') into v_prefix from gyms where id = v_profile.gym_id;
  v_seq := next_counter(v_profile.gym_id, 'member', v_year::text);
  insert into members (
    gym_id, member_code, auth_user_id, full_name, phone, email, date_of_birth, address,
    emergency_contact_name, emergency_contact_phone, joined_on, preferred_channel,
    status, notes, created_by, updated_by
  ) values (
    v_profile.gym_id,
    v_prefix || '-' || v_year::text || '-' || lpad(v_seq::text, 4, '0'),
    nullif(p_payload ->> 'auth_user_id', '')::uuid,
    trim(p_payload ->> 'full_name'),
    v_phone,
    v_email_address,
    nullif(p_payload ->> 'date_of_birth', '')::date,
    nullif(trim(p_payload ->> 'address'), ''),
    trim(p_payload ->> 'emergency_contact_name'),
    v_emergency,
    v_joined,
    coalesce((p_payload ->> 'preferred_channel')::preferred_channel, 'whatsapp'),
    'enquiry',
    nullif(trim(p_payload ->> 'notes'), ''),
    auth.uid(), auth.uid()
  ) returning * into v_member;

  insert into notification_preferences (
    member_id, gym_id, whatsapp_enabled, email_enabled, service_updates,
    payment_reminders, rejoining_marketing, updated_by
  ) values (
    v_member.id, v_member.gym_id,
    v_whatsapp and v_member.phone is not null,
    v_email and v_member.email is not null,
    v_service, v_payments, v_marketing, auth.uid()
  );

  insert into consent_records (gym_id, subject_id, purpose, channel, choice, wording_version, source)
  values
    (v_member.gym_id, v_member.id, 'notification_channel', 'whatsapp', v_whatsapp, 'registration-consent-v1', 'member_registration'),
    (v_member.gym_id, v_member.id, 'notification_channel', 'email', v_email and v_member.email is not null, 'registration-consent-v1', 'member_registration'),
    (v_member.gym_id, v_member.id, 'service_updates', 'all', v_service, 'registration-consent-v1', 'member_registration'),
    (v_member.gym_id, v_member.id, 'payment_reminders', 'all', v_payments, 'registration-consent-v1', 'member_registration'),
    (v_member.gym_id, v_member.id, 'rejoining_marketing', 'all', v_marketing, 'registration-consent-v1', 'member_registration');

  perform write_audit('member.created', 'member', v_member.id, null, jsonb_build_object(
    'member_code', v_member.member_code,
    'created_login', v_member.auth_user_id is not null,
    'communication_consent', jsonb_build_object(
      'whatsapp', v_whatsapp, 'email', v_email and v_member.email is not null,
      'service_updates', v_service, 'payment_reminders', v_payments, 'rejoining_marketing', v_marketing
    )
  ));
  if v_service then
    if v_whatsapp then perform queue_notification(v_member.id, null, 'welcome', 'whatsapp', now(), v_member.id::text || ':welcome'); end if;
    if v_email then perform queue_notification(v_member.id, null, 'welcome', 'email', now(), v_member.id::text || ':welcome'); end if;
  end if;
  return jsonb_build_object('member', to_jsonb(v_member), 'duplicates', v_duplicates);
end;
$$;

create or replace function queue_notification(
  p_member_id uuid,
  p_membership_id uuid,
  p_category notification_category,
  p_channel notification_channel,
  p_scheduled_at timestamptz,
  p_cycle_key text
)
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_member members;
  v_prefs notification_preferences;
  v_template notification_templates;
  v_key text;
  v_id uuid;
  v_category text := p_category::text;
begin
  select * into v_member from members where id = p_member_id;
  if v_member.id is null then return null; end if;
  select * into v_prefs from notification_preferences where member_id = p_member_id;
  if v_prefs.member_id is null then return null; end if;
  if p_channel = 'whatsapp' and (not v_prefs.whatsapp_enabled or v_member.phone is null) then return null; end if;
  if p_channel = 'email' and (not v_prefs.email_enabled or v_member.email is null) then return null; end if;
  if v_category in ('membership_rejoin_7d', 'membership_rejoin_final') and not v_prefs.rejoining_marketing then return null; end if;
  if v_category in ('welcome', 'payment_receipt', 'invoice_ready', 'renewal_confirmed', 'renewal_request', 'membership_expired')
     and not v_prefs.service_updates then return null; end if;
  if v_category in ('membership_due_4d', 'membership_due_3d', 'membership_due_date', 'membership_overdue')
     and not v_prefs.payment_reminders then return null; end if;
  select * into v_template
  from notification_templates
  where gym_id = v_member.gym_id and channel = p_channel and template_key = p_category and is_active;
  if v_template.id is null then return null; end if;
  v_key := concat_ws(':', v_member.gym_id::text, p_member_id::text,
    coalesce(p_membership_id::text, 'none'), p_cycle_key, v_category, p_channel::text, v_template.version::text);
  insert into notification_outbox (
    gym_id, member_id, membership_id, category, channel, template_key,
    scheduled_at, status, cycle_key, idempotency_key
  ) values (
    v_member.gym_id, p_member_id, p_membership_id, p_category, p_channel,
    p_channel::text || '_' || v_category, p_scheduled_at, 'scheduled', p_cycle_key, v_key
  ) on conflict (idempotency_key) do nothing
  returning id into v_id;
  return v_id;
end;
$$;

create or replace function cancel_payment_reminders(p_membership_id uuid, p_reason text)
returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare v_count integer;
begin
  update notification_outbox
  set status = 'cancelled', cancelled_at = now(), cancel_reason = p_reason
  where membership_id = p_membership_id and status = 'scheduled'
    and category in ('membership_due_4d', 'membership_due_3d', 'membership_due_date', 'membership_overdue');
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

create or replace function payment_record(p_payload jsonb)
returns payments
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_membership memberships;
  v_member members;
  v_invoice invoices;
  v_payment payments;
  v_amount integer := (p_payload ->> 'amount_minor')::integer;
  v_mode payment_mode := (p_payload ->> 'mode')::payment_mode;
  v_reference text := nullif(trim(p_payload ->> 'reference'), '');
  v_received timestamptz := coalesce(nullif(p_payload ->> 'received_at', '')::timestamptz, now());
  v_receipt_no text;
  v_fy text;
  v_seq bigint;
  v_prefix text;
  v_paid integer;
begin
  perform assert_admin();
  if v_amount is null or v_amount <= 0 then perform app_error('VALIDATION', 'Payment must be a positive amount.'); end if;
  if v_mode <> 'cash' and v_reference is null then perform app_error('VALIDATION', 'A transaction or reference ID is required for this payment mode.'); end if;
  if (v_received at time zone 'Asia/Kolkata')::date > business_today() then perform app_error('VALIDATION', 'Payment date cannot be in the future.'); end if;
  select * into v_membership from memberships where id = (p_payload ->> 'membership_id')::uuid and gym_id = current_gym_id();
  if v_membership.id is null then perform app_error('NOT_FOUND', 'Membership not found.'); end if;
  if v_membership.member_id <> (p_payload ->> 'member_id')::uuid then perform app_error('VALIDATION', 'The membership does not belong to this member.'); end if;
  if v_membership.status = 'cancelled' then perform app_error('CONFLICT', 'A cancelled membership cannot receive payments.'); end if;
  select * into v_invoice from invoices where membership_id = v_membership.id and status = 'finalised' order by invoice_date desc limit 1 for update;
  if v_invoice.id is null then perform app_error('CONFLICT', 'Issue a membership invoice before recording a payment.'); end if;
  if v_invoice.balance_minor <= 0 then perform app_error('CONFLICT', 'This invoice is already settled.'); end if;
  if v_amount > v_invoice.balance_minor then perform app_error('VALIDATION', 'Payment cannot exceed the outstanding balance.'); end if;
  select * into v_member from members where id = v_membership.member_id;
  select invoice_prefix into v_prefix from gyms where id = v_membership.gym_id;
  v_fy := financial_year_for((v_received at time zone 'Asia/Kolkata')::date);
  v_seq := next_counter(v_membership.gym_id, 'receipt', v_fy);
  v_receipt_no := v_prefix || '/RCP/' || v_fy || '/' || lpad(v_seq::text, 5, '0');
  insert into payments (gym_id, member_id, membership_id, invoice_id, receipt_no, amount_minor, mode, reference, status, received_at, notes, recorded_by)
  values (v_membership.gym_id, v_member.id, v_membership.id, v_invoice.id, v_receipt_no, v_amount, v_mode, v_reference, 'paid', v_received, nullif(trim(p_payload ->> 'notes'), ''), auth.uid())
  returning * into v_payment;
  insert into payment_allocations (payment_id, invoice_id, amount_minor) values (v_payment.id, v_invoice.id, v_amount);
  insert into receipts (gym_id, receipt_no, payment_id, member_id, invoice_id, amount_minor, issued_at)
  values (v_membership.gym_id, v_receipt_no, v_payment.id, v_member.id, v_invoice.id, v_amount, v_received);
  select coalesce(sum(amount_minor), 0)::integer into v_paid from payments where invoice_id = v_invoice.id and status = 'paid';
  update invoices set amount_paid_minor = least(total_minor, v_paid), balance_minor = total_minor - least(total_minor, v_paid) where id = v_invoice.id;
  if v_invoice.total_minor - v_paid <= 0 then perform cancel_payment_reminders(v_membership.id, 'Payment settled this billing cycle.'); end if;
  perform queue_notification(v_member.id, v_membership.id, 'payment_receipt', 'whatsapp', now(), v_membership.id::text || ':' || v_payment.id::text);
  perform queue_notification(v_member.id, v_membership.id, 'payment_receipt', 'email', now(), v_membership.id::text || ':' || v_payment.id::text);
  perform write_audit('payment.recorded', 'payment', v_payment.id, null, jsonb_build_object(
    'member_id', v_member.id, 'invoice_id', v_invoice.id, 'amount_minor', v_amount,
    'mode', v_mode, 'receipt_no', v_receipt_no, 'balance_after', greatest(0, v_invoice.total_minor - v_paid)
  ));
  return v_payment;
end;
$$;

create or replace function reminder_schedule()
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_today date := business_today();
  v_gym uuid;
  v_membership memberships;
  v_member members;
  v_prefs notification_preferences;
  v_rule reminder_rules;
  v_anchor date;
  v_target date;
  v_outstanding integer;
  v_queued integer := 0;
  v_cancelled integer := 0;
  v_suppressed integer := 0;
  v_id uuid;
  v_expiry_enabled boolean;
  v_paused boolean;
  v_payment_category boolean;
  v_service_category boolean;
  v_marketing_category boolean;
  v_count integer;
begin
  if not is_service_role() then perform assert_admin(); end if;
  for v_gym in select id from gyms where is_service_role() or id = current_gym_id() loop
    update notification_outbox o set status = 'cancelled', cancelled_at = now(),
      cancel_reason = 'Membership cycle is cancelled, paused, replaced or no longer active.'
    from memberships m
    where o.membership_id = m.id and o.gym_id = v_gym and o.status = 'scheduled'
      and o.category in ('membership_due_4d', 'membership_due_3d', 'membership_due_date', 'membership_overdue', 'membership_expired', 'membership_rejoin_7d', 'membership_rejoin_final')
      and (m.status in ('cancelled', 'frozen', 'on_hold', 'upcoming')
        or not exists (select 1 from members mem where mem.id = m.member_id and mem.status not in ('cancelled', 'enquiry'))
        or exists (select 1 from memberships newer where newer.member_id = m.member_id and newer.id <> m.id and newer.status <> 'cancelled' and newer.start_date > m.end_date)
        or (o.category in ('membership_due_4d', 'membership_due_3d', 'membership_due_date', 'membership_overdue')
          and not exists (select 1 from invoices i where i.membership_id = m.id and i.status = 'finalised' and i.balance_minor > 0)));
    get diagnostics v_count = row_count;
    v_cancelled := v_cancelled + v_count;

    select exists (select 1 from reminder_rules where gym_id = v_gym and trigger_key = 'membership_expired' and enabled) into v_expiry_enabled;
    for v_membership in
      select m.* from memberships m join members mem on mem.id = m.member_id
      where m.gym_id = v_gym and m.status not in ('cancelled', 'frozen', 'on_hold', 'upcoming')
        and mem.status not in ('cancelled', 'enquiry')
        and not exists (select 1 from memberships newer where newer.member_id = m.member_id and newer.id <> m.id and newer.status <> 'cancelled' and newer.start_date > m.end_date)
      order by m.end_date
    loop
      select * into v_member from members where id = v_membership.member_id;
      select * into v_prefs from notification_preferences where member_id = v_membership.member_id;
      if v_prefs.member_id is null then continue; end if;
      v_paused := v_prefs.paused_until is not null and v_prefs.paused_until >= v_today;
      select coalesce(sum(balance_minor), 0)::integer into v_outstanding from invoices where membership_id = v_membership.id and status = 'finalised';
      for v_rule in select * from reminder_rules where gym_id = v_gym and enabled order by sort_order loop
        v_payment_category := v_rule.trigger_key in ('membership_due_4d', 'membership_due_3d', 'membership_due_date', 'membership_overdue');
        v_service_category := v_rule.trigger_key = 'membership_expired';
        v_marketing_category := v_rule.trigger_key in ('membership_rejoin_7d', 'membership_rejoin_final');
        if not (v_payment_category or v_service_category or v_marketing_category) then continue; end if;
        v_anchor := case when v_service_category or v_marketing_category then v_membership.end_date else v_membership.due_date end;
        v_target := v_anchor + v_rule.offset_days;
        if v_target <> v_today then continue; end if;
        if v_rule.trigger_key = 'membership_due_date' and v_expiry_enabled and v_membership.due_date = v_membership.end_date then continue; end if;
        if v_payment_category and v_outstanding <= 0 then continue; end if;
        if v_rule.offset_days < 0 and v_today > v_membership.end_date then continue; end if;
        if v_payment_category and not v_prefs.payment_reminders then v_suppressed := v_suppressed + 1; continue; end if;
        if v_service_category and not v_prefs.service_updates then v_suppressed := v_suppressed + 1; continue; end if;
        if v_marketing_category and not v_prefs.rejoining_marketing then v_suppressed := v_suppressed + 1; continue; end if;
        if v_paused then continue; end if;
        if v_rule.channel_whatsapp and v_prefs.whatsapp_enabled and v_member.phone is not null then
          v_id := queue_notification(v_member.id, v_membership.id, v_rule.trigger_key, 'whatsapp',
            (v_today + v_rule.send_time) at time zone 'Asia/Kolkata', v_membership.id::text || ':' || v_membership.end_date::text);
          if v_id is not null then v_queued := v_queued + 1; else v_suppressed := v_suppressed + 1; end if;
        end if;
        if v_rule.channel_email and v_prefs.email_enabled and v_member.email is not null then
          v_id := queue_notification(v_member.id, v_membership.id, v_rule.trigger_key, 'email',
            (v_today + v_rule.send_time) at time zone 'Asia/Kolkata', v_membership.id::text || ':' || v_membership.end_date::text);
          if v_id is not null then v_queued := v_queued + 1; else v_suppressed := v_suppressed + 1; end if;
        end if;
      end loop;
    end loop;
    insert into audit_logs (gym_id, actor_id, actor_role, action, entity_type, context)
    values (v_gym, auth.uid(), case when auth.uid() is null then null else current_role_name() end,
      'notification.scheduler_run', 'notification_outbox', jsonb_build_object('queued', v_queued, 'cancelled', v_cancelled, 'suppressed', v_suppressed, 'business_date', v_today));
  end loop;
  return jsonb_build_object('queued', v_queued, 'cancelled', v_cancelled, 'suppressed', v_suppressed);
end;
$$;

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
  v_payment_category boolean;
  v_service_category boolean;
  v_marketing_category boolean;
  v_membership_notice boolean;
begin
  if not is_service_role() then perform app_error('FORBIDDEN', 'Only the notification worker can authorize delivery.'); end if;
  select * into v_outbox from notification_outbox where id = p_outbox_id for update;
  if v_outbox.id is null then perform app_error('NOT_FOUND', 'Notification not found.'); end if;
  if v_outbox.status <> 'processing' then perform app_error('CONFLICT', 'Notification is not claimed for delivery.'); end if;
  select * into v_member from members where id = v_outbox.member_id and gym_id = v_outbox.gym_id;
  select * into v_gym from gyms where id = v_outbox.gym_id;
  select * into v_preferences from notification_preferences where member_id = v_member.id;
  if v_outbox.membership_id is not null then
    select * into v_membership from memberships where id = v_outbox.membership_id and gym_id = v_outbox.gym_id;
    select coalesce(sum(balance_minor), 0)::integer into v_balance from invoices where membership_id = v_membership.id and status = 'finalised';
  end if;
  select * into v_template from notification_templates where gym_id = v_outbox.gym_id
    and channel::text = v_outbox.channel::text and template_key::text = v_outbox.template_key and is_active;
  v_payment_category := v_outbox.category::text in ('membership_due_4d', 'membership_due_3d', 'membership_due_date', 'membership_overdue');
  v_service_category := v_outbox.category::text in ('welcome', 'payment_receipt', 'invoice_ready', 'renewal_confirmed', 'renewal_request', 'membership_expired');
  v_marketing_category := v_outbox.category::text in ('membership_rejoin_7d', 'membership_rejoin_final');
  v_membership_notice := v_payment_category or v_outbox.category::text in ('membership_expired', 'membership_rejoin_7d', 'membership_rejoin_final');

  if v_member.id is null or v_member.status in ('cancelled', 'enquiry') then
    v_allowed := false; v_reason := 'Member record is no longer active.';
  elsif v_preferences.member_id is null then
    v_allowed := false; v_reason := 'Notification preferences are missing.';
  elsif v_outbox.channel = 'whatsapp' and (not v_preferences.whatsapp_enabled or v_member.phone is null) then
    v_allowed := false; v_reason := 'WhatsApp is disabled or no mobile number is available.';
  elsif v_outbox.channel = 'email' and (not v_preferences.email_enabled or v_member.email is null) then
    v_allowed := false; v_reason := 'Email is disabled or no email address is available.';
  elsif v_service_category and not v_preferences.service_updates then
    v_allowed := false; v_reason := 'Service updates are disabled.';
  elsif v_marketing_category and not v_preferences.rejoining_marketing then
    v_allowed := false; v_reason := 'Rejoining communication is not permitted.';
  elsif v_payment_category and not v_preferences.payment_reminders then
    v_allowed := false; v_reason := 'Payment reminders are disabled.';
  elsif v_membership_notice and (v_membership.id is null or v_membership.status in ('cancelled', 'frozen', 'on_hold', 'upcoming')) then
    v_allowed := false; v_reason := 'Membership is no longer eligible for this notice.';
  elsif v_membership_notice and v_preferences.paused_until is not null and v_preferences.paused_until >= business_today() then
    v_allowed := false; v_reason := 'Member reminders are paused.';
  elsif v_payment_category and v_balance <= 0 then
    v_allowed := false; v_reason := 'The membership balance has been settled.';
  elsif v_membership_notice and exists (
    select 1 from memberships newer where newer.member_id = v_member.id and newer.id <> v_membership.id
      and newer.status <> 'cancelled' and newer.start_date > v_membership.end_date
  ) then
    v_allowed := false; v_reason := 'A later membership period has replaced this cycle.';
  elsif v_outbox.category::text = 'payment_receipt' and not exists (
    select 1 from payments p where p.member_id = v_member.id and p.status = 'paid'
      and p.id::text = split_part(v_outbox.cycle_key, ':', 2)
  ) then
    v_allowed := false; v_reason := 'The related payment is no longer recorded as paid.';
  elsif v_template.id is null then
    v_allowed := false; v_reason := 'No active template is configured for this message.';
  elsif v_outbox.channel = 'whatsapp' and (v_template.approved_at is null or nullif(v_template.provider_template_name, '') is null) then
    v_allowed := false; v_reason := 'The WhatsApp template has not been approved by the provider.';
  end if;

  v_destination := case when v_outbox.channel = 'whatsapp' then v_member.phone else v_member.email end;
  select * into v_payment from payments where id::text = split_part(v_outbox.cycle_key, ':', 2) and member_id = v_member.id;
  return jsonb_build_object(
    'eligible', v_allowed, 'reason', v_reason, 'destination', v_destination,
    'category', v_outbox.category, 'channel', v_outbox.channel, 'template_key', v_outbox.template_key,
    'member_name', v_member.full_name, 'member_code', v_member.member_code,
    'plan_name', v_membership.plan_name_snapshot, 'due_date', v_membership.due_date,
    'expiry_date', v_membership.end_date, 'outstanding_minor', v_balance,
    'payment_amount_minor', v_payment.amount_minor, 'payment_mode', v_payment.mode,
    'receipt_no', v_payment.receipt_no, 'gym_name', v_gym.display_name,
    'support_phone', coalesce(v_gym.settings ->> 'support_phone', v_gym.phone),
    'support_email', coalesce(v_gym.settings ->> 'support_email', v_gym.email),
    'template', case when v_template.id is null then null else to_jsonb(v_template) end
  );
end;
$$;

revoke execute on function cancel_payment_reminders(uuid, text) from public, anon, authenticated;
grant execute on function cancel_payment_reminders(uuid, text) to service_role;
