-- Rangade Gymnasium: SQL/RLS assertions (the only test SQL file).
-- Run by supabase/tests/run_sql_tests.sh after the master migration is
-- applied to a disposable PostgreSQL database with the auth stub. Each part
-- runs in its own transaction and is rolled back.

-- ===========================================================================
-- Part 1: tenant isolation and negative RLS access
-- ===========================================================================
begin;

insert into auth.users (id, email) values
  ('10000000-0000-0000-0000-000000000001', 'owner@example.test'),
  ('10000000-0000-0000-0000-000000000002', 'member.one@example.test'),
  ('10000000-0000-0000-0000-000000000003', 'other.owner@example.test');

insert into gyms (
  id, legal_name, display_name, address_line1, city, state, postal_code, phone, email
) values
  ('20000000-0000-0000-0000-000000000001', 'Tenant One LLC', 'Tenant One', 'One Street', 'Pune', 'MH', '411001', '+919876543210', 'one@example.test'),
  ('20000000-0000-0000-0000-000000000002', 'Tenant Two LLC', 'Tenant Two', 'Two Street', 'Pune', 'MH', '411002', '+919876543211', 'two@example.test');

insert into profiles (id, gym_id, email, display_name, account_status) values
  ('10000000-0000-0000-0000-000000000001', '20000000-0000-0000-0000-000000000001', 'owner@example.test', 'Owner', 'active'),
  ('10000000-0000-0000-0000-000000000002', '20000000-0000-0000-0000-000000000001', 'member.one@example.test', 'Member One', 'active'),
  ('10000000-0000-0000-0000-000000000003', '20000000-0000-0000-0000-000000000002', 'other.owner@example.test', 'Other Tenant Owner', 'active');

insert into user_roles (user_id, gym_id, role, assigned_by) values
  ('10000000-0000-0000-0000-000000000001', '20000000-0000-0000-0000-000000000001', 'admin', '10000000-0000-0000-0000-000000000001'),
  ('10000000-0000-0000-0000-000000000002', '20000000-0000-0000-0000-000000000001', 'member', '10000000-0000-0000-0000-000000000001'),
  ('10000000-0000-0000-0000-000000000003', '20000000-0000-0000-0000-000000000002', 'admin', '10000000-0000-0000-0000-000000000003');

do $$
begin
  begin
    update user_roles set gym_id = '20000000-0000-0000-0000-000000000001'
    where user_id = '10000000-0000-0000-0000-000000000003';
    raise exception 'Role assignment was allowed to cross its profile tenant';
  exception when check_violation then
    null;
  end;
end $$;

insert into members (id, gym_id, member_code, auth_user_id, full_name, phone, emergency_contact_name, emergency_contact_phone, joined_on, status) values
  ('30000000-0000-0000-0000-000000000001', '20000000-0000-0000-0000-000000000001', 'RG-TEST-0001', '10000000-0000-0000-0000-000000000002', 'Member One', '+919876543212', 'Emergency One', '+919876543213', current_date, 'active'),
  ('30000000-0000-0000-0000-000000000002', '20000000-0000-0000-0000-000000000001', 'RG-TEST-0002', null, 'Member Two', '+919876543214', 'Emergency Two', '+919876543215', current_date, 'active'),
  ('30000000-0000-0000-0000-000000000003', '20000000-0000-0000-0000-000000000002', 'RG-TEST-0003', null, 'Other Tenant Member', '+919876543216', 'Emergency Three', '+919876543217', current_date, 'active');

select test.login('10000000-0000-0000-0000-000000000002');
set local role authenticated;

do $$
declare
  own_member jsonb;
begin
  if current_gym_id() <> '20000000-0000-0000-0000-000000000001'::uuid or not is_member() then
    raise exception 'Authenticated member did not resolve to the correct tenant and role';
  end if;
  own_member := member_get('30000000-0000-0000-0000-000000000001');
  if own_member ->> 'full_name' <> 'Member One' then raise exception 'Member could not read own record'; end if;

  begin
    perform member_get('30000000-0000-0000-0000-000000000002');
    raise exception 'Member unexpectedly read another member in the same gym';
  exception when sqlstate 'P0001' then
    if sqlerrm <> 'FORBIDDEN' then raise; end if;
  end;

  begin
    perform member_get('30000000-0000-0000-0000-000000000003');
    raise exception 'Member unexpectedly read a different tenant';
  exception when sqlstate 'P0001' then
    if sqlerrm <> 'NOT_FOUND' then raise; end if;
  end;

  if has_table_privilege('authenticated', 'public.members', 'select') then
    raise exception 'Authenticated clients must not query sensitive member rows directly';
  end if;
  if exists (select 1 from pg_class where relnamespace = 'public'::regnamespace and relkind = 'r' and not relrowsecurity) then
    raise exception 'Every public application table must have row-level security enabled';
  end if;
end $$;

reset role;
select test.login('10000000-0000-0000-0000-000000000001');
set local role authenticated;

do $$
begin
  if (select count(*) from profiles) <> 2 then
    raise exception 'Admin can read profiles outside its gym';
  end if;
  if (select count(*) from user_roles) <> 2 then
    raise exception 'Admin can read role assignments outside its gym';
  end if;
end $$;

reset role;
insert into notification_templates (gym_id, channel, template_key, name, body, is_active)
values ('20000000-0000-0000-0000-000000000001', 'whatsapp', 'welcome', 'Welcome test fixture', 'Welcome {{member_name}}.', true)
on conflict (gym_id, channel, template_key) do update set is_active = true;
do $$
declare
  created jsonb;
  v_member_id uuid;
begin
  created := member_create(jsonb_build_object(
    'full_name', 'Consent Test Member',
    'phone', '9876543299',
    'emergency_contact_name', 'Test Contact',
    'emergency_contact_phone', '9876543298',
    'joined_on', current_date
  ));
  v_member_id := (created -> 'member' ->> 'id')::uuid;
  if exists (
    select 1 from notification_preferences np
    where np.member_id = v_member_id and (np.whatsapp_enabled or np.email_enabled or np.service_updates or np.payment_reminders or np.rejoining_marketing)
  ) then raise exception 'New member communication permissions must default to opt-out'; end if;
  if (select count(*) from consent_records where subject_id = v_member_id) <> 5 then
    raise exception 'Registration must record each channel and purpose choice';
  end if;
  if exists (select 1 from notification_outbox o where o.member_id = v_member_id) then
    raise exception 'Registration must not queue welcome messages without consent';
  end if;

  created := member_create(jsonb_build_object(
    'full_name', 'Opted In Test Member',
    'phone', '9876543297',
    'emergency_contact_name', 'Test Contact',
    'emergency_contact_phone', '9876543296',
    'joined_on', current_date,
    'whatsapp_enabled', true,
    'service_updates', true
  ));
  v_member_id := (created -> 'member' ->> 'id')::uuid;
  if not exists (select 1 from notification_preferences np where np.member_id = v_member_id and np.whatsapp_enabled and np.service_updates and not np.payment_reminders) then
    raise exception 'Registration preferences did not match the member’s explicit choices';
  end if;
  if not exists (select 1 from notification_outbox o where o.member_id = v_member_id and o.category = 'welcome' and o.channel = 'whatsapp') then
    raise exception 'A consented WhatsApp member should receive a queued service welcome';
  end if;
