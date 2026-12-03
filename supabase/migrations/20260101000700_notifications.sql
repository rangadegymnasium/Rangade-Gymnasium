-- Reminder scheduling and the durable notification outbox.
-- Delivery is performed by Edge Functions. The database owns idempotency,
-- opt-outs, retries and status transitions.

create or replace function notifications_list(p_filters jsonb default '{}'::jsonb)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_search text := lower(trim(coalesce(p_filters ->> 'search', '')));
  v_channel text := coalesce(p_filters ->> 'channel', 'all');
  v_status text := coalesce(p_filters ->> 'status', 'all');
  v_category text := coalesce(p_filters ->> 'category', 'all');
  v_from date := nullif(p_filters ->> 'from', '')::date;
  v_to date := nullif(p_filters ->> 'to', '')::date;
  v_page integer := greatest(1, coalesce((p_filters ->> 'page')::integer, 1));
  v_page_size integer := least(100, greatest(1, coalesce((p_filters ->> 'page_size')::integer, 20)));
  v_rows jsonb;
  v_total integer;
begin
  perform assert_admin();
  with base as (
    select o.*, m.full_name, m.member_code
    from notification_outbox o join members m on m.id = o.member_id
    where o.gym_id = current_gym_id()
      and (v_channel = 'all' or o.channel::text = v_channel)
      and (v_status = 'all' or o.status::text = v_status)
      and (v_category = 'all' or o.category::text = v_category)
      and (v_from is null or (o.scheduled_at at time zone 'Asia/Kolkata')::date >= v_from)
      and (v_to is null or (o.scheduled_at at time zone 'Asia/Kolkata')::date <= v_to)
      and (v_search = '' or lower(m.full_name) like '%' || v_search || '%'
           or lower(m.member_code) like '%' || v_search || '%'
           or lower(o.category::text) like '%' || v_search || '%'
           or lower(coalesce(o.last_error, '')) like '%' || v_search || '%')
  )
  select count(*)::integer into v_total from base;
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', id, 'member_id', member_id, 'member_name', full_name, 'member_code', member_code,
    'membership_id', membership_id, 'category', category, 'channel', channel,
    'template_key', template_key, 'scheduled_at', scheduled_at, 'status', status,
    'attempts', attempts, 'max_attempts', max_attempts,
    'provider_message_id', provider_message_id, 'last_error', last_error,
    'sent_at', sent_at, 'delivered_at', delivered_at, 'cancelled_at', cancelled_at,
    'cancel_reason', cancel_reason, 'cycle_key', cycle_key,
    'idempotency_key', idempotency_key, 'created_at', created_at
  ) order by scheduled_at desc), '[]'::jsonb) into v_rows
  from (select * from base order by scheduled_at desc limit v_page_size offset (v_page - 1) * v_page_size) x;
  return jsonb_build_object('rows', v_rows, 'total', v_total, 'page', v_page, 'page_size', v_page_size);
end;
$$;

