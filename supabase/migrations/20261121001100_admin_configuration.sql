-- Admin-authored messaging rules/templates and durable member consent history.

create or replace function notification_template_save(p_payload jsonb)
returns notification_templates
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_id uuid := nullif(p_payload ->> 'id', '')::uuid;
  v_channel notification_channel := (p_payload ->> 'channel')::notification_channel;
  v_key notification_category := (p_payload ->> 'template_key')::notification_category;
  v_before notification_templates;
  v_template notification_templates;
  v_name text := trim(coalesce(p_payload ->> 'name', ''));
  v_body text := trim(coalesce(p_payload ->> 'body', ''));
  v_subject text := nullif(trim(p_payload ->> 'subject'), '');
  v_provider_name text := nullif(trim(p_payload ->> 'provider_template_name'), '');
begin
  perform assert_admin();
  if length(v_name) < 2 then perform app_error('VALIDATION', 'Enter a template name.'); end if;
  if length(v_body) < 10 then perform app_error('VALIDATION', 'Template body is too short.'); end if;
  if v_channel = 'email' and v_subject is null then perform app_error('VALIDATION', 'Email templates need a subject line.'); end if;

  if v_id is null then
    if exists (select 1 from notification_templates where gym_id = current_gym_id() and channel = v_channel and template_key = v_key) then
      perform app_error('CONFLICT', 'A template already exists for this channel and message category. Edit the existing template.');
    end if;
    insert into notification_templates (
      gym_id, channel, template_key, name, provider_template_name, language, subject, body,
      version, is_active, approved_at
    ) values (
      current_gym_id(), v_channel, v_key, v_name, v_provider_name,
      coalesce(nullif(trim(p_payload ->> 'language'), ''), 'en_US'), v_subject, v_body,
      1, coalesce((p_payload ->> 'is_active')::boolean, false), null
    ) returning * into v_template;
    perform write_audit('notification.template_created', 'notification_template', v_template.id, null, jsonb_build_object(
      'channel', v_channel, 'template_key', v_key, 'version', v_template.version
    ));
  else
    select * into v_before from notification_templates
      where id = v_id and gym_id = current_gym_id() for update;
    if v_before.id is null then perform app_error('NOT_FOUND', 'Notification template not found.'); end if;
    if v_before.channel <> v_channel or v_before.template_key <> v_key then
      perform app_error('VALIDATION', 'Channel and category are fixed when editing a template.');
    end if;
    update notification_templates set
      name = v_name,
      provider_template_name = v_provider_name,
      language = coalesce(nullif(trim(p_payload ->> 'language'), ''), language),
      subject = case when channel = 'email' then v_subject else null end,
      body = v_body,
      is_active = coalesce((p_payload ->> 'is_active')::boolean, is_active),
      version = version + 1,
      approved_at = case
        when channel = 'whatsapp' and (
          body is distinct from v_body
          or provider_template_name is distinct from v_provider_name
          or language is distinct from coalesce(nullif(trim(p_payload ->> 'language'), ''), language)
        ) then null
        else approved_at
      end,
      updated_at = now()
    where id = v_id returning * into v_template;
    perform write_audit('notification.template_updated', 'notification_template', v_template.id, null, jsonb_build_object(
      'before_version', v_before.version,
      'after_version', v_template.version,
      'whatsapp_reapproval_required', v_template.channel = 'whatsapp' and v_template.approved_at is null
    ));
  end if;
  return v_template;
end;
$$;

create or replace function reminder_rule_save(p_payload jsonb)
returns reminder_rules
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_id uuid := nullif(p_payload ->> 'id', '')::uuid;
  v_trigger notification_category := (p_payload ->> 'trigger_key')::notification_category;
  v_before reminder_rules;
  v_rule reminder_rules;
  v_label text := trim(coalesce(p_payload ->> 'label', ''));
  v_offset integer := (p_payload ->> 'offset_days')::integer;
  v_whatsapp boolean := coalesce((p_payload ->> 'channel_whatsapp')::boolean, false);
  v_email boolean := coalesce((p_payload ->> 'channel_email')::boolean, false);
  v_marketing boolean := coalesce((p_payload ->> 'is_marketing')::boolean, false);