end $$;

rollback;

-- ===========================================================================
-- Part 2: role, privacy, finance, reminder, attendance and list rules
-- ===========================================================================
begin;

create or replace function test.expect_error(p_sql text, p_code text, p_label text)
returns void
language plpgsql
as $$
begin
  begin
    execute p_sql;
  exception
    when sqlstate 'P0001' then
      if sqlerrm <> p_code then raise exception '%: expected %, got % (%)', p_label, p_code, sqlerrm, sqlstate; end if;
      return;
    when insufficient_privilege then
      if p_code <> 'DENIED' then raise exception '%: expected %, got permission denied', p_label, p_code; end if;
      return;
  end;
  raise exception '%: expected error % but the statement succeeded', p_label, p_code;
end;
$$;
grant execute on function test.expect_error(text, text, text) to anon, authenticated, service_role;

create or replace function test.v(p_sql text)
returns text
language plpgsql
security definer
as $$
declare v_result text;
begin
  execute p_sql into v_result;
  return v_result;
end;
$$;
grant execute on function test.v(text) to anon, authenticated, service_role;

create or replace function test.as_user(p_user uuid)
returns void language plpgsql as $$
begin
  perform test.login(p_user);
end;
$$;
grant execute on function test.as_user(uuid) to anon, authenticated, service_role;

-- Fixtures --------------------------------------------------------------------
insert into auth.users (id, email) values
  ('11000000-0000-0000-0000-000000000001', 'owner@gym.test'),
  ('11000000-0000-0000-0000-000000000002', 'restricted.admin@gym.test'),
  ('11000000-0000-0000-0000-000000000003', 'staff.nohealth@gym.test'),
  ('11000000-0000-0000-0000-000000000004', 'staff.health@gym.test'),
  ('11000000-0000-0000-0000-000000000005', 'member@gym.test'),
  ('11000000-0000-0000-0000-000000000006', 'other.owner@gym.test'),
  ('11000000-0000-0000-0000-000000000007', 'member.two@gym.test');

insert into gyms (id, legal_name, display_name, address_line1, city, state, postal_code, phone, email) values
  ('21000000-0000-0000-0000-000000000001', 'Gym One LLP', 'Gym One', 'Road 1', 'Pune', 'MH', '411001', '+919876500001', 'one@gym.test'),
  ('21000000-0000-0000-0000-000000000002', 'Gym Two LLP', 'Gym Two', 'Road 2', 'Pune', 'MH', '411002', '+919876500002', 'two@gym.test');

insert into profiles (id, gym_id, email, display_name, account_status) values
  ('11000000-0000-0000-0000-000000000001', '21000000-0000-0000-0000-000000000001', 'owner@gym.test', 'Owner', 'active'),
  ('11000000-0000-0000-0000-000000000002', '21000000-0000-0000-0000-000000000001', 'restricted.admin@gym.test', 'Restricted Admin', 'active'),
  ('11000000-0000-0000-0000-000000000003', '21000000-0000-0000-0000-000000000001', 'staff.nohealth@gym.test', 'Staff No Health', 'active'),
  ('11000000-0000-0000-0000-000000000004', '21000000-0000-0000-0000-000000000001', 'staff.health@gym.test', 'Staff Health', 'active'),
  ('11000000-0000-0000-0000-000000000005', '21000000-0000-0000-0000-000000000001', 'member@gym.test', 'Member One', 'active'),
  ('11000000-0000-0000-0000-000000000006', '21000000-0000-0000-0000-000000000002', 'other.owner@gym.test', 'Other Owner', 'active'),
  ('11000000-0000-0000-0000-000000000007', '21000000-0000-0000-0000-000000000001', 'member.two@gym.test', 'Member Two', 'active');

insert into user_roles (user_id, gym_id, role, permissions) values
  ('11000000-0000-0000-0000-000000000001', '21000000-0000-0000-0000-000000000001', 'admin', '{"health_access": true}'),
  ('11000000-0000-0000-0000-000000000002', '21000000-0000-0000-0000-000000000001', 'admin', '{"health_access": false}'),
  ('11000000-0000-0000-0000-000000000003', '21000000-0000-0000-0000-000000000001', 'staff', '{"health_access": false}'),
  ('11000000-0000-0000-0000-000000000004', '21000000-0000-0000-0000-000000000001', 'staff', '{"health_access": true}'),
  ('11000000-0000-0000-0000-000000000005', '21000000-0000-0000-0000-000000000001', 'member', '{}'),
  ('11000000-0000-0000-0000-000000000006', '21000000-0000-0000-0000-000000000002', 'admin', '{}'),
  ('11000000-0000-0000-0000-000000000007', '21000000-0000-0000-0000-000000000001', 'member', '{}');

insert into staff_profiles (id, gym_id, user_id, staff_code, full_name, phone, email, designation, joining_date) values
  ('41000000-0000-0000-0000-000000000003', '21000000-0000-0000-0000-000000000001', '11000000-0000-0000-0000-000000000003', 'ST-1', 'Staff No Health', '+919876500003', 'staff.nohealth@gym.test', 'Trainer', current_date - 60),
  ('41000000-0000-0000-0000-000000000004', '21000000-0000-0000-0000-000000000001', '11000000-0000-0000-0000-000000000004', 'ST-2', 'Staff Health', '+919876500004', 'staff.health@gym.test', 'Front desk', current_date - 60);

insert into members (id, gym_id, member_code, auth_user_id, full_name, phone, email, emergency_contact_name, emergency_contact_phone, joined_on, status) values
  ('31000000-0000-0000-0000-000000000001', '21000000-0000-0000-0000-000000000001', 'RG-1', '11000000-0000-0000-0000-000000000005', 'Member One', '+919876511111', 'member@gym.test', 'Contact', '+919876511112', current_date - 40, 'active'),
  ('31000000-0000-0000-0000-000000000002', '21000000-0000-0000-0000-000000000001', 'RG-2', '11000000-0000-0000-0000-000000000007', 'Member Two', '+919876522222', 'member.two@gym.test', 'Contact', '+919876522223', current_date - 40, 'active'),
  ('31000000-0000-0000-0000-000000000003', '21000000-0000-0000-0000-000000000002', 'OT-1', null, 'Other Gym Member', '+919876533333', null, 'Contact', '+919876533334', current_date - 40, 'active');

