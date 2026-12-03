-- Member reads and writes. Reads are RPCs so staff can receive a sanitised
-- projection (no health or financial data) without exposing base-table columns.

create or replace function derive_member_status(p_member_id uuid)
returns member_status
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_member members;
  v_current memberships;
  v_effective membership_status;
  v_expiring integer;
begin
  select * into v_member from members where id = p_member_id;
  if v_member.id is null then return 'enquiry'; end if;
  if v_member.status in ('cancelled', 'enquiry') then return v_member.status; end if;
  select * into v_current from memberships
  where member_id = p_member_id and status <> 'cancelled'
  order by end_date desc limit 1;
  if v_current.id is null then return 'enquiry'; end if;
  select coalesce((settings ->> 'expiring_soon_days')::integer, 7) into v_expiring
  from gyms where id = v_member.gym_id;
  v_effective := effective_membership_status(
    v_current.start_date, v_current.end_date, v_current.grace_days, v_expiring,
    v_current.freeze_start, v_current.freeze_end,
    v_current.status = 'on_hold', false
  );
  return case
    when v_effective = 'expired' then 'expired'::member_status
    when v_effective = 'on_hold' then 'on_hold'::member_status
    when v_effective = 'expiring_soon' then 'expiring_soon'::member_status
    when v_effective = 'cancelled' then 'cancelled'::member_status
    else 'active'::member_status
  end;
end;
$$;

create or replace function members_list(p_filters jsonb default '{}'::jsonb)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_profile profiles;
  v_role user_role;
  v_search text := lower(trim(coalesce(p_filters ->> 'search', '')));
  v_status text := coalesce(p_filters ->> 'status', 'all');
  v_plan uuid := nullif(p_filters ->> 'plan_id', '')::uuid;
  v_membership_state text := coalesce(p_filters ->> 'membership_state', '');
  v_joined_from date := nullif(p_filters ->> 'joined_from', '')::date;
  v_joined_to date := nullif(p_filters ->> 'joined_to', '')::date;
  v_expiry_from date := nullif(p_filters ->> 'expiry_from', '')::date;
  v_expiry_to date := nullif(p_filters ->> 'expiry_to', '')::date;
  v_sort text := coalesce(p_filters ->> 'sort', 'newest');
  v_page integer := greatest(1, coalesce((p_filters ->> 'page')::integer, 1));
  v_page_size integer := least(100, greatest(1, coalesce((p_filters ->> 'page_size')::integer, 20)));
  v_rows jsonb;
  v_total integer;
