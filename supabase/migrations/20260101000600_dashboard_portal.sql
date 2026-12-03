-- Dashboard, settings, audit and the member self-service portal.

create or replace function dashboard_data()
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_gym uuid;
  v_today date := business_today();
  v_month date := date_trunc('month', v_today)::date;
  v_expiring integer;
  v_totals jsonb;
  v_trend jsonb;
  v_buckets jsonb;
  v_overdue jsonb;
  v_registrations jsonb;
  v_payments jsonb;
  v_failed jsonb;
  v_tasks jsonb;
  v_exceptions jsonb;
begin
  perform assert_admin();
  v_gym := current_gym_id();
  select coalesce((settings ->> 'expiring_soon_days')::integer, 7) into v_expiring from gyms where id = v_gym;

  select jsonb_build_object(
    'total_members', (select count(*) from members where gym_id = v_gym and merged_into_member_id is null and status <> 'cancelled'),
    'active_members', (select count(*) from members where gym_id = v_gym and merged_into_member_id is null and status in ('active', 'expiring_soon')),
    'expiring_memberships', (
      select count(*) from memberships m where m.gym_id = v_gym and m.status <> 'cancelled'
        and effective_membership_status(m.start_date, m.end_date, m.grace_days, v_expiring, m.freeze_start, m.freeze_end, m.status = 'on_hold', false) = 'expiring_soon'
    ),
    'expired_memberships', (
      select count(*) from memberships m where m.gym_id = v_gym and m.status <> 'cancelled'
        and effective_membership_status(m.start_date, m.end_date, m.grace_days, v_expiring, m.freeze_start, m.freeze_end, m.status = 'on_hold', false) = 'expired'
    ),
    'fees_due_minor', (
      select coalesce(sum(i.balance_minor), 0) from invoices i join memberships m on m.id = i.membership_id
      where i.gym_id = v_gym and i.status = 'finalised'
        and effective_membership_status(m.start_date, m.end_date, m.grace_days, v_expiring, m.freeze_start, m.freeze_end, m.status = 'on_hold', false) in ('active', 'expiring_soon')
    ),
    'outstanding_minor', (select coalesce(sum(balance_minor), 0) from invoices where gym_id = v_gym and status = 'finalised'),
    'collected_this_month_minor', (
      select coalesce(sum(amount_minor), 0) from payments
      where gym_id = v_gym and status = 'paid'
        and (received_at at time zone 'Asia/Kolkata')::date >= v_month
    ),
    'new_registrations_this_month', (
      select count(*) from members where gym_id = v_gym and merged_into_member_id is null and joined_on >= v_month
    ),
    'staff_present_today', (
      select count(*) from attendance_records where gym_id = v_gym and attendance_date = v_today
        and check_in_at is not null and status in ('present', 'late', 'half_day')
    ),
    'staff_total', (select count(*) from staff_profiles where gym_id = v_gym and employment_status = 'active')
  ) into v_totals;

  select coalesce(jsonb_agg(jsonb_build_object(
    'month', to_char(m.month, 'YYYY-MM'),
    'label', to_char(m.month, 'Mon YYYY'),
    'collected_minor', coalesce((
      select sum(p.amount_minor) from payments p
      where p.gym_id = v_gym and p.status = 'paid'
        and date_trunc('month', (p.received_at at time zone 'Asia/Kolkata')) = m.month
    ), 0),
    'outstanding_minor', greatest(0, coalesce((
      select sum(i.total_minor) from invoices i
      where i.gym_id = v_gym and i.status <> 'cancelled' and date_trunc('month', i.invoice_date) = m.month
    ), 0) - coalesce((
      select sum(p.amount_minor) from payments p
      where p.gym_id = v_gym and p.status = 'paid'
        and date_trunc('month', (p.received_at at time zone 'Asia/Kolkata')) = m.month
    ), 0))
  ) order by m.month), '[]'::jsonb) into v_trend
  from (select generate_series(date_trunc('month', v_today) - interval '5 months', date_trunc('month', v_today), interval '1 month') as month) m;

  with current as (
    select m.*, effective_membership_status(m.start_date, m.end_date, m.grace_days, v_expiring, m.freeze_start, m.freeze_end, m.status = 'on_hold', m.status = 'cancelled') as eff
    from memberships m where m.gym_id = v_gym and m.status <> 'cancelled'
  )
  select jsonb_build_array(
    jsonb_build_object('bucket', 'Expired', 'count', count(*) filter (where eff = 'expired')),
    jsonb_build_object('bucket', '0–7 days', 'count', count(*) filter (where eff <> 'expired' and (end_date - v_today) between 0 and 7)),
    jsonb_build_object('bucket', '8–30 days', 'count', count(*) filter (where eff <> 'expired' and (end_date - v_today) between 8 and 30)),
    jsonb_build_object('bucket', '31–90 days', 'count', count(*) filter (where eff <> 'expired' and (end_date - v_today) between 31 and 90)),
    jsonb_build_object('bucket', '90+ days', 'count', count(*) filter (where eff <> 'expired' and (end_date - v_today) > 90))
  ) into v_buckets from current;

  select coalesce(jsonb_agg(jsonb_build_object(
    'member_id', i.member_id,
    'member_code', m.member_code,
    'member_name', i.member_name_snapshot,
    'phone', i.member_phone_snapshot,
    'plan_name', i.plan_name_snapshot,
    'end_date', i.service_period_end,
    'outstanding_minor', i.balance_minor,
    'days_overdue', greatest(0, v_today - i.due_date)
  ) order by i.due_date), '[]'::jsonb) into v_overdue
  from (
    select * from invoices where gym_id = v_gym and status = 'finalised' and balance_minor > 0 and due_date < v_today
    order by due_date limit 8
  ) i join members m on m.id = i.member_id;

  select coalesce(jsonb_agg(jsonb_build_object(
    'id', m.id, 'member_code', m.member_code, 'full_name', m.full_name, 'phone', m.phone,
    'email', m.email, 'status', derive_member_status(m.id), 'joined_on', m.joined_on,
    'plan_name', (select plan_name_snapshot from memberships where member_id = m.id and status <> 'cancelled' order by end_date desc limit 1),
    'membership_status', (select effective_membership_status(start_date, end_date, grace_days, v_expiring, freeze_start, freeze_end, status = 'on_hold', status = 'cancelled') from memberships where member_id = m.id and status <> 'cancelled' order by end_date desc limit 1),
    'membership_end_date', (select end_date from memberships where member_id = m.id and status <> 'cancelled' order by end_date desc limit 1),
    'outstanding_minor', member_outstanding(m.id),
    'days_remaining', (select end_date - v_today from memberships where member_id = m.id and status <> 'cancelled' order by end_date desc limit 1),
    'auth_linked', m.auth_user_id is not null
  ) order by m.joined_on desc), '[]'::jsonb) into v_registrations
  from (select * from members where gym_id = v_gym and merged_into_member_id is null order by joined_on desc limit 5) m;

  select coalesce(jsonb_agg(jsonb_build_object(
    'id', p.id, 'gym_id', p.gym_id, 'member_id', p.member_id, 'membership_id', p.membership_id,
    'invoice_id', p.invoice_id, 'receipt_no', p.receipt_no, 'amount_minor', p.amount_minor,
    'mode', p.mode, 'reference', p.reference, 'status', p.status, 'received_at', p.received_at,
    'notes', p.notes, 'recorded_by', p.recorded_by, 'reversed_at', p.reversed_at,
    'reversal_reason', p.reversal_reason, 'created_at', p.created_at,
    'member_name', m.full_name, 'member_code', m.member_code
  ) order by p.received_at desc), '[]'::jsonb) into v_payments
  from (select * from payments where gym_id = v_gym and status = 'paid' order by received_at desc limit 5) p
  join members m on m.id = p.member_id;

  select coalesce(jsonb_agg(to_jsonb(o) order by o.scheduled_at desc), '[]'::jsonb) into v_failed
  from (select * from notification_outbox where gym_id = v_gym and status = 'failed' order by scheduled_at desc limit 5) o;

  select coalesce(jsonb_agg(jsonb_build_object(
    'id', t.id, 'gym_id', t.gym_id, 'member_id', t.member_id, 'member_name', m.full_name,
    'member_code', m.member_code, 'membership_id', t.membership_id, 'assigned_to', t.assigned_to,
    'assignee_name', pr.display_name, 'task_type', t.task_type, 'title', t.title,
    'description', t.description, 'due_date', t.due_date, 'status', t.status,
    'priority', t.priority, 'created_at', t.created_at, 'completed_at', t.completed_at
  ) order by t.due_date), '[]'::jsonb) into v_tasks
  from (select * from tasks where gym_id = v_gym and status in ('open', 'in_progress') order by due_date limit 6) t
  join members m on m.id = t.member_id
  left join profiles pr on pr.id = t.assigned_to;

  select coalesce(jsonb_agg(to_jsonb(a) order by a.attendance_date desc), '[]'::jsonb) into v_exceptions
  from (
    select * from attendance_records
    where gym_id = v_gym and ((check_in_at is not null and check_out_at is null and attendance_date < v_today) or is_corrected)
    order by attendance_date desc limit 6
  ) a;

  return jsonb_build_object(
    'totals', v_totals,
    'collection_trend', v_trend,
    'expiry_breakdown', v_buckets,
    'overdue_members', v_overdue,
    'recent_registrations', v_registrations,
    'recent_payments', v_payments,
    'failed_notifications', v_failed,
    'pending_follow_ups', v_tasks,
    'attendance_exceptions', v_exceptions
  );