begin
  perform assert_admin();
  if length(v_label) < 2 then perform app_error('VALIDATION', 'Enter a reminder rule name.'); end if;
  if v_offset is null or v_offset < -60 or v_offset > 90 then perform app_error('VALIDATION', 'Reminder offsets must be between 60 days before and 90 days after the anchor date.'); end if;
  if not v_whatsapp and not v_email then perform app_error('VALIDATION', 'Enable at least one delivery channel for this reminder.'); end if;
  if v_trigger in ('membership_rejoin_7d', 'membership_rejoin_final') and not v_marketing then
    perform app_error('VALIDATION', 'Rejoining follow-ups must be marked as marketing communications.');
  end if;

  if v_id is null then
    if exists (select 1 from reminder_rules where gym_id = current_gym_id() and trigger_key = v_trigger) then
      perform app_error('CONFLICT', 'A rule already exists for this message category. Edit the existing rule.');
    end if;
    insert into reminder_rules (
      gym_id, trigger_key, label, offset_days, channel_whatsapp, channel_email,
      enabled, send_time, is_marketing, sort_order
    ) values (
      current_gym_id(), v_trigger, v_label, v_offset, v_whatsapp, v_email,
      coalesce((p_payload ->> 'enabled')::boolean, false),
      coalesce(nullif(p_payload ->> 'send_time', '')::time, '10:00'::time),
      v_marketing,
      coalesce((p_payload ->> 'sort_order')::integer, 1)
    ) returning * into v_rule;
    perform write_audit('notification.rule_created', 'reminder_rule', v_rule.id, null, jsonb_build_object(
      'trigger_key', v_rule.trigger_key, 'enabled', v_rule.enabled, 'offset_days', v_rule.offset_days
    ));
  else
    select * into v_before from reminder_rules where id = v_id and gym_id = current_gym_id() for update;
    if v_before.id is null then perform app_error('NOT_FOUND', 'Reminder rule not found.'); end if;
    if v_before.trigger_key <> v_trigger then perform app_error('VALIDATION', 'The message category cannot be changed for an existing rule.'); end if;
    update reminder_rules set
      label = v_label,
      offset_days = v_offset,
      channel_whatsapp = v_whatsapp,
      channel_email = v_email,
      enabled = coalesce((p_payload ->> 'enabled')::boolean, enabled),
      send_time = coalesce(nullif(p_payload ->> 'send_time', '')::time, send_time),
      is_marketing = v_marketing,
      sort_order = coalesce((p_payload ->> 'sort_order')::integer, sort_order),
      updated_at = now()
    where id = v_id returning * into v_rule;
    perform write_audit('notification.rule_updated', 'reminder_rule', v_rule.id, null, jsonb_build_object(
      'before', to_jsonb(v_before), 'after', to_jsonb(v_rule)
    ));
  end if;
  return v_rule;
end;
$$;

create or replace function notification_template_mark_approved(p_template_id uuid, p_provider_template_name text)
returns notification_templates
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_template notification_templates;
begin
  if not is_service_role() then perform app_error('FORBIDDEN', 'Provider approval can only be recorded by the verification worker.'); end if;
  update notification_templates set approved_at = now(), updated_at = now()
  where id = p_template_id and channel = 'whatsapp'
    and provider_template_name = p_provider_template_name
  returning * into v_template;
  if v_template.id is null then perform app_error('NOT_FOUND', 'The verified WhatsApp template was not found.'); end if;
  perform write_audit('notification.template_provider_approved', 'notification_template', v_template.id, null, jsonb_build_object(
    'provider_template_name', v_template.provider_template_name, 'language', v_template.language
  ));
  return v_template;
end;
$$;

create or replace function member_portal_update_preferences(p_payload jsonb)
returns notification_preferences
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_member members;
  v_prefs notification_preferences;
