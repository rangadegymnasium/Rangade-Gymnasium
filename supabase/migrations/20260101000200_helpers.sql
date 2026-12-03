-- Shared helpers. Every function exposed to PostgREST must validate the caller
-- inside the database. UI checks are only a convenience.

create or replace function app_error(p_code text, p_message text, p_details jsonb default null)
returns void
language plpgsql
immutable
as $$
begin
  raise exception using
    errcode = 'P0001',
    message = p_code,
    detail = coalesce(p_details::text, ''),
    hint = p_message;
end;
$$;

create or replace function business_today()
returns date
language sql
stable
as $$
  select (now() at time zone 'Asia/Kolkata')::date;
$$;

create or replace function financial_year_for(p_date date)
returns text
language sql
immutable
as $$
  select case
    when extract(month from p_date) >= 4
      then lpad((extract(year from p_date)::integer % 100)::text, 2, '0')
        || '-' || lpad(((extract(year from p_date)::integer + 1) % 100)::text, 2, '0')
    else lpad(((extract(year from p_date)::integer - 1) % 100)::text, 2, '0')
        || '-' || lpad((extract(year from p_date)::integer % 100)::text, 2, '0')
  end;
$$;

create or replace function normalise_phone(p_input text)
returns text
language plpgsql
immutable
as $$
declare
  v_digits text;
  v_national text;
begin
  v_digits := regexp_replace(coalesce(p_input, ''), '\D', '', 'g');
  v_national := v_digits;
  if length(v_digits) = 12 and left(v_digits, 2) = '91' then
    v_national := right(v_digits, 10);
  elsif length(v_digits) = 11 and left(v_digits, 1) = '0' then
    v_national := right(v_digits, 10);
  end if;
  if v_national !~ '^[6-9][0-9]{9}$' then
    perform app_error('VALIDATION', 'Enter a valid Indian mobile number.');
  end if;
  return '+91' || v_national;
end;
$$;

create or replace function current_profile()
returns profiles
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select * from profiles where id = auth.uid();
$$;

create or replace function is_service_role()
returns boolean
language sql
stable
as $$
  select coalesce(auth.role(), '') = 'service_role';
$$;

create or replace function current_role_name()
returns user_role
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select ur.role from user_roles ur where ur.user_id = auth.uid();
$$;

create or replace function current_gym_id()
returns uuid
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select gym_id from profiles where id = auth.uid();
$$;

create or replace function is_admin()
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select coalesce((select ur.role = 'admin' from user_roles ur where ur.user_id = auth.uid()), false);
$$;

create or replace function is_staff()
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select coalesce((select ur.role = 'staff' from user_roles ur where ur.user_id = auth.uid()), false);
$$;

create or replace function is_member()
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select coalesce((select ur.role = 'member' from user_roles ur where ur.user_id = auth.uid()), false);
$$;

create or replace function current_member_id()
returns uuid
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select m.id from members m where m.auth_user_id = auth.uid() and m.status <> 'cancelled';
$$;

create or replace function has_health_access()
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select coalesce(
    (select ur.role = 'admin' and coalesce((ur.permissions ->> 'health_access')::boolean, true)
     from user_roles ur where ur.user_id = auth.uid()),
    false
  );
$$;

create or replace function assert_admin()
returns uuid
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_role user_role;
begin
  select ur.role into v_role from user_roles ur where ur.user_id = auth.uid();
  if v_role is distinct from 'admin' then
    perform app_error('FORBIDDEN', 'Only the gym owner can perform this action.');
  end if;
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
declare
  v_role user_role;
begin
  select ur.role into v_role from user_roles ur where ur.user_id = auth.uid();
  if v_role not in ('admin', 'staff') then
    perform app_error('FORBIDDEN', 'You do not have permission to perform this action.');
  end if;
  return auth.uid();
end;
$$;

create or replace function next_counter(p_gym_id uuid, p_type text, p_period text)
returns bigint
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_value bigint;
begin
  insert into document_counters (gym_id, counter_type, period_key, last_value)
  values (p_gym_id, p_type, p_period, 1)
  on conflict (gym_id, counter_type, period_key)
  do update set last_value = document_counters.last_value + 1
  returning last_value into v_value;
  return v_value;
end;
$$;

revoke all on function next_counter(uuid, text, text) from public;
revoke all on function next_counter(uuid, text, text) from anon, authenticated;

create or replace function write_audit(
  p_action text,
  p_entity_type text,
  p_entity_id uuid,
  p_reason text default null,
  p_context jsonb default null
)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_profile profiles;
begin
  select * into v_profile from profiles where id = auth.uid();
  insert into audit_logs (gym_id, actor_id, actor_role, action, entity_type, entity_id, reason, context)
  values (
    coalesce(v_profile.gym_id, current_gym_id()),
    v_profile.id,
    case when v_profile.id is null then null else current_role_name() end,
    p_action,
    p_entity_type,
    p_entity_id,
    p_reason,
    p_context
  );
end;
$$;

create or replace function calc_invoice_totals(
  p_price_minor integer,
  p_discount_minor integer,
  p_tax_rate_bps integer,
  p_tax_inclusive boolean,
  out taxable_minor integer,
  out discount_minor integer,
  out tax_minor integer,
  out total_minor integer
)
language plpgsql
immutable
as $$
declare
  v_price integer := greatest(0, coalesce(p_price_minor, 0));
  v_discount integer := least(v_price, greatest(0, coalesce(p_discount_minor, 0)));
  v_discounted integer := v_price - v_discount;
  v_rate integer := greatest(0, coalesce(p_tax_rate_bps, 0));