end;
$$;

create or replace function settings_gym()
returns gyms
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_gym gyms;
begin
  perform assert_admin();
  select * into v_gym from gyms where id = current_gym_id();
  return v_gym;
end;
$$;

create or replace function settings_update(p_payload jsonb)
returns gyms
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_before gyms;
  v_gym gyms;
  v_gst_enabled boolean := coalesce((p_payload ->> 'gst_enabled')::boolean, false);
begin
  perform assert_admin();
  select * into v_before from gyms where id = current_gym_id();
  if v_gst_enabled and (nullif(trim(p_payload ->> 'gstin'), '') is null or coalesce((p_payload ->> 'gst_rate_bps')::integer, 0) <= 0) then
    perform app_error('VALIDATION', 'Enter a GSTIN and GST rate before enabling GST.');
  end if;
  if coalesce((p_payload ->> 'gst_rate_bps')::integer, 0) < 0 or coalesce((p_payload ->> 'gst_rate_bps')::integer, 0) > 5000 then
    perform app_error('VALIDATION', 'GST rate must be between 0% and 50%.');
  end if;
  update gyms set
    legal_name = coalesce(nullif(trim(p_payload ->> 'legal_name'), ''), legal_name),
    display_name = coalesce(nullif(trim(p_payload ->> 'display_name'), ''), display_name),
    address_line1 = coalesce(nullif(trim(p_payload ->> 'address_line1'), ''), address_line1),
    address_line2 = case when p_payload ? 'address_line2' then nullif(trim(p_payload ->> 'address_line2'), '') else address_line2 end,
    city = coalesce(nullif(trim(p_payload ->> 'city'), ''), city),
    state = coalesce(nullif(trim(p_payload ->> 'state'), ''), state),
    postal_code = coalesce(nullif(trim(p_payload ->> 'postal_code'), ''), postal_code),
    phone = case when p_payload ? 'phone' then normalise_phone(p_payload ->> 'phone') else phone end,
    email = coalesce(nullif(lower(trim(p_payload ->> 'email')), ''), email),
    gst_enabled = v_gst_enabled,
    gstin = case when v_gst_enabled then upper(trim(p_payload ->> 'gstin')) else null end,
    gst_rate_bps = case when v_gst_enabled then (p_payload ->> 'gst_rate_bps')::integer else 0 end,
    invoice_prefix = coalesce(nullif(upper(trim(p_payload ->> 'invoice_prefix')), ''), invoice_prefix),
    settings = settings || coalesce(p_payload -> 'settings', '{}'::jsonb)
  where id = current_gym_id()
  returning * into v_gym;
  perform write_audit('settings.gym_updated', 'gym', v_gym.id, null, jsonb_build_object('before', to_jsonb(v_before), 'after', to_jsonb(v_gym)));
  return v_gym;
