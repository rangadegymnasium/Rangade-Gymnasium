-- Health, staff, attendance, tasks, dashboard, settings and member portal.

create or replace function has_health_access()
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select coalesce((
    select case
      when ur.role = 'admin' then coalesce((ur.permissions ->> 'health_access')::boolean, true)
      when ur.role = 'staff' then coalesce((ur.permissions ->> 'health_access')::boolean, false)
      else false
    end
    from user_roles ur where ur.user_id = auth.uid()
  ), false);
$$;

create or replace function health_declaration_submit(p_member_id uuid, p_payload jsonb)
returns health_declarations
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_role user_role;
  v_member members;
  v_version integer;
  v_declaration health_declarations;
begin
  select role into v_role from user_roles where user_id = auth.uid();
  select * into v_member from members where id = p_member_id and gym_id = current_gym_id();
  if v_member.id is null then perform app_error('NOT_FOUND', 'Member record not found.'); end if;
  if v_role = 'member' and v_member.auth_user_id is distinct from auth.uid() then
    perform app_error('FORBIDDEN', 'You can only submit your own health declaration.');
  end if;
  if v_role not in ('admin', 'member') then
    perform app_error('FORBIDDEN', 'You do not have permission to submit a health declaration.');
  end if;
  if not coalesce((p_payload ->> 'privacy_acknowledged')::boolean, false) then
    perform app_error('VALIDATION', 'Please acknowledge the health information notice.');
  end if;
  if length(trim(coalesce(p_payload ->> 'emergency_contact_name', ''))) < 2 then
    perform app_error('VALIDATION', 'Enter an emergency contact name.');
  end if;
  select coalesce(max(version), 0) + 1 into v_version from health_declarations where member_id = p_member_id;
  update health_declarations set is_current = false where member_id = p_member_id and is_current;
  insert into health_declarations (
    gym_id, member_id, version, injuries, physical_limitations, allergies,
    ongoing_conditions, medical_clearance_note, emergency_contact_name,
    emergency_contact_phone, privacy_acknowledged, acknowledgement_version,
    submitted_by, is_current
  ) values (
    v_member.gym_id, p_member_id, v_version,
    nullif(trim(p_payload ->> 'injuries'), ''),
    nullif(trim(p_payload ->> 'physical_limitations'), ''),
    nullif(trim(p_payload ->> 'allergies'), ''),
    nullif(trim(p_payload ->> 'ongoing_conditions'), ''),
    nullif(trim(p_payload ->> 'medical_clearance_note'), ''),
    trim(p_payload ->> 'emergency_contact_name'),
    normalise_phone(p_payload ->> 'emergency_contact_phone'),
    true,
    coalesce(nullif(p_payload ->> 'acknowledgement_version', ''), 'health-notice-v1'),
    auth.uid(), true
  ) returning * into v_declaration;
  insert into consent_records (gym_id, subject_id, purpose, channel, choice, wording_version, source)
  values (v_member.gym_id, p_member_id, 'health_declaration', 'in_app', true,
    coalesce(nullif(p_payload ->> 'acknowledgement_version', ''), 'health-notice-v1'), 'member_or_admin_form');
  perform write_audit('health_declaration.submitted', 'health_declaration', v_declaration.id, null, jsonb_build_object(
    'member_id', p_member_id,
    'version', v_version,
    'acknowledgement_version', v_declaration.acknowledgement_version
  ));
  return v_declaration;
end;
$$;

create or replace function staff_list()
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
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', s.id, 'gym_id', s.gym_id, 'user_id', s.user_id, 'staff_code', s.staff_code,
    'full_name', s.full_name, 'phone', s.phone, 'email', s.email, 'designation', s.designation,
    'joining_date', s.joining_date, 'employment_status', s.employment_status,
    'account_status', coalesce(p.account_status, 'deactivated'), 'created_at', s.created_at,
    'today_attendance', (
      select to_jsonb(a) from attendance_records a
      where a.staff_id = s.id and a.attendance_date = business_today()
    )
  ) order by s.full_name), '[]'::jsonb) into v_rows
  from staff_profiles s left join profiles p on p.id = s.user_id
  where s.gym_id = current_gym_id();
  return v_rows;
end;
$$;

create or replace function staff_create(p_payload jsonb)
returns staff_profiles
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_staff staff_profiles;
  v_user uuid := nullif(p_payload ->> 'user_id', '')::uuid;
  v_seq bigint;
  v_prefix text;