create or replace function notification_attempts(p_outbox_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_rows jsonb;
begin
  perform assert_admin();
  if not exists (select 1 from notification_outbox where id = p_outbox_id and gym_id = current_gym_id()) then
    perform app_error('NOT_FOUND', 'Notification not found.');
  end if;
  select coalesce(jsonb_agg(to_jsonb(a) order by attempt_number), '[]'::jsonb) into v_rows
  from notification_attempts a where a.outbox_id = p_outbox_id;
  return v_rows;
end;
$$;

create or replace function notification_templates_list()
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_rows jsonb;
begin
  perform assert_admin();
  select coalesce(jsonb_agg(to_jsonb(t) order by template_key, channel), '[]'::jsonb) into v_rows
  from notification_templates t where t.gym_id = current_gym_id();
  return v_rows;
end;
$$;

create or replace function notification_template_save(p_payload jsonb)
returns notification_templates
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_before notification_templates;
  v_template notification_templates;
begin
  perform assert_admin();
  select * into v_before from notification_templates where id = (p_payload ->> 'id')::uuid and gym_id = current_gym_id();
  if v_before.id is null then perform app_error('NOT_FOUND', 'Notification template not found.'); end if;
  if length(trim(coalesce(p_payload ->> 'body', ''))) < 10 then perform app_error('VALIDATION', 'Template body is too short.'); end if;
  if v_before.channel = 'email' and nullif(trim(p_payload ->> 'subject'), '') is null then
    perform app_error('VALIDATION', 'Email templates need a subject line.');
  end if;
  update notification_templates set
    name = coalesce(nullif(trim(p_payload ->> 'name'), ''), name),
    provider_template_name = nullif(trim(p_payload ->> 'provider_template_name'), ''),
    language = coalesce(nullif(trim(p_payload ->> 'language'), ''), language),
    subject = case when channel = 'email' then nullif(trim(p_payload ->> 'subject'), '') else null end,
    body = trim(p_payload ->> 'body'),
    is_active = coalesce((p_payload ->> 'is_active')::boolean, is_active),
    version = version + 1,
    approved_at = case when channel = 'whatsapp' and body is distinct from trim(p_payload ->> 'body') then null else approved_at end,
    updated_at = now()
  where id = v_before.id returning * into v_template;
  perform write_audit('notification.template_updated', 'notification_template', v_template.id, null, jsonb_build_object(
    'before_version', v_before.version,
    'after_version', v_template.version,
    'whatsapp_reapproval_required', v_template.channel = 'whatsapp' and v_template.approved_at is null
  ));
  return v_template;
end;
$$;

create or replace function notification_preferences_get(p_member_id uuid)
returns notification_preferences
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_role user_role;
  v_prefs notification_preferences;
begin
  select role into v_role from user_roles where user_id = auth.uid();
  if v_role not in ('admin', 'staff', 'member') then perform app_error('FORBIDDEN', 'You do not have permission to view these preferences.'); end if;
  if v_role = 'member' and not exists (select 1 from members where id = p_member_id and auth_user_id = auth.uid()) then
    perform app_error('FORBIDDEN', 'You can only view your own notification preferences.');
  end if;
  select * into v_prefs from notification_preferences where member_id = p_member_id and gym_id = current_gym_id();
  if v_prefs.member_id is null then perform app_error('NOT_FOUND', 'Notification preferences not found.'); end if;
  if v_role = 'staff' then
    v_prefs.pause_reason := null;
    v_prefs.rejoining_marketing := false;
  end if;
  return v_prefs;
end;
$$;

create or replace function notification_preferences_save(p_member_id uuid, p_payload jsonb)
returns notification_preferences
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_prefs notification_preferences;
begin
  perform assert_admin();
  if not exists (select 1 from members where id = p_member_id and gym_id = current_gym_id()) then
    perform app_error('NOT_FOUND', 'Member record not found.');
  end if;
  update notification_preferences set
    whatsapp_enabled = coalesce((p_payload ->> 'whatsapp_enabled')::boolean, whatsapp_enabled),
    email_enabled = coalesce((p_payload ->> 'email_enabled')::boolean, email_enabled),
    service_updates = coalesce((p_payload ->> 'service_updates')::boolean, service_updates),
    payment_reminders = coalesce((p_payload ->> 'payment_reminders')::boolean, payment_reminders),
    rejoining_marketing = coalesce((p_payload ->> 'rejoining_marketing')::boolean, rejoining_marketing),
    updated_by = auth.uid(), updated_at = now()
  where member_id = p_member_id returning * into v_prefs;
  perform write_audit('notification.preferences_updated', 'notification_preference', p_member_id, null, p_payload);
  return v_prefs;
end;
$$;

create or replace function notification_pause(p_member_id uuid, p_until date, p_reason text)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  perform assert_admin();
  if p_until < business_today() then perform app_error('VALIDATION', 'The pause end date must be today or later.'); end if;
  if length(trim(coalesce(p_reason, ''))) < 5 then perform app_error('VALIDATION', 'Add a short reason for pausing notifications.'); end if;
  update notification_preferences set paused_until = p_until, pause_reason = trim(p_reason), updated_by = auth.uid()
  where member_id = p_member_id and gym_id = current_gym_id();
  if not found then perform app_error('NOT_FOUND', 'Notification preferences not found.'); end if;
  update notification_outbox set status = 'cancelled', cancelled_at = now(), cancel_reason = 'Notifications paused: ' || trim(p_reason)
  where member_id = p_member_id and status = 'scheduled'
    and category in ('membership_due_4d', 'membership_due_3d', 'membership_due_date', 'membership_overdue', 'membership_expired', 'membership_rejoin_7d', 'membership_rejoin_final');
  perform write_audit('notification.member_paused', 'notification_preference', p_member_id, p_reason, jsonb_build_object('paused_until', p_until));
end;
$$;

create or replace function notification_resume(p_member_id uuid)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  perform assert_admin();
  update notification_preferences set paused_until = null, pause_reason = null, updated_by = auth.uid()
  where member_id = p_member_id and gym_id = current_gym_id();
  if not found then perform app_error('NOT_FOUND', 'Notification preferences not found.'); end if;
  perform write_audit('notification.member_resumed', 'notification_preference', p_member_id, null, null);
end;
$$;

create or replace function reminder_rules_list()
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_rows jsonb;
begin
  perform assert_admin();
  select coalesce(jsonb_agg(to_jsonb(r) order by sort_order), '[]'::jsonb) into v_rows
  from reminder_rules r where r.gym_id = current_gym_id();
  return v_rows;
end;
$$;

create or replace function reminder_rule_save(p_payload jsonb)
returns reminder_rules
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_before reminder_rules;
  v_rule reminder_rules;
begin
  perform assert_admin();
  select * into v_before from reminder_rules where id = (p_payload ->> 'id')::uuid and gym_id = current_gym_id();
  if v_before.id is null then perform app_error('NOT_FOUND', 'Reminder rule not found.'); end if;
  if not coalesce((p_payload ->> 'channel_whatsapp')::boolean, false) and not coalesce((p_payload ->> 'channel_email')::boolean, false) then
    perform app_error('VALIDATION', 'Enable at least one delivery channel for the reminder.');
  end if;
  update reminder_rules set
    label = coalesce(nullif(trim(p_payload ->> 'label'), ''), label),
    offset_days = coalesce((p_payload ->> 'offset_days')::integer, offset_days),
    channel_whatsapp = coalesce((p_payload ->> 'channel_whatsapp')::boolean, channel_whatsapp),
    channel_email = coalesce((p_payload ->> 'channel_email')::boolean, channel_email),
    enabled = coalesce((p_payload ->> 'enabled')::boolean, enabled),
    send_time = coalesce(nullif(p_payload ->> 'send_time', '')::time, send_time),
    is_marketing = coalesce((p_payload ->> 'is_marketing')::boolean, is_marketing),
    sort_order = coalesce((p_payload ->> 'sort_order')::integer, sort_order),
    updated_at = now()
  where id = v_before.id returning * into v_rule;
  perform write_audit('notification.rule_updated', 'reminder_rule', v_rule.id, null, jsonb_build_object('before', to_jsonb(v_before), 'after', to_jsonb(v_rule)));
  return v_rule;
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
  v_expiring integer;
  v_queued integer := 0;
  v_cancelled integer := 0;
  v_suppressed integer := 0;
  v_id uuid;
  v_expiry_enabled boolean;
  v_paused boolean;
  v_count integer;
begin
  if not is_service_role() then perform assert_admin(); end if;
  for v_gym in select id from gyms where is_service_role() or id = current_gym_id() loop
    select coalesce((settings ->> 'expiring_soon_days')::integer, 7) into v_expiring from gyms where id = v_gym;

    update notification_outbox o
    set status = 'cancelled', cancelled_at = now(),
        cancel_reason = 'Billing cycle settled, cancelled or no longer active.'
    from memberships m
    where o.membership_id = m.id
      and o.gym_id = v_gym
      and o.status = 'scheduled'
      and o.category in ('membership_due_4d', 'membership_due_3d', 'membership_due_date', 'membership_overdue', 'membership_expired', 'membership_rejoin_7d', 'membership_rejoin_final')
      and (
        m.status in ('cancelled', 'frozen', 'on_hold', 'upcoming')
        or not exists (select 1 from invoices i where i.membership_id = m.id and i.status = 'finalised' and i.balance_minor > 0)
        or not exists (select 1 from members mem where mem.id = m.member_id and mem.status not in ('cancelled', 'enquiry'))
      );
    get diagnostics v_count = row_count;
    v_cancelled := v_cancelled + v_count;

    select exists (select 1 from reminder_rules where gym_id = v_gym and trigger_key = 'membership_expired' and enabled) into v_expiry_enabled;

    for v_membership in
      select m.* from memberships m
      join members mem on mem.id = m.member_id
      where m.gym_id = v_gym
        and m.status not in ('cancelled', 'frozen', 'on_hold', 'upcoming')
        and mem.status not in ('cancelled', 'enquiry')
      order by m.end_date
    loop
      select * into v_member from members where id = v_membership.member_id;
      select * into v_prefs from notification_preferences where member_id = v_membership.member_id;
      if v_prefs.member_id is null then continue; end if;
      v_paused := v_prefs.paused_until is not null and v_prefs.paused_until >= v_today;
      select coalesce(sum(balance_minor), 0)::integer into v_outstanding
      from invoices where membership_id = v_membership.id and status = 'finalised';

      for v_rule in select * from reminder_rules where gym_id = v_gym and enabled order by sort_order loop
        v_anchor := case when v_rule.trigger_key in ('membership_expired', 'membership_rejoin_7d', 'membership_rejoin_final')
          then v_membership.end_date else v_membership.due_date end;
        v_target := v_anchor + v_rule.offset_days;
        if v_target <> v_today then continue; end if;
        if v_rule.trigger_key = 'membership_due_date' and v_expiry_enabled and v_membership.due_date = v_membership.end_date then continue; end if;
        if v_outstanding <= 0 then continue; end if;
        if v_rule.offset_days < 0 and v_today > v_membership.end_date then continue; end if;
        if v_rule.is_marketing and not v_prefs.rejoining_marketing then continue; end if;
        if v_paused then continue; end if;
        if v_rule.trigger_key in ('membership_expired', 'welcome', 'renewal_confirmed') and not v_prefs.service_updates then
          v_suppressed := v_suppressed + 1; continue;
        end if;
        if v_rule.trigger_key not in ('membership_expired', 'welcome', 'renewal_confirmed', 'membership_rejoin_7d', 'membership_rejoin_final')
           and not v_prefs.payment_reminders then
          v_suppressed := v_suppressed + 1; continue;
        end if;
        if v_rule.channel_whatsapp and v_prefs.whatsapp_enabled and v_member.phone is not null then
          v_id := queue_notification(
            v_member.id, v_membership.id, v_rule.trigger_key, 'whatsapp',
            (v_today + v_rule.send_time) at time zone 'Asia/Kolkata',
            v_membership.id::text || ':' || v_membership.end_date::text
          );
          if v_id is not null then v_queued := v_queued + 1; else v_suppressed := v_suppressed + 1; end if;
        end if;
        if v_rule.channel_email and v_prefs.email_enabled and v_member.email is not null then
          v_id := queue_notification(
            v_member.id, v_membership.id, v_rule.trigger_key, 'email',
            (v_today + v_rule.send_time) at time zone 'Asia/Kolkata',
            v_membership.id::text || ':' || v_membership.end_date::text
          );
          if v_id is not null then v_queued := v_queued + 1; else v_suppressed := v_suppressed + 1; end if;
        end if;
      end loop;
    end loop;

    insert into audit_logs (gym_id, actor_id, actor_role, action, entity_type, context)
    values (v_gym, auth.uid(), case when auth.uid() is null then null else current_role_name() end,
      'notification.scheduler_run', 'notification_outbox',
      jsonb_build_object('queued', v_queued, 'cancelled', v_cancelled, 'suppressed', v_suppressed, 'business_date', v_today));
  end loop;
  return jsonb_build_object('queued', v_queued, 'cancelled', v_cancelled, 'suppressed', v_suppressed);
end;
$$;

create or replace function notification_claim_due(p_limit integer default 20)
returns setof notification_outbox
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if not (is_service_role() or is_admin()) then
    perform app_error('FORBIDDEN', 'Only the reminder worker can claim notifications.');
  end if;
  return query
  with due as (
    select id from notification_outbox
    where status = 'scheduled'
      and scheduled_at <= now()
      and (next_attempt_at is null or next_attempt_at <= now())
    order by scheduled_at
    limit greatest(1, least(100, p_limit))
    for update skip locked
  )
  update notification_outbox o
  set status = 'processing', locked_at = now(), locked_by = coalesce(auth.uid()::text, 'service')
  from due
  where o.id = due.id
  returning o.*;
end;
$$;

create or replace function notification_complete(
  p_outbox_id uuid,
  p_result text,
  p_provider text default 'unknown',
  p_provider_message_id text default null,
  p_error_code text default null,
  p_error_message text default null
)
returns notification_outbox
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_outbox notification_outbox;
  v_attempt integer;
  v_backoff integer;
begin
  if not (is_service_role() or is_admin()) then
    perform app_error('FORBIDDEN', 'Only the reminder worker can complete notifications.');
  end if;
  select * into v_outbox from notification_outbox where id = p_outbox_id for update;
  if v_outbox.id is null then perform app_error('NOT_FOUND', 'Notification not found.'); end if;
  if v_outbox.status not in ('processing', 'scheduled') then
    perform app_error('CONFLICT', 'This notification is no longer awaiting delivery.');
  end if;
  v_attempt := v_outbox.attempts + 1;
  insert into notification_attempts (outbox_id, provider, attempt_number, result, error_code, error_message, provider_message_id)
  values (p_outbox_id, p_provider, v_attempt, p_result, p_error_code, p_error_message, p_provider_message_id);

  if p_result in ('sent', 'delivered') then
    update notification_outbox set
      status = case when p_result = 'delivered' then 'delivered'::notification_status else 'sent'::notification_status end,
      attempts = v_attempt, provider_message_id = p_provider_message_id,
      sent_at = now(), delivered_at = case when p_result = 'delivered' then now() else delivered_at end,
      last_error = null, locked_at = null, locked_by = null
    where id = p_outbox_id returning * into v_outbox;
  elsif p_result = 'suppressed' then
    update notification_outbox set
      status = 'suppressed', attempts = v_attempt, last_error = coalesce(p_error_message, 'Suppressed by preference or membership state.'),
      locked_at = null, locked_by = null
    where id = p_outbox_id returning * into v_outbox;
  else
    if p_error_code in ('PERMANENT', 'AMBIGUOUS') then
      update notification_outbox set
        status = 'failed', attempts = v_attempt, last_error = coalesce(p_error_message, 'Provider error'),
        locked_at = null, locked_by = null
      where id = p_outbox_id returning * into v_outbox;
    elsif v_attempt < v_outbox.max_attempts then
      v_backoff := least(3600, 60 * power(2, greatest(0, v_attempt - 1))::integer);
      update notification_outbox set
        status = 'scheduled', attempts = v_attempt, last_error = coalesce(p_error_message, 'Provider error'),
        next_attempt_at = now() + make_interval(secs => v_backoff),
        locked_at = null, locked_by = null
      where id = p_outbox_id returning * into v_outbox;
    else
      update notification_outbox set
        status = 'failed', attempts = v_attempt, last_error = coalesce(p_error_message, 'Provider error'),
        locked_at = null, locked_by = null
      where id = p_outbox_id returning * into v_outbox;
    end if;
  end if;
  return v_outbox;
end;
$$;

create or replace function notification_retry(p_outbox_id uuid)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_outbox notification_outbox;
begin
  perform assert_admin();
  select * into v_outbox from notification_outbox where id = p_outbox_id and gym_id = current_gym_id() for update;
  if v_outbox.id is null then perform app_error('NOT_FOUND', 'Notification not found.'); end if;
  if v_outbox.status <> 'failed' then perform app_error('CONFLICT', 'Only a failed notification can be retried.'); end if;
  if v_outbox.attempts >= v_outbox.max_attempts then
    perform app_error('CONFLICT', 'This notification has reached its maximum retry count.');
  end if;
  update notification_outbox set status = 'scheduled', scheduled_at = now(), next_attempt_at = null, last_error = null, cancel_reason = null
  where id = p_outbox_id;
  perform write_audit('notification.retry_queued', 'notification_outbox', p_outbox_id, null, jsonb_build_object('attempts', v_outbox.attempts, 'max_attempts', v_outbox.max_attempts));
end;
$$;

create or replace function notification_cancel(p_outbox_id uuid, p_reason text)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_outbox notification_outbox;
begin
  perform assert_admin();
  if length(trim(coalesce(p_reason, ''))) < 5 then perform app_error('VALIDATION', 'Add a short reason for cancelling this notification.'); end if;
  select * into v_outbox from notification_outbox where id = p_outbox_id and gym_id = current_gym_id() for update;
  if v_outbox.id is null then perform app_error('NOT_FOUND', 'Notification not found.'); end if;
  if v_outbox.status <> 'scheduled' then perform app_error('CONFLICT', 'Only a scheduled notification can be cancelled.'); end if;
  update notification_outbox set status = 'cancelled', cancelled_at = now(), cancel_reason = trim(p_reason) where id = p_outbox_id;
  perform write_audit('notification.cancelled', 'notification_outbox', p_outbox_id, p_reason, jsonb_build_object('channel', v_outbox.channel, 'category', v_outbox.category, 'member_id', v_outbox.member_id));
end;
$$;

create or replace function notification_webhook_update(
  p_provider text,
  p_event_id text,
  p_event_type text,
  p_payload_hash text,
  p_provider_message_id text,
  p_status text
)
returns boolean
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_inserted integer;
begin
  if not is_service_role() then perform app_error('FORBIDDEN', 'Webhook processing is restricted to the provider worker.'); end if;
  insert into provider_webhook_events (provider, provider_event_id, event_type, payload_hash, processed_at)
  values (p_provider, p_event_id, p_event_type, p_payload_hash, now())
  on conflict (provider, provider_event_id) do nothing;
  get diagnostics v_inserted = row_count;
  if v_inserted > 0 then
    if p_status = 'delivered' then
      update notification_outbox set status = 'delivered', delivered_at = now()
      where provider_message_id = p_provider_message_id and status in ('sent', 'delivered');
    elsif p_status = 'failed' then
      update notification_outbox set status = 'failed', last_error = 'Provider reported delivery failure.'
      where provider_message_id = p_provider_message_id and status in ('sent', 'delivered');
    end if;
  end if;
  return v_inserted > 0;
end;
$$;