insert into notification_preferences (member_id, gym_id, whatsapp_enabled, email_enabled, service_updates, payment_reminders, rejoining_marketing)
values
  ('31000000-0000-0000-0000-000000000001', '21000000-0000-0000-0000-000000000001', true, true, true, true, false),
  ('31000000-0000-0000-0000-000000000002', '21000000-0000-0000-0000-000000000001', true, false, true, true, false)
on conflict (member_id) do update set whatsapp_enabled = excluded.whatsapp_enabled, email_enabled = excluded.email_enabled,
  service_updates = excluded.service_updates, payment_reminders = excluded.payment_reminders,
  rejoining_marketing = excluded.rejoining_marketing;

insert into health_declarations (gym_id, member_id, version, injuries, emergency_contact_name, emergency_contact_phone,
  privacy_acknowledged, acknowledgement_version)
values ('21000000-0000-0000-0000-000000000001', '31000000-0000-0000-0000-000000000001', 1, 'Knee strain', 'Contact', '+919876511112', true, 'v1');

-- WhatsApp templates approved and active for reminders.
update notification_templates set is_active = true, approved_at = now(), provider_template_name = 'rg_' || template_key::text
where gym_id = '21000000-0000-0000-0000-000000000001' and channel = 'whatsapp';

do $$
begin
  if (select count(*) from reminder_rules where gym_id = '21000000-0000-0000-0000-000000000002') <> 7 then
    raise exception 'New gyms must receive the default reminder rules';
  end if;
  if exists (select 1 from notification_templates where gym_id = '21000000-0000-0000-0000-000000000002' and is_active) then
    raise exception 'Seeded templates must start inactive';
  end if;
  if not exists (select 1 from audit_logs where action = 'role.assigned' and entity_id = '11000000-0000-0000-0000-000000000003') then
    raise exception 'Role assignment must be audited';
  end if;
end $$;

-- Owner creates a 30-day plan and memberships ---------------------------------
select test.login('11000000-0000-0000-0000-000000000001');
set local role authenticated;

create temp table t_ids (k text primary key, v uuid) on commit drop;
grant all on t_ids to authenticated, service_role, anon;

do $$
declare
  v_plan membership_plans;
  v_ms memberships;
begin
  v_plan := plan_save(jsonb_build_object('name', 'Thirty Day', 'plan_type', 'custom', 'price_minor', 100000, 'duration_days', 30));
  insert into t_ids values ('plan', v_plan.id);
  -- Member One: current cycle ends in 10 days; fee due at expiry (unpaid).
  v_ms := membership_create(jsonb_build_object('member_id', '31000000-0000-0000-0000-000000000001', 'plan_id', v_plan.id,
    'start_date', current_date - 19, 'due_date', current_date + 10));
  insert into t_ids values ('ms1', v_ms.id);
  -- Member Two: paid at start; expires in 10 days.
  v_ms := membership_create(jsonb_build_object('member_id', '31000000-0000-0000-0000-000000000002', 'plan_id', v_plan.id,
    'start_date', current_date - 19));
  insert into t_ids values ('ms2', v_ms.id);
  perform payment_record(jsonb_build_object('member_id', '31000000-0000-0000-0000-000000000002', 'membership_id', v_ms.id,
    'amount_minor', 100000, 'mode', 'cash'));
  if test.v('select count(distinct invoice_no) <> count(*) from invoices')::boolean then
    raise exception 'Invoice numbers must be unique';
  end if;
  if v_ms.end_date <> current_date + 10 then
    raise exception 'Fixture end date unexpected';
  end if;
end $$;

-- Health privacy ----------------------------------------------------------------
do $$
declare v jsonb;
begin
  v := member_get('31000000-0000-0000-0000-000000000001');
  if v -> 'health_declaration' is null or jsonb_typeof(v -> 'health_declaration') <> 'object' then
    raise exception 'Owner with health access should see the declaration';
  end if;
  if test.v($q$select count(*) from health_access_log where member_id = '31000000-0000-0000-0000-000000000001' and access_kind = 'profile_view'$q$)::integer = 0 then
    raise exception 'Health access by an admin must be logged';
  end if;
  perform health_list('31000000-0000-0000-0000-000000000001');
end $$;

reset role;
select test.login('11000000-0000-0000-0000-000000000002');
set local role authenticated;
do $$
declare v jsonb;
begin
  v := member_get('31000000-0000-0000-0000-000000000001');
  if jsonb_typeof(v -> 'health_declaration') = 'object' then raise exception 'Restricted admin must not see health data'; end if;
  perform test.expect_error($q$select health_list('31000000-0000-0000-0000-000000000001')$q$, 'FORBIDDEN', 'restricted admin health_list');
  perform test.expect_error($q$select health_access_log_list(null)$q$, 'FORBIDDEN', 'restricted admin health log');
end $$;

reset role;
select test.login('11000000-0000-0000-0000-000000000003');
set local role authenticated;
do $$
declare v jsonb;
begin
  perform test.expect_error($q$select health_list('31000000-0000-0000-0000-000000000001')$q$, 'FORBIDDEN', 'staff without health permission');
  v := member_get('31000000-0000-0000-0000-000000000001');
  if jsonb_typeof(v -> 'health_declaration') = 'object' then raise exception 'Staff without permission saw health data'; end if;
  -- Staff never see finance.
  if coalesce((v ->> 'outstanding_minor')::integer, 0) <> 0 or jsonb_array_length(coalesce(v -> 'payments', '[]'::jsonb)) <> 0
     or jsonb_array_length(coalesce(v -> 'invoices', '[]'::jsonb)) <> 0 then
    raise exception 'Staff member view leaked finance data';
  end if;
  v := staff_member_summary('31000000-0000-0000-0000-000000000001');
  if v ? 'health_declaration' or v ? 'outstanding_minor' or v ? 'payments' or v ? 'invoices' then
    raise exception 'Staff summary must not include health or finance fields';
  end if;
  if v -> 'current_membership' ->> 'plan_name' <> 'Thirty Day' then raise exception 'Staff summary missing membership validity'; end if;
  perform test.expect_error($q$select payments_list('{}'::jsonb)$q$, 'FORBIDDEN', 'staff payments_list');
  perform test.expect_error(format('select invoice_get(%L)', test.v('select id from invoices limit 1')), 'FORBIDDEN', 'staff invoice_get');
  perform test.expect_error($q$select report_run('fee_collection', '{}'::jsonb)$q$, 'FORBIDDEN', 'staff report_run');
  perform test.expect_error($q$select payments_review_queue()$q$, 'FORBIDDEN', 'staff review queue');
  perform test.expect_error(format('select payment_flag_dispute(%L, %L)', test.v('select id from payments limit 1'), 'Bank says reversed'), 'FORBIDDEN', 'staff flag dispute');
  perform test.expect_error(format('select invoice_adjustment_create(%L, %L, 100, %L)', test.v('select id from invoices limit 1'), 'credit_note', 'Goodwill credit'), 'FORBIDDEN', 'staff credit note');
  perform test.expect_error($q$select privacy_requests_list('{}'::jsonb)$q$, 'FORBIDDEN', 'staff privacy list');
  -- Operational notes are allowed.
  perform member_note_add('31000000-0000-0000-0000-000000000001', 'Prefers the evening batch', 'front_desk');
  if jsonb_array_length(member_notes_list('31000000-0000-0000-0000-000000000001', false)) <> 1 then
    raise exception 'Staff could not read operational notes';
  end if;