begin
  perform assert_admin();
  if v_user is null then
    perform app_error('VALIDATION', 'Create the staff login through the admin_user Edge Function first.');
  end if;
  if not exists (select 1 from profiles where id = v_user and gym_id = current_gym_id()) then
    perform app_error('VALIDATION', 'The staff login profile was not found for this gym.');
  end if;
  if exists (select 1 from staff_profiles where gym_id = current_gym_id() and lower(email) = lower(p_payload ->> 'email')) then
    perform app_error('CONFLICT', 'A staff member with this email already exists.');
  end if;
  select coalesce(settings ->> 'staff_id_prefix', 'RG-ST') into v_prefix from gyms where id = current_gym_id();
  v_seq := next_counter(current_gym_id(), 'staff', 'global');
  insert into staff_profiles (
    gym_id, user_id, staff_code, full_name, phone, email, designation,
    joining_date, employment_status, created_by, updated_by
  ) values (
    current_gym_id(), v_user, v_prefix || '-' || lpad(v_seq::text, 4, '0'),
    trim(p_payload ->> 'full_name'), normalise_phone(p_payload ->> 'phone'),
    lower(trim(p_payload ->> 'email')), trim(p_payload ->> 'designation'),
    coalesce(nullif(p_payload ->> 'joining_date', '')::date, business_today()),
    'active', auth.uid(), auth.uid()
  ) returning * into v_staff;
  insert into user_roles (user_id, gym_id, role, permissions, assigned_by)
  values (v_user, current_gym_id(), 'staff', coalesce(p_payload -> 'permissions', '{}'::jsonb), auth.uid())
  on conflict (user_id) do update set role = 'staff', permissions = excluded.permissions, assigned_by = auth.uid(), assigned_at = now();
  update profiles set display_name = v_staff.full_name, phone = v_staff.phone, email = v_staff.email
  where id = v_user;
  perform write_audit('staff.created', 'staff_profile', v_staff.id, null, jsonb_build_object(
    'staff_code', v_staff.staff_code, 'designation', v_staff.designation
  ));
  return v_staff;
end;
$$;

create or replace function staff_update(p_staff_id uuid, p_payload jsonb)
returns staff_profiles
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_before staff_profiles;
  v_staff staff_profiles;
begin
  perform assert_admin();
  select * into v_before from staff_profiles where id = p_staff_id and gym_id = current_gym_id();
  if v_before.id is null then perform app_error('NOT_FOUND', 'Staff profile not found.'); end if;
  update staff_profiles set
    full_name = coalesce(nullif(trim(p_payload ->> 'full_name'), ''), full_name),
    phone = case when p_payload ? 'phone' then normalise_phone(p_payload ->> 'phone') else phone end,
    email = coalesce(nullif(lower(trim(p_payload ->> 'email')), ''), email),
    designation = coalesce(nullif(trim(p_payload ->> 'designation'), ''), designation),
    joining_date = coalesce(nullif(p_payload ->> 'joining_date', '')::date, joining_date),
    updated_by = auth.uid()
  where id = p_staff_id returning * into v_staff;
  update profiles set display_name = v_staff.full_name, phone = v_staff.phone, email = v_staff.email where id = v_staff.user_id;
  perform write_audit('staff.updated', 'staff_profile', v_staff.id, null, jsonb_build_object('before', to_jsonb(v_before), 'after', to_jsonb(v_staff)));
  return v_staff;
end;
$$;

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
  select * into v_staff from staff_profiles where id = p_staff_id and gym_id = current_gym_id();
  if v_staff.id is null then perform app_error('NOT_FOUND', 'Staff profile not found.'); end if;
  update staff_profiles set employment_status = 'deactivated', updated_by = auth.uid() where id = p_staff_id;
  update profiles set account_status = 'deactivated' where id = v_staff.user_id;
  perform write_audit('staff.deactivated', 'staff_profile', p_staff_id, p_reason, jsonb_build_object('staff_code', v_staff.staff_code));
end;
$$;

create or replace function current_staff_profile()
returns staff_profiles
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select * from staff_profiles where user_id = auth.uid() and employment_status = 'active';
$$;

create or replace function attendance_today()
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_staff staff_profiles;
  v_record attendance_records;
begin
  if not is_staff() then return jsonb_build_object('record', null, 'staff', null); end if;
  select * into v_staff from current_staff_profile();
  if v_staff.id is null then return jsonb_build_object('record', null, 'staff', null); end if;
  select * into v_record from attendance_records where staff_id = v_staff.id and attendance_date = business_today();
  return jsonb_build_object('record', case when v_record.id is null then null else to_jsonb(v_record) end, 'staff', to_jsonb(v_staff));
end;
$$;