begin
  select * into v_profile from profiles where id = auth.uid();
  if v_profile.id is null then perform app_error('UNAUTHENTICATED', 'Please sign in to continue.'); end if;
  select role into v_role from user_roles where user_id = auth.uid();
  if v_role not in ('admin', 'staff') then
    perform app_error('FORBIDDEN', 'You do not have permission to view the member register.');
  end if;

  with base as (
    select
      m.*,
      derive_member_status(m.id) as display_status,
      cur.plan_name_snapshot as plan_name,
      cur.start_date,
      cur.end_date as membership_end_date,
      cur.status as membership_raw_status,
      cur.freeze_start,
      cur.freeze_end,
      cur.grace_days,
      case when cur.end_date is null then null else (cur.end_date - business_today()) end as days_remaining,
      case when v_role = 'admin' then member_outstanding(m.id) else 0 end as outstanding_minor
    from members m
    left join lateral (
      select * from memberships mm
      where mm.member_id = m.id and mm.status <> 'cancelled'
      order by mm.end_date desc limit 1
    ) cur on true
    where m.gym_id = v_profile.gym_id
      and m.merged_into_member_id is null
  ),
  filtered as (
    select * from base
    where (v_search = '' or lower(full_name) like '%' || v_search || '%'
           or lower(member_code) like '%' || v_search || '%'
           or lower(phone) like '%' || v_search || '%'
           or lower(coalesce(email, '')) like '%' || v_search || '%')
      and (v_status = 'all' or display_status::text = v_status)
      and (v_plan is null or plan_name = (select name from membership_plans where id = v_plan))
      and (v_membership_state = '' or case
        when v_membership_state = 'none' then membership_end_date is null
        when v_membership_state = 'active' then display_status in ('active', 'expiring_soon')
        when v_membership_state = 'expiring' then display_status = 'expiring_soon'
        when v_membership_state = 'expired' then display_status = 'expired'
        else true end)
      and (v_joined_from is null or joined_on >= v_joined_from)
      and (v_joined_to is null or joined_on <= v_joined_to)
      and (v_expiry_from is null or membership_end_date >= v_expiry_from)
      and (v_expiry_to is null or membership_end_date <= v_expiry_to)
  )
  select count(*)::integer into v_total from filtered;

  with base as (
    select
      m.*,
      derive_member_status(m.id) as display_status,
      cur.plan_name_snapshot as plan_name,
      cur.start_date,
      cur.end_date as membership_end_date,
      case when cur.end_date is null then null else (cur.end_date - business_today()) end as days_remaining,
      case when v_role = 'admin' then member_outstanding(m.id) else 0 end as outstanding_minor
    from members m
    left join lateral (
      select * from memberships mm
      where mm.member_id = m.id and mm.status <> 'cancelled'
      order by mm.end_date desc limit 1
    ) cur on true
    where m.gym_id = v_profile.gym_id
      and m.merged_into_member_id is null
  ),
  filtered as (
    select * from base
    where (v_search = '' or lower(full_name) like '%' || v_search || '%'
           or lower(member_code) like '%' || v_search || '%'
           or lower(phone) like '%' || v_search || '%'
           or lower(coalesce(email, '')) like '%' || v_search || '%')
      and (v_status = 'all' or display_status::text = v_status)
      and (v_plan is null or plan_name = (select name from membership_plans where id = v_plan))
      and (v_membership_state = '' or case
        when v_membership_state = 'none' then membership_end_date is null
        when v_membership_state = 'active' then display_status in ('active', 'expiring_soon')
        when v_membership_state = 'expiring' then display_status = 'expiring_soon'
        when v_membership_state = 'expired' then display_status = 'expired'
        else true end)
      and (v_joined_from is null or joined_on >= v_joined_from)
      and (v_joined_to is null or joined_on <= v_joined_to)
      and (v_expiry_from is null or membership_end_date >= v_expiry_from)
      and (v_expiry_to is null or membership_end_date <= v_expiry_to)
  ),
  paged as (
    select * from filtered
    order by
      case when v_sort = 'name' then full_name end asc,
      case when v_sort = 'expiry' then membership_end_date end asc nulls last,
      case when v_sort = 'outstanding' then outstanding_minor end desc,
      case when v_sort = 'newest' then joined_on end desc,
      full_name asc
    limit v_page_size offset (v_page - 1) * v_page_size
  )
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', id,
    'member_code', member_code,
    'full_name', full_name,
    'phone', phone,
    'email', email,
    'status', display_status,
    'joined_on', joined_on,
    'plan_name', plan_name,
    'membership_status', case when membership_end_date is null then null else
      effective_membership_status(start_date, membership_end_date, grace_days,
        (select coalesce((settings ->> 'expiring_soon_days')::integer, 7) from gyms where id = v_profile.gym_id),
        freeze_start, freeze_end, false, false) end,
    'membership_end_date', membership_end_date,
    'outstanding_minor', outstanding_minor,
    'days_remaining', days_remaining,
    'auth_linked', auth_user_id is not null
  ) order by full_name), '[]'::jsonb) into v_rows
  from paged;

  return jsonb_build_object('rows', v_rows, 'total', v_total, 'page', v_page, 'page_size', v_page_size);
end;
$$;

create or replace function members_duplicates(p_phone text, p_exclude uuid default null)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_phone text;
  v_gym uuid;
  v_rows jsonb;
begin
  perform assert_staff_or_admin();
  v_gym := current_gym_id();
  v_phone := normalise_phone(p_phone);
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', m.id,
    'member_code', m.member_code,
    'full_name', m.full_name,
    'phone', m.phone,
    'status', m.status,
    'joined_on', m.joined_on,
    'match_reason', 'Same mobile number'
  ) order by m.joined_on desc), '[]'::jsonb) into v_rows
  from members m
  where m.gym_id = v_gym
    and m.phone = v_phone
    and m.merged_into_member_id is null
    and m.status <> 'cancelled'
    and (p_exclude is null or m.id <> p_exclude);
  return v_rows;