begin
  v_member := require_current_member();
  update notification_preferences set
    whatsapp_enabled = coalesce((p_payload ->> 'whatsapp_enabled')::boolean, whatsapp_enabled),
    email_enabled = coalesce((p_payload ->> 'email_enabled')::boolean, email_enabled),
    service_updates = coalesce((p_payload ->> 'service_updates')::boolean, service_updates),
    payment_reminders = coalesce((p_payload ->> 'payment_reminders')::boolean, payment_reminders),
    rejoining_marketing = coalesce((p_payload ->> 'rejoining_marketing')::boolean, rejoining_marketing),
    updated_by = auth.uid(), updated_at = now()
  where member_id = v_member.id returning * into v_prefs;
  if v_prefs.member_id is null then perform app_error('NOT_FOUND', 'Notification preferences not found.'); end if;

  insert into consent_records (gym_id, subject_id, purpose, channel, choice, wording_version, source)
  values
    (v_member.gym_id, v_member.id, 'notification_channel', 'whatsapp', v_prefs.whatsapp_enabled, 'notification-preferences-v1', 'member_portal'),
    (v_member.gym_id, v_member.id, 'notification_channel', 'email', v_prefs.email_enabled, 'notification-preferences-v1', 'member_portal'),
    (v_member.gym_id, v_member.id, 'service_updates', 'all', v_prefs.service_updates, 'notification-preferences-v1', 'member_portal'),
    (v_member.gym_id, v_member.id, 'payment_reminders', 'all', v_prefs.payment_reminders, 'notification-preferences-v1', 'member_portal'),
    (v_member.gym_id, v_member.id, 'rejoining_marketing', 'all', v_prefs.rejoining_marketing, 'notification-preferences-v1', 'member_portal');
  perform write_audit('notification.preferences_updated', 'notification_preference', v_member.id, null, p_payload);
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
  v_member members;
  v_prefs notification_preferences;
begin
  perform assert_admin();
  select * into v_member from members where id = p_member_id and gym_id = current_gym_id();
  if v_member.id is null then perform app_error('NOT_FOUND', 'Member record not found.'); end if;
  update notification_preferences set
    whatsapp_enabled = coalesce((p_payload ->> 'whatsapp_enabled')::boolean, whatsapp_enabled),
    email_enabled = coalesce((p_payload ->> 'email_enabled')::boolean, email_enabled),
    service_updates = coalesce((p_payload ->> 'service_updates')::boolean, service_updates),
    payment_reminders = coalesce((p_payload ->> 'payment_reminders')::boolean, payment_reminders),
    rejoining_marketing = coalesce((p_payload ->> 'rejoining_marketing')::boolean, rejoining_marketing),
    updated_by = auth.uid(), updated_at = now()
  where member_id = p_member_id returning * into v_prefs;
  if v_prefs.member_id is null then perform app_error('NOT_FOUND', 'Notification preferences not found.'); end if;
  insert into consent_records (gym_id, subject_id, purpose, channel, choice, wording_version, source)
  values
    (v_member.gym_id, v_member.id, 'notification_channel', 'whatsapp', v_prefs.whatsapp_enabled, 'notification-preferences-v1', 'admin_portal'),
    (v_member.gym_id, v_member.id, 'notification_channel', 'email', v_prefs.email_enabled, 'notification-preferences-v1', 'admin_portal'),
    (v_member.gym_id, v_member.id, 'service_updates', 'all', v_prefs.service_updates, 'notification-preferences-v1', 'admin_portal'),
    (v_member.gym_id, v_member.id, 'payment_reminders', 'all', v_prefs.payment_reminders, 'notification-preferences-v1', 'admin_portal'),
    (v_member.gym_id, v_member.id, 'rejoining_marketing', 'all', v_prefs.rejoining_marketing, 'notification-preferences-v1', 'admin_portal');
  perform write_audit('notification.preferences_updated', 'notification_preference', p_member_id, null, p_payload);
  return v_prefs;
end;
$$;

revoke execute on function notification_template_mark_approved(uuid, text) from public, anon, authenticated;
grant execute on function notification_template_mark_approved(uuid, text) to service_role;