end;
$$;

create or replace function settings_audit(p_filters jsonb default '{}'::jsonb)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_search text := lower(trim(coalesce(p_filters ->> 'search', '')));
  v_action text := coalesce(p_filters ->> 'action', 'all');
  v_from date := nullif(p_filters ->> 'from', '')::date;
  v_to date := nullif(p_filters ->> 'to', '')::date;
  v_page integer := greatest(1, coalesce((p_filters ->> 'page')::integer, 1));
  v_page_size integer := least(100, greatest(1, coalesce((p_filters ->> 'page_size')::integer, 25)));
  v_rows jsonb;
  v_total integer;
begin
  perform assert_admin();
  with base as (
    select a.*, p.display_name as actor_name
    from audit_logs a left join profiles p on p.id = a.actor_id
    where a.gym_id = current_gym_id()
      and (v_action = 'all' or a.action = v_action)
      and (v_from is null or (a.created_at at time zone 'Asia/Kolkata')::date >= v_from)
      and (v_to is null or (a.created_at at time zone 'Asia/Kolkata')::date <= v_to)
      and (v_search = '' or lower(a.action) like '%' || v_search || '%'
           or lower(a.entity_type) like '%' || v_search || '%'
           or lower(coalesce(p.display_name, '')) like '%' || v_search || '%'
           or lower(coalesce(a.reason, '')) like '%' || v_search || '%')
  )
  select count(*)::integer into v_total from base;
  select coalesce(jsonb_agg(to_jsonb(x) order by x.created_at desc), '[]'::jsonb) into v_rows
  from (select * from base order by created_at desc limit v_page_size offset (v_page - 1) * v_page_size) x;
  return jsonb_build_object('rows', v_rows, 'total', v_total, 'page', v_page, 'page_size', v_page_size);