end $$;

reset role;
select test.login('11000000-0000-0000-0000-000000000004');
set local role authenticated;
do $$
begin
  perform health_list('31000000-0000-0000-0000-000000000001');
  if test.v($q$select count(*) from health_access_log where accessed_by = '11000000-0000-0000-0000-000000000004'$q$)::integer <> 1 then
    raise exception 'Authorised staff health read must be logged';
  end if;
  perform test.expect_error(format('select member_note_archive(%L, %L)', test.v('select id from member_notes limit 1'), 'not mine'), 'FORBIDDEN', 'staff archiving another author note');
end $$;

-- Member: own data only ----------------------------------------------------------
reset role;
select test.login('11000000-0000-0000-0000-000000000005');
set local role authenticated;
do $$
declare v_before integer;
begin
  v_before := test.v('select count(*) from health_access_log')::integer;
  perform health_list('31000000-0000-0000-0000-000000000001');
  if test.v('select count(*) from health_access_log')::integer <> v_before then raise exception 'A member reading their own declaration should not be logged as staff access'; end if;
  perform test.expect_error($q$select health_list('31000000-0000-0000-0000-000000000002')$q$, 'FORBIDDEN', 'member reading another health record');
  perform test.expect_error($q$select member_get('31000000-0000-0000-0000-000000000002')$q$, 'FORBIDDEN', 'cross-member read');
  perform test.expect_error($q$select member_notes_list('31000000-0000-0000-0000-000000000001', false)$q$, 'FORBIDDEN', 'member reading staff notes');
  perform test.expect_error($q$select staff_member_summary('31000000-0000-0000-0000-000000000001')$q$, 'FORBIDDEN', 'member staff summary');
  perform member_portal_privacy_submit('access', 'Please share a copy of my data');
  perform test.expect_error($q$select member_portal_privacy_submit('access', 'Second identical request')$q$, 'CONFLICT', 'duplicate open privacy request');
  if jsonb_array_length(member_portal_privacy_requests()) <> 1 then raise exception 'Member should see own privacy request'; end if;
  perform test.expect_error(format('select privacy_request_resolve(%L, %L, %L)', test.v('select id from privacy_requests limit 1'), 'completed', 'done'), 'FORBIDDEN', 'member resolving privacy request');
  if has_table_privilege('authenticated', 'public.privacy_requests', 'select')
     or has_table_privilege('authenticated', 'public.member_notes', 'select')
     or has_table_privilege('authenticated', 'public.health_access_log', 'select')
     or has_table_privilege('authenticated', 'public.auth_security_events', 'select') then
    raise exception 'New sensitive tables must not be directly readable';
  end if;
end $$;

reset role;
select test.login('11000000-0000-0000-0000-000000000007');
set local role authenticated;
do $$
begin
  if jsonb_array_length(member_portal_privacy_requests()) <> 0 then raise exception 'Member saw another member''s privacy request'; end if;
end $$;

-- Other tenant -------------------------------------------------------------------
reset role;
select test.login('11000000-0000-0000-0000-000000000006');
set local role authenticated;
do $$
begin
  if jsonb_array_length(privacy_requests_list('{}'::jsonb)) <> 0 then raise exception 'Privacy requests leaked across gyms'; end if;
  perform test.expect_error($q$select member_get('31000000-0000-0000-0000-000000000001')$q$, 'NOT_FOUND', 'cross-gym member');
  perform test.expect_error($q$select member_notes_list('31000000-0000-0000-0000-000000000001', false)$q$, 'NOT_FOUND', 'cross-gym notes');
  perform test.expect_error($q$select account_set_status('11000000-0000-0000-0000-000000000003', 'suspended', 'cross tenant attempt')$q$, 'NOT_FOUND', 'cross-gym suspend');
end $$;

-- Anonymous ----------------------------------------------------------------------
reset role;
select test.logout();
set local role anon;
do $$
declare i integer;
begin
  perform test.expect_error($q$select member_get('31000000-0000-0000-0000-000000000001')$q$, 'DENIED', 'anon member_get');
  perform test.expect_error($q$select reminder_schedule(null)$q$, 'DENIED', 'anon reminder_schedule');
  perform test.expect_error($q$select cron_reminder_schedule()$q$, 'DENIED', 'anon cron wrapper');
  perform test.expect_error($q$select privacy_requests_list('{}'::jsonb)$q$, 'DENIED', 'anon privacy list');
  for i in 1..25 loop
    perform auth_login_failure_record('Owner@Gym.test', 'invalid_credentials');
  end loop;
  perform auth_login_failure_record('not-an-email', 'x');
end $$;
reset role;
do $$
begin
  if (select count(*) from auth_security_events where email_hash = security_email_hash('owner@gym.test')) <> 20 then
    raise exception 'Login failure recording must cap at 20 per address per window';
  end if;
  if not exists (select 1 from audit_logs where action = 'auth.login_failed' and entity_id = '11000000-0000-0000-0000-000000000001') then
    raise exception 'Known-account login failures must be audited';
  end if;
  if exists (select 1 from auth_security_events where email_hash = security_email_hash('not-an-email')) then
    raise exception 'Malformed addresses must be ignored';
  end if;
end $$;
select test.login('11000000-0000-0000-0000-000000000003');
set local role authenticated;
do $$
begin
  perform test.expect_error($q$select cron_membership_status_refresh()$q$, 'DENIED', 'authenticated cron wrapper');
  perform test.expect_error($q$select auth_revoke_sessions('11000000-0000-0000-0000-000000000003')$q$, 'DENIED', 'authenticated revoke sessions');
  perform test.expect_error($q$select reminder_schedule(null)$q$, 'FORBIDDEN', 'staff reminder_schedule');
end $$;

-- Reminders ----------------------------------------------------------------------
reset role;
select test.login_service();
set local role service_role;
do $$
declare
  v_result jsonb;
  v_ms1 uuid := (select v from t_ids where k = 'ms1');
  v_ms2 uuid := (select v from t_ids where k = 'ms2');
  v_row notification_outbox;
  v_ctx jsonb;