begin
  discount_minor := v_discount;
  if v_rate = 0 then
    taxable_minor := v_discounted;
    tax_minor := 0;
    total_minor := v_discounted;
  elsif p_tax_inclusive then
    tax_minor := floor((v_discounted::numeric * v_rate) / (10000 + v_rate) + 0.5)::integer;
    taxable_minor := v_discounted - tax_minor;
    total_minor := v_discounted;
  else
    tax_minor := floor((v_discounted::numeric * v_rate) / 10000 + 0.5)::integer;
    taxable_minor := v_discounted;
    total_minor := v_discounted + tax_minor;
  end if;
end;
$$;

create or replace function membership_end_date(
  p_start date,
  p_months integer,
  p_days integer
)
returns date
language plpgsql
immutable
as $$
begin
  if p_days is not null and p_days > 0 then
    return p_start + (p_days - 1);
  end if;
  return (p_start + make_interval(months => greatest(1, p_months))) - 1;
end;
$$;

create or replace function effective_membership_status(
  p_start date,
  p_end date,
  p_grace_days integer,
  p_expiring_days integer,
  p_freeze_start date,
  p_freeze_end date,
  p_on_hold boolean,
  p_cancelled boolean,
  p_today date default business_today()
)
returns membership_status
language plpgsql
stable
as $$
declare
  v_days integer;
begin
  if p_cancelled then return 'cancelled'; end if;
  if p_on_hold then return 'on_hold'; end if;
  if p_freeze_start is not null and p_freeze_end is not null
     and p_today between p_freeze_start and p_freeze_end then
    return 'frozen';
  end if;
  if p_start > p_today then return 'upcoming'; end if;
  v_days := p_end - p_today;
  if v_days >= 0 then
    return case when v_days <= p_expiring_days then 'expiring_soon'::membership_status else 'active'::membership_status end;
  end if;
  if p_grace_days > 0 and p_today <= p_end + p_grace_days then
    return 'active';
  end if;
  return 'expired';
end;
$$;

create or replace function member_outstanding(p_member_id uuid)
returns integer
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select coalesce(sum(balance_minor), 0)::integer
  from invoices
  where member_id = p_member_id and status = 'finalised';
$$;

create or replace function current_membership_for(p_member_id uuid)
returns memberships
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select * from memberships
  where member_id = p_member_id and status <> 'cancelled'
  order by end_date desc
  limit 1;
$$;

create or replace function cancel_fee_reminders(p_membership_id uuid, p_reason text)
returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_count integer;
begin
  update notification_outbox
  set status = 'cancelled',
      cancelled_at = now(),
      cancel_reason = p_reason
  where membership_id = p_membership_id
    and status = 'scheduled'
    and category in (
      'membership_due_4d', 'membership_due_3d', 'membership_due_date',
      'membership_overdue', 'membership_expired',
      'membership_rejoin_7d', 'membership_rejoin_final'
    );
  get diagnostics v_count = row_count;
  return v_count;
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
begin
  select * into v_member from members where id = p_member_id;
  if v_member.id is null then return null; end if;
  select * into v_prefs from notification_preferences where member_id = p_member_id;
  if v_prefs.member_id is null then return null; end if;
  if p_channel = 'whatsapp' and (not v_prefs.whatsapp_enabled or v_member.phone is null) then return null; end if;
  if p_channel = 'email' and (not v_prefs.email_enabled or v_member.email is null) then return null; end if;
  if p_category in ('membership_rejoin_7d', 'membership_rejoin_final') and not v_prefs.rejoining_marketing then return null; end if;
  if p_category in ('membership_expired', 'welcome', 'renewal_confirmed') and not v_prefs.service_updates then return null; end if;
  if p_category not in ('membership_expired', 'welcome', 'renewal_confirmed', 'membership_rejoin_7d', 'membership_rejoin_final')
     and not v_prefs.payment_reminders then return null; end if;
  select * into v_template
  from notification_templates
  where gym_id = v_member.gym_id and channel = p_channel and template_key = p_category and is_active;
  if v_template.id is null then return null; end if;
  v_key := concat_ws(':',
    v_member.gym_id::text,
    p_member_id::text,
    coalesce(p_membership_id::text, 'none'),
    p_cycle_key,
    p_category::text,
    p_channel::text,
    v_template.version::text
  );
  insert into notification_outbox (
    gym_id, member_id, membership_id, category, channel, template_key,
    scheduled_at, status, cycle_key, idempotency_key
  ) values (
    v_member.gym_id, p_member_id, p_membership_id, p_category, p_channel, p_channel::text || '_' || p_category::text,
    p_scheduled_at, 'scheduled', p_cycle_key, v_key
  )
  on conflict (idempotency_key) do nothing
  returning id into v_id;
  return v_id;
end;
$$;

-- Prevents a duplicate active/upcoming membership for the same member and dates.
create or replace function assert_no_membership_overlap(
  p_member_id uuid,
  p_start date,
  p_end date,
  p_exclude uuid default null
)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if exists (
    select 1 from memberships
    where member_id = p_member_id
      and status <> 'cancelled'
      and (p_exclude is null or id <> p_exclude)
      and start_date <= p_end
      and end_date >= p_start
  ) then
    perform app_error('CONFLICT', 'This member already has a membership covering the selected period.');
  end if;
end;
$$;