end;
$$;

create or replace function require_current_member()
returns members
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_member members;
begin
  if not is_member() then perform app_error('FORBIDDEN', 'This area is for member accounts.'); end if;
  select * into v_member from members where auth_user_id = auth.uid() and status <> 'cancelled';
  if v_member.id is null then perform app_error('FORBIDDEN', 'No active member record is linked to this account.'); end if;
  return v_member;
end;
$$;

create or replace function member_portal_summary()
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_member members;
  v_current memberships;
  v_outstanding integer;
  v_prefs jsonb;
  v_health jsonb;
  v_recent jsonb;
  v_payment jsonb;
begin
  v_member := require_current_member();
  select * into v_current from current_membership_for(v_member.id);
  select member_outstanding(v_member.id) into v_outstanding;
  select to_jsonb(np) into v_prefs from notification_preferences np where np.member_id = v_member.id;
  select to_jsonb(h) into v_health from health_declarations h where h.member_id = v_member.id and h.is_current order by version desc limit 1;
  select coalesce(jsonb_agg(to_jsonb(o) order by o.scheduled_at desc), '[]'::jsonb) into v_recent
  from (select * from notification_outbox where member_id = v_member.id order by scheduled_at desc limit 6) o;
  select to_jsonb(p) into v_payment from payments p where p.member_id = v_member.id and p.status = 'paid' order by received_at desc limit 1;
  return jsonb_build_object(
    'member', to_jsonb(v_member),
    'membership', case when v_current.id is null then null else membership_json(v_current, true) end,
    'outstanding_minor', v_outstanding,
    'next_due_date', case when v_outstanding > 0 then v_current.due_date else null end,
    'days_remaining', case when v_current.id is null then null else (v_current.end_date - business_today()) end,
    'recent_notifications', v_recent,
    'recent_payment', v_payment,
    'preferences', v_prefs,
    'current_declaration', v_health
  );
end;
$$;

create or replace function member_portal_history()
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_member members;
begin
  v_member := require_current_member();
  return memberships_for_member(v_member.id);
end;
$$;

create or replace function member_portal_payments()
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_member members;
begin
  v_member := require_current_member();
  return coalesce((select jsonb_agg(to_jsonb(p) order by p.received_at desc) from payments p where p.member_id = v_member.id), '[]'::jsonb);
end;
$$;