begin
  -- Four days before expiry: both members get exactly one WhatsApp reminder,
  -- however many times the scheduler runs.
  perform reminder_schedule(current_date + 6);
  perform reminder_schedule(current_date + 6);
  v_result := reminder_schedule(current_date + 6);
  if (select count(*) from notification_outbox where category = 'membership_due_4d' and membership_id = v_ms1) <> 1 then
    raise exception 'Repeated scheduler runs must not duplicate the unpaid member reminder';
  end if;
  if (select count(*) from notification_outbox where category = 'membership_due_4d' and membership_id = v_ms2) <> 1 then
    raise exception 'A paid-up member must still receive the 4-day renewal reminder (expiry anchored)';
  end if;
  if (select count(*) from notification_outbox where category = 'membership_due_4d' and membership_id = v_ms2 and channel = 'email') <> 0 then
    raise exception 'Email reminder queued without email consent';
  end if;
  select * into v_row from notification_outbox where category = 'membership_due_4d' and membership_id = v_ms1;
  if v_row.anchor_kind <> 'due' or v_row.idempotency_key not like '%:membership_due_4d@' || (current_date + 10)::text || ':whatsapp:v1' then
    raise exception 'Idempotency key/anchor not in TSD format: % %', v_row.anchor_kind, v_row.idempotency_key;
  end if;

  -- Template lookup fix: an eligible reminder is authorised for delivery.
  update notification_outbox set status = 'processing', locked_at = now() where id in (
    select id from notification_outbox where category = 'membership_due_4d' and membership_id = v_ms2);
  select * into v_row from notification_outbox where category = 'membership_due_4d' and membership_id = v_ms2;
  v_ctx := notification_dispatch_context(v_row.id);
  if not (v_ctx ->> 'eligible')::boolean then raise exception 'Eligible reminder was suppressed: %', v_ctx ->> 'reason'; end if;
  if v_ctx ->> 'idempotency_key' is null then raise exception 'Dispatch context must expose the idempotency key'; end if;
  -- TSD 10.4: every template variable is filled server-side.
  if not (v_ctx -> 'variables' ?& array['member_name', 'gym_name', 'gym_phone', 'gym_email', 'plan_name', 'due_date',
      'expiry_date', 'balance', 'amount_paid', 'invoice_no', 'receipt_no', 'invoice_link', 'renewal_contact']) then
    raise exception 'Dispatch variables incomplete: %', v_ctx -> 'variables';
  end if;
  if v_ctx -> 'variables' ->> 'balance' not like '₹%' or coalesce(v_ctx -> 'variables' ->> 'gym_phone', '') = '' then
    raise exception 'Dispatch variables not formatted: %', v_ctx -> 'variables';
  end if;
  -- Transient failures are retried with backoff; permanent ones are not.
  perform notification_complete(v_row.id, 'failed', 'whatsapp_cloud', null, '503', 'Service unavailable');
  select * into v_row from notification_outbox where id = v_row.id;
  if v_row.status <> 'scheduled' or v_row.next_attempt_at is null or v_row.failure_kind <> 'transient' then
    raise exception 'Transient failure should be rescheduled with backoff';
  end if;
  update notification_outbox set status = 'processing' where id = v_row.id;
  perform notification_complete(v_row.id, 'failed', 'whatsapp_cloud', null, 'INVALID_RECIPIENT', 'Bad number');
  select * into v_row from notification_outbox where id = v_row.id;
  if v_row.status <> 'failed' or v_row.failure_kind <> 'permanent' then raise exception 'Permanent failure must not be retried'; end if;
  insert into t_ids values ('failed_outbox', v_row.id);
end $$;

-- Payment settles the cycle: the due-anchored reminder is cancelled and the
-- dispatcher refuses it even if it was already claimed.
reset role;
select test.login('11000000-0000-0000-0000-000000000001');
set local role authenticated;
do $$
declare v_ms1 uuid := (select v from t_ids where k = 'ms1');
begin
  perform test.expect_error(format('select notification_retry(%L)', (select v from t_ids where k = 'failed_outbox')),
    'CONFLICT', 'permanent failure manual retry without a fix');
  perform payment_record(jsonb_build_object('member_id', '31000000-0000-0000-0000-000000000001', 'membership_id', v_ms1,
    'amount_minor', 100000, 'mode', 'upi', 'reference', 'UPI-123'));
  if test.v(format('select count(*) from notification_outbox where membership_id = %L and category = %L and status = %L', v_ms1, 'membership_due_4d', 'scheduled'))::integer > 0 then
    raise exception 'Payment must cancel pending fee reminders';
  end if;
end $$;

reset role;
select test.login_service();
set local role service_role;
do $$
declare
  v_ms1 uuid := (select v from t_ids where k = 'ms1');
  v_id uuid;
  v_ctx jsonb;
begin
  -- Simulate a reminder that had been claimed before the payment landed.
  insert into notification_outbox (gym_id, member_id, membership_id, category, channel, template_key, scheduled_at, status,
    cycle_key, idempotency_key, anchor_kind, anchor_date, locked_at)
  values ('21000000-0000-0000-0000-000000000001', '31000000-0000-0000-0000-000000000001', v_ms1, 'membership_due_3d', 'whatsapp',
    'whatsapp_membership_due_3d', now(), 'processing', 'x', 'test-claimed-before-payment', 'due', current_date + 10, now())
  returning id into v_id;
  v_ctx := notification_dispatch_context(v_id);
  if (v_ctx ->> 'eligible')::boolean then raise exception 'Payment re-check before dispatch failed'; end if;

  -- Opt-out and pause stop new reminders.
  update notification_preferences set paused_until = current_date + 30 where member_id = '31000000-0000-0000-0000-000000000002';
  perform reminder_schedule(current_date + 7);
  if exists (select 1 from notification_outbox where member_id = '31000000-0000-0000-0000-000000000002' and category = 'membership_due_3d') then
    raise exception 'Paused member received a reminder';
  end if;

  -- Rejoining is marketing: no message without permission, but a follow-up task.
  perform reminder_schedule(current_date + 17);
  if exists (select 1 from notification_outbox where category = 'membership_rejoin_7d') then
    raise exception 'Rejoining message sent without marketing permission';
  end if;
  if (select count(*) from tasks where task_type = 'renewal_follow_up' and membership_id = (select v from t_ids where k = 'ms2')) <> 1 then
    raise exception 'Expired member should get one 7-day follow-up task';
  end if;
  perform reminder_schedule(current_date + 18);
  if (select count(*) from tasks where task_type = 'renewal_follow_up' and membership_id = (select v from t_ids where k = 'ms2')) <> 1 then
    raise exception 'Follow-up task must not be duplicated';
  end if;

  -- Webhook dedupe and bounce suppression.
  update notification_outbox set provider_message_id = 'wamid.1', status = 'sent' where id = (select v from t_ids where k = 'failed_outbox');
  if not notification_webhook_update('whatsapp_cloud', 'evt-1', 'delivered', 'h', 'wamid.1', 'delivered') then
    raise exception 'First webhook event should be processed';
  end if;
  if notification_webhook_update('whatsapp_cloud', 'evt-1', 'delivered', 'h', 'wamid.1', 'delivered') then
    raise exception 'Duplicate webhook event must be ignored';
  end if;