end;
$$;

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
begin
  select * into v_profile from profiles where id = auth.uid();
  if v_profile.id is null then perform app_error('UNAUTHENTICATED', 'Please sign in to continue.'); end if;
  select role into v_role from user_roles where user_id = auth.uid();
  if v_role not in ('admin', 'staff') then perform app_error('FORBIDDEN', 'You do not have permission to add members.'); end if;
  if length(trim(coalesce(p_payload ->> 'full_name', ''))) < 2 then
    perform app_error('VALIDATION', 'Enter the member’s full name.');
  end if;
  if length(trim(coalesce(p_payload ->> 'emergency_contact_name', ''))) < 2 then
    perform app_error('VALIDATION', 'Enter an emergency contact name.');
  end if;
  v_phone := normalise_phone(p_payload ->> 'phone');
  v_emergency := normalise_phone(p_payload ->> 'emergency_contact_phone');
  if v_role = 'staff' and coalesce((p_payload ->> 'create_login')::boolean, false) then
    perform app_error('FORBIDDEN', 'Only the gym owner can create a member login.');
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
    nullif(lower(trim(p_payload ->> 'email')), ''),
    nullif(p_payload ->> 'date_of_birth', '')::date,
    nullif(trim(p_payload ->> 'address'), ''),
    trim(p_payload ->> 'emergency_contact_name'),
    v_emergency,
    v_joined,
    coalesce((p_payload ->> 'preferred_channel')::preferred_channel, 'whatsapp'),
    'enquiry',
    nullif(trim(p_payload ->> 'notes'), ''),
    auth.uid(),
    auth.uid()
  ) returning * into v_member;

  insert into notification_preferences (member_id, gym_id, whatsapp_enabled, email_enabled, updated_by)
  values (
    v_member.id,
    v_member.gym_id,
    coalesce((p_payload ->> 'preferred_channel')::preferred_channel, 'whatsapp') = 'whatsapp',
    v_member.email is not null,
    auth.uid()
  );

  perform write_audit('member.created', 'member', v_member.id, null, jsonb_build_object(
    'member_code', v_member.member_code,
    'phone', v_member.phone,
    'created_login', v_member.auth_user_id is not null
  ));
  perform queue_notification(v_member.id, null, 'welcome', 'whatsapp', now(), v_member.id::text || ':welcome');
  perform queue_notification(v_member.id, null, 'welcome', 'email', now(), v_member.id::text || ':welcome');
  return jsonb_build_object('member', to_jsonb(v_member), 'duplicates', v_duplicates);
end;
$$;

create or replace function member_update(p_member_id uuid, p_payload jsonb)
returns members
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_role user_role;
  v_before members;
  v_member members;
begin
  perform assert_staff_or_admin();
  select role into v_role from user_roles where user_id = auth.uid();
  select * into v_before from members where id = p_member_id and gym_id = current_gym_id();
  if v_before.id is null then perform app_error('NOT_FOUND', 'Member record not found.'); end if;
  if v_before.merged_into_member_id is not null then
    perform app_error('CONFLICT', 'This member record was merged into another record.');
  end if;
  update members set
    full_name = case when p_payload ? 'full_name' then trim(p_payload ->> 'full_name') else full_name end,
    phone = case when p_payload ? 'phone' then normalise_phone(p_payload ->> 'phone') else phone end,
    email = case when p_payload ? 'email' then nullif(lower(trim(p_payload ->> 'email')), '') else email end,
    date_of_birth = case when p_payload ? 'date_of_birth' then nullif(p_payload ->> 'date_of_birth', '')::date else date_of_birth end,
    address = case when p_payload ? 'address' then nullif(trim(p_payload ->> 'address'), '') else address end,
    emergency_contact_name = case when p_payload ? 'emergency_contact_name' then trim(p_payload ->> 'emergency_contact_name') else emergency_contact_name end,
    emergency_contact_phone = case when p_payload ? 'emergency_contact_phone' then normalise_phone(p_payload ->> 'emergency_contact_phone') else emergency_contact_phone end,
    preferred_channel = case when p_payload ? 'preferred_channel' then (p_payload ->> 'preferred_channel')::preferred_channel else preferred_channel end,
    notes = case when p_payload ? 'notes' then nullif(trim(p_payload ->> 'notes'), '') else notes end,
    status = case when p_payload ? 'status' and v_role = 'admin' then (p_payload ->> 'status')::member_status else status end,
    updated_by = auth.uid()
  where id = p_member_id
  returning * into v_member;
  perform write_audit('member.updated', 'member', v_member.id, null, jsonb_build_object('before', to_jsonb(v_before), 'after', to_jsonb(v_member)));
  return v_member;
end;
$$;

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
  select * into v_member from members where id = p_member_id and gym_id = current_gym_id();
  if v_member.id is null then perform app_error('NOT_FOUND', 'Member record not found.'); end if;
  update members set status = 'cancelled', deactivated_at = now(), updated_by = auth.uid()
  where id = p_member_id;
  update notification_outbox set status = 'cancelled', cancelled_at = now(), cancel_reason = 'Member record deactivated.'
  where member_id = p_member_id and status = 'scheduled';
  perform write_audit('member.deactivated', 'member', p_member_id, p_reason, jsonb_build_object('member_code', v_member.member_code));