create or replace function member_portal_invoices()
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_member members;
begin
  v_member := require_current_member();
  return coalesce((select jsonb_agg(to_jsonb(i) order by i.invoice_date desc) from invoices i where i.member_id = v_member.id), '[]'::jsonb);
end;
$$;

create or replace function member_portal_notifications()
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_member members;
begin
  v_member := require_current_member();
  return coalesce((select jsonb_agg(to_jsonb(o) order by o.scheduled_at desc) from notification_outbox o where o.member_id = v_member.id), '[]'::jsonb);
end;
$$;

create or replace function member_portal_update_profile(p_payload jsonb)
returns members
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_member members;
begin
  v_member := require_current_member();
  if length(trim(coalesce(p_payload ->> 'emergency_contact_name', ''))) < 2 then
    perform app_error('VALIDATION', 'Enter an emergency contact name.');
  end if;
  update members set
    email = nullif(lower(trim(p_payload ->> 'email')), ''),
    address = nullif(trim(p_payload ->> 'address'), ''),
    emergency_contact_name = trim(p_payload ->> 'emergency_contact_name'),
    emergency_contact_phone = normalise_phone(p_payload ->> 'emergency_contact_phone'),
    preferred_channel = coalesce((p_payload ->> 'preferred_channel')::preferred_channel, preferred_channel),
    updated_by = auth.uid()
  where id = v_member.id returning * into v_member;
  perform write_audit('member.profile_updated', 'member', v_member.id, null, null);
  return v_member;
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
  perform write_audit('notification.preferences_updated', 'notification_preference', v_member.id, null, p_payload);
  return v_prefs;
end;
$$;

create or replace function member_portal_request_renewal(p_message text)
returns tasks
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_member members;
  v_membership memberships;
  v_task tasks;
  v_staff profiles;
begin
  v_member := require_current_member();
  if length(trim(coalesce(p_message, ''))) < 3 then perform app_error('VALIDATION', 'Tell us which plan you are interested in.'); end if;
  select * into v_membership from current_membership_for(v_member.id);
  select * into v_staff from profiles where gym_id = v_member.gym_id and account_status = 'active' order by created_at limit 1;
  insert into tasks (gym_id, member_id, membership_id, assigned_to, task_type, title, description, due_date, priority, created_by)
  values (v_member.gym_id, v_member.id, v_membership.id, v_staff.id, 'renewal_follow_up',
    'Renewal request from ' || v_member.full_name, trim(p_message), business_today() + 1, 'normal', auth.uid())
  returning * into v_task;
  perform queue_notification(v_member.id, v_membership.id, 'renewal_request', 'whatsapp', now(), v_member.id::text || ':' || v_task.id::text);
  perform queue_notification(v_member.id, v_membership.id, 'renewal_request', 'email', now(), v_member.id::text || ':' || v_task.id::text);
  perform write_audit('member.renewal_requested', 'task', v_task.id, null, jsonb_build_object('membership_id', v_membership.id, 'message', p_message));
  return v_task;
end;
$$;

create or replace function member_portal_support_request(p_subject text, p_message text)
returns tasks
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_member members;
  v_membership memberships;
  v_task tasks;
  v_staff profiles;
begin
  v_member := require_current_member();
  if length(trim(coalesce(p_subject, ''))) < 3 then perform app_error('VALIDATION', 'Add a short subject.'); end if;
  if length(trim(coalesce(p_message, ''))) < 10 then perform app_error('VALIDATION', 'Add a little more detail so we can help.'); end if;
  select * into v_membership from current_membership_for(v_member.id);
  select * into v_staff from profiles where gym_id = v_member.gym_id and account_status = 'active' order by created_at limit 1;
  insert into tasks (gym_id, member_id, membership_id, assigned_to, task_type, title, description, due_date, priority, created_by)
  values (v_member.gym_id, v_member.id, v_membership.id, v_staff.id, 'support_request',
    trim(p_subject), trim(p_message), business_today() + 1, 'normal', auth.uid())
  returning * into v_task;
  perform write_audit('member.support_requested', 'task', v_task.id, null, jsonb_build_object('subject', p_subject));
  return v_task;
end;
$$;