end $$;

-- Finance: adjustments and disputes ----------------------------------------------
reset role;
select test.login('11000000-0000-0000-0000-000000000001');
set local role authenticated;
do $$
declare
  v_plan uuid := (select v from t_ids where k = 'plan');
  v_ms memberships;
  v_invoice invoices;
  v_adj jsonb;
  v_payment payments;
  v_member_status member_status;
begin
  v_ms := membership_create(jsonb_build_object('member_id', '31000000-0000-0000-0000-000000000001', 'plan_id', v_plan,
    'start_date', current_date + 11));
  v_invoice := test.v(format('select i from invoices i where membership_id = %L', v_ms.id))::invoices;
  v_adj := invoice_adjustment_create(v_invoice.id, 'credit_note', 25000, 'Loyalty discount agreed');
  if v_adj ->> 'adjustment_no' not like 'RG/CN/%' then raise exception 'Credit note number format: %', v_adj ->> 'adjustment_no'; end if;
  if test.v(format('select balance_minor from invoices where id = %L', v_invoice.id))::integer <> v_invoice.total_minor - 25000 then
    raise exception 'Credit note did not reduce the balance';
  end if;
  if test.v(format('select total_minor from invoices where id = %L', v_invoice.id))::integer <> v_invoice.total_minor then
    raise exception 'Original invoice total must remain immutable';
  end if;
  perform test.expect_error(format('select invoice_adjustment_create(%L, %L, %s, %L)', v_invoice.id, 'credit_note', v_invoice.total_minor, 'Too much credit'),
    'VALIDATION', 'credit beyond net value');
  perform test.expect_error(format('select invoice_adjustment_create(%L, %L, %s, %L)', v_invoice.id, 'debit_note', 100, 'no'),
    'VALIDATION', 'adjustment reason required');
  v_payment := payment_record(jsonb_build_object('member_id', '31000000-0000-0000-0000-000000000001', 'membership_id', v_ms.id,
    'amount_minor', v_invoice.total_minor - 25000, 'mode', 'cash'));
  if test.v(format('select balance_minor from invoices where id = %L', v_invoice.id))::integer <> 0 then raise exception 'Balance should reconcile to zero'; end if;
  perform test.expect_error(format('select invoice_cancel(%L, %L)', v_invoice.id, 'Member changed mind'), 'CONFLICT', 'cancel invoice with payments');

  v_member_status := test.v($q$select status from members where id = '31000000-0000-0000-0000-000000000001'$q$)::member_status;
  perform payment_flag_dispute(v_payment.id, 'Cash count mismatch at closing');
  if test.v(format('select status::text || dispute_status from payments where id = %L', v_payment.id)) <> 'paidopen' then
    raise exception 'Dispute flag must not change the payment status';
  end if;
  if test.v($q$select status from members where id = '31000000-0000-0000-0000-000000000001'$q$)::member_status <> v_member_status then
    raise exception 'Dispute flag must not change membership/member status';
  end if;
  if jsonb_array_length(payments_review_queue()) < 1 then raise exception 'Disputed payment missing from review queue'; end if;
  perform test.expect_error(format('select payment_flag_dispute(%L, %L)', v_payment.id, 'Second flag attempt'), 'CONFLICT', 'double flag');
  perform payment_dispute_resolve(v_payment.id, 'upheld', 'Recount matched the receipt');
  if test.v(format('select dispute_status from payments where id = %L', v_payment.id)) <> 'resolved_upheld' then raise exception 'Dispute not resolved'; end if;
  if jsonb_array_length((report_run('refunds_adjustments', '{}'::jsonb)) -> 'rows') < 1 then raise exception 'Adjustments report empty'; end if;
  if jsonb_array_length((report_run('payment_disputes', '{}'::jsonb)) -> 'rows') <> 1 then raise exception 'Disputes report wrong'; end if;
  if (dashboard_data() -> 'totals' ->> 'open_privacy_requests')::integer <> 1 then raise exception 'Dashboard privacy counter wrong'; end if;
  -- Privacy resolution needs an outcome note.
  perform test.expect_error(format('select privacy_request_resolve(%L, %L, %L)', test.v('select id from privacy_requests limit 1'), 'completed', ''),
    'VALIDATION', 'privacy resolution note');
  perform privacy_request_resolve(test.v('select id from privacy_requests limit 1')::uuid, 'completed', 'Data export shared at front desk');
end $$;

reset role;
do $$
begin
  begin
    update invoice_adjustments set reason = 'tampered';
    raise exception 'Adjustments must be append-only';
  exception when check_violation then null;
  end;
end $$;

-- Accounts -----------------------------------------------------------------------
select test.login('11000000-0000-0000-0000-000000000001');
set local role authenticated;
do $$
begin
  perform test.expect_error($q$select account_set_status('11000000-0000-0000-0000-000000000001', 'suspended', 'self suspension')$q$, 'CONFLICT', 'self suspend');
  perform test.expect_error($q$select user_role_update_permissions('11000000-0000-0000-0000-000000000003', '{"manage_roles": true}')$q$, 'VALIDATION', 'staff manage_roles');
  perform user_role_update_permissions('11000000-0000-0000-0000-000000000003', '{"export_reports": true}');
  if test.v($q$select count(*) from audit_logs where action = 'role.changed' and entity_id = '11000000-0000-0000-0000-000000000003'$q$)::integer = 0 then
    raise exception 'Permission change must be audited';
  end if;
  -- Attendance settings: enable split shifts.
  perform attendance_settings_save('{"split_shifts_enabled": true, "late_after": "23:59", "half_day_hours": 4}');
  perform test.expect_error($q$select attendance_settings_save('{"late_after": "25:00"}')$q$, 'VALIDATION', 'invalid late threshold');
end $$;

-- Attendance -------------------------------------------------------------------
reset role;
select test.login('11000000-0000-0000-0000-000000000004');
set local role authenticated;
do $$
declare
  v_rec attendance_records;
  v_task uuid;