create or replace function attendance_check_in()
returns attendance_records
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_staff staff_profiles;
  v_record attendance_records;
  v_late_after text;
  v_now text;
begin
  if not is_staff() then perform app_error('FORBIDDEN', 'Only staff can check in.'); end if;
  select * into v_staff from current_staff_profile();
  if v_staff.id is null then perform app_error('FORBIDDEN', 'No active staff profile is linked to this account.'); end if;
  select * into v_record from attendance_records where staff_id = v_staff.id and attendance_date = business_today() for update;
  if v_record.id is not null and v_record.check_in_at is not null and v_record.check_out_at is null then
    perform app_error('CONFLICT', 'You are already checked in for today.');
  end if;
  if v_record.id is not null and v_record.check_out_at is not null then
    perform app_error('CONFLICT', 'Today’s shift is already complete.');
  end if;
  if v_record.id is not null and v_record.status in ('leave', 'absent', 'weekly_off') then
    perform app_error('CONFLICT', 'Today is marked as leave or an off day. Contact the admin.');
  end if;
  select coalesce(settings ->> 'attendance_late_after', '09:15') into v_late_after from gyms where id = v_staff.gym_id;
  v_now := to_char(now() at time zone 'Asia/Kolkata', 'HH24:MI');
  if v_record.id is null then
    insert into attendance_records (gym_id, staff_id, attendance_date, check_in_at, status)
    values (v_staff.gym_id, v_staff.id, business_today(), now(), case when v_now > v_late_after then 'late' else 'present' end)
    returning * into v_record;
  else
    update attendance_records set check_in_at = now(), status = case when v_now > v_late_after then 'late' else 'present' end
    where id = v_record.id returning * into v_record;
  end if;
  perform write_audit('attendance.checked_in', 'attendance_record', v_record.id, null, jsonb_build_object('check_in_at', v_record.check_in_at, 'status', v_record.status));
  return v_record;
end;
$$;

create or replace function attendance_check_out()
returns attendance_records
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_staff staff_profiles;
  v_record attendance_records;
  v_minutes integer;
  v_half integer;
begin
  if not is_staff() then perform app_error('FORBIDDEN', 'Only staff can check out.'); end if;
  select * into v_staff from current_staff_profile();
  if v_staff.id is null then perform app_error('FORBIDDEN', 'No active staff profile is linked to this account.'); end if;
  select * into v_record from attendance_records
  where staff_id = v_staff.id and attendance_date = business_today()
    and check_in_at is not null and check_out_at is null for update;
  if v_record.id is null then perform app_error('CONFLICT', 'No active check-in was found for today.'); end if;
  v_minutes := greatest(0, floor(extract(epoch from (now() - v_record.check_in_at)) / 60)::integer);
  select coalesce((settings ->> 'attendance_half_day_hours')::integer, 4) into v_half from gyms where id = v_staff.gym_id;
  update attendance_records set
    check_out_at = now(),
    worked_minutes = v_minutes,
    status = case when v_minutes < v_half * 60 then 'half_day'::attendance_status else status end
  where id = v_record.id returning * into v_record;
  perform write_audit('attendance.checked_out', 'attendance_record', v_record.id, null, jsonb_build_object('check_out_at', v_record.check_out_at, 'worked_minutes', v_minutes, 'status', v_record.status));
  return v_record;
end;
$$;

create or replace function attendance_history(p_staff_id uuid default null, p_from date default null, p_to date default null)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_role user_role;
  v_staff staff_profiles;
  v_rows jsonb;
begin
  select role into v_role from user_roles where user_id = auth.uid();
  if v_role = 'staff' then
    select * into v_staff from current_staff_profile();
    if p_staff_id is not null and p_staff_id <> v_staff.id then perform app_error('FORBIDDEN', 'You can only view your own attendance.'); end if;
    p_staff_id := v_staff.id;
  elsif v_role <> 'admin' then
    perform app_error('FORBIDDEN', 'Attendance is not available to this account.');
  end if;
  select coalesce(jsonb_agg(to_jsonb(a) order by a.attendance_date desc), '[]'::jsonb) into v_rows
  from attendance_records a
  where a.gym_id = current_gym_id()
    and (p_staff_id is null or a.staff_id = p_staff_id)
    and (p_from is null or a.attendance_date >= p_from)
    and (p_to is null or a.attendance_date <= p_to);
  return v_rows;
end;
$$;

create or replace function attendance_daily(p_date date default business_today())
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
  select coalesce(jsonb_agg(to_jsonb(a) order by a.check_in_at nulls last), '[]'::jsonb) into v_rows
  from attendance_records a where a.gym_id = current_gym_id() and a.attendance_date = p_date;
  return v_rows;