end;
$$;

create or replace function member_get(p_member_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_profile profiles;
  v_role user_role;
  v_member members;
  v_memberships jsonb;
  v_payments jsonb := '[]'::jsonb;
  v_invoices jsonb := '[]'::jsonb;
  v_tasks jsonb;
  v_health jsonb := null;
  v_prefs jsonb := null;
  v_outstanding integer := 0;
  v_total_paid integer := 0;
  v_can_finance boolean;
  v_can_health boolean;
  v_expiring integer;
begin
  select * into v_profile from profiles where id = auth.uid();
  if v_profile.id is null then perform app_error('UNAUTHENTICATED', 'Please sign in to continue.'); end if;
  select role into v_role from user_roles where user_id = auth.uid();
  select * into v_member from members where id = p_member_id and gym_id = v_profile.gym_id;
  if v_member.id is null then perform app_error('NOT_FOUND', 'Member record not found.'); end if;
  if v_role = 'member' and v_member.auth_user_id is distinct from auth.uid() then
    perform app_error('FORBIDDEN', 'You can only view your own member record.');
  end if;
  v_can_finance := v_role = 'admin' or (v_role = 'member' and v_member.auth_user_id = auth.uid());
  v_can_health := v_role = 'admin' or (v_role = 'member' and v_member.auth_user_id = auth.uid()) or (v_role = 'staff' and has_health_access());
  select coalesce((settings ->> 'expiring_soon_days')::integer, 7) into v_expiring from gyms where id = v_member.gym_id;

  select coalesce(jsonb_agg(jsonb_build_object(
    'id', m.id,
    'gym_id', m.gym_id,
    'member_id', m.member_id,
    'plan_id', m.plan_id,
    'plan_name', m.plan_name_snapshot,
    'start_date', m.start_date,
    'end_date', m.end_date,
    'due_date', m.due_date,
    'price_minor', case when v_can_finance then m.price_minor else 0 end,
    'discount_minor', case when v_can_finance then m.discount_minor else 0 end,
    'tax_minor', case when v_can_finance then m.tax_minor else 0 end,
    'total_minor', case when v_can_finance then m.total_minor else 0 end,
    'status', m.status,
    'freeze_start', m.freeze_start,
    'freeze_end', m.freeze_end,
    'extension_days', m.extension_days,
    'grace_days', m.grace_days,
    'renewed_from_id', m.renewed_from_id,
    'notes', m.notes,
    'created_at', m.created_at,
    'updated_at', m.updated_at,
    'paid_minor', case when v_can_finance then coalesce(inv.amount_paid_minor, 0) else 0 end,
    'outstanding_minor', case when v_can_finance then coalesce(inv.balance_minor, 0) else 0 end,
    'days_remaining', (m.end_date - business_today()),
    'effective_status', effective_membership_status(m.start_date, m.end_date, m.grace_days, v_expiring, m.freeze_start, m.freeze_end, m.status = 'on_hold', m.status = 'cancelled')
  ) order by m.start_date desc), '[]'::jsonb) into v_memberships
  from memberships m
  left join lateral (
    select * from invoices i where i.membership_id = m.id and i.status <> 'cancelled' order by i.invoice_date desc limit 1
  ) inv on true
  where m.member_id = p_member_id;

  if v_can_finance then
    select coalesce(jsonb_agg(to_jsonb(p) order by p.received_at desc), '[]'::jsonb) into v_payments
    from payments p where p.member_id = p_member_id;
    select coalesce(jsonb_agg(to_jsonb(i) order by i.invoice_date desc), '[]'::jsonb) into v_invoices
    from invoices i where i.member_id = p_member_id;
    select member_outstanding(p_member_id) into v_outstanding;
    select coalesce(sum(amount_minor), 0)::integer into v_total_paid
    from payments where member_id = p_member_id and status = 'paid';
  end if;

  select coalesce(jsonb_agg(jsonb_build_object(
    'id', t.id, 'gym_id', t.gym_id, 'member_id', t.member_id, 'membership_id', t.membership_id,
    'assigned_to', t.assigned_to, 'task_type', t.task_type, 'title', t.title, 'description', t.description,
    'due_date', t.due_date, 'status', t.status, 'priority', t.priority, 'created_at', t.created_at, 'completed_at', t.completed_at
  ) order by t.due_date), '[]'::jsonb) into v_tasks
  from tasks t where t.member_id = p_member_id;

  if v_can_health then
    select to_jsonb(h) into v_health
    from health_declarations h
    where h.member_id = p_member_id and h.is_current
    order by h.version desc limit 1;
  end if;

  if v_role in ('admin', 'staff') then
    select to_jsonb(np) into v_prefs from notification_preferences np where np.member_id = p_member_id;
    if v_role = 'staff' and v_prefs is not null then
      v_prefs := (v_prefs - 'pause_reason') || jsonb_build_object('rejoining_marketing', false);
    end if;
  end if;

  return to_jsonb(v_member) || jsonb_build_object(
    'memberships', v_memberships,
    'payments', v_payments,
    'invoices', v_invoices,
    'current_membership', coalesce((
      select e from jsonb_array_elements(v_memberships) e
      order by (e ->> 'end_date')::date desc limit 1
    ), 'null'::jsonb),
    'outstanding_minor', v_outstanding,
    'total_paid_minor', v_total_paid,
    'health_declaration', v_health,
    'notification_preferences', v_prefs,
    'tasks', v_tasks
  );
end;
$$;

create or replace function member_merge(p_source_id uuid, p_target_id uuid, p_reason text)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_source members;
  v_target members;
  v_counts jsonb := '{}'::jsonb;
  v_count integer;
  v_max_version integer;
  v_current uuid;
begin
  perform assert_admin();
  if p_source_id = p_target_id then perform app_error('VALIDATION', 'Choose two different member records.'); end if;
  if length(trim(coalesce(p_reason, ''))) < 5 then perform app_error('VALIDATION', 'Add a reason for merging these records.'); end if;
  select * into v_source from members where id = p_source_id and gym_id = current_gym_id();
  select * into v_target from members where id = p_target_id and gym_id = current_gym_id();
  if v_source.id is null or v_target.id is null then perform app_error('NOT_FOUND', 'One of the member records was not found.'); end if;
  if v_source.merged_into_member_id is not null or v_target.merged_into_member_id is not null then
    perform app_error('CONFLICT', 'One of these records has already been merged.');
  end if;

  update memberships set member_id = p_target_id, updated_by = auth.uid() where member_id = p_source_id;
  get diagnostics v_count = row_count; v_counts := v_counts || jsonb_build_object('memberships', v_count);
  update invoices set member_id = p_target_id where member_id = p_source_id;
  get diagnostics v_count = row_count; v_counts := v_counts || jsonb_build_object('invoices', v_count);
  update payments set member_id = p_target_id where member_id = p_source_id;
  get diagnostics v_count = row_count; v_counts := v_counts || jsonb_build_object('payments', v_count);
  update receipts set member_id = p_target_id where member_id = p_source_id;
  get diagnostics v_count = row_count; v_counts := v_counts || jsonb_build_object('receipts', v_count);
  update notification_outbox set member_id = p_target_id where member_id = p_source_id;
  get diagnostics v_count = row_count; v_counts := v_counts || jsonb_build_object('notifications', v_count);
  update tasks set member_id = p_target_id where member_id = p_source_id;
  get diagnostics v_count = row_count; v_counts := v_counts || jsonb_build_object('tasks', v_count);
  update consent_records set subject_id = p_target_id where subject_id = p_source_id;

  select coalesce(max(version), 0) into v_max_version from health_declarations where member_id = p_target_id;
  select id into v_current from health_declarations where member_id = p_target_id and is_current;
  update health_declarations set is_current = false where member_id = p_source_id;
  with ranked as (
    select id, row_number() over (order by version) as rn
    from health_declarations where member_id = p_source_id
  )
  update health_declarations h
  set member_id = p_target_id, version = v_max_version + ranked.rn
  from ranked where h.id = ranked.id;
  if v_current is null then
    update health_declarations set is_current = true
    where id = (select id from health_declarations where member_id = p_target_id order by version desc limit 1);
  end if;
  delete from notification_preferences where member_id = p_source_id;
  update members set status = 'cancelled', merged_into_member_id = p_target_id, deactivated_at = now(), updated_by = auth.uid()
  where id = p_source_id;
  update members set updated_by = auth.uid() where id = p_target_id;

  insert into member_merge_log (gym_id, source_member_id, target_member_id, reason, merged_by, moved_records)
  values (current_gym_id(), p_source_id, p_target_id, trim(p_reason), auth.uid(), v_counts);
  perform write_audit('member.merged', 'member', p_target_id, p_reason, jsonb_build_object(
    'source_member_id', p_source_id,
    'source_member_code', v_source.member_code,
    'target_member_code', v_target.member_code,
    'moved', v_counts
  ));
end;
$$;