begin
  v_rec := attendance_check_in();
  if v_rec.status <> 'present' or v_rec.shift_no <> 1 then raise exception 'Check-in before threshold should be present shift 1'; end if;
  perform test.expect_error($q$select attendance_check_in()$q$, 'CONFLICT', 'duplicate check-in');
  v_rec := attendance_check_out();
  if v_rec.status <> 'half_day' then raise exception 'A short single shift should be a half day'; end if;
  v_rec := attendance_check_in();
  if v_rec.shift_no <> 2 then raise exception 'Split shift should create shift 2'; end if;
  perform attendance_check_out();
  perform test.expect_error($q$select attendance_check_in()$q$, 'CONFLICT', 'third shift');
  if (attendance_my_summary(to_char(current_date, 'YYYY-MM')) ->> 'present_days')::integer < 1 then
    raise exception 'Staff own summary should count today';
  end if;
  perform test.expect_error($q$select attendance_monthly(to_char(current_date, 'YYYY-MM'), null)$q$, 'FORBIDDEN', 'staff full monthly report');
  -- Follow-up tasks: reschedule and escalate with reasons.
  v_task := test.v($q$select id from tasks where task_type = 'renewal_follow_up' order by created_at, id limit 1$q$)::uuid;
  perform test.expect_error(format('select task_reschedule(%L, %L, %L)', v_task, current_date + 2, 'no'),
    'VALIDATION', 'reschedule without reason');
  perform task_reschedule(v_task, current_date + 2, 'Member asked to call on Friday');
  perform task_escalate(v_task, 'Member disputes the renewal price');
  if test.v(format('select status from tasks where id = %L', v_task)) <> 'escalated' then
    raise exception 'Task escalation failed';
  end if;
end $$;

reset role;
select test.login('11000000-0000-0000-0000-000000000001');
set local role authenticated;
do $$
declare
  v_summary jsonb;
  v_id uuid;
begin
  v_id := test.v($q$select id from attendance_records where staff_id = '41000000-0000-0000-0000-000000000004' and shift_no = 1$q$)::uuid;
  perform test.expect_error(format('select attendance_correct(%L, %L, %L, %L, %L)', v_id, '09:00', '13:00', 'present', 'no'),
    'VALIDATION', 'correction without reason');
  perform attendance_correct(v_id, '09:00', '13:00', 'present', 'Forgot to check in on time');
  if test.v(format('select count(*) from attendance_corrections where attendance_id = %L and approved_by = %L', v_id, '11000000-0000-0000-0000-000000000001'))::integer = 0 then
    raise exception 'Correction must record the approving admin';
  end if;
  perform attendance_record_create_manual('41000000-0000-0000-0000-000000000003', current_date - 1, 'leave', null, null, 'Approved casual leave');
  perform test.expect_error(format('select attendance_record_create_manual(%L, %L, %L, null, null, %L)',
    '41000000-0000-0000-0000-000000000003', current_date - 1, 'absent', 'Duplicate entry for day'), 'CONFLICT', 'manual duplicate');
  v_summary := attendance_monthly(to_char(current_date - 1, 'YYYY-MM'), '41000000-0000-0000-0000-000000000003');
  if (v_summary -> 0 ->> 'leave_days')::integer <> 1 then raise exception 'Monthly summary leave count wrong: %', v_summary; end if;
  if extract(day from current_date - 1) > 1 and (v_summary -> 0 ->> 'absent_days')::integer < 1 then
    raise exception 'Past working days without a record should count as absent: %', v_summary;
  end if;
  -- Suspending staff blocks them immediately.
  perform account_set_status('11000000-0000-0000-0000-000000000003', 'suspended', 'Under review by owner');
  if test.v($q$select employment_status from staff_profiles where id = '41000000-0000-0000-0000-000000000003'$q$) <> 'suspended' then
    raise exception 'Suspension must update the staff profile';
  end if;
end $$;

reset role;
select test.login('11000000-0000-0000-0000-000000000003');
set local role authenticated;
do $$
begin
  if is_staff() then raise exception 'Suspended staff must lose access'; end if;
  perform test.expect_error($q$select attendance_check_in()$q$, 'FORBIDDEN', 'suspended staff check-in');
end $$;

-- Lists, settings enforcement, portal and staff extras (migration 0700) -------
reset role;
select test.login('11000000-0000-0000-0000-000000000001');
set local role authenticated;
do $$
declare
  v jsonb;
  v_task uuid;
  v_decl uuid;