end;
$$;

create or replace function attendance_monthly(p_month text, p_staff_id uuid default null)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_start date;
  v_end date;
  v_weekly integer;
  v_rows jsonb;
begin
  perform assert_admin();
  v_start := (p_month || '-01')::date;
  v_end := (v_start + interval '1 month - 1 day')::date;
  select coalesce((settings ->> 'weekly_off_day')::integer, 0) into v_weekly from gyms where id = current_gym_id();
  select coalesce(jsonb_agg(jsonb_build_object(
    'staff_id', s.id,
    'staff_name', s.full_name,
    'staff_code', s.staff_code,
    'working_days', (
      select count(*) from generate_series(v_start, v_end, interval '1 day') d
      where extract(dow from d)::integer <> v_weekly
    ),
    'present_days', count(a.id) filter (where a.status in ('present', 'late', 'half_day')),
    'late_marks', count(a.id) filter (where a.status = 'late'),
    'half_days', count(a.id) filter (where a.status = 'half_day'),
    'absent_days', count(a.id) filter (where a.status = 'absent'),
    'leave_days', count(a.id) filter (where a.status = 'leave'),
    'weekly_offs', count(a.id) filter (where a.status = 'weekly_off'),
    'recorded_hours', round(coalesce(sum(a.worked_minutes), 0)::numeric / 60, 1)
  ) order by s.full_name), '[]'::jsonb) into v_rows
  from staff_profiles s
  left join attendance_records a on a.staff_id = s.id and a.attendance_date between v_start and v_end
  where s.gym_id = current_gym_id() and s.employment_status <> 'deactivated'
    and (p_staff_id is null or s.id = p_staff_id)
  group by s.id, s.full_name, s.staff_code;
  return v_rows;
end;
$$;

create or replace function attendance_correct(
  p_attendance_id uuid,
  p_check_in text,
  p_check_out text,
  p_status attendance_status,
  p_reason text
)
returns attendance_records
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_before attendance_records;
  v_record attendance_records;
begin
  perform assert_admin();
  if length(trim(coalesce(p_reason, ''))) < 5 then perform app_error('VALIDATION', 'A reason is required for an attendance correction.'); end if;
  select * into v_before from attendance_records where id = p_attendance_id and gym_id = current_gym_id() for update;
  if v_before.id is null then perform app_error('NOT_FOUND', 'Attendance record not found.'); end if;
  update attendance_records set
    check_in_at = case when p_check_in is null or p_check_in = '' then check_in_at else (v_before.attendance_date::text || ' ' || p_check_in || ' Asia/Kolkata')::timestamptz end,
    check_out_at = case when p_check_out is null or p_check_out = '' then check_out_at else (v_before.attendance_date::text || ' ' || p_check_out || ' Asia/Kolkata')::timestamptz end,
    status = p_status,
    worked_minutes = case
      when (case when p_check_in is null or p_check_in = '' then check_in_at else (v_before.attendance_date::text || ' ' || p_check_in || ' Asia/Kolkata')::timestamptz end) is not null
       and (case when p_check_out is null or p_check_out = '' then check_out_at else (v_before.attendance_date::text || ' ' || p_check_out || ' Asia/Kolkata')::timestamptz end) is not null
      then greatest(0, floor(extract(epoch from (
        (case when p_check_out is null or p_check_out = '' then check_out_at else (v_before.attendance_date::text || ' ' || p_check_out || ' Asia/Kolkata')::timestamptz end)
        - (case when p_check_in is null or p_check_in = '' then check_in_at else (v_before.attendance_date::text || ' ' || p_check_in || ' Asia/Kolkata')::timestamptz end)
      )) / 60)::integer)
      else null end,
    is_corrected = true,
    correction_note = trim(p_reason)
  where id = p_attendance_id returning * into v_record;
  insert into attendance_corrections (gym_id, attendance_id, old_values, new_values, reason, corrected_by)
  values (v_record.gym_id, v_record.id, to_jsonb(v_before), to_jsonb(v_record), trim(p_reason), auth.uid());
  perform write_audit('attendance.corrected', 'attendance_record', v_record.id, p_reason, jsonb_build_object('before', to_jsonb(v_before), 'after', to_jsonb(v_record)));
  return v_record;
end;
$$;

create or replace function attendance_exceptions(p_date date default business_today())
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
  select coalesce(jsonb_agg(to_jsonb(a) order by a.attendance_date desc), '[]'::jsonb) into v_rows
  from (
    select * from attendance_records
    where gym_id = current_gym_id()
      and ((check_in_at is not null and check_out_at is null and attendance_date < p_date)
        or (is_corrected and attendance_date >= p_date - 30))
    order by attendance_date desc limit 12
  ) a;
  return v_rows;