begin
  -- Every paginated register runs (regression: CTE scoped to one statement).
  v := members_list('{"page_size": 1}');
  if (v ->> 'total')::integer < 2 or jsonb_array_length(v -> 'rows') <> 1 then raise exception 'members_list paging broken: %', v; end if;
  v := members_list('{"has_outstanding": true}');
  if exists (select 1 from jsonb_array_elements(v -> 'rows') r where (r ->> 'outstanding_minor')::integer <= 0) then
    raise exception 'has_outstanding filter returned settled members';
  end if;
  v := membership_list(jsonb_build_object('end_date_from', current_date - 400, 'end_date_to', current_date + 400));
  if (v ->> 'total')::integer < 2 then raise exception 'membership_list date filter: %', v; end if;
  v := membership_list(jsonb_build_object('plan_id', gen_random_uuid()));
  if (v ->> 'total')::integer <> 0 then raise exception 'membership_list plan filter ignored'; end if;
  v := payments_list('{}');
  if v -> 'totals' is null or (v -> 'totals' ->> 'count')::integer <> (v ->> 'total')::integer then raise exception 'payments totals: %', v -> 'totals'; end if;
  v := payments_list('{"review_status": "under_review"}');
  if exists (select 1 from jsonb_array_elements(v -> 'rows') r where coalesce(r ->> 'dispute_status', '') <> 'open' and r ->> 'status' <> 'disputed') then
    raise exception 'under_review filter leaked clear payments';
  end if;
  v := invoices_list('{}');
  if v -> 'totals' ->> 'total_minor' is null then raise exception 'invoice totals missing'; end if;
  v := notifications_list('{"member_id": "31000000-0000-0000-0000-000000000002"}');
  if exists (select 1 from jsonb_array_elements(v -> 'rows') r where r ->> 'member_id' <> '31000000-0000-0000-0000-000000000002') then
    raise exception 'notifications member filter';
  end if;
  v := settings_audit('{"entity_type": "member", "entity_id": "31000000-0000-0000-0000-000000000001"}');
  if exists (select 1 from jsonb_array_elements(v -> 'rows') r where r ->> 'entity_type' <> 'member') then raise exception 'audit entity filter'; end if;

  -- GST gating: valid GSTIN and CA confirmation required to switch GST on.
  perform test.expect_error($q$select settings_update('{"gst_enabled": true, "gstin": "27ABCDE1234F1Z5", "gst_rate_bps": 1800}')$q$,
    'VALIDATION', 'GST without CA confirmation');
  perform test.expect_error($q$select settings_update('{"gst_enabled": true, "gstin": "NOT-A-GSTIN", "gst_rate_bps": 1800, "settings": {"gst_ca_confirmed": true}}')$q$,
    'VALIDATION', 'GST with bad GSTIN');
  perform settings_update('{"gst_enabled": false, "settings": {"payment_modes": ["upi", "cash"], "privacy_notice_version": "pn-2026-12"}}');
  perform test.expect_error($q$select settings_update('{"settings": {"payment_modes": []}}')$q$, 'VALIDATION', 'empty payment modes');

  -- Payment modes are enforced on record.
  perform test.expect_error(format($q$select payment_record(jsonb_build_object('member_id', %L, 'membership_id', %L, 'amount_minor', 100, 'mode', 'card'))$q$,
    '31000000-0000-0000-0000-000000000002',
    test.v($q$select id from memberships where member_id = '31000000-0000-0000-0000-000000000002' limit 1$q$)), 'VALIDATION', 'disabled payment mode');

  -- Registration records notice/consent versions and the duplicate reason.
  v := member_create(jsonb_build_object('full_name', 'Dup Person', 'phone', '+919876511111', 'emergency_contact_name', 'Contact',
    'emergency_contact_phone', '+919876511113', 'allow_duplicate', true, 'duplicate_override_reason', 'Sibling sharing a phone',
    'consent_wording_version', 'consent-v3', 'service_updates', true));
  if v -> 'member' ->> 'duplicate_override_reason' <> 'Sibling sharing a phone' or v -> 'member' ->> 'privacy_notice_version' <> 'pn-2026-12' then
    raise exception 'member_create versions/reason not stored: %', v -> 'member';
  end if;
  if test.v(format($q$select count(*) from consent_records where subject_id = %L and wording_version = 'consent-v3' and privacy_notice_version = 'pn-2026-12'$q$, v -> 'member' ->> 'id'))::integer <> 5 then
    raise exception 'Consent rows must carry wording and privacy notice versions';
  end if;
  if test.v(format($q$select count(*) from audit_logs where action = 'member.duplicate_override' and entity_id = %L$q$, v -> 'member' ->> 'id'))::integer <> 1 then
    raise exception 'Duplicate override must be audited';
  end if;

  -- Staff list exposes permissions; permission changes need and store a reason.
  v := staff_list();
  if not exists (select 1 from jsonb_array_elements(v) r where r ->> 'staff_code' = 'ST-2' and (r ->> 'health_access')::boolean) then
    raise exception 'staff_list must expose health access: %', v;
  end if;
  perform test.expect_error($q$select user_role_update_permissions('11000000-0000-0000-0000-000000000004', '{"export_reports": true}', 'no')$q$,
    'VALIDATION', 'permission change without reason');
  perform user_role_update_permissions('11000000-0000-0000-0000-000000000004', '{"export_reports": true}', 'Needs month-end exports');
  if test.v($q$select reason from audit_logs where action = 'account.permissions_updated' order by created_at desc limit 1$q$) <> 'Needs month-end exports' then
    raise exception 'Permission reason not audited';
  end if;

  -- Correction history and paused register.
  v := attendance_corrections_list(test.v($q$select attendance_id from attendance_corrections limit 1$q$)::uuid);
  if jsonb_array_length(v) = 0 or v -> 0 -> 'old_values' is null or v -> 0 ->> 'reason' is null then raise exception 'corrections list: %', v; end if;
  perform test.v($q$update notification_preferences set paused_until = current_date + 5, pause_reason = 'Travelling'
    where member_id = '31000000-0000-0000-0000-000000000001' returning 'ok'$q$);
  v := notification_paused_members();
  if not exists (select 1 from jsonb_array_elements(v) r where r ->> 'member_id' = '31000000-0000-0000-0000-000000000001'
                 and r ->> 'pause_reason' = 'Travelling' and r ? 'paused_by_name') then
    raise exception 'Paused register: %', v;
  end if;
  v := settings_audit('{"actor_id": "11000000-0000-0000-0000-000000000001"}');
  if exists (select 1 from jsonb_array_elements(v -> 'rows') r where r ->> 'actor_id' <> '11000000-0000-0000-0000-000000000001') then
    raise exception 'audit actor filter';
  end if;

  -- Health review flag: auto-flagged on an injury, cleared by the owner.
  v_decl := test.v($q$select id from health_declarations where member_id = '31000000-0000-0000-0000-000000000001' and is_current$q$)::uuid;
  v := health_list('31000000-0000-0000-0000-000000000001');
  if not (v -> 0 ->> 'requires_owner_review')::boolean then raise exception 'Injury declaration should need owner review: %', v -> 0; end if;
  perform health_declaration_mark_reviewed(v_decl, 'Cleared after a call');
  v := health_list('31000000-0000-0000-0000-000000000001');
  if (v -> 0 ->> 'requires_owner_review')::boolean or v -> 0 ->> 'reviewed_at' is null then raise exception 'Review not recorded'; end if;
end $$;

reset role;
select test.login('11000000-0000-0000-0000-000000000003');
set local role authenticated;
do $$
begin
  perform test.expect_error($q$select staff_list()$q$, 'FORBIDDEN', 'staff cannot list staff');
  perform test.expect_error($q$select health_declaration_flag(gen_random_uuid(), 'Looks risky')$q$, 'FORBIDDEN', 'flag without health access');
  perform test.expect_error($q$select member_link_login(gen_random_uuid(), gen_random_uuid(), gen_random_uuid())$q$, 'DENIED', 'link login from client');
  perform test.expect_error($q$select notification_paused_members()$q$, 'FORBIDDEN', 'staff paused register');
end $$;

reset role;
select test.login('11000000-0000-0000-0000-000000000005');
set local role authenticated;
do $$
declare v jsonb;
begin
  v := member_portal_summary();
  if v ? 'current_declaration' then raise exception 'Portal summary must not carry health data'; end if;
  v := health_list('31000000-0000-0000-0000-000000000001');
  if v -> 0 ? 'requires_owner_review' then raise exception 'Members must not see owner-review flags'; end if;
  -- Member task list is scoped to the member's own requests.
  v := task_list('{}');
  if exists (select 1 from jsonb_array_elements(v) r where r ->> 'member_id' <> '31000000-0000-0000-0000-000000000001') then
    raise exception 'Member task list leaked other members';
  end if;
  if exists (select 1 from jsonb_array_elements(v) r where r ->> 'assigned_to' is not null or r ->> 'assignee_name' is not null) then
    raise exception 'Member task list must not expose staff assignment';
  end if;
end $$;

reset role;
-- Sign-in bootstrap returns each user's own role (regression: role column was read as the user id).
do $$
declare v_case record; v jsonb;
begin
  for v_case in select * from (values
    ('11000000-0000-0000-0000-000000000001'::uuid, 'admin'),
    ('11000000-0000-0000-0000-000000000004'::uuid, 'staff'),
    ('11000000-0000-0000-0000-000000000005'::uuid, 'member')) t(uid, role)
  loop
    perform test.login(v_case.uid);
    execute 'set local role authenticated';
    v := app_bootstrap();
    execute 'reset role';
    if v -> 'user' ->> 'role' is distinct from v_case.role then
      raise exception 'app_bootstrap returned role % for %, expected %', v -> 'user' ->> 'role', v_case.uid, v_case.role;
    end if;
    if (v -> 'user' ->> 'id')::uuid is distinct from v_case.uid then
      raise exception 'app_bootstrap returned the wrong user for %', v_case.uid;
    end if;
  end loop;
end $$;

rollback;