end;
$$;

create or replace function task_list(p_filters jsonb default '{}'::jsonb)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_role user_role;
  v_rows jsonb;
begin
  select role into v_role from user_roles where user_id = auth.uid();
  if v_role not in ('admin', 'staff', 'member') then perform app_error('FORBIDDEN', 'You do not have permission to view tasks.'); end if;
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', t.id, 'gym_id', t.gym_id, 'member_id', t.member_id, 'member_name', m.full_name,
    'member_code', m.member_code, 'membership_id', t.membership_id, 'assigned_to', t.assigned_to,
    'assignee_name', p.display_name, 'task_type', t.task_type, 'title', t.title,
    'description', t.description, 'due_date', t.due_date, 'status', t.status,
    'priority', t.priority, 'created_at', t.created_at, 'completed_at', t.completed_at
  ) order by case t.status when 'open' then 0 when 'in_progress' then 1 else 2 end, t.due_date), '[]'::jsonb) into v_rows
  from tasks t
  join members m on m.id = t.member_id
  left join profiles p on p.id = t.assigned_to
  where t.gym_id = current_gym_id()
    and (v_role <> 'staff' or t.assigned_to = auth.uid())
    and (v_role <> 'member' or m.auth_user_id = auth.uid())
    and (coalesce(p_filters ->> 'status', 'all') = 'all' or t.status::text = p_filters ->> 'status')
    and (not (p_filters ? 'member_id') or t.member_id = (p_filters ->> 'member_id')::uuid)
    and (not (p_filters ? 'assigned_to') or t.assigned_to = (p_filters ->> 'assigned_to')::uuid)
    and (coalesce(p_filters ->> 'task_type', 'all') = 'all' or t.task_type::text = p_filters ->> 'task_type');
  return v_rows;
end;
$$;

create or replace function task_create(p_payload jsonb)
returns tasks
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_role user_role;
  v_member members;
  v_task tasks;
  v_assigned uuid;
begin
  select role into v_role from user_roles where user_id = auth.uid();
  if v_role not in ('admin', 'staff') then perform app_error('FORBIDDEN', 'You do not have permission to create tasks.'); end if;
  select * into v_member from members where id = (p_payload ->> 'member_id')::uuid and gym_id = current_gym_id();
  if v_member.id is null then perform app_error('NOT_FOUND', 'Member record not found.'); end if;
  if length(trim(coalesce(p_payload ->> 'title', ''))) < 3 then perform app_error('VALIDATION', 'Enter a task title.'); end if;
  v_assigned := case when v_role = 'staff' then auth.uid() else nullif(p_payload ->> 'assigned_to', '')::uuid end;
  insert into tasks (gym_id, member_id, membership_id, assigned_to, task_type, title, description, due_date, priority, created_by)
  values (
    v_member.gym_id, v_member.id, nullif(p_payload ->> 'membership_id', '')::uuid, v_assigned,
    coalesce((p_payload ->> 'task_type')::task_type, 'general'), trim(p_payload ->> 'title'),
    nullif(trim(p_payload ->> 'description'), ''),
    coalesce(nullif(p_payload ->> 'due_date', '')::date, business_today() + 1),
    coalesce((p_payload ->> 'priority')::task_priority, 'normal'), auth.uid()
  ) returning * into v_task;
  perform write_audit('task.created', 'task', v_task.id, null, jsonb_build_object('member_id', v_member.id, 'task_type', v_task.task_type, 'assigned_to', v_assigned));
  return v_task;
end;
$$;

create or replace function task_update_status(p_task_id uuid, p_status task_status)
returns tasks
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_role user_role;
  v_task tasks;
begin
  select role into v_role from user_roles where user_id = auth.uid();
  select * into v_task from tasks where id = p_task_id and gym_id = current_gym_id() for update;
  if v_task.id is null then perform app_error('NOT_FOUND', 'Task not found.'); end if;
  if v_role = 'member' then perform app_error('FORBIDDEN', 'Members cannot change follow-up task status.'); end if;
  if v_role = 'staff' and v_task.assigned_to <> auth.uid() then perform app_error('FORBIDDEN', 'This task is not assigned to you.'); end if;
  update tasks set status = p_status, completed_at = case when p_status = 'completed' then now() else null end
  where id = p_task_id returning * into v_task;
  perform write_audit('task.status_changed', 'task', p_task_id, null, jsonb_build_object('status', p_status));
  return v_task;
end;
$$;
