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

-- ===== 10_1_coupons tests =====
-- Tests for 10.1 coupons. Parts 1-2 roll back; part 3 (concurrency) commits
-- its own fixtures because two real connections (dblink) must see them.

-- ===========================================================================
-- Fixtures helper (used by every part)
-- ===========================================================================
create or replace function test.coupon_fixtures()
returns void
language plpgsql
as $$
begin
  insert into auth.users (id, email) values
    ('c1000000-0000-0000-0000-000000000001', 'c.owner@example.test'),
    ('c1000000-0000-0000-0000-000000000002', 'c.staff@example.test'),
    ('c1000000-0000-0000-0000-000000000003', 'c.member@example.test'),
    ('c1000000-0000-0000-0000-000000000004', 'c.other@example.test');
  insert into gyms (id, legal_name, display_name, address_line1, city, state, postal_code, phone, email) values
    ('c2000000-0000-0000-0000-000000000001', 'Coupon Gym LLC', 'Coupon Gym', 'One Street', 'Pune', 'MH', '411001', '+919876543210', 'cg@example.test'),
    ('c2000000-0000-0000-0000-000000000002', 'Other Gym LLC', 'Other Gym', 'Two Street', 'Pune', 'MH', '411002', '+919876543211', 'og@example.test');
  insert into profiles (id, gym_id, email, display_name, account_status) values
    ('c1000000-0000-0000-0000-000000000001', 'c2000000-0000-0000-0000-000000000001', 'c.owner@example.test', 'Owner', 'active'),
    ('c1000000-0000-0000-0000-000000000002', 'c2000000-0000-0000-0000-000000000001', 'c.staff@example.test', 'Staff', 'active'),
    ('c1000000-0000-0000-0000-000000000003', 'c2000000-0000-0000-0000-000000000001', 'c.member@example.test', 'Member', 'active'),
    ('c1000000-0000-0000-0000-000000000004', 'c2000000-0000-0000-0000-000000000002', 'c.other@example.test', 'Other Owner', 'active');
  insert into user_roles (user_id, gym_id, role, assigned_by) values
    ('c1000000-0000-0000-0000-000000000001', 'c2000000-0000-0000-0000-000000000001', 'admin', 'c1000000-0000-0000-0000-000000000001'),
    ('c1000000-0000-0000-0000-000000000002', 'c2000000-0000-0000-0000-000000000001', 'staff', 'c1000000-0000-0000-0000-000000000001'),
    ('c1000000-0000-0000-0000-000000000003', 'c2000000-0000-0000-0000-000000000001', 'member', 'c1000000-0000-0000-0000-000000000001'),
    ('c1000000-0000-0000-0000-000000000004', 'c2000000-0000-0000-0000-000000000002', 'admin', 'c1000000-0000-0000-0000-000000000004');
  insert into members (id, gym_id, member_code, auth_user_id, full_name, phone, emergency_contact_name, emergency_contact_phone, joined_on, status) values
    ('c3000000-0000-0000-0000-000000000001', 'c2000000-0000-0000-0000-000000000001', 'CG-0001', 'c1000000-0000-0000-0000-000000000003', 'Member One', '+919876500001', 'E', '+919876500002', current_date, 'active'),
    ('c3000000-0000-0000-0000-000000000002', 'c2000000-0000-0000-0000-000000000001', 'CG-0002', null, 'Member Two', '+919876500003', 'E', '+919876500004', current_date, 'active'),
    ('c3000000-0000-0000-0000-000000000003', 'c2000000-0000-0000-0000-000000000002', 'OG-0001', null, 'Other Member', '+919876500005', 'E', '+919876500006', current_date, 'active');
  insert into membership_plans (id, gym_id, name, plan_type, duration_months, price_minor, tax_rate_bps, is_active) values
    ('c4000000-0000-0000-0000-000000000001', 'c2000000-0000-0000-0000-000000000001', 'Monthly', 'monthly', 1, 150000, 0, true),
    ('c4000000-0000-0000-0000-000000000002', 'c2000000-0000-0000-0000-000000000001', 'Yearly', 'yearly', 12, 1200000, 1800, true),
    ('c4000000-0000-0000-0000-000000000003', 'c2000000-0000-0000-0000-000000000002', 'Other Monthly', 'monthly', 1, 100000, 0, true);
end;
$$;

-- assertion helper: expect an app_error code
create or replace function test.expect_error(p_sql text, p_code text, p_label text)
returns void
language plpgsql
as $$
begin
  begin
    execute p_sql;
  exception when sqlstate 'P0001' then
    if sqlerrm <> p_code then
      declare v_hint text; begin get stacked diagnostics v_hint = pg_exception_hint;
      raise exception '%: expected %, got % (%)', p_label, p_code, sqlerrm, v_hint; end;
    end if;
    return;
  when insufficient_privilege then
    if p_code <> 'DENIED' then raise exception '%: expected %, got permission denied', p_label, p_code; end if;
    return;
  end;
  raise exception '%: expected error % but the call succeeded', p_label, p_code;
end;
$$;
grant execute on all functions in schema test to anon, authenticated, service_role;

-- ===========================================================================
-- Part 1: permissions, save, quote validity rules
-- ===========================================================================
begin;
select test.coupon_fixtures();

-- Admin saves coupons
select test.login('c1000000-0000-0000-0000-000000000001');
set local role authenticated;
do $$
declare v jsonb;
begin
  if not has_app_permission('manage_coupons') then raise exception 'Admin should default to manage_coupons'; end if;
  v := coupon_save(jsonb_build_object('code', 'save10', 'kind', 'percent', 'percent_bps', 1000, 'max_discount_minor', 10000,
        'description', '10 percent'));
  if v ->> 'code' <> 'SAVE10' or v ->> 'status' <> 'active' then raise exception 'coupon_save create failed: %', v; end if;
  perform coupon_save(jsonb_build_object('code', 'FLAT500', 'kind', 'flat', 'amount_minor', 50000, 'applies_to', 'renewal',
        'min_amount_minor', 100000));
  perform coupon_save(jsonb_build_object('code', 'OLD', 'kind', 'flat', 'amount_minor', 100, 'valid_from', current_date - 30, 'valid_to', current_date - 1));
  perform coupon_save(jsonb_build_object('code', 'SOON', 'kind', 'flat', 'amount_minor', 100, 'valid_from', current_date + 5));
  perform coupon_save(jsonb_build_object('code', 'OFF', 'kind', 'flat', 'amount_minor', 100, 'active', false));
  perform coupon_save(jsonb_build_object('code', 'YEARONLY', 'kind', 'percent', 'percent_bps', 5000,
        'plan_ids', jsonb_build_array('c4000000-0000-0000-0000-000000000002')));
  perform coupon_save(jsonb_build_object('code', 'ONCE', 'kind', 'flat', 'amount_minor', 1000, 'max_redemptions', 1));
  perform coupon_save(jsonb_build_object('code', 'PERMEM', 'kind', 'flat', 'amount_minor', 1000, 'per_member_limit', 1));
  perform coupon_save(jsonb_build_object('code', 'NEWONLY', 'kind', 'flat', 'amount_minor', 1000, 'applies_to', 'new'));
  perform coupon_save(jsonb_build_object('code', 'ALLFREE', 'kind', 'percent', 'percent_bps', 10000));
  perform coupon_save(jsonb_build_object('code', 'ODD', 'kind', 'percent', 'percent_bps', 333));

  perform test.expect_error($q$select coupon_save('{"code":"Save10","kind":"flat","amount_minor":10}'::jsonb)$q$, 'CONFLICT', 'duplicate code case-insensitive');
  perform test.expect_error($q$select coupon_save('{"code":"x","kind":"flat","amount_minor":10}'::jsonb)$q$, 'VALIDATION', 'short code');
  perform test.expect_error($q$select coupon_save('{"code":"BADPCT","kind":"percent","percent_bps":20000}'::jsonb)$q$, 'VALIDATION', 'percent > 100');
  perform test.expect_error($q$select coupon_save('{"code":"BADDATES","kind":"flat","amount_minor":10,"valid_from":"2026-05-02","valid_to":"2026-05-01"}'::jsonb)$q$, 'VALIDATION', 'date range');
  perform test.expect_error($q$select coupon_save('{"code":"BADPLAN","kind":"flat","amount_minor":10,"plan_ids":["c4000000-0000-0000-0000-000000000003"]}'::jsonb)$q$, 'VALIDATION', 'other gym plan');

  v := coupons_list('{}'::jsonb);
  if (v ->> 'total')::int <> 11 then raise exception 'coupons_list total %', v ->> 'total'; end if;
  v := coupons_list('{"status":"expired"}'::jsonb);
  if (v ->> 'total')::int <> 1 or v -> 'rows' -> 0 ->> 'code' <> 'OLD' then raise exception 'expired filter %', v; end if;
  v := coupons_list('{"search":"save","page_size":1}'::jsonb);
  if (v ->> 'total')::int <> 1 then raise exception 'search filter %', v; end if;
end $$;

-- quote rules (admin)
do $$
declare
  v jsonb;
  m uuid := 'c3000000-0000-0000-0000-000000000001';
  monthly uuid := 'c4000000-0000-0000-0000-000000000001';
  yearly uuid := 'c4000000-0000-0000-0000-000000000002';
begin
  v := coupon_quote('save10', monthly, m, 'new');
  if not (v ->> 'valid')::boolean or (v ->> 'discount_minor')::int <> 10000 or (v ->> 'amount_minor')::int <> 140000
     or (v ->> 'base_minor')::int <> 150000 then raise exception 'percent capped by max_discount: %', v; end if;
  v := coupon_quote('ODD', monthly, m, 'new');   -- 3.33% of 150000 = 4995
  if (v ->> 'discount_minor')::int <> 4995 then raise exception 'percent floor: %', v; end if;
  v := coupon_quote('ODD', yearly, m, 'new');    -- 3.33% of 1200000 = 39960; tax 18%
  if (v ->> 'discount_minor')::int <> 39960 or (v ->> 'total_minor')::int <> 1368847 then raise exception 'tax total: %', v; end if;
  v := coupon_quote('ALLFREE', monthly, m, 'new');
  if (v ->> 'amount_minor')::int <> 100 then raise exception 'payable floor Rs 1: %', v; end if;
  v := coupon_quote('NOPE', monthly, m, 'new');
  if (v ->> 'valid')::boolean or v ->> 'reason_code' <> 'not_found' or v ->> 'reason' is null then raise exception 'not found: %', v; end if;
  v := coupon_quote('OLD', monthly, m, 'new');
  if v ->> 'reason_code' <> 'expired' then raise exception 'expired: %', v; end if;
  v := coupon_quote('SOON', monthly, m, 'new');
  if v ->> 'reason_code' <> 'not_started' then raise exception 'not started: %', v; end if;
  v := coupon_quote('OFF', monthly, m, 'new');
  if v ->> 'reason_code' <> 'inactive' then raise exception 'inactive: %', v; end if;
  v := coupon_quote('FLAT500', monthly, m, 'new');
  if v ->> 'reason_code' <> 'kind_not_allowed' then raise exception 'kind mismatch: %', v; end if;
  v := coupon_quote('NEWONLY', monthly, m, 'renewal');
  if v ->> 'reason_code' <> 'kind_not_allowed' then raise exception 'kind mismatch 2: %', v; end if;
  v := coupon_quote('FLAT500', monthly, m, 'renewal');
  if not (v ->> 'valid')::boolean or (v ->> 'discount_minor')::int <> 50000 then raise exception 'flat renewal: %', v; end if;
  v := coupon_quote('YEARONLY', monthly, m, 'new');
  if v ->> 'reason_code' <> 'plan_not_allowed' then raise exception 'plan not allowed: %', v; end if;
  v := coupon_quote('YEARONLY', yearly, m, 'new');
  if not (v ->> 'valid')::boolean then raise exception 'plan allowed: %', v; end if;
  perform test.expect_error($q$select coupon_quote('SAVE10', 'c4000000-0000-0000-0000-000000000001', null, 'other')$q$, 'VALIDATION', 'bad kind');
  perform test.expect_error($q$select coupon_quote('SAVE10', 'c4000000-0000-0000-0000-000000000003', null, 'new')$q$, 'NOT_FOUND', 'other gym plan quote');
  perform test.expect_error($q$select coupon_quote('SAVE10', 'c4000000-0000-0000-0000-000000000001', 'c3000000-0000-0000-0000-000000000003', 'new')$q$, 'NOT_FOUND', 'other gym member quote');
end $$;

-- min amount: raise FLAT500 minimum above the monthly price
do $$
declare v jsonb; c jsonb;
begin
  c := coupons_list('{"search":"FLAT500"}'::jsonb) -> 'rows' -> 0;
  perform coupon_save((c - 'redemption_count' - 'discount_given_minor' - 'status') || '{"min_amount_minor":200000}'::jsonb);
  v := coupon_quote('FLAT500', 'c4000000-0000-0000-0000-000000000001', 'c3000000-0000-0000-0000-000000000001', 'renewal');
  if v ->> 'reason_code' <> 'min_amount_not_met' then raise exception 'min amount: %', v; end if;
  c := coupon_set_active((c ->> 'id')::uuid, false, 'Campaign ended');
  if c ->> 'status' <> 'inactive' then raise exception 'set_active: %', c; end if;
  perform test.expect_error(format('select coupon_set_active(%L, true, %L)', c ->> 'id', ''), 'VALIDATION', 'reason required');
end $$;

-- membership_create with coupon: discount lands on membership and invoice; limits enforced
do $$
declare
  ms memberships; ms2 memberships; v jsonb; r jsonb;
begin
  ms := membership_create(jsonb_build_object('member_id', 'c3000000-0000-0000-0000-000000000001',
          'plan_id', 'c4000000-0000-0000-0000-000000000001', 'coupon_code', 'once'));
  if ms.discount_minor <> 1000 or ms.total_minor <> 149000 then raise exception 'membership discount: %', to_jsonb(ms); end if;
  v := membership_get(ms.id) -> 'invoice';
  if (v ->> 'discount_minor')::int <> 1000 or (v ->> 'total_minor')::int <> 149000 then raise exception 'invoice discount: %', v; end if;
  v := coupon_quote('ONCE', 'c4000000-0000-0000-0000-000000000001', 'c3000000-0000-0000-0000-000000000002', 'new');
  if v ->> 'reason_code' <> 'max_redemptions_reached' then raise exception 'over limit: %', v; end if;
  perform test.expect_error($q$select membership_create('{"member_id":"c3000000-0000-0000-0000-000000000002","plan_id":"c4000000-0000-0000-0000-000000000001","coupon_code":"ONCE"}'::jsonb)$q$,
    'VALIDATION', 'membership_create rejects exhausted coupon');
  perform test.expect_error($q$select membership_create('{"member_id":"c3000000-0000-0000-0000-000000000002","plan_id":"c4000000-0000-0000-0000-000000000001","coupon_code":"SAVE10","discount_minor":100}'::jsonb)$q$,
    'VALIDATION', 'coupon plus manual discount');

  -- renewal via membership_renew uses kind renewal
  perform test.expect_error(format($q$select membership_renew(%L, '{"coupon_code":"NEWONLY","plan_id":"c4000000-0000-0000-0000-000000000001"}'::jsonb)$q$, ms.id), 'VALIDATION', 'renew with new-only coupon');
  ms2 := membership_renew(ms.id, '{"coupon_code":"PERMEM","plan_id":"c4000000-0000-0000-0000-000000000001"}'::jsonb);
  if ms2.discount_minor <> 1000 or ms2.renewed_from_id <> ms.id then raise exception 'renew coupon: %', to_jsonb(ms2); end if;
  v := coupon_quote('PERMEM', 'c4000000-0000-0000-0000-000000000001', 'c3000000-0000-0000-0000-000000000001', 'renewal');
  if v ->> 'reason_code' <> 'per_member_limit_reached' then raise exception 'per member: %', v; end if;
  v := coupon_quote('PERMEM', 'c4000000-0000-0000-0000-000000000001', 'c3000000-0000-0000-0000-000000000002', 'renewal');
  if not (v ->> 'valid')::boolean then raise exception 'per member other: %', v; end if;

  r := coupon_redemptions_list((coupons_list('{"search":"ONCE"}'::jsonb) -> 'rows' -> 0 ->> 'id')::uuid);
  if jsonb_array_length(r) <> 1 or r -> 0 ->> 'member_code' <> 'CG-0001' or r -> 0 ->> 'reference' <> 'membership:' || ms.id then
    raise exception 'redemptions list: %', r; end if;
end $$;

-- staff: may quote, may not manage coupons or redeem internally
reset role;
select test.login('c1000000-0000-0000-0000-000000000002');
set local role authenticated;
do $$
declare v jsonb;
begin
  v := coupon_quote('SAVE10', 'c4000000-0000-0000-0000-000000000001', 'c3000000-0000-0000-0000-000000000002', 'new');
  if not (v ->> 'valid')::boolean then raise exception 'staff quote: %', v; end if;
  perform test.expect_error($q$select coupon_save('{"code":"STAFF1","kind":"flat","amount_minor":10}'::jsonb)$q$, 'FORBIDDEN', 'staff save');
  perform test.expect_error($q$select coupons_list('{}'::jsonb)$q$, 'FORBIDDEN', 'staff list');
  perform test.expect_error($q$select coupon_redeem_internal('SAVE10','c4000000-0000-0000-0000-000000000001','c3000000-0000-0000-0000-000000000002','new','x')$q$, 'DENIED', 'staff redeem internal');
  perform test.expect_error($q$select coupon_redemption_reverse_internal('x','reason')$q$, 'DENIED', 'staff reverse internal');
  perform test.expect_error($q$select * from coupons$q$, 'DENIED', 'staff table read');
end $$;

-- member: quote only for self
reset role;
select test.login('c1000000-0000-0000-0000-000000000003');
set local role authenticated;
do $$
declare v jsonb;
begin
  v := coupon_quote('SAVE10', 'c4000000-0000-0000-0000-000000000001', null, 'new');
  if not (v ->> 'valid')::boolean then raise exception 'member self quote (implicit): %', v; end if;
  v := coupon_quote('SAVE10', 'c4000000-0000-0000-0000-000000000001', 'c3000000-0000-0000-0000-000000000001', 'new');
  if not (v ->> 'valid')::boolean then raise exception 'member self quote: %', v; end if;
  perform test.expect_error($q$select coupon_quote('SAVE10','c4000000-0000-0000-0000-000000000001','c3000000-0000-0000-0000-000000000002','new')$q$, 'FORBIDDEN', 'member quote for other');
  perform test.expect_error($q$select coupon_save('{"code":"MEM1","kind":"flat","amount_minor":10}'::jsonb)$q$, 'FORBIDDEN', 'member save');
  perform test.expect_error($q$select coupons_list('{}'::jsonb)$q$, 'FORBIDDEN', 'member list');
end $$;

-- other gym: sees none of gym 1's coupons
reset role;
select set_config('test.gym1_coupon', (select id::text from coupons where code = 'SAVE10'), true);
select test.login('c1000000-0000-0000-0000-000000000004');
set local role authenticated;
do $$
declare v jsonb; gym1_coupon uuid;
begin
  v := coupons_list('{}'::jsonb);
  if (v ->> 'total')::int <> 0 then raise exception 'other gym sees coupons: %', v; end if;
  v := coupon_quote('SAVE10', 'c4000000-0000-0000-0000-000000000003', 'c3000000-0000-0000-0000-000000000003', 'new');
  if v ->> 'reason_code' <> 'not_found' then raise exception 'other gym resolved gym1 code: %', v; end if;
  perform test.expect_error(format('select coupon_set_active(%L, false, %L)', current_setting('test.gym1_coupon'), 'nope'), 'NOT_FOUND', 'other gym set_active');
end $$;
reset role;
-- audit rows written
do $$
begin
  if (select count(*) from audit_logs where action = 'coupon.created' and gym_id = 'c2000000-0000-0000-0000-000000000001') <> 11 then
    raise exception 'coupon.created audit missing'; end if;
  if not exists (select 1 from audit_logs where action = 'coupon.updated') then raise exception 'coupon.updated audit missing'; end if;
  if not exists (select 1 from audit_logs where action = 'coupon.deactivated' and reason = 'Campaign ended') then raise exception 'coupon.deactivated audit missing'; end if;
  if (select count(*) from audit_logs where action = 'coupon.redeemed') <> 2 then raise exception 'coupon.redeemed audit count'; end if;
end $$;
select test.logout();
set local role anon;
select test.expect_error($q$select coupon_quote('A', null, null, 'new')$q$, 'DENIED', 'anon quote');
select test.expect_error($q$select coupons_list('{}'::jsonb)$q$, 'DENIED', 'anon list');
reset role;
rollback;

-- ===========================================================================
-- Part 2: idempotent re-apply and reversal (internal, as admin session)
-- ===========================================================================
begin;
select test.coupon_fixtures();
select test.login('c1000000-0000-0000-0000-000000000001');
do $$
declare a jsonb; b jsonb; c jsonb; n integer; cid uuid;
begin
  cid := (coupon_save('{"code":"TWICE","kind":"flat","amount_minor":2000,"max_redemptions":1}'::jsonb) ->> 'id')::uuid;
  a := coupon_redeem_internal('twice', 'c4000000-0000-0000-0000-000000000001', 'c3000000-0000-0000-0000-000000000001', 'new', 'upi:order-1');
  b := coupon_redeem_internal('TWICE', 'c4000000-0000-0000-0000-000000000001', 'c3000000-0000-0000-0000-000000000001', 'new', 'upi:order-1');
  if not (a ->> 'valid')::boolean or not (b ->> 'valid')::boolean or (b ->> 'already_redeemed')::boolean is not true
     or a ->> 'redemption_id' <> b ->> 'redemption_id' or (b ->> 'discount_minor')::int <> 2000 then
    raise exception 'idempotent re-apply failed: % / %', a, b; end if;
  if (select count(*) from coupon_redemptions where coupon_id = cid) <> 1 then raise exception 'duplicate redemption rows'; end if;
  -- a different reference is now over the limit and writes nothing
  c := coupon_redeem_internal('TWICE', 'c4000000-0000-0000-0000-000000000001', 'c3000000-0000-0000-0000-000000000002', 'new', 'upi:order-2');
  if (c ->> 'valid')::boolean or c ->> 'reason_code' <> 'max_redemptions_reached' then raise exception 'limit after redeem: %', c; end if;
  -- membership_create with coupon_reference reuses the existing redemption (UPI verify path)
  perform membership_create(jsonb_build_object('member_id', 'c3000000-0000-0000-0000-000000000001',
    'plan_id', 'c4000000-0000-0000-0000-000000000001', 'coupon_code', 'TWICE', 'coupon_reference', 'upi:order-1'));
  if (select count(*) from coupon_redemptions where coupon_id = cid) <> 1 then raise exception 'membership_create double-redeemed'; end if;
  -- reversal frees the slot
  n := coupon_redemption_reverse_internal('upi:order-1', 'Payment reversed');
  if n <> 1 then raise exception 'reverse count %', n; end if;
  if coupon_redemption_reverse_internal('upi:order-1', 'Payment reversed') <> 0 then raise exception 'reverse not idempotent'; end if;
  c := coupon_redeem_internal('TWICE', 'c4000000-0000-0000-0000-000000000001', 'c3000000-0000-0000-0000-000000000002', 'new', 'upi:order-2');
  if not (c ->> 'valid')::boolean then raise exception 'slot not freed after reversal: %', c; end if;
  if not exists (select 1 from audit_logs where action = 'coupon.redemption_reversed') then raise exception 'reversal audit missing'; end if;
  -- other gym member cannot be redeemed from this gym session
  perform test.expect_error($q$select coupon_redeem_internal('TWICE','c4000000-0000-0000-0000-000000000003','c3000000-0000-0000-0000-000000000003','new','x')$q$, 'NOT_FOUND', 'cross gym redeem');
end $$;
rollback;

-- ===========================================================================
-- Part 3: concurrency: two sessions race for max_redemptions = 1
-- ===========================================================================
create extension if not exists dblink;
begin;
select test.coupon_fixtures();
select test.login('c1000000-0000-0000-0000-000000000001');
select coupon_save('{"code":"RACE","kind":"flat","amount_minor":500,"max_redemptions":1}'::jsonb);
select test.logout();
commit;

do $$
declare
  v_conn text := 'dbname=' || current_database();
  v_setup text := $s$select set_config('request.jwt.claim.sub', 'c1000000-0000-0000-0000-000000000001', false),
                          set_config('request.jwt.claims', '{"sub":"c1000000-0000-0000-0000-000000000001","role":"authenticated"}', false)$s$;
  a text; b text; busy int;
begin
  perform dblink_connect('race_a', v_conn);
  perform dblink_connect('race_b', v_conn);
  perform * from dblink('race_a', v_setup) as t(x text, y text);
  perform * from dblink('race_b', v_setup) as t(x text, y text);
  perform dblink_exec('race_a', 'begin');
  select r into a from dblink('race_a', $q$select coupon_redeem_internal('RACE','c4000000-0000-0000-0000-000000000001','c3000000-0000-0000-0000-000000000001','new','race:a')::text$q$) as t(r text);
  perform dblink_send_query('race_b', $q$select coupon_redeem_internal('RACE','c4000000-0000-0000-0000-000000000001','c3000000-0000-0000-0000-000000000002','new','race:b')::text$q$);
  perform pg_sleep(0.3);
  busy := dblink_is_busy('race_b');
  perform dblink_exec('race_a', 'commit');
  select r into b from dblink_get_result('race_b') as t(r text);
  perform dblink_disconnect('race_a');
  perform dblink_disconnect('race_b');
  if busy <> 1 then raise exception 'second redemption did not wait for the coupon lock'; end if;
  if not (a::jsonb ->> 'valid')::boolean then raise exception 'first racer should win: %', a; end if;
  if (b::jsonb ->> 'valid')::boolean or b::jsonb ->> 'reason_code' <> 'max_redemptions_reached' then
    raise exception 'second racer should lose: %', b; end if;
  if (select count(*) from coupon_redemptions r join coupons c on c.id = r.coupon_id where c.code = 'RACE' and r.reversed_at is null) <> 1 then
    raise exception 'race produced more than one redemption'; end if;
end $$;

-- ===== 10_2_upi tests =====
-- 10.2 UPI payments: SQL assertions (allow/deny per role, verify atomicity,
-- idempotency, UTR uniqueness, expiry, settings validation). Rolled back.
begin;

create or replace function test.upi_expect(p_sql text, p_code text, p_label text)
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
grant execute on function test.upi_expect(text, text, text) to anon, authenticated, service_role;

-- Fixtures --------------------------------------------------------------------
insert into auth.users (id, email) values
  ('19000000-0000-0000-0000-000000000001', 'upi.owner@gym.test'),
  ('19000000-0000-0000-0000-000000000002', 'upi.noverify@gym.test'),
  ('19000000-0000-0000-0000-000000000003', 'upi.staff@gym.test'),
  ('19000000-0000-0000-0000-000000000004', 'upi.member1@gym.test'),
  ('19000000-0000-0000-0000-000000000005', 'upi.member2@gym.test'),
  ('19000000-0000-0000-0000-000000000006', 'upi.other@gym.test'),
  ('19000000-0000-0000-0000-000000000007', 'upi.staff2@gym.test');

insert into gyms (id, legal_name, display_name, address_line1, city, state, postal_code, phone, email) values
  ('29000000-0000-0000-0000-000000000001', 'UPI Gym LLP', 'UPI Gym', 'Road 1', 'Pune', 'MH', '411001', '+919876500101', 'upi@gym.test'),
  ('29000000-0000-0000-0000-000000000002', 'Other UPI Gym', 'Other Gym', 'Road 2', 'Pune', 'MH', '411002', '+919876500102', 'other@gym.test');

insert into profiles (id, gym_id, email, display_name, account_status) values
  ('19000000-0000-0000-0000-000000000001', '29000000-0000-0000-0000-000000000001', 'upi.owner@gym.test', 'Owner', 'active'),
  ('19000000-0000-0000-0000-000000000002', '29000000-0000-0000-0000-000000000001', 'upi.noverify@gym.test', 'Admin No Verify', 'active'),
  ('19000000-0000-0000-0000-000000000003', '29000000-0000-0000-0000-000000000001', 'upi.staff@gym.test', 'Desk Staff', 'active'),
  ('19000000-0000-0000-0000-000000000004', '29000000-0000-0000-0000-000000000001', 'upi.member1@gym.test', 'Member One', 'active'),
  ('19000000-0000-0000-0000-000000000005', '29000000-0000-0000-0000-000000000001', 'upi.member2@gym.test', 'Member Two', 'active'),
  ('19000000-0000-0000-0000-000000000006', '29000000-0000-0000-0000-000000000002', 'upi.other@gym.test', 'Other Owner', 'active'),
  ('19000000-0000-0000-0000-000000000007', '29000000-0000-0000-0000-000000000001', 'upi.staff2@gym.test', 'Desk Staff Two', 'active');

insert into user_roles (user_id, gym_id, role, permissions) values
  ('19000000-0000-0000-0000-000000000001', '29000000-0000-0000-0000-000000000001', 'admin', '{"manage_settings": true}'),
  ('19000000-0000-0000-0000-000000000002', '29000000-0000-0000-0000-000000000001', 'admin', '{"verify_upi_payments": false}'),
  ('19000000-0000-0000-0000-000000000003', '29000000-0000-0000-0000-000000000001', 'staff', '{"verify_upi_payments": true}'),
  ('19000000-0000-0000-0000-000000000004', '29000000-0000-0000-0000-000000000001', 'member', '{}'),
  ('19000000-0000-0000-0000-000000000005', '29000000-0000-0000-0000-000000000001', 'member', '{}'),
  ('19000000-0000-0000-0000-000000000006', '29000000-0000-0000-0000-000000000002', 'admin', '{}'),
  ('19000000-0000-0000-0000-000000000007', '29000000-0000-0000-0000-000000000001', 'staff', '{}');

insert into members (id, gym_id, member_code, auth_user_id, full_name, phone, email, emergency_contact_name, emergency_contact_phone, joined_on, status) values
  ('39000000-0000-0000-0000-000000000001', '29000000-0000-0000-0000-000000000001', 'UP-1', '19000000-0000-0000-0000-000000000004', 'Member One', '+919876591111', 'upi.member1@gym.test', 'Contact', '+919876591112', current_date - 40, 'active'),
  ('39000000-0000-0000-0000-000000000002', '29000000-0000-0000-0000-000000000001', 'UP-2', '19000000-0000-0000-0000-000000000005', 'Member Two', '+919876592222', null, 'Contact', '+919876592223', current_date - 40, 'active'),
  ('39000000-0000-0000-0000-000000000003', '29000000-0000-0000-0000-000000000002', 'OT-9', null, 'Other Gym Member', '+919876593333', null, 'Contact', '+919876593334', current_date - 40, 'active');

insert into membership_plans (id, gym_id, name, plan_type, duration_months, price_minor, tax_rate_bps, tax_inclusive, is_active) values
  ('49000000-0000-0000-0000-000000000001', '29000000-0000-0000-0000-000000000001', 'UPI Monthly', 'monthly', 1, 150000, 1800, false, true),
  ('49000000-0000-0000-0000-000000000002', '29000000-0000-0000-0000-000000000001', 'UPI Old Plan', 'monthly', 1, 100000, 0, false, false);

-- A local coupon fixture: the real 10.1 section or the local stub.
do $$
begin
  if to_regclass('public.stub_coupons') is not null then
    execute $q$insert into stub_coupons (code, gym_id, flat_minor, max_redemptions) values ('SAVE200', '29000000-0000-0000-0000-000000000001', 20000, 1)$q$;
  elsif to_regclass('public.coupons') is not null then
    execute $q$insert into coupons (gym_id, code, kind, amount_minor, applies_to, max_redemptions, active)
      values ('29000000-0000-0000-0000-000000000001', 'SAVE200', 'flat', 20000, 'both', 1, true)$q$;
  end if;
end $$;

-- Assertions below read finance rows as the acting user; RLS still applies
-- (rolled back with the transaction). Writes stay revoked.
grant select on audit_logs, payments, invoices, receipts, tasks, memberships, members, payment_orders to authenticated;

-- Part A: settings validation ------------------------------------------------
select test.login('19000000-0000-0000-0000-000000000001');
set local role authenticated;
do $$
begin
  perform test.upi_expect($q$select settings_update('{"settings":{"upi_vpa":"not a vpa"}}')$q$, 'VALIDATION', 'bad VPA');
  perform test.upi_expect($q$select settings_update('{"settings":{"upi_vpa":"gym@1bank"}}')$q$, 'VALIDATION', 'VPA bank handle must be letters');
  perform test.upi_expect($q$select settings_update('{"settings":{"upi_enabled":true}}')$q$, 'VALIDATION', 'enable without VPA');
  perform test.upi_expect($q$select settings_update('{"settings":{"upi_enabled":"yes"}}')$q$, 'VALIDATION', 'upi_enabled type');
  perform test.upi_expect($q$select settings_update('{"settings":{"upi_order_expiry_minutes":2}}')$q$, 'VALIDATION', 'expiry too short');
  perform test.upi_expect($q$select settings_update('{"settings":{"upi_order_expiry_minutes":30.5}}')$q$, 'VALIDATION', 'expiry fractional');
  perform test.upi_expect($q$select settings_update('{"settings":{"upi_payee_name":"X"}}')$q$, 'VALIDATION', 'payee too short');
  perform test.upi_expect($q$select settings_update('{"settings":{"whatsapp_mode":"web_session"}}')$q$, 'VALIDATION', 'whatsapp mode');
  perform test.upi_expect($q$select settings_update('{"settings":{"whatsapp_own_number":"98765"}}')$q$, 'VALIDATION', 'whatsapp E.164');
  perform test.upi_expect($q$select settings_update('{"settings":{"whatsapp_mode":"own_click"}}')$q$, 'VALIDATION', 'own_click needs a number');
  perform test.upi_expect($q$select settings_update('{"settings":{"invoice_link_days":0}}')$q$, 'VALIDATION', 'invoice link days');
  perform test.upi_expect($q$select settings_update('{"settings":{"payment_modes":["cash"],"upi_enabled":true,"upi_vpa":"gym@okaxis","upi_payee_name":"UPI Gym"}}')$q$, 'VALIDATION', 'UPI mode must be allowed');
  perform test.upi_expect($q$select upi_order_create('{"plan_id":"49000000-0000-0000-0000-000000000001","member_id":"39000000-0000-0000-0000-000000000001"}')$q$, 'CONFLICT', 'UPI disabled');

  perform settings_update(jsonb_build_object('settings', jsonb_build_object(
    'upi_enabled', true, 'upi_vpa', '  RangadeGym@OKICICI ', 'upi_payee_name', 'Rangade  Gymnasium',
    'upi_order_expiry_minutes', 30, 'whatsapp_mode', 'own_click', 'whatsapp_own_number', '+91 98765 00101',
    'invoice_link_days', 30)));
  if (select settings ->> 'upi_vpa' from gyms where id = current_gym_id()) <> 'rangadegym@okicici'
     or (select settings ->> 'upi_payee_name' from gyms where id = current_gym_id()) <> 'Rangade Gymnasium'
     or (select settings ->> 'whatsapp_own_number' from gyms where id = current_gym_id()) <> '+919876500101' then
    raise exception 'Settings were not normalised';
  end if;
  if not exists (select 1 from audit_logs where action = 'settings.gym_updated' and entity_id = current_gym_id()) then
    raise exception 'Settings update must still be audited by settings_update_base';
  end if;
end $$;
reset role;

-- Non-admins cannot change settings.
select test.login('19000000-0000-0000-0000-000000000003');
set local role authenticated;
select test.upi_expect($q$select settings_update('{"settings":{"upi_enabled":false}}')$q$, 'FORBIDDEN', 'staff settings');
reset role;

-- Part B: anon and grants -----------------------------------------------------
select test.logout();
set local role anon;
select test.upi_expect($q$select upi_order_create('{}')$q$, 'DENIED', 'anon create');
select test.upi_expect($q$select upi_orders_list('{}')$q$, 'DENIED', 'anon list');
select test.upi_expect($q$select upi_order_verify(gen_random_uuid(), null)$q$, 'DENIED', 'anon verify');
select test.upi_expect($q$select * from payment_orders$q$, 'DENIED', 'anon table read');
reset role;

set local role authenticated;
select test.upi_expect($q$select upi_orders_expire_due(null)$q$, 'DENIED', 'authenticated cannot run expiry');
select test.upi_expect($q$select coupon_redeem_internal('X', null, null, 'new', 'x')$q$, 'DENIED', 'coupon redeem internal');
select test.upi_expect($q$select upi_order_json(null::payment_orders)$q$, 'DENIED', 'internal json');
select test.upi_expect($q$insert into payment_orders (gym_id) values ('29000000-0000-0000-0000-000000000001')$q$, 'DENIED', 'direct insert');
reset role;

-- Part C: member creates, submits; owner verifies ------------------------------
create temporary table upi_ids (k text primary key, id uuid, ref text);
grant all on upi_ids to authenticated;

select test.login('19000000-0000-0000-0000-000000000004');
set local role authenticated;
do $$
declare v jsonb;
begin
  perform test.upi_expect($q$select upi_order_create('{"plan_id":"49000000-0000-0000-0000-000000000001","member_id":"39000000-0000-0000-0000-000000000002"}')$q$, 'FORBIDDEN', 'member buys for another member');
  perform test.upi_expect($q$select upi_order_create('{"plan_id":"49000000-0000-0000-0000-000000000002"}')$q$, 'CONFLICT', 'inactive plan');
  perform test.upi_expect($q$select upi_order_create('{"plan_id":"49000000-0000-0000-0000-000000000001","kind":"renewal"}')$q$, 'VALIDATION', 'renewal without membership');
  perform test.upi_expect($q$select upi_order_create('{"plan_id":"49000000-0000-0000-0000-000000000001","kind":"lifetime"}')$q$, 'VALIDATION', 'bad kind');
  perform test.upi_expect($q$select upi_order_create('{"plan_id":"49000000-0000-0000-0000-000000000001","start_date":"2000-01-01"}')$q$, 'VALIDATION', 'member backdated start');

  v := upi_order_create('{"plan_id":"49000000-0000-0000-0000-000000000001"}');
  if v ->> 'order_ref' !~ '^RGP-[2-9A-HJKMNP-TV-Z]{6}$' then raise exception 'Bad order ref %', v ->> 'order_ref'; end if;
  if v ->> 'status' <> 'pending' or v ->> 'created_via' <> 'member' or v ->> 'kind' <> 'new' then raise exception 'Bad new order %', v; end if;
  -- 1500.00 + 18% GST exclusive = 1770.00, matching calc_invoice_totals.
  if (v ->> 'amount_minor')::int <> 177000 or (v ->> 'tax_minor')::int <> 27000 or (v ->> 'base_minor')::int <> 150000 then
    raise exception 'Order amount/tax snapshot wrong %', v;
  end if;
  if v ->> 'vpa' <> 'rangadegym@okicici' or v ->> 'payee_name' <> 'Rangade Gymnasium' then raise exception 'Payee snapshot missing'; end if;
  if (v ->> 'expires_at')::timestamptz < now() + interval '29 minutes' then raise exception 'Expiry not applied'; end if;
  if v ? 'member_phone' and v ->> 'member_phone' is not null then raise exception 'Members do not need phone in order JSON'; end if;
  insert into upi_ids values ('m1', (v ->> 'id')::uuid, v ->> 'order_ref');

  perform test.upi_expect(format('select upi_order_submit_utr(%L, %L)', v ->> 'id', '12345'), 'VALIDATION', 'short UTR');
  perform test.upi_expect(format('select upi_order_submit_utr(%L, %L)', v ->> 'id', 'ABCDEFGHIJKL'), 'VALIDATION', 'non-digit UTR');
  v := upi_order_submit_utr((v ->> 'id')::uuid, '4123 4567 8901');
  if v ->> 'status' <> 'submitted' or v ->> 'utr' <> '412345678901' then raise exception 'UTR not submitted %', v; end if;
  -- Same UTR again on the same order is a no-op.
  v := upi_order_submit_utr((v ->> 'id')::uuid, '412345678901');
  perform test.upi_expect(format('select upi_order_cancel(%L)', v ->> 'id'), 'CONFLICT', 'cannot cancel submitted');
  perform test.upi_expect(format('select upi_order_verify(%L, null)', v ->> 'id'), 'FORBIDDEN', 'member verify');
  perform test.upi_expect(format('select upi_order_reject(%L, %L)', v ->> 'id', 'not paid at all'), 'FORBIDDEN', 'member reject');
  if (select (upi_orders_list('{}') ->> 'total')::int) <> 1 then raise exception 'Member list should show own order only'; end if;
end $$;
reset role;

-- Member two cannot read member one's order.
select test.login('19000000-0000-0000-0000-000000000005');
set local role authenticated;
do $$
begin
  perform test.upi_expect(format('select upi_order_get(%L)', (select id from upi_ids where k = 'm1')), 'FORBIDDEN', 'other member get');
  perform test.upi_expect(format('select upi_order_cancel(%L)', (select id from upi_ids where k = 'm1')), 'FORBIDDEN', 'other member cancel');
  perform test.upi_expect(format('select upi_order_submit_utr(%L, %L)', (select id from upi_ids where k = 'm1'), '999999999999'), 'FORBIDDEN', 'other member submit');
  if (select (upi_orders_list('{}') ->> 'total')::int) <> 0 then raise exception 'Member two sees foreign orders'; end if;
end $$;
reset role;

-- Other gym admin: not found / empty.
select test.login('19000000-0000-0000-0000-000000000006');
set local role authenticated;
do $$
begin
  perform test.upi_expect(format('select upi_order_get(%L)', (select id from upi_ids where k = 'm1')), 'NOT_FOUND', 'other gym get');
  perform test.upi_expect(format('select upi_order_verify(%L, null)', (select id from upi_ids where k = 'm1')), 'NOT_FOUND', 'other gym verify');
  if (select (upi_orders_list('{}') ->> 'total')::int) <> 0 then raise exception 'Other gym sees orders'; end if;
  if (select count(*) from payment_orders) <> 0 then raise exception 'Other gym reads payment_orders rows'; end if;
end $$;
reset role;

-- Staff (even with the flag) and an admin without verify_upi_payments cannot verify.
select test.login('19000000-0000-0000-0000-000000000003');
set local role authenticated;
select test.upi_expect(format('select upi_order_verify(%L, null)', (select id from upi_ids where k = 'm1')), 'FORBIDDEN', 'staff verify');
select test.upi_expect(format('select upi_order_get(%L)', (select id from upi_ids where k = 'm1')), 'FORBIDDEN', 'staff reads member order');
reset role;
select test.login('19000000-0000-0000-0000-000000000002');
set local role authenticated;
select test.upi_expect(format('select upi_order_verify(%L, null)', (select id from upi_ids where k = 'm1')), 'FORBIDDEN', 'admin without permission verify');
select test.upi_expect(format('select upi_order_reject(%L, %L)', (select id from upi_ids where k = 'm1'), 'wrong amount'), 'FORBIDDEN', 'admin without permission reject');
reset role;

-- Owner verifies: membership + invoice (FY numbering) + payment + receipt in one go.
select test.login('19000000-0000-0000-0000-000000000001');
set local role authenticated;
do $$
declare
  v jsonb;
  v_id uuid := (select id from upi_ids where k = 'm1');
  v_pay payments;
  v_inv invoices;
  v_cnt jsonb;
begin
  v_cnt := upi_pending_count();
  if (v_cnt ->> 'submitted')::int <> 1 or not (v_cnt ->> 'can_verify')::boolean then raise exception 'Pending count wrong %', v_cnt; end if;
  if not exists (select 1 from tasks t join payment_orders o on o.task_id = t.id where o.id = v_id and t.status = 'open' and t.task_type = 'payment_follow_up') then
    raise exception 'Submitting a UTR must open a verification task';
  end if;
  if (upi_orders_list('{"status":"submitted"}') -> 'rows' -> 0 ->> 'member_phone') is null then
    raise exception 'Admin queue should include the member phone';
  end if;

  v := upi_order_verify(v_id, 'Matched in bank app');
  if v ->> 'status' <> 'verified' or v ->> 'payment_id' is null or v ->> 'invoice_id' is null or v ->> 'membership_id' is null then
    raise exception 'Verify did not link records %', v;
  end if;
  select * into v_pay from payments where id = (v ->> 'payment_id')::uuid;
  if v_pay.mode <> 'upi' or v_pay.reference <> '412345678901' or v_pay.amount_minor <> 177000 or v_pay.status <> 'paid' or v_pay.receipt_no is null then
    raise exception 'Payment not recorded through payment_record %', to_jsonb(v_pay);
  end if;
  select * into v_inv from invoices where id = (v ->> 'invoice_id')::uuid;
  if v_inv.invoice_no !~ '^RG/[0-9]{2}-[0-9]{2}/00001$' or v_inv.balance_minor <> 0 or v_inv.total_minor <> 177000 or v_inv.tax_minor <> 27000 then
    raise exception 'Invoice not issued by invoice_finalize %', to_jsonb(v_inv);
  end if;
  if not exists (select 1 from receipts where payment_id = v_pay.id) then raise exception 'Receipt missing'; end if;
  if v ->> 'invoice_no' <> v_inv.invoice_no or v ->> 'receipt_no' <> v_pay.receipt_no then raise exception 'Order JSON lacks invoice/receipt numbers'; end if;
  if exists (select 1 from tasks t join payment_orders o on o.task_id = t.id where o.id = v_id and t.status <> 'completed') then
    raise exception 'Verification task should be completed';
  end if;
  if not exists (select 1 from audit_logs where action = 'upi_order.verified' and entity_id = v_id) then raise exception 'Verify not audited'; end if;
  if not exists (select 1 from audit_logs where action = 'payment.recorded' and entity_id = v_pay.id) then raise exception 'Payment audit missing'; end if;

  -- Idempotent: verifying twice is a CONFLICT and creates nothing.
  perform test.upi_expect(format('select upi_order_verify(%L, null)', v_id), 'CONFLICT', 'double verify');
  perform test.upi_expect(format('select upi_order_reject(%L, %L)', v_id, 'changed my mind'), 'CONFLICT', 'reject verified');
  if (select count(*) from payments where reference = '412345678901') <> 1 then raise exception 'Duplicate payment'; end if;
  insert into upi_ids values ('m1_membership', (v ->> 'membership_id')::uuid, null);
end $$;
reset role;

-- Part D: UTR uniqueness, renewal, desk orders, reject, cancel ----------------
select test.login('19000000-0000-0000-0000-000000000004');
set local role authenticated;
do $$
declare v jsonb; v_prev memberships;
begin
  select * into v_prev from memberships where id = (select id from upi_ids where k = 'm1_membership');
  perform test.upi_expect($q$select upi_order_create('{"plan_id":"49000000-0000-0000-0000-000000000001","kind":"new"}')$q$, 'CONFLICT', 'new order overlapping the paid membership');
  v := upi_order_create('{"plan_id":"49000000-0000-0000-0000-000000000001","kind":"renewal","coupon_code":"save200"}');
  if v ->> 'kind' <> 'renewal' or (v ->> 'start_date')::date <> v_prev.end_date + 1 then raise exception 'Renewal start wrong %', v; end if;
  if (v ->> 'discount_minor')::int <> 20000 or v ->> 'coupon_code' <> 'SAVE200' or (v ->> 'amount_minor')::int <> 153400 then
    raise exception 'Coupon not applied to order (130000 + 18%%) %', v;
  end if;
  insert into upi_ids values ('renewal', (v ->> 'id')::uuid, v ->> 'order_ref');
  perform test.upi_expect(format('select upi_order_submit_utr(%L, %L)', v ->> 'id', '412345678901'), 'CONFLICT', 'reused UTR');
  v := upi_order_submit_utr((v ->> 'id')::uuid, '512345678901');
  perform test.upi_expect($q$select upi_order_create('{"plan_id":"49000000-0000-0000-0000-000000000001","kind":"renewal","coupon_code":"NOPE"}')$q$, 'VALIDATION', 'invalid coupon');
end $$;
reset role;

-- Staff creates a desk order for member two and enters the UTR; cannot verify.
select test.login('19000000-0000-0000-0000-000000000003');
set local role authenticated;
do $$
declare v jsonb;
begin
  perform test.upi_expect($q$select upi_order_create('{"plan_id":"49000000-0000-0000-0000-000000000001"}')$q$, 'VALIDATION', 'desk order needs member');
  -- Uses the single-use coupon too; rejecting it must leave the coupon free for the renewal.
  v := upi_order_create('{"plan_id":"49000000-0000-0000-0000-000000000001","member_id":"39000000-0000-0000-0000-000000000002","coupon_code":"SAVE200"}');
  if v ->> 'created_via' <> 'desk' or (v ->> 'discount_minor')::int <> 20000 then raise exception 'Staff order should be desk with coupon %', v; end if;
  insert into upi_ids values ('desk', (v ->> 'id')::uuid, v ->> 'order_ref');
  perform test.upi_expect(format('select upi_order_submit_utr(%L, %L)', v ->> 'id', '512345678901'), 'CONFLICT', 'UTR used by another submitted order');
  v := upi_order_submit_utr((v ->> 'id')::uuid, '612345678901');
  perform test.upi_expect(format('select upi_order_verify(%L, null)', v ->> 'id'), 'FORBIDDEN', 'staff verify desk order');
  if (select (upi_orders_list('{}') ->> 'total')::int) <> 1 then raise exception 'Staff should list only own desk orders'; end if;
  perform test.upi_expect($q$select upi_order_create('{"plan_id":"49000000-0000-0000-0000-000000000001","member_id":"39000000-0000-0000-0000-000000000003"}')$q$, 'NOT_FOUND', 'desk order for other gym member');
end $$;
reset role;
select test.login('19000000-0000-0000-0000-000000000007');
set local role authenticated;
select test.upi_expect(format('select upi_order_get(%L)', (select id from upi_ids where k = 'desk')), 'FORBIDDEN', 'other staff reads desk order');
select test.upi_expect(format('select upi_order_cancel(%L)', (select id from upi_ids where k = 'desk')), 'FORBIDDEN', 'other staff cancels desk order');
reset role;

-- Owner: reject the desk order (reason required), verify the renewal (coupon redeemed).
select test.login('19000000-0000-0000-0000-000000000001');
set local role authenticated;
do $$
declare v jsonb; v_m memberships;
begin
  perform test.upi_expect(format('select upi_order_reject(%L, %L)', (select id from upi_ids where k = 'desk'), 'no'), 'VALIDATION', 'reject reason');
  v := upi_order_reject((select id from upi_ids where k = 'desk'), 'UTR not found in the bank statement');
  if v ->> 'status' <> 'rejected' or v ->> 'rejected_reason' is null then raise exception 'Reject failed %', v; end if;
  perform test.upi_expect(format('select upi_order_verify(%L, null)', (select id from upi_ids where k = 'desk')), 'CONFLICT', 'verify rejected');

  v := upi_order_verify((select id from upi_ids where k = 'renewal'), null);
  select * into v_m from memberships where id = (v ->> 'membership_id')::uuid;
  if v_m.renewed_from_id <> (select id from upi_ids where k = 'm1_membership') or v_m.discount_minor <> 20000 or v_m.total_minor <> 153400 then
    raise exception 'Renewal membership wrong %', to_jsonb(v_m);
  end if;
end $$;
reset role;
do $$
begin
  if to_regclass('public.stub_coupon_redemptions') is not null then
    if not exists (select 1 from stub_coupon_redemptions where reference = (select ref from upi_ids where k = 'renewal')) then
      raise exception 'Coupon was not redeemed at verify';
    end if;
  elsif to_regclass('public.coupon_redemptions') is not null then
    if (select count(*) from coupon_redemptions where gym_id = '29000000-0000-0000-0000-000000000001' and reversed_at is null) <> 1
       or not exists (select 1 from coupon_redemptions where reference = (select ref from upi_ids where k = 'renewal') and discount_minor = 20000) then
      raise exception 'Exactly one coupon redemption expected (the verified renewal, under its order reference)';
    end if;
  end if;
end $$;

-- A rejected order's UTR is free again; a desk order can be re-created.
select test.login('19000000-0000-0000-0000-000000000003');
set local role authenticated;
do $$
declare v jsonb;
begin
  v := upi_order_create('{"plan_id":"49000000-0000-0000-0000-000000000001","member_id":"39000000-0000-0000-0000-000000000002"}');
  v := upi_order_submit_utr((v ->> 'id')::uuid, '612345678901');
  if v ->> 'status' <> 'submitted' then raise exception 'Rejected UTR should be reusable'; end if;
  insert into upi_ids values ('desk2', (v ->> 'id')::uuid, v ->> 'order_ref');
end $$;
reset role;

-- UTR already used by a manually recorded UPI payment.
select test.login('19000000-0000-0000-0000-000000000001');
set local role authenticated;
do $$
declare v jsonb; v_ms memberships;
begin
  v := upi_order_verify((select id from upi_ids where k = 'desk2'), 'cash desk');
  select * into v_ms from memberships where id = (v ->> 'membership_id')::uuid;
  perform test.upi_expect(format('select upi_order_submit_utr(%L, %L)',
    (upi_order_create('{"plan_id":"49000000-0000-0000-0000-000000000001","member_id":"39000000-0000-0000-0000-000000000001","kind":"renewal"}') ->> 'id'),
    '612345678901'), 'CONFLICT', 'UTR used by a verified payment');
end $$;
reset role;

-- Part E: cancel, pending limit, expiry ---------------------------------------
select test.login('19000000-0000-0000-0000-000000000005');
set local role authenticated;
do $$
declare v jsonb; i int;
begin
  -- Member two has a membership from desk2; renewals only.
  v := upi_order_create('{"plan_id":"49000000-0000-0000-0000-000000000001","kind":"renewal"}');
  v := upi_order_cancel((v ->> 'id')::uuid);
  if v ->> 'status' <> 'cancelled' then raise exception 'Cancel failed'; end if;
  perform test.upi_expect(format('select upi_order_cancel(%L)', v ->> 'id'), 'CONFLICT', 'double cancel');
  for i in 1..3 loop
    v := upi_order_create('{"plan_id":"49000000-0000-0000-0000-000000000001","kind":"renewal"}');
  end loop;
  insert into upi_ids values ('to_expire', (v ->> 'id')::uuid, v ->> 'order_ref');
  perform test.upi_expect($q$select upi_order_create('{"plan_id":"49000000-0000-0000-0000-000000000001","kind":"renewal"}')$q$, 'CONFLICT', 'pending limit');
end $$;
reset role;

-- Expire one order lazily (via list) and the rest via the scheduled job.
update payment_orders set expires_at = now() - interval '1 minute' where id = (select id from upi_ids where k = 'to_expire');
select test.login('19000000-0000-0000-0000-000000000005');
set local role authenticated;
do $$
declare v jsonb;
begin
  v := upi_order_get((select id from upi_ids where k = 'to_expire'));
  if v ->> 'status' <> 'expired' or v ->> 'expired_at' is null then raise exception 'Lazy expiry failed %', v; end if;
  perform test.upi_expect(format('select upi_order_submit_utr(%L, %L)', v ->> 'id', '812345678901'), 'CONFLICT', 'submit on expired');
  perform test.upi_expect(format('select upi_order_cancel(%L)', v ->> 'id'), 'CONFLICT', 'cancel expired');
  if (upi_orders_list('{"status":"expired"}') ->> 'total')::int <> 1 then raise exception 'Expired filter'; end if;
  if (upi_orders_list('{"status":"open"}') ->> 'total')::int <> 2 then raise exception 'Open filter'; end if;
  perform test.upi_expect($q$select upi_orders_list('{"status":"weird"}')$q$, 'VALIDATION', 'bad status filter');
end $$;
reset role;

update payment_orders set expires_at = now() - interval '1 minute' where status = 'pending' and member_id = '39000000-0000-0000-0000-000000000002';
do $$
declare v jsonb;
begin
  v := cron_membership_status_refresh();
  if (v ->> 'upi_orders_expired')::int < 2 then raise exception 'Scheduled expiry did not run %', v; end if;
  if exists (select 1 from payment_orders where status = 'pending' and expires_at < now()) then raise exception 'Stale pending orders remain'; end if;
  if not exists (select 1 from audit_logs where action = 'upi_order.expired' and gym_id = '29000000-0000-0000-0000-000000000001') then
    raise exception 'Expiry not audited';
  end if;
end $$;

-- Search and pagination for the admin queue.
select test.login('19000000-0000-0000-0000-000000000001');
set local role authenticated;
do $$
declare v jsonb;
begin
  v := upi_orders_list(jsonb_build_object('search', lower((select ref from upi_ids where k = 'm1'))));
  if (v ->> 'total')::int <> 1 then raise exception 'Search by order ref %', v; end if;
  v := upi_orders_list('{"search":"612345678901"}');
  if (v ->> 'total')::int < 1 then raise exception 'Search by UTR'; end if;
  v := upi_orders_list('{"page_size":2,"page":1}');
  if jsonb_array_length(v -> 'rows') <> 2 or (v ->> 'total')::int < 6 then raise exception 'Paging %', v ->> 'total'; end if;
  if (v -> 'counts' ->> 'verified')::int <> 3 then raise exception 'Counts %', v -> 'counts'; end if;
  v := upi_orders_list('{"created_via":"desk"}');
  if (v ->> 'total')::int <> 3 then raise exception 'Desk filter %', v ->> 'total'; end if;
end $$;
reset role;

-- Part F: reversing the UPI payment frees the coupon redemption.
select test.login('19000000-0000-0000-0000-000000000001');
set local role authenticated;
do $$
declare v_pay uuid := (select payment_id from payment_orders where order_ref = (select ref from upi_ids where k = 'renewal'));
begin
  perform payment_reverse(v_pay, 'Bank reported the UPI credit as failed');
end $$;
reset role;
do $$
begin
  if to_regclass('public.coupon_redemptions') is not null then
    if exists (select 1 from coupon_redemptions where reference = (select ref from upi_ids where k = 'renewal') and reversed_at is null) then
      raise exception 'Reversing the UPI payment must reverse its coupon redemption';
    end if;
    if not exists (select 1 from audit_logs where action = 'upi_order.coupon_freed') then
      raise exception 'Coupon freeing not audited';
    end if;
  end if;
end $$;

rollback;

-- ===== 10_3_whatsapp_invoice_share tests =====
-- Tests for section 10.3 (WhatsApp own-number queue + invoice share links).
-- Runs after the master + sections; everything is rolled back.
begin;

create or replace function test.wa_expect_error(p_sql text, p_code text, p_label text)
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
grant execute on function test.wa_expect_error(text, text, text) to anon, authenticated, service_role;

create or replace function test.wa_v(p_sql text)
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
grant execute on function test.wa_v(text) to anon, authenticated, service_role;

create temp table t_wa (k text primary key, val text) on commit drop;
grant all on t_wa to authenticated, service_role, anon;

-- Fixtures -------------------------------------------------------------------
insert into auth.users (id, email) values
  ('12000000-0000-0000-0000-000000000001', 'owner@wa.test'),
  ('12000000-0000-0000-0000-000000000002', 'staff.plain@wa.test'),
  ('12000000-0000-0000-0000-000000000003', 'staff.sender@wa.test'),
  ('12000000-0000-0000-0000-000000000004', 'member@wa.test'),
  ('12000000-0000-0000-0000-000000000005', 'other.owner@wa.test');

insert into gyms (id, legal_name, display_name, address_line1, city, state, postal_code, phone, email) values
  ('22000000-0000-0000-0000-000000000001', 'WA Gym LLP', 'WA Gym', 'Road 1', 'Pune', 'MH', '411001', '+919876600001', 'wa@gym.test'),
  ('22000000-0000-0000-0000-000000000002', 'Other Gym LLP', 'Other Gym', 'Road 2', 'Pune', 'MH', '411002', '+919876600002', 'other@gym.test');

insert into profiles (id, gym_id, email, display_name, account_status) values
  ('12000000-0000-0000-0000-000000000001', '22000000-0000-0000-0000-000000000001', 'owner@wa.test', 'Owner', 'active'),
  ('12000000-0000-0000-0000-000000000002', '22000000-0000-0000-0000-000000000001', 'staff.plain@wa.test', 'Staff Plain', 'active'),
  ('12000000-0000-0000-0000-000000000003', '22000000-0000-0000-0000-000000000001', 'staff.sender@wa.test', 'Staff Sender', 'active'),
  ('12000000-0000-0000-0000-000000000004', '22000000-0000-0000-0000-000000000001', 'member@wa.test', 'Member One', 'active'),
  ('12000000-0000-0000-0000-000000000005', '22000000-0000-0000-0000-000000000002', 'other.owner@wa.test', 'Other Owner', 'active');

insert into user_roles (user_id, gym_id, role, permissions) values
  ('12000000-0000-0000-0000-000000000001', '22000000-0000-0000-0000-000000000001', 'admin', '{}'),
  ('12000000-0000-0000-0000-000000000002', '22000000-0000-0000-0000-000000000001', 'staff', '{}'),
  ('12000000-0000-0000-0000-000000000003', '22000000-0000-0000-0000-000000000001', 'staff', '{}'),
  ('12000000-0000-0000-0000-000000000004', '22000000-0000-0000-0000-000000000001', 'member', '{}'),
  ('12000000-0000-0000-0000-000000000005', '22000000-0000-0000-0000-000000000002', 'admin', '{}');

-- M1 unpaid, ends in 4 days | M2 paid, ends today | M3 opted out of WhatsApp
-- M4 paid, ended 7 days ago (rejoin) | M5 unpaid, ends in 4 days | X1 other gym
insert into members (id, gym_id, member_code, auth_user_id, full_name, phone, email, address, emergency_contact_name, emergency_contact_phone, joined_on, status) values
  ('32000000-0000-0000-0000-000000000001', '22000000-0000-0000-0000-000000000001', 'WA-1', '12000000-0000-0000-0000-000000000004', 'Asha Patil', '+919876611111', 'asha@wa.test', 'Flat 9, Secret Lane', 'Contact', '+919876611112', current_date - 60, 'active'),
  ('32000000-0000-0000-0000-000000000002', '22000000-0000-0000-0000-000000000001', 'WA-2', null, 'Ravi Kumar', '+919876622222', null, null, 'Contact', '+919876622223', current_date - 60, 'active'),
  ('32000000-0000-0000-0000-000000000003', '22000000-0000-0000-0000-000000000001', 'WA-3', null, 'Opted Out', '+919876633333', null, null, 'Contact', '+919876633334', current_date - 60, 'active'),
  ('32000000-0000-0000-0000-000000000004', '22000000-0000-0000-0000-000000000001', 'WA-4', null, 'Rejoin Person', '+919876644444', null, null, 'Contact', '+919876644445', current_date - 60, 'active'),
  ('32000000-0000-0000-0000-000000000005', '22000000-0000-0000-0000-000000000001', 'WA-5', null, 'Payer Five', '+919876655555', null, null, 'Contact', '+919876655556', current_date - 60, 'active'),
  ('32000000-0000-0000-0000-000000000009', '22000000-0000-0000-0000-000000000002', 'OT-9', null, 'Other Gym Member', '+919876699999', null, null, 'Contact', '+919876699998', current_date - 60, 'active');

insert into notification_preferences (member_id, gym_id, whatsapp_enabled, email_enabled, service_updates, payment_reminders, rejoining_marketing)
values
  ('32000000-0000-0000-0000-000000000001', '22000000-0000-0000-0000-000000000001', true, false, true, true, true),
  ('32000000-0000-0000-0000-000000000002', '22000000-0000-0000-0000-000000000001', true, false, true, true, true),
  ('32000000-0000-0000-0000-000000000003', '22000000-0000-0000-0000-000000000001', false, false, true, true, true),
  ('32000000-0000-0000-0000-000000000004', '22000000-0000-0000-0000-000000000001', true, false, true, true, true),
  ('32000000-0000-0000-0000-000000000005', '22000000-0000-0000-0000-000000000001', true, false, true, true, true),
  ('32000000-0000-0000-0000-000000000009', '22000000-0000-0000-0000-000000000002', true, false, true, true, true)
on conflict (member_id) do update set whatsapp_enabled = excluded.whatsapp_enabled, email_enabled = excluded.email_enabled,
  service_updates = excluded.service_updates, payment_reminders = excluded.payment_reminders,
  rejoining_marketing = excluded.rejoining_marketing;

insert into health_declarations (gym_id, member_id, version, injuries, emergency_contact_name, emergency_contact_phone,
  privacy_acknowledged, acknowledgement_version)
values ('22000000-0000-0000-0000-000000000001', '32000000-0000-0000-0000-000000000001', 1, 'Knee strain', 'Contact', '+919876611112', true, 'v1');

-- own_click needs active templates but no provider approval.
update notification_templates set is_active = true
where gym_id in ('22000000-0000-0000-0000-000000000001', '22000000-0000-0000-0000-000000000002') and channel = 'whatsapp';

do $$
begin
  if whatsapp_mode_for('22000000-0000-0000-0000-000000000001') <> 'own_click' then
    raise exception 'own_click must be the default WhatsApp mode';
  end if;
end $$;

-- Owner creates memberships -----------------------------------------------------
select test.login('12000000-0000-0000-0000-000000000001');
set local role authenticated;
do $$
declare
  v_plan membership_plans;
  v_ms memberships;
begin
  v_plan := plan_save(jsonb_build_object('name', 'Thirty Day', 'plan_type', 'custom', 'price_minor', 100000, 'duration_days', 30));
  v_ms := membership_create(jsonb_build_object('member_id', '32000000-0000-0000-0000-000000000001', 'plan_id', v_plan.id,
    'start_date', current_date - 25, 'due_date', current_date + 4));
  if v_ms.end_date <> current_date + 4 then raise exception 'Fixture end date unexpected: %', v_ms.end_date; end if;
  insert into t_wa values ('ms1', v_ms.id);
  v_ms := membership_create(jsonb_build_object('member_id', '32000000-0000-0000-0000-000000000002', 'plan_id', v_plan.id,
    'start_date', current_date - 29));
  insert into t_wa values ('ms2', v_ms.id);
  perform payment_record(jsonb_build_object('member_id', '32000000-0000-0000-0000-000000000002', 'membership_id', v_ms.id,
    'amount_minor', 100000, 'mode', 'cash'));
  v_ms := membership_create(jsonb_build_object('member_id', '32000000-0000-0000-0000-000000000003', 'plan_id', v_plan.id,
    'start_date', current_date - 25, 'due_date', current_date + 4));
  v_ms := membership_create(jsonb_build_object('member_id', '32000000-0000-0000-0000-000000000004', 'plan_id', v_plan.id,
    'start_date', current_date - 36));
  insert into t_wa values ('ms4', v_ms.id);
  perform payment_record(jsonb_build_object('member_id', '32000000-0000-0000-0000-000000000004', 'membership_id', v_ms.id,
    'amount_minor', 100000, 'mode', 'cash'));
  v_ms := membership_create(jsonb_build_object('member_id', '32000000-0000-0000-0000-000000000005', 'plan_id', v_plan.id,
    'start_date', current_date - 25, 'due_date', current_date + 4));
  insert into t_wa values ('ms5', v_ms.id);
  insert into t_wa values ('inv2', test.wa_v(format('select id from invoices where membership_id = %L', (select val from t_wa where k = 'ms2'))));
  insert into t_wa values ('inv1', test.wa_v(format('select id from invoices where membership_id = %L', (select val from t_wa where k = 'ms1'))));

  -- send_whatsapp is grantable to staff; unknown keys stay rejected.
  perform user_role_update_permissions('12000000-0000-0000-0000-000000000003', '{"send_whatsapp": true}'::jsonb, 'Front desk sends reminders');
  perform test.wa_expect_error($q$select user_role_update_permissions('12000000-0000-0000-0000-000000000002', '{"send_everything": true}'::jsonb)$q$,
    'VALIDATION', 'unknown permission key');
end $$;

-- Scheduler (existing) in own_click mode --------------------------------------
reset role;
select test.login_service();
set local role service_role;
do $$
declare
  v_row notification_outbox;
  v_claimed integer;
begin
  perform reminder_schedule(null);
  perform reminder_schedule(null);

  -- Pre-expiry (4 days before) reminder for an unpaid member.
  select * into v_row from notification_outbox
    where member_id = '32000000-0000-0000-0000-000000000001' and category = 'membership_due_4d' and channel = 'whatsapp';
  if v_row.id is null then raise exception 'Pre-expiry reminder was not queued'; end if;
  if v_row.status::text <> 'ready_manual' or v_row.provider <> 'own_whatsapp' then
    raise exception 'Pre-expiry reminder must wait in the own-number queue, got % / %', v_row.status, v_row.provider;
  end if;
  if v_row.rendered_text is null or v_row.rendered_text !~ 'Asha Patil' or v_row.rendered_text ~ '\{\{' then
    raise exception 'Rendered text incomplete: %', v_row.rendered_text;
  end if;
  insert into t_wa values ('row_due4', v_row.id);

  -- Expiry-day notice.
  select * into v_row from notification_outbox
    where member_id = '32000000-0000-0000-0000-000000000002' and category = 'membership_expired' and channel = 'whatsapp';
  if v_row.id is null or v_row.status::text <> 'ready_manual' then raise exception 'Expiry-day notice missing from the queue'; end if;
  insert into t_wa values ('row_exp', v_row.id);

  -- 7-day rejoin message (marketing permission given).
  select * into v_row from notification_outbox
    where member_id = '32000000-0000-0000-0000-000000000004' and category = 'membership_rejoin_7d' and channel = 'whatsapp';
  if v_row.id is null or v_row.status::text <> 'ready_manual' then raise exception '7-day rejoin message missing from the queue'; end if;
  insert into t_wa values ('row_rejoin', v_row.id);

  select * into v_row from notification_outbox
    where member_id = '32000000-0000-0000-0000-000000000005' and category = 'membership_due_4d' and channel = 'whatsapp';
  if v_row.id is null or v_row.status::text <> 'ready_manual' then raise exception 'Second pre-expiry reminder missing'; end if;
  insert into t_wa values ('row_due4_m5', v_row.id);

  if exists (select 1 from notification_outbox where member_id = '32000000-0000-0000-0000-000000000003' and channel = 'whatsapp') then
    raise exception 'Opted-out member must not be queued';
  end if;
  if (select count(*) from notification_outbox where member_id = '32000000-0000-0000-0000-000000000001' and category = 'membership_due_4d') <> 1 then
    raise exception 'Repeated scheduler runs duplicated a queued reminder';
  end if;
  if exists (select 1 from notification_outbox where rendered_text ilike '%knee%') then
    raise exception 'Health data leaked into a WhatsApp message';
  end if;

  -- The API dispatcher never claims own-number rows.
  select count(*) into v_claimed from notification_claim_due(100) c where c.channel = 'whatsapp';
  if v_claimed <> 0 then raise exception 'Dispatcher claimed % own-number WhatsApp rows', v_claimed; end if;
end $$;

-- Roles: staff without the permission -----------------------------------------
reset role;
select test.login('12000000-0000-0000-0000-000000000002');
set local role authenticated;
do $$
begin
  perform test.wa_expect_error($q$select whatsapp_queue_list('{}'::jsonb)$q$, 'FORBIDDEN', 'plain staff queue list');
  perform test.wa_expect_error(format('select whatsapp_queue_mark_sent(%L)', (select val from t_wa where k = 'row_exp')), 'FORBIDDEN', 'plain staff mark sent');
  perform test.wa_expect_error(format('select whatsapp_queue_skip(%L, %L)', (select val from t_wa where k = 'row_exp'), 'nope nope'), 'FORBIDDEN', 'plain staff skip');
  if (whatsapp_queue_counts() ->> 'can_send')::boolean then raise exception 'Plain staff must not be able to send'; end if;
  perform test.wa_expect_error(format('select invoice_share_link_create(%L)', (select val from t_wa where k = 'inv2')), 'FORBIDDEN', 'staff share link');
end $$;

-- Member --------------------------------------------------------------------------
reset role;
select test.login('12000000-0000-0000-0000-000000000004');
set local role authenticated;
do $$
begin
  perform test.wa_expect_error($q$select whatsapp_queue_list('{}'::jsonb)$q$, 'FORBIDDEN', 'member queue list');
  perform test.wa_expect_error($q$select whatsapp_queue_counts()$q$, 'FORBIDDEN', 'member queue counts');
  perform test.wa_expect_error(format('select whatsapp_queue_mark_sent(%L)', (select val from t_wa where k = 'row_due4')), 'FORBIDDEN', 'member mark sent');
  perform test.wa_expect_error(format('select invoice_share_link_create(%L)', (select val from t_wa where k = 'inv1')), 'FORBIDDEN', 'member share link');
  perform test.wa_expect_error(format('select whatsapp_message_for_invoice(%L)', (select val from t_wa where k = 'inv1')), 'FORBIDDEN', 'member invoice message');
  if has_table_privilege('authenticated', 'public.invoice_share_links', 'select') then
    raise exception 'Share links must not be directly readable';
  end if;
end $$;

-- Other gym admin -----------------------------------------------------------------
reset role;
select test.login('12000000-0000-0000-0000-000000000005');
set local role authenticated;
do $$
declare v jsonb;
begin
  v := whatsapp_queue_list('{}'::jsonb);
  if (v ->> 'total')::integer <> 0 then raise exception 'Queue leaked across gyms'; end if;
  perform test.wa_expect_error(format('select whatsapp_queue_mark_sent(%L)', (select val from t_wa where k = 'row_exp')), 'NOT_FOUND', 'cross-gym mark sent');
  perform test.wa_expect_error(format('select whatsapp_queue_skip(%L, %L)', (select val from t_wa where k = 'row_exp'), 'cross gym'), 'NOT_FOUND', 'cross-gym skip');
  perform test.wa_expect_error(format('select invoice_share_link_create(%L)', (select val from t_wa where k = 'inv2')), 'NOT_FOUND', 'cross-gym share link');
end $$;

-- Staff granted send_whatsapp works the queue -----------------------------------
reset role;
select test.login('12000000-0000-0000-0000-000000000003');
set local role authenticated;
do $$
declare
  v jsonb;
  v_res jsonb;
begin
  v := whatsapp_queue_list('{}'::jsonb);
  -- Reminders plus the service messages (invoice ready / payment receipt) queued by billing.
  if (v ->> 'total')::integer <> 10 or (v -> 'counts' ->> 'today')::integer <> 10 then
    raise exception 'Expected 10 queued messages today, got % %', v -> 'counts', (select jsonb_agg(jsonb_build_array(r ->> 'member_code', r ->> 'category')) from jsonb_array_elements(v -> 'rows') r);
  end if;
  if (whatsapp_queue_list('{"category": "membership_due_4d"}'::jsonb) ->> 'total')::integer <> 2 then raise exception 'Category filter failed'; end if;
  if v ->> 'mode' <> 'own_click' then raise exception 'Queue should report own_click mode'; end if;
  if (v -> 'rows' -> 0 ->> 'text') is null or (v -> 'rows' -> 0 ->> 'phone') !~ '^\+91' then
    raise exception 'Queue rows need text and phone: %', v -> 'rows' -> 0;
  end if;
  if (whatsapp_queue_list('{"group": "overdue"}'::jsonb) ->> 'total')::integer <> 0 then raise exception 'Nothing should be overdue'; end if;
  if (whatsapp_queue_list('{"search": "ravi", "category": "membership_expired"}'::jsonb) ->> 'total')::integer <> 1 then raise exception 'Queue search failed'; end if;
  perform test.wa_expect_error($q$select whatsapp_queue_list('{"group": "later"}'::jsonb)$q$, 'VALIDATION', 'bad group');

  -- Mark sent: recorded with who/when, attempt logged, cannot repeat.
  v_res := whatsapp_queue_mark_sent((select val from t_wa where k = 'row_exp')::uuid);
  if v_res ->> 'status' <> 'sent' then raise exception 'Mark sent failed: %', v_res; end if;
  if test.wa_v(format('select handled_by from notification_outbox where id = %L', (select val from t_wa where k = 'row_exp'))) <> '12000000-0000-0000-0000-000000000003' then
    raise exception 'Mark sent must record who sent it';
  end if;
  if test.wa_v(format('select count(*) from notification_attempts where outbox_id = %L and provider = %L', (select val from t_wa where k = 'row_exp'), 'own_whatsapp'))::integer <> 1 then
    raise exception 'Mark sent must log an own_whatsapp attempt';
  end if;
  if test.wa_v(format('select count(*) from audit_logs where action = %L and entity_id = %L', 'whatsapp.manual_sent', (select val from t_wa where k = 'row_exp')))::integer <> 1 then
    raise exception 'Mark sent must be audited';
  end if;
  perform test.wa_expect_error(format('select whatsapp_queue_mark_sent(%L)', (select val from t_wa where k = 'row_exp')), 'CONFLICT', 'double mark sent');

  -- Skip needs a reason.
  perform test.wa_expect_error(format('select whatsapp_queue_skip(%L, %L)', (select val from t_wa where k = 'row_rejoin'), 'x'), 'VALIDATION', 'skip without reason');
end $$;

-- Re-checks: pause (at mark-sent), payment (invoice trigger), opt-out (at list).
reset role;
update notification_preferences set paused_until = current_date + 5 where member_id = '32000000-0000-0000-0000-000000000001';
select test.login('12000000-0000-0000-0000-000000000003');
set local role authenticated;
do $$
declare v_res jsonb;
begin
  v_res := whatsapp_queue_mark_sent((select val from t_wa where k = 'row_due4')::uuid);
  if v_res ->> 'status' <> 'cancelled' or v_res ->> 'reason' !~ 'paused' then
    raise exception 'Paused member must be auto-cancelled at mark-sent time: %', v_res;
  end if;
  if test.wa_v(format('select manual_outcome from notification_outbox where id = %L', (select val from t_wa where k = 'row_due4'))) <> 'auto_cancelled' then
    raise exception 'Auto-cancel outcome not recorded';
  end if;
end $$;

reset role;
select test.login('12000000-0000-0000-0000-000000000001');
set local role authenticated;
do $$
begin
  perform payment_record(jsonb_build_object('member_id', '32000000-0000-0000-0000-000000000005',
    'membership_id', (select val from t_wa where k = 'ms5'), 'amount_minor', 100000, 'mode', 'cash'));
  if test.wa_v(format('select status from notification_outbox where id = %L', (select val from t_wa where k = 'row_due4_m5'))) <> 'cancelled' then
    raise exception 'Payment must cancel the queued fee reminder';
  end if;
end $$;

reset role;
update notification_preferences set whatsapp_enabled = false where member_id = '32000000-0000-0000-0000-000000000004';
select test.login('12000000-0000-0000-0000-000000000003');
set local role authenticated;
do $$
declare v jsonb;
begin
  v := whatsapp_queue_list('{}'::jsonb);
  if exists (select 1 from jsonb_array_elements(v -> 'rows') r
             where r ->> 'category' in ('membership_due_4d', 'membership_rejoin_7d') or r ->> 'member_code' = 'WA-4') then
    raise exception 'Opted-out / settled / paused rows must leave the queue: %', v;
  end if;
  if test.wa_v(format('select cancel_reason from notification_outbox where id = %L', (select val from t_wa where k = 'row_rejoin'))) !~ 'WhatsApp' then
    raise exception 'Opt-out re-check reason missing';
  end if;
end $$;

-- Skip, queue_notification routing and modes ------------------------------------
reset role;
update notification_preferences set whatsapp_enabled = true where member_id = '32000000-0000-0000-0000-000000000004';
do $$
declare v_id uuid;
begin
  v_id := queue_notification('32000000-0000-0000-0000-000000000004', null, 'welcome', 'whatsapp', now(), 'welcome-test');
  if test.wa_v(format('select status from notification_outbox where id = %L', v_id)) <> 'ready_manual' then
    raise exception 'Service messages must also go to the own-number queue';
  end if;
  insert into t_wa values ('row_welcome', v_id);
end $$;
select test.login('12000000-0000-0000-0000-000000000003');
set local role authenticated;
do $$
declare v_res jsonb;
begin
  v_res := whatsapp_queue_skip((select val from t_wa where k = 'row_welcome')::uuid, 'Member asked by phone not to message');
  if v_res ->> 'status' <> 'cancelled' then raise exception 'Skip failed'; end if;
  if test.wa_v(format('select manual_outcome from notification_outbox where id = %L', (select val from t_wa where k = 'row_welcome'))) <> 'skipped' then
    raise exception 'Skip outcome not recorded';
  end if;
  perform test.wa_expect_error(format('select whatsapp_queue_skip(%L, %L)', (select val from t_wa where k = 'row_welcome'), 'again please'), 'CONFLICT', 'skip twice');
end $$;

reset role;
do $$
declare
  v_id uuid;
  v_claimed integer;
  v_status text;
begin
  -- disabled: suppressed at queue time.
  update gyms set settings = settings || '{"whatsapp_mode": "disabled"}' where id = '22000000-0000-0000-0000-000000000001';
  v_id := queue_notification('32000000-0000-0000-0000-000000000004', null, 'welcome', 'whatsapp', now(), 'welcome-disabled');
  if test.wa_v(format('select status from notification_outbox where id = %L', v_id)) <> 'suppressed' then
    raise exception 'Disabled mode must suppress WhatsApp';
  end if;
  -- cloud_api: unchanged pipeline (stays scheduled for the dispatcher).
  update gyms set settings = settings || '{"whatsapp_mode": "cloud_api"}' where id = '22000000-0000-0000-0000-000000000001';
  v_id := queue_notification('32000000-0000-0000-0000-000000000004', null, 'welcome', 'whatsapp', now() + interval '1 hour', 'welcome-cloud');
  if test.wa_v(format('select status from notification_outbox where id = %L', v_id)) <> 'scheduled' then
    raise exception 'cloud_api mode must keep the existing pipeline';
  end if;
  -- Switching back to own_click: the dispatcher's claim moves it to the queue.
  update gyms set settings = settings || '{"whatsapp_mode": "own_click"}' where id = '22000000-0000-0000-0000-000000000001';
  update notification_outbox set scheduled_at = now() - interval '1 minute' where id = v_id;
  perform test.login_service();
  select count(*) into v_claimed from notification_claim_due(100) c where c.id = v_id;
  if v_claimed <> 0 then raise exception 'own_click row was claimed by the API dispatcher'; end if;
  if test.wa_v(format('select status from notification_outbox where id = %L', v_id)) <> 'ready_manual' then
    raise exception 'Mode switch must move scheduled rows to the queue';
  end if;
  -- Safety net used by the dispatcher.
  update notification_outbox set status = 'processing', locked_at = now() where id = v_id;
  v_status := whatsapp_outbox_return_to_queue(v_id);
  if v_status <> 'ready_manual' then raise exception 'return_to_queue gave %', v_status; end if;
end $$;

reset role;
select test.login('12000000-0000-0000-0000-000000000003');
set local role authenticated;
do $$
begin
  perform test.wa_expect_error(format('select whatsapp_outbox_return_to_queue(%L)', (select val from t_wa where k = 'row_welcome')), 'DENIED', 'staff return_to_queue');
  perform test.wa_expect_error($q$select notification_claim_due(10)$q$, 'DENIED', 'staff claim');
end $$;

-- Invoice share links -------------------------------------------------------------
reset role;
select test.login('12000000-0000-0000-0000-000000000001');
set local role authenticated;
do $$
declare
  v jsonb;
  v_token text;
begin
  v := invoice_share_link_create((select val from t_wa where k = 'inv2')::uuid);
  v_token := v ->> 'token';
  if v_token !~ '^[A-Za-z0-9_-]{64}$' then raise exception 'Token format unexpected: %', v_token; end if;
  if v ->> 'url_path' <> '/i/' || v_token then raise exception 'url_path wrong'; end if;
  if (v ->> 'expires_at')::timestamptz::date <> (now() + interval '30 days')::date then raise exception 'Default validity must be 30 days'; end if;
  if test.wa_v(format('select count(*) from invoice_share_links where token_hash = %L', encode(sha256(convert_to(v_token, 'UTF8')), 'hex')))::integer <> 1 then
    raise exception 'Only the SHA-256 of the token must be stored';
  end if;
  if test.wa_v(format('select count(*) from invoice_share_links l where to_jsonb(l)::text like %L', '%' || v_token || '%'))::integer <> 0 then
    raise exception 'Raw token stored';
  end if;
  insert into t_wa values ('token', v_token), ('link', v ->> 'id');
  if test.wa_v(format('select count(*) from audit_logs where action = %L', 'invoice.share_link_created'))::integer < 1 then
    raise exception 'Link creation must be audited';
  end if;
  v := invoice_share_link_create((select val from t_wa where k = 'inv2')::uuid, 7);
  if (v ->> 'expires_at')::timestamptz::date <> (now() + interval '7 days')::date then raise exception 'Explicit validity ignored'; end if;
  insert into t_wa values ('token7', v ->> 'token'), ('link7', v ->> 'id');
  perform test.wa_expect_error(format('select invoice_share_link_create(%L, 0)', (select val from t_wa where k = 'inv2')), 'VALIDATION', 'zero-day link');
  if jsonb_array_length(invoice_share_links_list((select val from t_wa where k = 'inv2')::uuid)) <> 2 then raise exception 'Link list incomplete'; end if;
  if invoice_share_links_list((select val from t_wa where k = 'inv2')::uuid)::text like '%' || v_token || '%' then raise exception 'Link list exposes the token'; end if;

  -- WhatsApp message needs an app address (portal URL or a valid base URL).
  perform test.wa_expect_error(format('select whatsapp_message_for_invoice(%L)', (select val from t_wa where k = 'inv2')), 'VALIDATION', 'no portal url');
  perform test.wa_expect_error(format('select whatsapp_message_for_invoice(%L, %L)', (select val from t_wa where k = 'inv2'), 'javascript:alert(1)'), 'VALIDATION', 'bad base url');
  v := whatsapp_message_for_invoice((select val from t_wa where k = 'inv2')::uuid, 'https://app.wagym.in/');
  if v ->> 'to_e164' <> '+919876622222' then raise exception 'Invoice message recipient wrong: %', v ->> 'to_e164'; end if;
  if v ->> 'text' !~ 'https://app\.wagym\.in/i/[A-Za-z0-9_-]{64}' or v ->> 'text' !~ 'Ravi' then raise exception 'Invoice message text wrong: %', v ->> 'text'; end if;
  if (v ->> 'whatsapp_opted_out')::boolean then raise exception 'Opt-out flag wrong'; end if;
end $$;

reset role;
update gyms set settings = settings || '{"portal_url": "https://portal.wagym.in", "invoice_link_days": 10}' where id = '22000000-0000-0000-0000-000000000001';
select test.login('12000000-0000-0000-0000-000000000001');
set local role authenticated;
do $$
declare v jsonb;
begin
  v := whatsapp_message_for_invoice((select val from t_wa where k = 'inv2')::uuid, 'https://ignored.example');
  if v ->> 'url' !~ '^https://portal\.wagym\.in/i/' then raise exception 'portal_url must win: %', v ->> 'url'; end if;
  if (v ->> 'expires_at')::timestamptz::date <> (now() + interval '10 days')::date then raise exception 'invoice_link_days ignored'; end if;
end $$;

-- Staff with send_whatsapp still cannot share invoices (staff cannot view invoices).
reset role;
select test.login('12000000-0000-0000-0000-000000000003');
set local role authenticated;
do $$
begin
  perform test.wa_expect_error(format('select whatsapp_message_for_invoice(%L, %L)', (select val from t_wa where k = 'inv2'), 'https://x.in'), 'FORBIDDEN', 'staff invoice message');
  perform test.wa_expect_error(format('select invoice_share_link_revoke(%L)', (select val from t_wa where k = 'link7')), 'FORBIDDEN', 'staff revoke');
end $$;

-- Anonymous public read -----------------------------------------------------------
reset role;
select test.logout();
set local role anon;
do $$
declare
  v jsonb;
  i integer;
begin
  v := invoice_public_get((select val from t_wa where k = 'token'));
  if v -> 'invoice' ->> 'invoice_no' is null or v -> 'member' ->> 'member_code' <> 'WA-2' or v -> 'member' ->> 'full_name' <> 'Ravi Kumar' then
    raise exception 'Public invoice incomplete: %', v;
  end if;
  if v::text ~ '987662222' or v::text ~* 'knee' or (v -> 'member') ? 'phone' or (v -> 'member') ? 'email' or (v -> 'member') ? 'address' then
    raise exception 'Public invoice leaks member contact or health data: %', v;
  end if;
  if jsonb_array_length(v -> 'payments') <> 1 or (v -> 'payments' -> 0) ? 'reference' then raise exception 'Payment summary wrong'; end if;
  for i in 2..30 loop
    perform invoice_public_get((select val from t_wa where k = 'token'));
  end loop;
  perform test.wa_expect_error(format('select invoice_public_get(%L)', (select val from t_wa where k = 'token')), 'RATE_LIMITED', '31st read in an hour');
  perform test.wa_expect_error($q$select invoice_public_get('not-a-real-token')$q$, 'NOT_FOUND', 'malformed token');
  perform test.wa_expect_error(format('select invoice_public_get(%L)', repeat('A', 64)), 'NOT_FOUND', 'unknown token');
  perform test.wa_expect_error(format('select invoice_share_link_create(%L)', (select val from t_wa where k = 'inv2')), 'DENIED', 'anon create link');
  perform test.wa_expect_error($q$select whatsapp_queue_list('{}'::jsonb)$q$, 'DENIED', 'anon queue list');
  perform test.wa_expect_error($q$select whatsapp_queue_counts()$q$, 'DENIED', 'anon queue counts');
  perform test.wa_expect_error($q$select count(*) from invoice_share_links$q$, 'DENIED', 'anon table read');
end $$;
reset role;
do $$
begin
  if (select access_count from invoice_share_links where id = (select val from t_wa where k = 'link')::uuid) <> 30 then
    raise exception 'Access count not tracked';
  end if;
end $$;

-- Revoke and expiry -----------------------------------------------------------------
select test.login('12000000-0000-0000-0000-000000000005');
set local role authenticated;
do $$
begin
  perform test.wa_expect_error(format('select invoice_share_link_revoke(%L)', (select val from t_wa where k = 'link7')), 'NOT_FOUND', 'cross-gym revoke');
end $$;
reset role;
select test.login('12000000-0000-0000-0000-000000000001');
set local role authenticated;
do $$
begin
  perform invoice_share_link_revoke((select val from t_wa where k = 'link7')::uuid, 'Sent to the wrong number');
end $$;
reset role;
update invoice_share_links set created_at = now() - interval '40 days', expires_at = now() - interval '1 day'
where id = (select val from t_wa where k = 'link')::uuid;
update invoice_share_links set rl_window_start = null, rl_count = 0;
select test.logout();
set local role anon;
do $$
begin
  perform test.wa_expect_error(format('select invoice_public_get(%L)', (select val from t_wa where k = 'token7')), 'NOT_FOUND', 'revoked link');
  perform test.wa_expect_error(format('select invoice_public_get(%L)', (select val from t_wa where k = 'token')), 'NOT_FOUND', 'expired link');
end $$;

rollback;

-- ===== 10_4_imports tests =====
-- 10.4 Legacy import tests. One transaction, rolled back at the end.
begin;

create or replace function test.imp_expect(p_sql text, p_code text, p_label text)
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
grant execute on function test.imp_expect(text, text, text) to anon, authenticated, service_role;

create or replace function test.imp_count(p_sql text)
returns bigint
language plpgsql
security definer
as $$
declare v bigint;
begin
  execute p_sql into v;
  return v;
end;
$$;
grant execute on function test.imp_count(text) to authenticated;

create temp table imp_ids (k text primary key, id uuid);
grant all on imp_ids to authenticated, service_role, anon;

insert into auth.users (id, email) values
  ('a4000000-0000-0000-0000-000000000001', 'imp.owner@example.test'),
  ('a4000000-0000-0000-0000-000000000002', 'imp.staff@example.test'),
  ('a4000000-0000-0000-0000-000000000003', 'imp.staff.granted@example.test'),
  ('a4000000-0000-0000-0000-000000000004', 'imp.member@example.test'),
  ('a4000000-0000-0000-0000-000000000005', 'imp.other.owner@example.test'),
  ('a4000000-0000-0000-0000-000000000006', 'imp.admin.revoked@example.test');

insert into gyms (id, legal_name, display_name, address_line1, city, state, postal_code, phone, email) values
  ('b4000000-0000-0000-0000-000000000001', 'Import Gym LLP', 'Import Gym', 'One Road', 'Pune', 'MH', '411001', '+919800000001', 'imp@example.test'),
  ('b4000000-0000-0000-0000-000000000002', 'Other Gym LLP', 'Other Gym', 'Two Road', 'Pune', 'MH', '411002', '+919800000002', 'other@example.test');

insert into profiles (id, gym_id, email, display_name, account_status) values
  ('a4000000-0000-0000-0000-000000000001', 'b4000000-0000-0000-0000-000000000001', 'imp.owner@example.test', 'Owner', 'active'),
  ('a4000000-0000-0000-0000-000000000002', 'b4000000-0000-0000-0000-000000000001', 'imp.staff@example.test', 'Staff', 'active'),
  ('a4000000-0000-0000-0000-000000000003', 'b4000000-0000-0000-0000-000000000001', 'imp.staff.granted@example.test', 'Staff Granted', 'active'),
  ('a4000000-0000-0000-0000-000000000004', 'b4000000-0000-0000-0000-000000000001', 'imp.member@example.test', 'Member', 'active'),
  ('a4000000-0000-0000-0000-000000000005', 'b4000000-0000-0000-0000-000000000002', 'imp.other.owner@example.test', 'Other Owner', 'active'),
  ('a4000000-0000-0000-0000-000000000006', 'b4000000-0000-0000-0000-000000000001', 'imp.admin.revoked@example.test', 'Admin Revoked', 'active');

insert into user_roles (user_id, gym_id, role, permissions) values
  ('a4000000-0000-0000-0000-000000000001', 'b4000000-0000-0000-0000-000000000001', 'admin', '{}'),
  ('a4000000-0000-0000-0000-000000000002', 'b4000000-0000-0000-0000-000000000001', 'staff', '{}'),
  ('a4000000-0000-0000-0000-000000000003', 'b4000000-0000-0000-0000-000000000001', 'staff', '{"import_data": true}'),
  ('a4000000-0000-0000-0000-000000000004', 'b4000000-0000-0000-0000-000000000001', 'member', '{}'),
  ('a4000000-0000-0000-0000-000000000005', 'b4000000-0000-0000-0000-000000000002', 'admin', '{}'),
  ('a4000000-0000-0000-0000-000000000006', 'b4000000-0000-0000-0000-000000000001', 'admin', '{"import_data": false}');

insert into members (id, gym_id, member_code, auth_user_id, full_name, phone, emergency_contact_name, emergency_contact_phone, joined_on, status) values
  ('c4000000-0000-0000-0000-000000000001', 'b4000000-0000-0000-0000-000000000001', 'RG-2026-0001', 'a4000000-0000-0000-0000-000000000004',
   'Existing Member', '+919811111111', 'Kin', '+919811111112', current_date, 'active');

insert into membership_plans (id, gym_id, name, plan_type, duration_months, price_minor, grace_days) values
  ('d4000000-0000-0000-0000-000000000001', 'b4000000-0000-0000-0000-000000000001', 'Monthly', 'monthly', 1, 100000, 0);
insert into membership_plans (id, gym_id, name, plan_type, duration_months, price_minor, is_active) values
  ('d4000000-0000-0000-0000-000000000002', 'b4000000-0000-0000-0000-000000000001', 'Old Yearly', 'yearly', 12, 900000, false);

-- ---------------------------------------------------------------------------
-- Permissions: anon, member, staff without grant, admin with grant revoked,
-- staff with grant, owner.
-- ---------------------------------------------------------------------------
select test.login('a4000000-0000-0000-0000-000000000004');
set local role anon;
do $$
begin
  perform test.imp_expect($q$select import_validate('members', '[{"full_name":"A B","phone":"9822222222"}]')$q$, 'DENIED', 'anon validate');
  perform test.imp_expect($q$select import_batches_list()$q$, 'DENIED', 'anon list');
end $$;
reset role;

select test.login('a4000000-0000-0000-0000-000000000004');
set local role authenticated;
do $$
begin
  perform test.imp_expect($q$select import_validate('members', '[{"full_name":"A B","phone":"9822222222"}]')$q$, 'FORBIDDEN', 'member validate');
  perform test.imp_expect($q$select import_commit('members', '[{"full_name":"A B","phone":"9822222222"}]', 'x')$q$, 'FORBIDDEN', 'member commit');
  perform test.imp_expect($q$select import_batches_list()$q$, 'FORBIDDEN', 'member list');
  if has_table_privilege('authenticated', 'public.import_batches', 'select') then
    raise exception 'import_batches must not be directly readable';
  end if;
end $$;
reset role;

select test.login('a4000000-0000-0000-0000-000000000002');
set local role authenticated;
do $$
begin
  perform test.imp_expect($q$select import_validate('members', '[{"full_name":"A B","phone":"9822222222"}]')$q$, 'FORBIDDEN', 'staff validate');
  perform test.imp_expect($q$select import_batch_undo(gen_random_uuid(), 'because')$q$, 'FORBIDDEN', 'staff undo');
end $$;
reset role;

select test.login('a4000000-0000-0000-0000-000000000006');
set local role authenticated;
do $$
begin
  perform test.imp_expect($q$select import_validate('members', '[{"full_name":"A B","phone":"9822222222"}]')$q$, 'FORBIDDEN', 'admin with import_data=false');
end $$;
reset role;

select test.login('a4000000-0000-0000-0000-000000000003');
set local role authenticated;
do $$
declare v jsonb;
begin
  v := import_validate('members', '[{"full_name":"Granted Check","phone":"9822222222"}]');
  if not (v -> 0 ->> 'ok')::boolean then raise exception 'Staff granted import_data should validate: %', v; end if;
end $$;
reset role;

-- ---------------------------------------------------------------------------
-- Members: validation, duplicates, all-or-nothing commit, codes, consent.
-- ---------------------------------------------------------------------------
select test.login('a4000000-0000-0000-0000-000000000001');
set local role authenticated;
do $$
declare
  v jsonb;
  v_rows jsonb := jsonb_build_array(
    jsonb_build_object('row', 2, 'member_code', 'OLD-17', 'full_name', 'Legacy Code', 'phone', '+91 98222 22221', 'joined_on', '15/06/2023', 'email', 'legacy@example.test'),
    jsonb_build_object('row', 3, 'member_code', 'rg-2023-0042', 'full_name', 'App Format Code', 'phone', '98222-22222', 'joined_on', '2023-07-01', 'whatsapp_consent', 'yes', 'payment_reminders_consent', 'yes'),
    jsonb_build_object('row', 4, 'full_name', 'Same Phone', 'phone', '9822222222'),
    jsonb_build_object('row', 5, 'full_name', 'Bad Phone', 'phone', '12345'),
    jsonb_build_object('row', 6, 'full_name', 'Existing By Phone', 'phone', '9811111111'),
    jsonb_build_object('row', 7, 'full_name', 'Bad Date', 'phone', '9822222223', 'joined_on', '31/02/2023'),
    jsonb_build_object('row', 8, 'full_name', 'Existing By Code', 'phone', '9822222224', 'member_code', 'RG-2026-0001')
  );
  v_before integer;
begin
  v := import_validate('members', v_rows);
  if jsonb_array_length(v) <> 7 then raise exception 'One result per row expected: %', v; end if;
  if not (v -> 0 ->> 'ok')::boolean or not (v -> 1 ->> 'ok')::boolean then raise exception 'Valid rows flagged: %', v; end if;
  if (v -> 2 ->> 'ok')::boolean or (v -> 2 -> 'errors' ->> 0) not like 'Same mobile number as row 3%' then
    raise exception 'In-file duplicate not detected: %', v -> 2;
  end if;
  if (v -> 3 ->> 'ok')::boolean then raise exception 'Invalid phone accepted'; end if;
  if not (v -> 4 ->> 'ok')::boolean or v -> 4 ->> 'action' <> 'skip' or v -> 4 -> 'match' ->> 'by' <> 'phone' then
    raise exception 'DB duplicate by phone should be a skip: %', v -> 4;
  end if;
  if (v -> 5 ->> 'ok')::boolean then raise exception 'Impossible date accepted'; end if;
  if v -> 6 ->> 'action' <> 'skip' or v -> 6 -> 'match' ->> 'by' <> 'member_code' then
    raise exception 'DB duplicate by member code should be a skip: %', v -> 6;
  end if;
  if (v -> 0 ->> 'row')::integer <> 2 then raise exception 'Row numbers must be echoed'; end if;

  -- All-or-nothing: any error aborts the whole call.
  v_before := test.imp_count('select count(*) from members');
  perform test.imp_expect(format('select import_commit(%L, %L::jsonb, %L)', 'members', v_rows, 'bad file'), 'VALIDATION', 'commit with errors');
  if test.imp_count('select count(*) from members') <> v_before then raise exception 'Failed commit must not insert members'; end if;

  v := import_commit('members', jsonb_build_array(v_rows -> 0, v_rows -> 1, v_rows -> 4, v_rows -> 6), 'members.csv');
  if (v ->> 'inserted')::integer <> 2 or (v ->> 'skipped')::integer <> 2 then raise exception 'Unexpected commit counts: %', v; end if;
  insert into imp_ids values ('members_batch', (v ->> 'batch_id')::uuid);

  -- Re-uploading the same file is harmless.
  v := import_commit('members', jsonb_build_array(v_rows -> 0, v_rows -> 1), 'members.csv again');
  if (v ->> 'inserted')::integer <> 0 or (v ->> 'skipped')::integer <> 2 then raise exception 'Re-upload should skip: %', v; end if;
  insert into imp_ids values ('empty_batch', (v ->> 'batch_id')::uuid);
end $$;
reset role;

do $$
declare
  v_legacy members;
  v_app members;
begin
  select * into v_legacy from members where phone = '+919822222221';
  select * into v_app from members where phone = '+919822222222';
  if v_legacy.source <> 'import' or v_legacy.legacy_member_code <> 'OLD-17' or v_legacy.member_code !~ '^RG-2023-[0-9]{4}$' then
    raise exception 'Legacy code must be kept aside and a new code issued: % %', v_legacy.member_code, v_legacy.legacy_member_code;
  end if;
  if v_app.member_code <> 'RG-2023-0042' or v_app.legacy_member_code is not null then
    raise exception 'App-format legacy code must be kept: %', v_app.member_code;
  end if;
  if (select last_value from document_counters where gym_id = 'b4000000-0000-0000-0000-000000000001' and counter_type = 'member' and period_key = '2023') < 42 then
    raise exception 'Member counter must move past an imported app-format code';
  end if;
  if v_legacy.status <> 'enquiry' or v_legacy.joined_on <> date '2023-06-15' then raise exception 'Imported member defaults wrong'; end if;
  if exists (select 1 from notification_preferences where member_id = v_legacy.id
             and (whatsapp_enabled or email_enabled or service_updates or payment_reminders or rejoining_marketing)) then
    raise exception 'Consent must default OFF for imported members';
  end if;
  if not exists (select 1 from notification_preferences where member_id = v_app.id and whatsapp_enabled and payment_reminders
                 and not service_updates and not rejoining_marketing) then
    raise exception 'Explicit consent columns must be honoured (marketing never)';
  end if;
  if (select count(*) from consent_records where subject_id = v_legacy.id and source = 'legacy_import') <> 5 then
    raise exception 'Consent evidence must be recorded for imported members';
  end if;
  if exists (select 1 from notification_outbox where member_id in (v_legacy.id, v_app.id)) then
    raise exception 'Imports must not queue welcome messages';
  end if;
  if not exists (select 1 from audit_logs where action = 'member.imported' and entity_id = v_legacy.id) then
    raise exception 'Imported members must be audited';
  end if;
  if not exists (select 1 from audit_logs where action = 'import.committed' and entity_id = (select id from imp_ids where k = 'members_batch')) then
    raise exception 'Import batches must be audited';
  end if;
  insert into imp_ids values ('m_legacy', v_legacy.id), ('m_app', v_app.id);
end $$;

-- Other gym: tenant isolation.
select test.login('a4000000-0000-0000-0000-000000000005');
set local role authenticated;
do $$
declare v jsonb;
begin
  v := import_validate('memberships', '[{"member_code":"RG-2023-0042","plan":"Monthly","start_date":"2024-01-01"}]');
  if (v -> 0 ->> 'ok')::boolean then raise exception 'Other gym resolved a foreign member'; end if;
  if jsonb_array_length(import_batches_list()) <> 0 then raise exception 'Other gym sees foreign batches'; end if;
  perform test.imp_expect(format('select import_batch_undo(%L, %L)', (select id from imp_ids where k = 'members_batch'), 'cross tenant'), 'NOT_FOUND', 'cross-tenant undo');
end $$;
reset role;

-- ---------------------------------------------------------------------------
-- Memberships
-- ---------------------------------------------------------------------------
select test.login('a4000000-0000-0000-0000-000000000001');
set local role authenticated;
do $$
declare
  v jsonb;
  v_start date := current_date - 25;
  v_rows jsonb;
begin
  v_rows := jsonb_build_array(
    -- past expired cycle for the legacy member (only membership -> reminder guard test)
    jsonb_build_object('row', 2, 'member_code', 'OLD-17', 'plan', 'monthly', 'start_date', '01/01/2024', 'end_date', '31/01/2024', 'price', '₹1,000', 'paid', '1000'),
    -- current cycle for the app-format member, expiring in 4 days
    jsonb_build_object('row', 3, 'phone', '9822222222', 'plan', 'Monthly', 'start_date', to_char(v_start, 'DD/MM/YYYY'),
      'end_date', to_char(current_date + 4, 'YYYY-MM-DD'), 'price', '1,000.00', 'discount', '100'),
    jsonb_build_object('row', 4, 'phone', '9822222222', 'plan', 'Monthly', 'start_date', to_char(current_date - 5, 'YYYY-MM-DD')),
    jsonb_build_object('row', 5, 'member_code', 'RG-2023-0042', 'plan', 'Platinum', 'start_date', '2022-01-01'),
    jsonb_build_object('row', 6, 'member_code', 'NOPE-1', 'plan', 'Monthly', 'start_date', '2022-01-01'),
    jsonb_build_object('row', 7, 'member_code', 'RG-2023-0042', 'plan', 'Old Yearly', 'start_date', '2020-01-01', 'end_date', '2020-12-31')
  );
  v := import_validate('memberships', v_rows);
  if not (v -> 0 ->> 'ok')::boolean or not (v -> 1 ->> 'ok')::boolean or not (v -> 5 ->> 'ok')::boolean then
    raise exception 'Valid membership rows flagged: %', v;
  end if;
  if (v -> 2 ->> 'ok')::boolean then raise exception 'In-file overlap not detected: %', v -> 2; end if;
  if (v -> 3 ->> 'ok')::boolean or (v -> 3 -> 'errors' ->> 0) not like 'Unknown plan%' then raise exception 'Unknown plan not detected: %', v -> 3; end if;
  if (v -> 4 ->> 'ok')::boolean then raise exception 'Unknown member not detected'; end if;
  if jsonb_array_length(v -> 5 -> 'warnings') = 0 then raise exception 'Inactive plan should warn'; end if;

  v := import_commit('memberships', jsonb_build_array(v_rows -> 0, v_rows -> 1, v_rows -> 5), 'memberships.csv');
  if (v ->> 'inserted')::integer <> 3 then raise exception 'Membership commit failed: %', v; end if;
  insert into imp_ids values ('ms_batch', (v ->> 'batch_id')::uuid);

  -- Overlap against the database is an error; the identical row is a skip.
  v := import_validate('memberships', jsonb_build_array(v_rows -> 1, v_rows -> 2));
  if v -> 0 ->> 'action' <> 'skip' or (v -> 1 ->> 'ok')::boolean then raise exception 'DB duplicate/overlap rules wrong: %', v; end if;
end $$;
reset role;

do $$
declare
  v_past memberships;
  v_cur memberships;
begin
  select * into v_past from memberships where member_id = (select id from imp_ids where k = 'm_legacy');
  select * into v_cur from memberships where member_id = (select id from imp_ids where k = 'm_app') and end_date = current_date + 4;
  if v_past.status <> 'expired' or v_past.source <> 'import' or v_past.legacy_paid_minor <> 100000 then
    raise exception 'Past imported membership wrong: % % %', v_past.status, v_past.source, v_past.legacy_paid_minor;
  end if;
  if v_cur.status <> 'expiring_soon' or v_cur.total_minor <> 90000 or v_cur.discount_minor <> 10000 then
    raise exception 'Current imported membership wrong: % %', v_cur.status, v_cur.total_minor;
  end if;
  if (select status from members where id = (select id from imp_ids where k = 'm_legacy')) <> 'expired' then
    raise exception 'Member status must be derived after importing memberships';
  end if;
  if (select status from members where id = (select id from imp_ids where k = 'm_app')) <> 'expiring_soon' then
    raise exception 'Member with a current imported membership must be expiring_soon';
  end if;
  if exists (select 1 from invoices where membership_id in (v_past.id, v_cur.id)) then
    raise exception 'Membership import must not issue invoices';
  end if;
  insert into imp_ids values ('ms_past', v_past.id), ('ms_cur', v_cur.id);
end $$;

-- ---------------------------------------------------------------------------
-- Invoices: original numbers, collisions, FY counter bump.
-- ---------------------------------------------------------------------------
select test.login('a4000000-0000-0000-0000-000000000001');
set local role authenticated;
do $$
declare
  v jsonb;
  v_fy text := financial_year_for(business_today());
  v_rows jsonb;
begin
  v_rows := jsonb_build_array(
    jsonb_build_object('row', 2, 'invoice_no', 'RG/' || v_fy || '/00077', 'invoice_date', to_char(current_date - 25, 'DD/MM/YYYY'),
      'phone', '9822222222', 'total', '900', 'status', 'issued'),
    jsonb_build_object('row', 3, 'invoice_no', 'INV-001', 'invoice_date', '05/01/2024', 'member_code', 'OLD-17',
      'membership_start_date', '01/01/2024', 'total', '1000'),
    jsonb_build_object('row', 4, 'invoice_no', 'INV-001', 'invoice_date', '05/01/2024', 'member_code', 'OLD-17', 'total', '1000'),
    jsonb_build_object('row', 5, 'invoice_no', 'INV-002', 'invoice_date', '05/01/2024', 'member_code', 'OLD-17', 'total', '1000', 'taxable', '800', 'tax', '100'),
    jsonb_build_object('row', 6, 'invoice_no', 'INV-003', 'invoice_date', '05/01/2024', 'member_code', 'OLD-17', 'total', '1000', 'status', 'weird'),
    jsonb_build_object('row', 7, 'invoice_no', 'INV-004', 'invoice_date', to_char(current_date + 3, 'YYYY-MM-DD'), 'member_code', 'OLD-17', 'total', '1000'),
    jsonb_build_object('row', 8, 'invoice_no', 'INV-OLD-C', 'invoice_date', '2020-02-01', 'member_code', 'RG-2023-0042',
      'membership_start_date', '2020-01-01', 'total', '9000', 'status', 'cancelled')
  );
  v := import_validate('invoices', v_rows);
  if not (v -> 0 ->> 'ok')::boolean or not (v -> 1 ->> 'ok')::boolean or not (v -> 6 ->> 'ok')::boolean then
    raise exception 'Valid invoice rows flagged: %', v;
  end if;
  if not exists (select 1 from jsonb_array_elements_text(v -> 0 -> 'warnings') w where w like '%counter will move past%') then
    raise exception 'App-format number should warn about the counter bump: %', v -> 0;
  end if;
  if (v -> 2 ->> 'ok')::boolean then raise exception 'In-file duplicate invoice number not detected'; end if;
  if (v -> 3 ->> 'ok')::boolean then raise exception 'Totals mismatch not detected'; end if;
  if (v -> 4 ->> 'ok')::boolean then raise exception 'Unknown status not detected'; end if;
  if (v -> 5 ->> 'ok')::boolean then raise exception 'Future invoice date not detected'; end if;

  v := import_commit('invoices', jsonb_build_array(v_rows -> 0, v_rows -> 1, v_rows -> 6), 'invoices.csv');
  if (v ->> 'inserted')::integer <> 3 then raise exception 'Invoice commit failed: %', v; end if;
  insert into imp_ids values ('inv_batch', (v ->> 'batch_id')::uuid);

  -- Re-upload: same invoice is skipped; a different invoice reusing the number collides.
  v := import_validate('invoices', jsonb_build_array(v_rows -> 1,
    jsonb_build_object('row', 9, 'invoice_no', 'inv-001', 'invoice_date', '06/01/2024', 'member_code', 'OLD-17', 'total', '500')));
  if v -> 0 ->> 'action' <> 'skip' then raise exception 'Identical re-import should skip: %', v -> 0; end if;
  if (v -> 1 ->> 'ok')::boolean or not exists (select 1 from jsonb_array_elements_text(v -> 1 -> 'errors') e where e like '%already used in the app%') then raise exception 'Number collision not detected: %', v -> 1; end if;
end $$;
reset role;

do $$
declare
  v_fy text := financial_year_for(business_today());
  v_inv invoices;
  v_cancelled invoices;
  v_new invoices;
  v_ms memberships;
begin
  select * into v_inv from invoices where invoice_no = 'RG/' || v_fy || '/00077';
  if v_inv.source <> 'import' or v_inv.status <> 'finalised' or v_inv.balance_minor <> 90000
     or v_inv.membership_id <> (select id from imp_ids where k = 'ms_cur') then
    raise exception 'Imported invoice fields wrong: %', to_jsonb(v_inv);
  end if;
  select * into v_cancelled from invoices where invoice_no = 'INV-OLD-C';
  if v_cancelled.status <> 'cancelled' or v_cancelled.balance_minor <> 0 then raise exception 'Cancelled invoice import wrong'; end if;
  if (select last_value from document_counters where gym_id = 'b4000000-0000-0000-0000-000000000001'
        and counter_type = 'invoice' and period_key = v_fy) < 77 then
    raise exception 'FY invoice counter must move past an imported app-format number';
  end if;
  if exists (select 1 from notification_outbox where category = 'invoice_ready' and membership_id = v_inv.membership_id) then
    raise exception 'Imported invoices must not queue invoice messages';
  end if;
  insert into imp_ids values ('inv_cur', v_inv.id);

  -- The app's next invoice in this FY never collides with the imported number.
  perform test.login('a4000000-0000-0000-0000-000000000001');
  insert into memberships (gym_id, member_id, plan_id, plan_name_snapshot, start_date, end_date, due_date, price_minor, total_minor, status)
  values ('b4000000-0000-0000-0000-000000000001', 'c4000000-0000-0000-0000-000000000001', 'd4000000-0000-0000-0000-000000000001',
    'Monthly', current_date, current_date + 29, current_date, 100000, 100000, 'active') returning * into v_ms;
  v_new := invoice_finalize(v_ms.id, business_today());
  if v_new.invoice_no <> 'RG/' || v_fy || '/00078' then
    raise exception 'App invoice numbering must continue after the imported number, got %', v_new.invoice_no;
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- Payments
-- ---------------------------------------------------------------------------
select test.login('a4000000-0000-0000-0000-000000000001');
set local role authenticated;
do $$
declare
  v jsonb;
  v_rows jsonb;
begin
  v_rows := jsonb_build_array(
    jsonb_build_object('row', 2, 'phone', '9822222222', 'payment_date', to_char(current_date - 20, 'DD/MM/YYYY'), 'amount', '₹500', 'mode', 'GPay', 'reference', '123456789012'),
    jsonb_build_object('row', 3, 'phone', '9822222222', 'payment_date', to_char(current_date - 19, 'DD/MM/YYYY'), 'amount', '300', 'mode', 'cash'),
    jsonb_build_object('row', 4, 'phone', '9822222222', 'payment_date', to_char(current_date - 18, 'DD/MM/YYYY'), 'amount', '200', 'mode', 'cash'),
    jsonb_build_object('row', 5, 'member_code', 'OLD-17', 'payment_date', '2024-01-05', 'amount', '1000', 'mode', 'bank transfer'),
    jsonb_build_object('row', 6, 'member_code', 'OLD-17', 'payment_date', '2024-01-05', 'amount', '10', 'mode', 'cheque', 'invoice_no', 'INV-OLD-C'),
    jsonb_build_object('row', 7, 'member_code', 'OLD-17', 'payment_date', '2024-01-05', 'amount', '10', 'mode', 'barter')
  );
  v := import_validate('payments', v_rows);
  if not (v -> 0 ->> 'ok')::boolean or not (v -> 1 ->> 'ok')::boolean or not (v -> 3 ->> 'ok')::boolean then
    raise exception 'Valid payment rows flagged: %', v;
  end if;
  if (v -> 2 ->> 'ok')::boolean or (v -> 2 -> 'errors' ->> 0) not like '%still due%' then
    raise exception 'Running balance across rows not enforced: %', v -> 2;
  end if;
  if jsonb_array_length(v -> 3 -> 'warnings') = 0 then raise exception 'Missing reference should warn'; end if;
  if (v -> 4 ->> 'ok')::boolean then raise exception 'Payment to a cancelled invoice accepted'; end if;
  if (v -> 5 ->> 'ok')::boolean then raise exception 'Unknown mode accepted'; end if;

  v := import_commit('payments', jsonb_build_array(v_rows -> 0, v_rows -> 1, v_rows -> 3), 'payments.csv');
  if (v ->> 'inserted')::integer <> 3 then raise exception 'Payment commit failed: %', v; end if;
  insert into imp_ids values ('pay_batch', (v ->> 'batch_id')::uuid);

  v := import_validate('payments', jsonb_build_array(v_rows -> 0));
  if v -> 0 ->> 'action' <> 'skip' then raise exception 'Re-imported payment should skip: %', v -> 0; end if;
end $$;
reset role;

do $$
begin
  if (select balance_minor from invoices where id = (select id from imp_ids where k = 'inv_cur')) <> 10000
     or (select amount_paid_minor from invoices where id = (select id from imp_ids where k = 'inv_cur')) <> 80000 then
    raise exception 'Invoice balance must reflect imported payments';
  end if;
  if (select balance_minor from invoices where invoice_no = 'INV-001') <> 0 then raise exception 'Settled imported invoice must have zero balance'; end if;
  if exists (select 1 from payments where import_batch_id = (select id from imp_ids where k = 'pay_batch') and (receipt_no is not null or source <> 'import')) then
    raise exception 'Imported payments must not consume receipt numbers';
  end if;
  if exists (select 1 from payments where reference = 'LEGACY-NO-REF' and mode <> 'bank_transfer') then raise exception 'Mode alias wrong'; end if;
  if exists (select 1 from notification_outbox where category = 'payment_receipt'
             and member_id in (select id from imp_ids where k in ('m_legacy', 'm_app'))) then
    raise exception 'Imported payments must not queue receipts';
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- Undo rules
-- ---------------------------------------------------------------------------
select test.login('a4000000-0000-0000-0000-000000000001');
set local role authenticated;
do $$
declare
  v jsonb;
  v_list jsonb;
  v_entry jsonb;
begin
  perform test.imp_expect(format('select import_batch_undo(%L, %L)', (select id from imp_ids where k = 'inv_batch'), 'wrong file'), 'CONFLICT', 'undo invoices with payments');
  perform test.imp_expect(format('select import_batch_undo(%L, %L)', (select id from imp_ids where k = 'members_batch'), 'wrong file'), 'CONFLICT', 'undo members with memberships');
  perform test.imp_expect(format('select import_batch_undo(%L, %L)', (select id from imp_ids where k = 'pay_batch'), 'no'), 'VALIDATION', 'undo needs reason');

  v_list := import_batches_list();
  select e into v_entry from jsonb_array_elements(v_list) e where e ->> 'id' = (select id from imp_ids where k = 'inv_batch')::text;
  if (v_entry ->> 'can_undo')::boolean or v_entry ->> 'undo_blocker' is null then raise exception 'List must explain blocked undo: %', v_entry; end if;

  v := import_batch_undo((select id from imp_ids where k = 'pay_batch'), 'Wrong payments file');
  if v ->> 'undone_at' is null then raise exception 'Undo did not mark the batch'; end if;
  perform test.imp_expect(format('select import_batch_undo(%L, %L)', (select id from imp_ids where k = 'pay_batch'), 'again please'), 'CONFLICT', 'double undo');

  perform import_batch_undo((select id from imp_ids where k = 'inv_batch'), 'Wrong invoices file');
  perform import_batch_undo((select id from imp_ids where k = 'empty_batch'), 'Nothing in it');
end $$;
reset role;

do $$
declare v_fy text := financial_year_for(business_today());
begin
  if exists (select 1 from payments where import_batch_id = (select id from imp_ids where k = 'pay_batch')) then
    raise exception 'Payments undo left rows behind';
  end if;
  if exists (select 1 from invoices where source = 'import') then raise exception 'Invoices undo left rows behind'; end if;
  if (select last_value from document_counters where gym_id = 'b4000000-0000-0000-0000-000000000001'
        and counter_type = 'invoice' and period_key = v_fy) < 78 then
    raise exception 'Undo must never wind the invoice counter back';
  end if;
  if not exists (select 1 from audit_logs where action = 'import.undone' and entity_id = (select id from imp_ids where k = 'pay_batch')) then
    raise exception 'Undo must be audited';
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- Reminders: no reminders for past trigger dates of imported cycles; normal
-- reminders for current/future expiries.
-- ---------------------------------------------------------------------------
update notification_templates set is_active = true where gym_id = 'b4000000-0000-0000-0000-000000000001' and channel = 'whatsapp';
update notification_preferences set whatsapp_enabled = true, service_updates = true, payment_reminders = true, rejoining_marketing = true
where member_id in (select id from imp_ids where k in ('m_legacy', 'm_app'));

select test.login_service();
set local role service_role;
do $$
declare
  v_past uuid := (select id from imp_ids where k = 'ms_past');
  v_cur uuid := (select id from imp_ids where k = 'ms_cur');
begin
  -- Backfill run on the old expiry date: the imported past cycle stays silent.
  perform reminder_schedule(date '2024-01-31');
  perform reminder_schedule(date '2024-01-27');
  perform reminder_schedule(date '2024-02-07');
  if exists (select 1 from notification_outbox where membership_id = v_past) then
    raise exception 'Imported past cycle produced reminders for dates before the import';
  end if;
  -- Today: four days before the imported current expiry -> normal reminder.
  perform reminder_schedule(current_date);
  if not exists (select 1 from notification_outbox where membership_id = v_cur and category = 'membership_due_4d' and channel = 'whatsapp') then
    raise exception 'Current imported membership must receive the normal 4-day reminder';
  end if;
  -- Future expiry day also fires normally.
  perform reminder_schedule(current_date + 4);
  if not exists (select 1 from notification_outbox where membership_id = v_cur and category = 'membership_expired') then
    raise exception 'Current imported membership must receive its expiry notice';
  end if;
  -- Status refresh treats imported memberships like any other.
  perform membership_status_refresh(current_date + 10);
  if (select status from memberships where id = v_cur) <> 'expired' then
    raise exception 'Status refresh must expire imported memberships normally';
  end if;
end $$;
reset role;

-- Direct guard check: a scheduler-style row anchored before the import date is dropped.
do $$
begin
  insert into notification_outbox (gym_id, member_id, membership_id, category, channel, template_key, scheduled_at,
    cycle_key, idempotency_key, anchor_kind, anchor_date)
  values ('b4000000-0000-0000-0000-000000000001', (select id from imp_ids where k = 'm_legacy'), (select id from imp_ids where k = 'ms_past'),
    'membership_expired', 'whatsapp', 'whatsapp_membership_expired', now(), 'x', 'imp-guard-test', 'expiry', date '2024-01-31');
  if exists (select 1 from notification_outbox where idempotency_key = 'imp-guard-test') then
    raise exception 'Guard must drop reminders anchored before the import date';
  end if;
end $$;

-- Undo memberships (only scheduled/cancelled reminders exist? sent ones block).
select test.login('a4000000-0000-0000-0000-000000000001');
set local role authenticated;
do $$
begin
  perform import_batch_undo((select id from imp_ids where k = 'ms_batch'), 'Wrong memberships file');
  if test.imp_count($q$select count(*) from memberships where source = 'import'$q$) > 0 then raise exception 'Memberships undo left rows'; end if;
  if test.imp_count($q$select count(*) from members m join imp_ids i on i.id = m.id and i.k = 'm_legacy' where m.status = 'enquiry'$q$) <> 1 then
    raise exception 'Member status must be re-derived after memberships undo';
  end if;
  perform import_batch_undo((select id from imp_ids where k = 'members_batch'), 'Wrong members file');
  if test.imp_count($q$select count(*) from members where source = 'import'$q$) > 0 then raise exception 'Members undo left rows'; end if;
  if test.imp_count($q$select count(*) from consent_records where source = 'legacy_import'$q$) > 0 then raise exception 'Import consent rows left behind'; end if;
end $$;
reset role;

rollback;

-- ===== 10_5_performance tests =====
-- 10.5 performance + security assertions. Run after master + all v2 sections.
-- Each part runs in its own transaction and is rolled back.

-- ===========================================================================
-- Part 1: catalogue checks (privileges, RLS, search_path, policies)
-- ===========================================================================
begin;
do $$
declare
  v_anon_allow text[] := array[
    'auth_login_failure_record(text, text)',
    'invoice_public_get(text)',
    'public_site_profile(uuid)'
  ];
  -- Every function the browser (authenticated JWT) may execute. A new RPC must
  -- be added here deliberately; anything internal must be revoked instead.
  v_auth_allow text[] := array[
    'business_today()',
    'current_gym_id()',
    'assert_admin()',
    'assert_staff_or_admin()',
    'current_member_id()',
    'attendance_today()',
    'app_error(text, text, jsonb)',
    'member_portal_privacy_submit(text, text)',
    'assert_manage_coupons()',
    'membership_set_hold(uuid, boolean, text)',
    'settings_gym()',
    'financial_year_for(date)',
    'members_list(jsonb)',
    'current_profile()',
    'invoice_finalize(uuid, date)',
    'task_update_status(uuid, task_status)',
    'attendance_check_in()',
    'current_staff_profile()',
    'staff_deactivate(uuid, text)',
    'attendance_correct(uuid, text, text, attendance_status, text)',
    'task_list(jsonb)',
    'member_portal_payments()',
    'member_portal_notifications()',
    'member_portal_history()',
    'notification_attempts(uuid)',
    'require_current_member()',
    'notification_templates_list()',
    'reminder_rules_list()',
    'attendance_exceptions(date)',
    'member_portal_support_request(text, text)',
    'gstin_is_valid(text)',
    'attendance_my_summary(text)',
    'membership_get(uuid)',
    'invoice_adjustment_create(uuid, invoice_adjustment_type, integer, text)',
    'security_events_list(jsonb)',
    'privacy_requests_list(jsonb)',
    'member_note_archive(uuid, text)',
    'report_export_log(text, jsonb, integer, text)',
    'format_inr(bigint)',
    'attendance_corrections_list(uuid)',
    'notifications_list(jsonb)',
    'effective_membership_status(date, date, integer, integer, date, date, boolean, boolean, date)',
    'coupons_list(jsonb)',
    'current_role_name()',
    'upi_pending_count()',
    'whatsapp_queue_skip(uuid, text)',
    'invoice_share_links_list(uuid)',
    'import_validate(text, jsonb)',
    'attendance_check_out()',
    'attendance_settings_save(jsonb)',
    'notification_pause(uuid, date, text)',
    'notification_paused_members()',
    'invoice_get(uuid)',
    'health_declaration_flag(uuid, text)',
    'health_access_log_list(uuid)',
    'invoice_share_link_create(uuid, integer)',
    'invoice_payments(uuid)',
    'normalise_phone(text)',
    'member_update(uuid, jsonb)',
    'member_note_add(uuid, text, text)',
    'member_portal_privacy_requests()',
    'health_declaration_mark_reviewed(uuid, text)',
    'auth_login_failure_record(text, text)',
    'notification_retry(uuid)',
    'member_create(jsonb)',
    'task_reschedule(uuid, date, text)',
    'membership_create(jsonb)',
    'attendance_history(uuid, date, date)',
    'is_service_role()',
    'receipt_get(uuid)',
    'whatsapp_message_for_invoice(uuid, text)',
    'upi_order_submit_utr(uuid, text)',
    'settings_audit(jsonb)',
    'member_get(uuid)',
    'invoice_public_get(text)',
    'member_notes_list(uuid, boolean)',
    'notification_template_save(jsonb)',
    'members_duplicates(text, uuid)',
    'privacy_request_create(uuid, text, text)',
    'is_staff()',
    'coupon_set_active(uuid, boolean, text)',
    'whatsapp_queue_counts()',
    'notification_cancel(uuid, text)',
    'payments_review_queue()',
    'invoice_cancel(uuid, text)',
    'reminder_schedule(date)',
    'user_role_update_permissions(uuid, jsonb, text)',
    'report_run(text, jsonb)',
    'notification_resume(uuid)',
    'payments_list(jsonb)',
    'member_deactivate(uuid, text)',
    'is_member()',
    'attendance_record_create_manual(uuid, date, attendance_status, text, text, text)',
    'member_portal_request_renewal(text)',
    'attendance_daily(date)',
    'upi_order_reject(uuid, text)',
    'invoices_list(jsonb)',
    'memberships_for_member(uuid)',
    'reminder_rule_save(jsonb)',
    'has_health_access()',
    'upi_order_verify(uuid, text)',
    'coupon_save(jsonb)',
    'health_declaration_submit(uuid, jsonb)',
    'member_portal_update_preferences(jsonb)',
    'dashboard_data()',
    'staff_create(jsonb)',
    'upi_orders_list(jsonb)',
    'settings_update(jsonb)',
    'staff_update(uuid, jsonb)',
    'attendance_settings_get()',
    'whatsapp_queue_mark_sent(uuid)',
    'plan_save(jsonb)',
    'import_commit(text, jsonb, text)',
    'whatsapp_queue_list(jsonb)',
    'is_admin()',
    'upi_order_cancel(uuid)',
    'privacy_request_resolve(uuid, text, text)',
    'membership_status_refresh(date)',
    'can_send_whatsapp()',
    'invoice_share_link_revoke(uuid, text)',
    'payment_record(jsonb)',
    'coupon_quote(text, uuid, uuid, text)',
    'member_portal_summary()',
    'payment_flag_dispute(uuid, text)',
    'upi_order_create(jsonb)',
    'upi_order_get(uuid)',
    'account_set_status(uuid, account_status, text, uuid)',
    'health_list(uuid)',
    'import_batches_list()',
    'has_app_permission(text)',
    'task_escalate(uuid, text)',
    'invoice_adjustments_list(jsonb)',
    'staff_member_summary(uuid)',
    'notification_preferences_save(uuid, jsonb)',
    'staff_list()',
    'plan_deactivate(uuid, text)',
    'import_batch_undo(uuid, text)',
    'integration_status()',
    'membership_extend(uuid, integer, text)',
    'membership_change_dates(uuid, jsonb)',
    -- 11.9 exercise timetable
    'timetable_list(jsonb)', 'timetable_save(jsonb)', 'timetable_duplicate(uuid, integer)', 'timetable_delete(uuid)',
    -- 11.12 preferred language (own profile only)
    'profile_set_language(text)',
    -- 11.10 BMI and body measurements (own member, or admin/staff with health access)
    'body_measurement_list(uuid)', 'body_measurement_latest(uuid)', 'body_measurement_save(uuid, jsonb)', 'body_measurement_delete(uuid)',
    -- 11.11 fitness goals (members: own goals; staff/admin: read-only list)
    'goal_my_list()', 'goal_save(uuid, jsonb)', 'goal_set_status(uuid, text)', 'goal_delete(uuid)',
    'goal_checkin_save(uuid, jsonb)', 'goal_checkin_delete(uuid)', 'goal_notifications_my()', 'goal_list_for_member(uuid)',
    -- 11.13 steps and water intake (members: own data only)
    'activity_my_range(date, date)', 'activity_log_steps(jsonb)', 'activity_add_water(date, integer)', 'activity_set_goals(integer, integer)',
    -- 11.14: logo and profile photos
    'admin_set_gym_logo(text)', 'admin_set_member_photo(uuid, text)', 'profile_set_my_photo(text)',
    -- 11.7 staff salary and payroll
    'staff_salary_list(uuid)', 'staff_salary_save(uuid, jsonb)',
    'salary_advance_list(uuid)', 'salary_advance_create(jsonb)', 'salary_advance_cancel(uuid, text)',
    'payroll_month(text)', 'payroll_generate(text, uuid)',
    'payslip_get(uuid)', 'payslip_my_list()', 'payslip_recalculate(uuid)',
    'payslip_item_add(uuid, jsonb)', 'payslip_item_remove(uuid)', 'payslip_set_override(uuid, numeric, text)',
    'payslip_finalise(uuid)', 'payslip_unfinalise(uuid, text)', 'payslip_mark_paid(uuid, jsonb)', 'payslip_discard(uuid, text)',
    'member_portal_update_profile(jsonb)',
    'public_site_url_is_valid(text)',
    'payment_reverse(uuid, text)',
    'membership_list(jsonb)',
    'task_create(jsonb)',
    'member_portal_invoices()',
    'app_bootstrap()',
    'user_role_update_permissions(uuid, jsonb)',
    'coupon_redemptions_list(uuid)',
    'payment_dispute_resolve(uuid, text, text)',
    'membership_renew(uuid, jsonb)',
    'notification_preferences_get(uuid)',
    'membership_freeze(uuid, date, date, text)',
    'attendance_monthly(text, uuid)',
    'member_merge(uuid, uuid, text)',
    'public_site_settings_save(jsonb)',
    'public_site_settings_get()',
    'public_site_profile(uuid)'
  ];
  v_bad text;
begin
  -- (functions owned by extensions, e.g. a test-only dblink, are excluded)
  -- anon: exactly the allow-list
  select string_agg(sig, ', ') into v_bad from (
    select p.proname || '(' || oidvectortypes(p.proargtypes) || ')' as sig
    from pg_proc p where p.pronamespace = 'public'::regnamespace and not exists (select 1 from pg_depend d where d.classid = 'pg_proc'::regclass and d.objid = p.oid and d.deptype = 'e')
      and has_function_privilege('anon', p.oid, 'execute')
  ) f where not (sig = any (v_anon_allow));
  if v_bad is not null then raise exception 'Functions executable by anon outside the allow-list: %', v_bad; end if;

  -- authenticated: nothing outside the allow-list ...
  select string_agg(sig, ', ') into v_bad from (
    select p.proname || '(' || oidvectortypes(p.proargtypes) || ')' as sig
    from pg_proc p where p.pronamespace = 'public'::regnamespace and not exists (select 1 from pg_depend d where d.classid = 'pg_proc'::regclass and d.objid = p.oid and d.deptype = 'e')
      and has_function_privilege('authenticated', p.oid, 'execute')
  ) f where not (sig = any (v_auth_allow));
  if v_bad is not null then
    raise exception 'Functions executable by authenticated but not in the 10.5 allow-list (add deliberately or revoke): %', v_bad;
  end if;
  -- ... and everything on it still callable (the app depends on these)
  select string_agg(sig, ', ') into v_bad from unnest(v_auth_allow) sig
  where to_regprocedure('public.' || sig) is null
     or not has_function_privilege('authenticated', to_regprocedure('public.' || sig), 'execute');
  if v_bad is not null then raise exception 'Allow-listed functions missing or not executable by authenticated: %', v_bad; end if;

  -- no trigger function or *_internal / *_base helper is executable by API roles
  select string_agg(p.oid::regprocedure::text, ', ') into v_bad
  from pg_proc p where p.pronamespace = 'public'::regnamespace and not exists (select 1 from pg_depend d where d.classid = 'pg_proc'::regclass and d.objid = p.oid and d.deptype = 'e')
    and (p.prorettype = 'trigger'::regtype or p.proname like '%\_internal' or p.proname like '%\_base')
    and (has_function_privilege('anon', p.oid, 'execute') or has_function_privilege('authenticated', p.oid, 'execute'));
  if v_bad is not null then raise exception 'Internal/trigger functions exposed to API roles: %', v_bad; end if;

  -- member-scoped SD helpers without tenant checks stay server-only
  if has_function_privilege('authenticated', 'public.member_outstanding(uuid)', 'execute')
     or has_function_privilege('authenticated', 'public.current_membership_for(uuid)', 'execute')
     or has_function_privilege('authenticated', 'public.derive_member_status(uuid)', 'execute') then
    raise exception 'Member-scoped helper functions must not be callable by clients';
  end if;

  -- every SECURITY DEFINER function in public pins search_path
  select string_agg(p.oid::regprocedure::text, ', ') into v_bad
  from pg_proc p where p.pronamespace = 'public'::regnamespace and p.prosecdef and not exists (select 1 from pg_depend d where d.classid = 'pg_proc'::regclass and d.objid = p.oid and d.deptype = 'e')
    and not exists (select 1 from unnest(coalesce(p.proconfig, '{}')) c where c like 'search_path=%');
  if v_bad is not null then raise exception 'SECURITY DEFINER functions without a fixed search_path: %', v_bad; end if;

  -- every public table has RLS
  select string_agg(relname, ', ') into v_bad from pg_class
  where relnamespace = 'public'::regnamespace and relkind in ('r', 'p') and not relrowsecurity;
  if v_bad is not null then raise exception 'Tables without row-level security: %', v_bad; end if;

  -- no direct table/view/sequence access for anon; authenticated may only read the 4 reference tables
  select string_agg(c.relname, ', ') into v_bad from pg_class c
  where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p', 'v', 'm', 'f', 'S')
    and (has_table_privilege('anon', c.oid, 'select') or has_table_privilege('anon', c.oid, 'insert')
      or has_table_privilege('anon', c.oid, 'update') or has_table_privilege('anon', c.oid, 'delete'));
  if v_bad is not null then raise exception 'anon has direct access to: %', v_bad; end if;
  select string_agg(c.relname, ', ') into v_bad from pg_class c
  where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p', 'v', 'm', 'f')
    and ((has_table_privilege('authenticated', c.oid, 'select') and c.relname not in ('gyms', 'membership_plans', 'profiles', 'user_roles'))
      or has_table_privilege('authenticated', c.oid, 'insert') or has_table_privilege('authenticated', c.oid, 'update')
      or has_table_privilege('authenticated', c.oid, 'delete') or has_table_privilege('authenticated', c.oid, 'truncate'));
  if v_bad is not null then raise exception 'authenticated has unexpected direct table access to: %', v_bad; end if;
  select string_agg(c.relname, ', ') into v_bad from pg_class c
  where c.relnamespace = 'public'::regnamespace and c.relkind = 'S'
    and (has_sequence_privilege('authenticated', c.oid, 'usage') or has_sequence_privilege('anon', c.oid, 'usage'));
  if v_bad is not null then raise exception 'API roles can use sequences: %', v_bad; end if;

  -- RLS policies call auth.uid() and the zero-argument helpers through an initplan
  select string_agg(tablename || '.' || policyname, ', ') into v_bad from pg_policies
  where schemaname = 'public'
    and (coalesce(qual, '') || ' ' || coalesce(with_check, '')) ~
        '(?<!SELECT )(?<![.\w])(auth\.uid|is_admin|is_staff|is_member|current_gym_id|has_health_access|current_member_id|current_role_name)\(\)';
  if v_bad is not null then raise exception 'Policies with per-row helper calls: %', v_bad; end if;

  -- statement_timeout configured for the API roles
  if not exists (select 1 from pg_db_role_setting s join pg_roles r on r.oid = s.setrole
                 where r.rolname = 'authenticated' and s.setdatabase = 0
                   and exists (select 1 from unnest(s.setconfig) c where c like 'statement_timeout=%')) then
    raise exception 'authenticated has no statement_timeout';
  end if;

  -- list/sort indexes exist
  if to_regclass('public.invoices_membership_idx') is null or to_regclass('public.outbox_due_claim_idx') is null
     or to_regclass('public.outbox_gym_scheduled_idx') is null or to_regclass('public.audit_gym_created_id_idx') is null then
    raise exception 'Expected 10.5 indexes are missing';
  end if;
end $$;
rollback;

-- ===========================================================================
-- Part 2: fixtures + behaviour (page_size cap, list correctness, roles)
-- ===========================================================================
begin;
insert into auth.users (id, email) values
  ('51000000-0000-0000-0000-000000000001', 'perf.owner@example.test'),
  ('51000000-0000-0000-0000-000000000002', 'perf.staff@example.test'),
  ('51000000-0000-0000-0000-000000000003', 'perf.member@example.test'),
  ('51000000-0000-0000-0000-000000000004', 'perf.other@example.test');
insert into gyms (id, legal_name, display_name, address_line1, city, state, postal_code, phone, email) values
  ('52000000-0000-0000-0000-000000000001', 'Perf One LLP', 'Perf One', 'Street 1', 'Pune', 'MH', '411001', '+919876500001', 'p1@example.test'),
  ('52000000-0000-0000-0000-000000000002', 'Perf Two LLP', 'Perf Two', 'Street 2', 'Pune', 'MH', '411002', '+919876500002', 'p2@example.test');
insert into profiles (id, gym_id, email, display_name) values
  ('51000000-0000-0000-0000-000000000001', '52000000-0000-0000-0000-000000000001', 'perf.owner@example.test', 'Perf Owner'),
  ('51000000-0000-0000-0000-000000000002', '52000000-0000-0000-0000-000000000001', 'perf.staff@example.test', 'Perf Staff'),
  ('51000000-0000-0000-0000-000000000003', '52000000-0000-0000-0000-000000000001', 'perf.member@example.test', 'Perf Member'),
  ('51000000-0000-0000-0000-000000000004', '52000000-0000-0000-0000-000000000002', 'perf.other@example.test', 'Other Owner');
insert into user_roles (user_id, gym_id, role, permissions) values
  ('51000000-0000-0000-0000-000000000001', '52000000-0000-0000-0000-000000000001', 'admin', '{"manage_settings": true, "manage_coupons": true}'),
  ('51000000-0000-0000-0000-000000000002', '52000000-0000-0000-0000-000000000001', 'staff', '{}'),
  ('51000000-0000-0000-0000-000000000003', '52000000-0000-0000-0000-000000000001', 'member', '{}'),
  ('51000000-0000-0000-0000-000000000004', '52000000-0000-0000-0000-000000000002', 'admin', '{"manage_settings": true}');
insert into staff_profiles (id, gym_id, user_id, staff_code, full_name, phone, email, designation, joining_date) values
  ('53000000-0000-0000-0000-000000000001', '52000000-0000-0000-0000-000000000001', '51000000-0000-0000-0000-000000000002',
   'PS-001', 'Perf Staff', '+919876500010', 'perf.staff@example.test', 'Trainer', current_date - 400);
insert into membership_plans (id, gym_id, name, plan_type, duration_months, price_minor) values
  ('54000000-0000-0000-0000-000000000001', '52000000-0000-0000-0000-000000000001', 'Perf Monthly', 'monthly', 1, 100000),
  ('54000000-0000-0000-0000-000000000002', '52000000-0000-0000-0000-000000000002', 'Other Monthly', 'monthly', 1, 100000);
-- 250 members in gym 1 (so a 100000 page_size request would return > 200 rows if uncapped), 3 in gym 2
insert into members (id, gym_id, member_code, auth_user_id, full_name, phone, emergency_contact_name, emergency_contact_phone, joined_on, status)
select ('55000000-0000-0000-0000-' || lpad(g::text, 12, '0'))::uuid, '52000000-0000-0000-0000-000000000001', 'PF-' || lpad(g::text, 4, '0'),
  case when g = 1 then '51000000-0000-0000-0000-000000000003'::uuid end,
  'Perf Member ' || g, '+9198' || lpad((10000000 + g)::text, 8, '0'), 'EC', '+919800000000', current_date - g,
  case when g % 50 = 0 then 'enquiry'::member_status else 'active'::member_status end
from generate_series(1, 250) g;
insert into members (id, gym_id, member_code, full_name, phone, emergency_contact_name, emergency_contact_phone, joined_on)
select ('56000000-0000-0000-0000-' || lpad(g::text, 12, '0'))::uuid, '52000000-0000-0000-0000-000000000002', 'OT-' || g,
  'Other Member ' || g, '+9197' || lpad((10000000 + g)::text, 8, '0'), 'EC', '+919800000000', current_date
from generate_series(1, 3) g;
-- two consecutive memberships per gym-1 member (except enquiries): an expired one and a current one
insert into memberships (gym_id, member_id, plan_id, plan_name_snapshot, start_date, end_date, due_date, price_minor, total_minor, status)
select '52000000-0000-0000-0000-000000000001', m.id, '54000000-0000-0000-0000-000000000001', 'Perf Monthly',
  d.s, d.e, d.s, 100000, 100000, case when d.e < current_date then 'expired'::membership_status else 'active'::membership_status end
from members m
cross join lateral (values
  (current_date - 70 - (m.joined_on - current_date + 250) % 5, current_date - 41 - (m.joined_on - current_date + 250) % 5),
  (current_date - 40 + (current_date - m.joined_on) % 30, current_date - 11 + (current_date - m.joined_on) % 30)) d(s, e)
where m.gym_id = '52000000-0000-0000-0000-000000000001' and m.status <> 'enquiry';
insert into invoices (gym_id, member_id, membership_id, invoice_no, financial_year, invoice_date, status, member_name_snapshot,
  member_phone_snapshot, plan_name_snapshot, service_period_start, service_period_end, taxable_minor, total_minor, balance_minor, due_date)
select ms.gym_id, ms.member_id, ms.id, 'PT/' || row_number() over (order by ms.id), '26-27', ms.start_date, 'finalised', 'x', '+919800000000',
  ms.plan_name_snapshot, ms.start_date, ms.end_date, ms.total_minor, ms.total_minor, ms.total_minor, ms.start_date
from memberships ms where ms.gym_id = '52000000-0000-0000-0000-000000000001';
insert into notification_outbox (gym_id, member_id, category, channel, template_key, scheduled_at, status, cycle_key, idempotency_key)
select '52000000-0000-0000-0000-000000000001', m.id, 'membership_due_3d', 'whatsapp', 'whatsapp_membership_due_3d',
  now() - make_interval(hours => g), 'sent', 'c', 'perf-test-' || m.id || '-' || g
from members m, generate_series(1, 2) g where m.gym_id = '52000000-0000-0000-0000-000000000001';
insert into audit_logs (gym_id, actor_id, action, entity_type, created_at)
select '52000000-0000-0000-0000-000000000001', '51000000-0000-0000-0000-000000000001', 'perf.test', 'member', now() - make_interval(mins => g)
from generate_series(1, 300) g;
insert into attendance_records (gym_id, staff_id, attendance_date, check_in_at, check_out_at, status, worked_minutes, shift_no)
select '52000000-0000-0000-0000-000000000001', '53000000-0000-0000-0000-000000000001', d::date,
  d + interval '6 hours', d + interval '14 hours', 'present', 480, 1
from generate_series(current_date - 120, current_date - 1, interval '1 day') d;

select test.login('51000000-0000-0000-0000-000000000001');
set local role authenticated;
do $$
declare
  r record;
  v jsonb;
  v_rows integer;
  v_m memberships;
  v_checked integer := 0;
begin
  -- page_size is capped server-side for every paged list RPC
  for r in
    select p.proname from pg_proc p
    where p.pronamespace = 'public'::regnamespace and pg_get_function_identity_arguments(p.oid) = 'p_filters jsonb'
      and has_function_privilege('authenticated', p.oid, 'execute')
  loop
    begin
      execute format('select to_jsonb(%I(%L::jsonb))', r.proname, '{"page_size": 100000, "page": 1}') into v;
    exception when others then
      continue;  -- permission-gated lists (e.g. other permission keys) are covered by their own tests
    end;
    if jsonb_typeof(v) = 'object' and v ? 'page_size' then
      v_checked := v_checked + 1;
      if (v ->> 'page_size')::integer > 200 then raise exception '% returned page_size %', r.proname, v ->> 'page_size'; end if;
      v_rows := coalesce(jsonb_array_length(v -> 'rows'), 0);
      if v_rows > 200 then raise exception '% returned % rows for one page', r.proname, v_rows; end if;
    end if;
  end loop;
  if v_checked < 6 then raise exception 'Expected at least 6 paged list RPCs, checked %', v_checked; end if;
  if (members_list('{"page_size": 100000}') ->> 'total')::integer <> 250 then raise exception 'members_list total wrong'; end if;
  if jsonb_array_length(members_list('{"page_size": 100000}') -> 'rows') <> 100 then raise exception 'members_list page cap not applied'; end if;

  -- members_list status/outstanding vs. the helper functions: checked below as owner
  perform set_config('perf.members_page', (members_list('{"page_size": 100, "page": 2}') -> 'rows')::text, true);
  if (members_list('{"status": "enquiry"}') ->> 'total')::integer <> 5 then raise exception 'members_list status filter wrong'; end if;
  if (members_list('{"search": "perf member 12"}') ->> 'total')::integer <> 11 then raise exception 'members_list search wrong'; end if;

  -- membership_list paging (row contents are verified below as owner)
  v := membership_list('{"page_size": 20, "page": 2}');
  if (v ->> 'total')::integer <> 490 or jsonb_array_length(v -> 'rows') <> 20 then raise exception 'membership_list paging wrong: %', v ->> 'total'; end if;
  perform set_config('perf.membership_page', (v -> 'rows')::text, true);
  perform set_config('perf.expired_total', membership_list('{"status": "expired"}') ->> 'total', true);
  perform set_config('perf.expiring_total', membership_list('{"status": "expiring_soon"}') ->> 'total', true);

  -- notifications_list / settings_audit totals and ordering
  v := notifications_list('{"page_size": 10, "page": 3}');
  if (v ->> 'total')::integer <> 500 or jsonb_array_length(v -> 'rows') <> 10 then raise exception 'notifications_list paging wrong'; end if;
  if (notifications_list('{"search": "perf member 12"}') ->> 'total')::integer <> 22 then raise exception 'notifications_list search wrong'; end if;
  if (notifications_list(jsonb_build_object('from', current_date - 400, 'to', current_date + 1)) ->> 'total')::integer <> 500 then
    raise exception 'notifications_list date filter wrong';
  end if;
  v := settings_audit('{"action": "perf", "page_size": 25}');
  if (v ->> 'total')::integer <> 300 then raise exception 'settings_audit action filter wrong: %', v ->> 'total'; end if;
  if (v -> 'rows' -> 0 ->> 'created_at')::timestamptz < (v -> 'rows' -> 1 ->> 'created_at')::timestamptz then
    raise exception 'settings_audit not newest first';
  end if;
  if (settings_audit('{"search": "perf.te", "action": "perf"}') ->> 'total')::integer <> 300 then raise exception 'settings_audit search wrong'; end if;
  if not (settings_audit('{"page": 1}') -> 'rows' -> 0 ? 'actor_name') then raise exception 'settings_audit lost actor_name'; end if;

  -- report_run: staff attendance honours month; history reports are bounded by default
  v := report_run('staff_attendance', jsonb_build_object('month', to_char(current_date - 40, 'YYYY-MM')));
  if exists (select 1 from jsonb_array_elements(v -> 'rows') x
             where to_char((x ->> 'attendance_date')::date, 'YYYY-MM') <> to_char(current_date - 40, 'YYYY-MM')) then
    raise exception 'staff_attendance report ignored the month filter';
  end if;
  v := report_run('audit_logs', '{}');
  if not exists (select 1 from jsonb_array_elements(v -> 'totals') t where t ->> 'label' = 'Period') then
    raise exception 'undated audit report should state its default period';
  end if;
  if exists (select 1 from jsonb_array_elements(v -> 'rows') x where (x ->> 'created_at')::timestamptz < now() - interval '31 days') then
    raise exception 'undated audit report returned rows older than 30 days';
  end if;
  v := report_run('audit_logs', jsonb_build_object('from', current_date - 3650));
  if exists (select 1 from jsonb_array_elements(v -> 'totals') t where t ->> 'label' = 'Period') then
    raise exception 'dated audit report must not be re-windowed';
  end if;
end $$;

reset role;
do $$
declare
  v_m memberships;
begin
  -- inlined derive_member_status / member_outstanding give the same answers
  if jsonb_array_length(current_setting('perf.members_page')::jsonb) <> 100 then raise exception 'members page missing'; end if;
  if exists (
    select 1 from jsonb_array_elements(current_setting('perf.members_page')::jsonb) x
    where (x ->> 'status') <> derive_member_status((x ->> 'id')::uuid)::text
       or (x ->> 'outstanding_minor')::integer <> member_outstanding((x ->> 'id')::uuid)
  ) then raise exception 'members_list status/outstanding differs from the helper functions'; end if;
  if exists (select 1 from jsonb_array_elements(current_setting('perf.membership_page')::jsonb) x
             where not exists (select 1 from memberships m join members mem on mem.id = m.member_id
                               where m.id = (x ->> 'id')::uuid and m.member_id = (x ->> 'member_id')::uuid
                                 and m.end_date = (x ->> 'end_date')::date and mem.full_name = x ->> 'member_name')) then
    raise exception 'membership_list rows do not match their memberships';
  end if;
  if current_setting('perf.expired_total')::integer <> (select count(*) from memberships m
       where m.gym_id = '52000000-0000-0000-0000-000000000001' and m.end_date < business_today())
     or current_setting('perf.expiring_total')::integer <> (select count(*) from memberships m
       where m.gym_id = '52000000-0000-0000-0000-000000000001' and m.end_date between business_today() and business_today() + 7)
     or current_setting('perf.expiring_total')::integer = 0 then
    raise exception 'membership_list status filter wrong';
  end if;
  -- membership_json describes the membership it was given
  for v_m in select * from memberships where gym_id = '52000000-0000-0000-0000-000000000001' order by end_date desc limit 5 loop
    if (membership_json(v_m, true) ->> 'id')::uuid <> v_m.id then raise exception 'membership_json returned another membership'; end if;
  end loop;
end $$;

-- staff: members_list allowed (outstanding hidden), admin-only lists denied
select test.login('51000000-0000-0000-0000-000000000002');
set local role authenticated;
do $$
begin
  if exists (select 1 from jsonb_array_elements(members_list('{"page_size": 100}') -> 'rows') x where (x ->> 'outstanding_minor')::integer <> 0) then
    raise exception 'staff must not see outstanding balances';
  end if;
  begin
    perform membership_list('{}');
    raise exception 'staff read membership_list';
  exception when sqlstate 'P0001' then if sqlerrm <> 'FORBIDDEN' then raise; end if;
  end;
  begin
    perform settings_audit('{}');
    raise exception 'staff read settings_audit';
  exception when sqlstate 'P0001' then if sqlerrm <> 'FORBIDDEN' then raise; end if;
  end;
  begin
    perform member_outstanding('55000000-0000-0000-0000-000000000001');
    raise exception 'staff executed member_outstanding';
  exception when insufficient_privilege then null;
  end;
end $$;

-- member: lists denied
reset role;
select test.login('51000000-0000-0000-0000-000000000003');
set local role authenticated;
do $$
begin
  begin
    perform members_list('{}');
    raise exception 'member read members_list';
  exception when sqlstate 'P0001' then if sqlerrm <> 'FORBIDDEN' then raise; end if;
  end;
  begin
    perform notifications_list('{}');
    raise exception 'member read notifications_list';
  exception when sqlstate 'P0001' then if sqlerrm <> 'FORBIDDEN' then raise; end if;
  end;
  begin
    perform current_membership_for('56000000-0000-0000-0000-000000000001');
    raise exception 'member executed current_membership_for on another gym';
  exception when insufficient_privilege then null;
  end;
end $$;

-- other gym admin: sees only its own tenant
reset role;
select test.login('51000000-0000-0000-0000-000000000004');
set local role authenticated;
do $$
begin
  if (members_list('{}') ->> 'total')::integer <> 3 then raise exception 'other gym saw foreign members'; end if;
  if (membership_list('{}') ->> 'total')::integer <> 0 then raise exception 'other gym saw foreign memberships'; end if;
  if (notifications_list('{}') ->> 'total')::integer <> 0 then raise exception 'other gym saw foreign notifications'; end if;
  if exists (select 1 from jsonb_array_elements(settings_audit('{"page_size": 100}') -> 'rows') x where x ->> 'action' = 'perf.test') then
    raise exception 'other gym saw foreign audit rows';
  end if;
end $$;

-- anon: no list RPCs, no rate-limit internals
reset role;
select test.logout();
set local role anon;
do $$
begin
  begin
    perform members_list('{}');
    raise exception 'anon executed members_list';
  exception when insufficient_privilege then null;
  end;
  begin
    perform rate_limit_hit('x', 1, 60);
    raise exception 'anon executed rate_limit_hit';
  exception when insufficient_privilege then null;
  end;
  begin
    perform 1 from rate_limit_counters;
    raise exception 'anon read rate_limit_counters';
  exception when insufficient_privilege then null;
  end;
end $$;
rollback;

-- ===========================================================================
-- Part 3: rate limiting
-- ===========================================================================
begin;
do $$
declare
  i integer;
  v_allowed integer := 0;
begin
  for i in 1..7 loop
    if rate_limit_hit('perf-test-bucket', 5, 3600) then v_allowed := v_allowed + 1; end if;
  end loop;
  if v_allowed <> 5 then raise exception 'rate_limit_hit allowed % of 7 with max 5', v_allowed; end if;
  if rate_limit_peek('perf-test-bucket', 3600) <> 7 then raise exception 'rate_limit_peek wrong'; end if;
  if not rate_limit_hit('perf-test-other', 5, 3600) then raise exception 'buckets must be independent'; end if;
end $$;

-- login failure audit: per-client-IP ceiling (30 per 5 minutes), anon caller
select test.logout();
select set_config('request.headers', '{"x-forwarded-for": "203.0.113.7, 10.0.0.1"}', true);
set local role anon;
do $$
declare i integer;
begin
  for i in 1..40 loop
    perform auth_login_failure_record('perf.ip.' || i || '@example.test', 'invalid_credentials');
  end loop;
end $$;
reset role;
do $$
begin
  if (select count(*) from auth_security_events where email_hash in (
        select security_email_hash('perf.ip.' || g || '@example.test') from generate_series(1, 40) g)) <> 30 then
    raise exception 'login failure audit was not capped per client IP';
  end if;
end $$;
rollback;

-- coupon_quote: unknown codes are capped per member (10 per 15 minutes)
begin;
do $$
begin
  if to_regprocedure('public.coupon_quote_internal(text, uuid, uuid, text)') is null then
    raise notice 'coupon section not applied; skipping coupon rate-limit test';
  end if;
end $$;
insert into auth.users (id, email) values
  ('57000000-0000-0000-0000-000000000001', 'cq.owner@example.test'),
  ('57000000-0000-0000-0000-000000000002', 'cq.member@example.test');
insert into gyms (id, legal_name, display_name, address_line1, city, state, postal_code, phone, email) values
  ('58000000-0000-0000-0000-000000000001', 'CQ Gym LLP', 'CQ Gym', 'Street', 'Pune', 'MH', '411001', '+919876500101', 'cq@example.test');
insert into profiles (id, gym_id, email, display_name) values
  ('57000000-0000-0000-0000-000000000001', '58000000-0000-0000-0000-000000000001', 'cq.owner@example.test', 'CQ Owner'),
  ('57000000-0000-0000-0000-000000000002', '58000000-0000-0000-0000-000000000001', 'cq.member@example.test', 'CQ Member');
insert into user_roles (user_id, gym_id, role, permissions) values
  ('57000000-0000-0000-0000-000000000001', '58000000-0000-0000-0000-000000000001', 'admin', '{"manage_settings": true, "manage_coupons": true}'),
  ('57000000-0000-0000-0000-000000000002', '58000000-0000-0000-0000-000000000001', 'member', '{}');
insert into members (id, gym_id, member_code, auth_user_id, full_name, phone, emergency_contact_name, emergency_contact_phone, joined_on) values
  ('59000000-0000-0000-0000-000000000001', '58000000-0000-0000-0000-000000000001', 'CQ-1', '57000000-0000-0000-0000-000000000002',
   'CQ Member', '+919812300001', 'EC', '+919800000000', current_date);
insert into membership_plans (id, gym_id, name, plan_type, duration_months, price_minor) values
  ('5a000000-0000-0000-0000-000000000001', '58000000-0000-0000-0000-000000000001', 'CQ Monthly', 'monthly', 1, 100000);
select test.login('57000000-0000-0000-0000-000000000002');
set local role authenticated;
do $$
declare
  i integer;
  v jsonb;
begin
  if to_regprocedure('public.coupon_quote_internal(text, uuid, uuid, text)') is null then return; end if;
  if has_function_privilege('authenticated', 'public.coupon_quote_internal(text, uuid, uuid, text)', 'execute') then
    raise exception 'coupon_quote_internal must not be executable by clients';
  end if;
  for i in 1..10 loop
    v := coupon_quote('NOPE' || i, '5a000000-0000-0000-0000-000000000001', null, 'new');
    if (v ->> 'valid')::boolean then raise exception 'unknown coupon quoted as valid'; end if;
  end loop;
  begin
    perform coupon_quote('NOPE11', '5a000000-0000-0000-0000-000000000001', null, 'new');
    raise exception 'coupon_quote was not rate limited after 10 unknown codes';
  exception when sqlstate 'P0001' then if sqlerrm <> 'RATE_LIMITED' then raise; end if;
  end;
end $$;
-- the owner is counted separately and has a higher ceiling
reset role;
select test.login('57000000-0000-0000-0000-000000000001');
set local role authenticated;
do $$
declare i integer;
begin
  if to_regprocedure('public.coupon_quote_internal(text, uuid, uuid, text)') is null then return; end if;
  for i in 1..15 loop
    perform coupon_quote('NOPE' || i, '5a000000-0000-0000-0000-000000000001', '59000000-0000-0000-0000-000000000001', 'new');
  end loop;
end $$;
rollback;

-- ===== 10_6_public_site tests =====
-- Tests for 10.6 public site profile. Everything rolls back.
begin;

create or replace function test.ps_expect_error(p_sql text, p_code text, p_label text)
returns void
language plpgsql
as $$
begin
  begin
    execute p_sql;
  exception when sqlstate 'P0001' then
    if sqlerrm <> p_code then raise exception '%: expected %, got %', p_label, p_code, sqlerrm; end if;
    return;
  when insufficient_privilege then
    if p_code <> 'DENIED' then raise exception '%: expected %, got permission denied', p_label, p_code; end if;
    return;
  end;
  raise exception '%: expected error % but the call succeeded', p_label, p_code;
end;
$$;
grant execute on function test.ps_expect_error(text, text, text) to anon, authenticated, service_role;

insert into auth.users (id, email) values
  ('e6100000-0000-0000-0000-000000000001', 'ps.owner@example.test'),
  ('e6100000-0000-0000-0000-000000000002', 'ps.staff@example.test'),
  ('e6100000-0000-0000-0000-000000000003', 'ps.member@example.test'),
  ('e6100000-0000-0000-0000-000000000004', 'ps.other@example.test'),
  ('e6100000-0000-0000-0000-000000000005', 'ps.limited@example.test');
insert into gyms (id, legal_name, display_name, address_line1, address_line2, city, state, postal_code, phone, email, settings) values
  ('e6200000-0000-0000-0000-000000000001', 'Rangade Gym', 'Rangade Gymnasium', 'Damodar Nagar', 'Nalasopara East', 'Vasai-Virar', 'Maharashtra', '401209', '+917385541771', 'rangadegymnasium@gmail.com', '{}'),
  ('e6200000-0000-0000-0000-000000000002', 'Other Gym LLC', 'Other Gym', 'Two Street', null, 'Pune', 'MH', '411002', '+919876543211', 'og@example.test', '{}');
insert into profiles (id, gym_id, email, display_name, account_status) values
  ('e6100000-0000-0000-0000-000000000001', 'e6200000-0000-0000-0000-000000000001', 'ps.owner@example.test', 'Owner', 'active'),
  ('e6100000-0000-0000-0000-000000000002', 'e6200000-0000-0000-0000-000000000001', 'ps.staff@example.test', 'Staff', 'active'),
  ('e6100000-0000-0000-0000-000000000003', 'e6200000-0000-0000-0000-000000000001', 'ps.member@example.test', 'Member', 'active'),
  ('e6100000-0000-0000-0000-000000000004', 'e6200000-0000-0000-0000-000000000002', 'ps.other@example.test', 'Other Owner', 'active'),
  ('e6100000-0000-0000-0000-000000000005', 'e6200000-0000-0000-0000-000000000001', 'ps.limited@example.test', 'Limited Admin', 'active');
insert into user_roles (user_id, gym_id, role, permissions, assigned_by) values
  ('e6100000-0000-0000-0000-000000000001', 'e6200000-0000-0000-0000-000000000001', 'admin', '{}', 'e6100000-0000-0000-0000-000000000001'),
  ('e6100000-0000-0000-0000-000000000002', 'e6200000-0000-0000-0000-000000000001', 'staff', '{}', 'e6100000-0000-0000-0000-000000000001'),
  ('e6100000-0000-0000-0000-000000000003', 'e6200000-0000-0000-0000-000000000001', 'member', '{}', 'e6100000-0000-0000-0000-000000000001'),
  ('e6100000-0000-0000-0000-000000000004', 'e6200000-0000-0000-0000-000000000002', 'admin', '{}', 'e6100000-0000-0000-0000-000000000004'),
  ('e6100000-0000-0000-0000-000000000005', 'e6200000-0000-0000-0000-000000000001', 'admin', '{"manage_settings":false}', 'e6100000-0000-0000-0000-000000000001');
insert into members (id, gym_id, member_code, auth_user_id, full_name, phone, emergency_contact_name, emergency_contact_phone, joined_on, status) values
  ('e6300000-0000-0000-0000-000000000001', 'e6200000-0000-0000-0000-000000000001', 'PS-0001', 'e6100000-0000-0000-0000-000000000003', 'Secret Member Name', '+919876500001', 'E', '+919876500002', current_date, 'active');
insert into membership_plans (id, gym_id, name, description, plan_type, duration_months, duration_days, price_minor, tax_rate_bps, tax_inclusive, is_active) values
  ('e6400000-0000-0000-0000-000000000001', 'e6200000-0000-0000-0000-000000000001', 'Monthly', 'internal note', 'monthly', 1, null, 150000, 0, false, true),
  ('e6400000-0000-0000-0000-000000000002', 'e6200000-0000-0000-0000-000000000001', 'Yearly', null, 'yearly', 12, null, 1200000, 1800, false, true),
  ('e6400000-0000-0000-0000-000000000003', 'e6200000-0000-0000-0000-000000000001', 'Retired', null, 'quarterly', 3, null, 400000, 0, false, false),
  ('e6400000-0000-0000-0000-000000000004', 'e6200000-0000-0000-0000-000000000001', 'Trial 10 days', null, 'custom', 0, 10, 50000, 1800, true, true),
  ('e6400000-0000-0000-0000-000000000005', 'e6200000-0000-0000-0000-000000000002', 'Other Monthly', null, 'monthly', 1, null, 100000, 0, false, true);

-- ---------------------------------------------------------------------------
-- 1. Anon may read the public profile; only public facts are returned
-- ---------------------------------------------------------------------------
select test.logout();
set local role anon;
do $$
declare v jsonb; v_text text;
begin
  v := public_site_profile('e6200000-0000-0000-0000-000000000001');
  if v ->> 'display_name' <> 'Rangade Gymnasium' or v ->> 'postal_code' <> '401209' or v ->> 'phone' <> '+917385541771' then
    raise exception 'profile facts wrong: %', v;
  end if;
  if v ->> 'whatsapp' <> '917385541771' then raise exception 'whatsapp digits wrong: %', v ->> 'whatsapp'; end if;
  if (v ->> 'show_plans')::boolean is not true then raise exception 'plans should show by default'; end if;
  if jsonb_array_length(v -> 'plans') <> 3 then raise exception 'expected 3 active plans, got %', v -> 'plans'; end if;
  if (v -> 'plans' -> 0 ->> 'name') <> 'Trial 10 days' or (v -> 'plans' -> 0 ->> 'duration_label') <> '10 days'
     or (v -> 'plans' -> 0 ->> 'tax_inclusive')::boolean is not true then
    raise exception 'custom plan wrong: %', v -> 'plans' -> 0;
  end if;
  if (v -> 'plans' -> 1 ->> 'duration_label') <> '1 month' or (v -> 'plans' -> 1 ->> 'tax_inclusive')::boolean is not true then
    raise exception 'monthly plan wrong: %', v -> 'plans' -> 1;
  end if;
  if (v -> 'plans' -> 2 ->> 'duration_label') <> '1 year' or (v -> 'plans' -> 2 ->> 'tax_inclusive')::boolean is not false then
    raise exception 'yearly plan wrong: %', v -> 'plans' -> 2;
  end if;
  if (select array_agg(k order by k) from jsonb_object_keys(v -> 'plans' -> 0) k)
     <> array['duration_label', 'name', 'price_minor', 'tax_inclusive'] then
    raise exception 'plan rows must only carry public fields: %', v -> 'plans' -> 0;
  end if;
  v_text := v::text;
  if v_text like '%Secret Member Name%' or v_text like '%PS-0001%' or v_text like '%internal note%'
     or v_text like '%e6400000%' or v_text like '%Other Monthly%' or v_text like '%Retired%' then
    raise exception 'public profile leaked private data: %', v_text;
  end if;
  if v ->> 'android_url' is not null or v ->> 'play_store_url' is not null or v ->> 'app_store_url' is not null or v ->> 'ios_url' is not null then
    raise exception 'no app links configured yet: %', v;
  end if;
end $$;
-- anon still cannot touch tables or admin RPCs
select test.ps_expect_error('select * from gyms', 'DENIED', 'anon gyms table');
select test.ps_expect_error('select * from rate_limit_counters', 'DENIED', 'anon limiter table');
select test.ps_expect_error($q$select public_site_settings_save('{"public_show_plans":false}')$q$, 'DENIED', 'anon save');
select test.ps_expect_error('select public_site_settings_get()', 'DENIED', 'anon get');
select test.ps_expect_error($q$select rate_limit_hit('x', 1, 60)$q$, 'DENIED', 'anon limiter fn');
reset role;

-- ---------------------------------------------------------------------------
-- 2. Admin save: validation, permission, member/staff/other-gym denial
-- ---------------------------------------------------------------------------
select test.login('e6100000-0000-0000-0000-000000000001');
set local role authenticated;
do $$
declare v jsonb;
begin
  v := public_site_settings_get();
  if (v ->> 'public_show_plans')::boolean is not true then raise exception 'default show plans should be true'; end if;
  v := public_site_settings_save(jsonb_build_object(
    'public_show_plans', false,
    'public_opening_hours', '  Mon-Sat 6am-10pm  ',
    'android_apk_url', 'https://rangade-gymnasium.vercel.app/downloads/rangade.apk',
    'app_store_url', 'https://apps.apple.com/in/app/id000000'));
  if (v ->> 'public_show_plans')::boolean is not false or v ->> 'public_opening_hours' <> 'Mon-Sat 6am-10pm'
     or v ->> 'android_apk_url' is null or v ->> 'app_store_url' is null then
    raise exception 'save did not merge: %', v;
  end if;
  -- clearing a key
  v := public_site_settings_save('{"app_store_url": ""}');
  if v ->> 'app_store_url' is not null then raise exception 'clear failed: %', v; end if;
end $$;
reset role;
do $$ begin
  if not exists (select 1 from audit_logs where action = 'settings.public_site_update' and entity_id = 'e6200000-0000-0000-0000-000000000001') then
    raise exception 'save not audited';
  end if;
end $$;
set local role authenticated;
select test.ps_expect_error($q$select public_site_settings_save('{"play_store_url":"http://play.example.com/x"}')$q$, 'VALIDATION', 'http rejected');
select test.ps_expect_error($q$select public_site_settings_save('{"ios_testflight_url":"javascript:alert(1)"}')$q$, 'VALIDATION', 'js url rejected');
select test.ps_expect_error($q$select public_site_settings_save('{"app_store_url":"https://x.example.com/\"><script>"}')$q$, 'VALIDATION', 'markup url rejected');
select test.ps_expect_error($q$select public_site_settings_save(jsonb_build_object('public_opening_hours', repeat('x', 301)))$q$, 'VALIDATION', 'hours too long');
select test.ps_expect_error($q$select public_site_settings_save('{"public_show_plans":"yes"}')$q$, 'VALIDATION', 'non-bool toggle');
select test.ps_expect_error($q$select public_site_settings_save('{"upi_vpa":"x@y"}')$q$, 'VALIDATION', 'unknown key');
reset role;

-- settings_update path is also validated by the trigger
select test.login('e6100000-0000-0000-0000-000000000001');
set local role authenticated;
select test.ps_expect_error($q$update gyms set settings = settings || '{"play_store_url":"ftp://x"}' where id = current_gym_id()$q$, 'DENIED', 'direct gyms update denied');
reset role;
select test.ps_expect_error($q$update gyms set settings = settings || '{"play_store_url":"ftp://x"}' where id = 'e6200000-0000-0000-0000-000000000001'$q$, 'VALIDATION', 'trigger validates any writer');

select test.login('e6100000-0000-0000-0000-000000000005');
set local role authenticated;
select test.ps_expect_error($q$select public_site_settings_save('{"public_show_plans":true}')$q$, 'FORBIDDEN', 'admin without manage_settings');
reset role;

select test.login('e6100000-0000-0000-0000-000000000002');
set local role authenticated;
select test.ps_expect_error($q$select public_site_settings_save('{"public_show_plans":true}')$q$, 'FORBIDDEN', 'staff save');
reset role;

select test.login('e6100000-0000-0000-0000-000000000003');
set local role authenticated;
select test.ps_expect_error($q$select public_site_settings_save('{"public_show_plans":true}')$q$, 'FORBIDDEN', 'member save');
select test.ps_expect_error('select public_site_settings_get()', 'FORBIDDEN', 'member get');
reset role;

-- other gym's admin only changes their own gym
select test.login('e6100000-0000-0000-0000-000000000004');
set local role authenticated;
select public_site_settings_save('{"public_opening_hours":"Other hours"}');
reset role;
do $$
begin
  if (select settings ->> 'public_opening_hours' from gyms where id = 'e6200000-0000-0000-0000-000000000001') <> 'Mon-Sat 6am-10pm' then
    raise exception 'other gym admin changed the wrong gym';
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- 3. Plans hidden when the toggle is off; links exposed
-- ---------------------------------------------------------------------------
select test.logout();
set local role anon;
do $$
declare v jsonb;
begin
  v := public_site_profile('e6200000-0000-0000-0000-000000000001');
  if (v ->> 'show_plans')::boolean is not false or jsonb_array_length(v -> 'plans') <> 0 then
    raise exception 'plans should be hidden: %', v;
  end if;
  if v ->> 'opening_hours' <> 'Mon-Sat 6am-10pm' then raise exception 'hours missing: %', v; end if;
  if v ->> 'android_url' <> 'https://rangade-gymnasium.vercel.app/downloads/rangade.apk' then raise exception 'android link missing: %', v; end if;
  if v ->> 'app_store_url' is not null then raise exception 'cleared link still returned'; end if;
end $$;
reset role;

-- ---------------------------------------------------------------------------
-- 4. Rate limit: per-client ceiling
-- ---------------------------------------------------------------------------
select set_config('request.headers', '{"x-forwarded-for":"203.0.113.7, 10.0.0.1"}', true);
select test.logout();
set local role anon;
do $$
declare i integer;
begin
  for i in 1..60 loop perform public_site_profile('e6200000-0000-0000-0000-000000000001'); end loop;
  begin
    perform public_site_profile('e6200000-0000-0000-0000-000000000001');
  exception when sqlstate 'P0001' then
    if sqlerrm <> 'RATE_LIMITED' then raise; end if;
    return;
  end;
  raise exception '61st call within a minute should be rate limited';
end $$;
reset role;
-- a different client is unaffected
select set_config('request.headers', '{"x-forwarded-for":"198.51.100.9"}', true);
set local role anon;
select public_site_profile('e6200000-0000-0000-0000-000000000001') is not null;
reset role;

rollback;

-- ===== 11_1_security tests =====
-- ===== 11_1_security tests =====
-- 11.1 security assertions. Run after master + all sections.
-- Part 1 is the RPC authorization catalogue: every function executable by anon
-- or authenticated is called as anon / member / staff / other-gym admin /
-- suspended admin / owner (rolled back per call) and the outcomes are checked
-- against the expected access below. Each part runs in its own transaction.

-- ===========================================================================
-- Part 1: RPC authorization catalogue
-- ===========================================================================
begin;
-- 11.1 security catalogue fixture (included by 11_1_security_tests.sql; run inside a transaction).
-- 11.1 security catalogue fixture (included by 11_1_security_tests.sql; run inside a transaction).
-- Gym A: admin, staff (no extra permissions), member M1 (linked login), victim member M2, member M3.
-- Gym B: admin (other tenant).
insert into auth.users (id, email) values
  ('e1000000-0000-0000-0000-000000000001', 'sec.admin.a@example.test'),
  ('e1000000-0000-0000-0000-000000000002', 'sec.staff.a@example.test'),
  ('e1000000-0000-0000-0000-000000000003', 'sec.member.a1@example.test'),
  ('e1000000-0000-0000-0000-000000000004', 'sec.admin.b@example.test'),
  ('e1000000-0000-0000-0000-000000000005', 'sec.suspended.a@example.test');
insert into gyms (id, legal_name, display_name, address_line1, city, state, postal_code, phone, email) values
  ('e2000000-0000-0000-0000-00000000000a', 'Sec A LLP', 'Sec A', 'Street A', 'Pune', 'MH', '411001', '+919876511001', 'seca@example.test'),
  ('e2000000-0000-0000-0000-00000000000b', 'Sec B LLP', 'Sec B', 'Street B', 'Pune', 'MH', '411002', '+919876511002', 'secb@example.test');
insert into profiles (id, gym_id, email, display_name, account_status) values
  ('e1000000-0000-0000-0000-000000000001', 'e2000000-0000-0000-0000-00000000000a', 'sec.admin.a@example.test', 'Sec Admin A', 'active'),
  ('e1000000-0000-0000-0000-000000000002', 'e2000000-0000-0000-0000-00000000000a', 'sec.staff.a@example.test', 'Sec Staff A', 'active'),
  ('e1000000-0000-0000-0000-000000000003', 'e2000000-0000-0000-0000-00000000000a', 'sec.member.a1@example.test', 'Sec Member A1', 'active'),
  ('e1000000-0000-0000-0000-000000000004', 'e2000000-0000-0000-0000-00000000000b', 'sec.admin.b@example.test', 'Sec Admin B', 'active'),
  ('e1000000-0000-0000-0000-000000000005', 'e2000000-0000-0000-0000-00000000000a', 'sec.suspended.a@example.test', 'Sec Suspended A', 'active');
insert into user_roles (user_id, gym_id, role, permissions) values
  ('e1000000-0000-0000-0000-000000000001', 'e2000000-0000-0000-0000-00000000000a', 'admin',
   '{"manage_settings": true, "manage_coupons": true, "import_data": true, "verify_upi_payments": true, "send_whatsapp": true}'),
  ('e1000000-0000-0000-0000-000000000002', 'e2000000-0000-0000-0000-00000000000a', 'staff', '{}'),
  ('e1000000-0000-0000-0000-000000000003', 'e2000000-0000-0000-0000-00000000000a', 'member', '{}'),
  ('e1000000-0000-0000-0000-000000000004', 'e2000000-0000-0000-0000-00000000000b', 'admin',
   '{"manage_settings": true, "manage_coupons": true, "import_data": true, "verify_upi_payments": true, "send_whatsapp": true}'),
  ('e1000000-0000-0000-0000-000000000005', 'e2000000-0000-0000-0000-00000000000a', 'admin', '{}');
insert into staff_profiles (id, gym_id, user_id, staff_code, full_name, phone, email, designation, joining_date) values
  ('e3000000-0000-0000-0000-000000000001', 'e2000000-0000-0000-0000-00000000000a', 'e1000000-0000-0000-0000-000000000002',
   'SEC-001', 'Sec Staff A', '+919876511010', 'sec.staff.a@example.test', 'Trainer', current_date - 400);
insert into members (id, gym_id, member_code, auth_user_id, full_name, phone, email, emergency_contact_name, emergency_contact_phone, joined_on, status) values
  ('e4000000-0000-0000-0000-000000000001', 'e2000000-0000-0000-0000-00000000000a', 'SEC-M1', 'e1000000-0000-0000-0000-000000000003',
   'Sec Member One', '+919811100001', 'sec.member.a1@example.test', 'EC', '+919800000001', current_date - 30, 'active'),
  -- the victim: its name/phone are sentinels that must never reach another member or another gym
  ('e4000000-0000-0000-0000-000000000002', 'e2000000-0000-0000-0000-00000000000a', 'SEC-M2', null,
   'Zyxwv Victim', '+919811122233', 'zyxwv.victim@example.test', 'EC', '+919800000002', current_date - 30, 'active'),
  ('e4000000-0000-0000-0000-000000000003', 'e2000000-0000-0000-0000-00000000000a', 'SEC-M3', null,
   'Sec Member Three', '+919811100003', null, 'EC', '+919800000003', current_date - 30, 'active'),
  ('e4000000-0000-0000-0000-00000000000b', 'e2000000-0000-0000-0000-00000000000b', 'SEC-B1', null,
   'Sec Other Gym Member', '+919811100009', null, 'EC', '+919800000009', current_date - 30, 'active');
insert into notification_preferences (member_id, gym_id) values
  ('e4000000-0000-0000-0000-000000000001', 'e2000000-0000-0000-0000-00000000000a'),
  ('e4000000-0000-0000-0000-000000000002', 'e2000000-0000-0000-0000-00000000000a'),
  ('e4000000-0000-0000-0000-000000000003', 'e2000000-0000-0000-0000-00000000000a')
on conflict do nothing;

create temp table sec_ids (k text primary key, id uuid);
grant select on sec_ids to authenticated;
insert into sec_ids values
  ('gym_a', 'e2000000-0000-0000-0000-00000000000a'), ('gym_b', 'e2000000-0000-0000-0000-00000000000b'),
  ('admin_a', 'e1000000-0000-0000-0000-000000000001'), ('staff_a', 'e1000000-0000-0000-0000-000000000002'),
  ('member_a1', 'e1000000-0000-0000-0000-000000000003'), ('admin_b', 'e1000000-0000-0000-0000-000000000004'),
  ('suspended_a', 'e1000000-0000-0000-0000-000000000005'),
  ('staff_profile', 'e3000000-0000-0000-0000-000000000001'),
  ('m1', 'e4000000-0000-0000-0000-000000000001'), ('m2', 'e4000000-0000-0000-0000-000000000002'),
  ('m3', 'e4000000-0000-0000-0000-000000000003'), ('mb', 'e4000000-0000-0000-0000-00000000000b');

-- Gym A objects, created through the RPCs as admin A (so they are realistic).
select test.login('e1000000-0000-0000-0000-000000000001');
set local role authenticated;
do $$
declare
  v_plan membership_plans;
  v_ms memberships;
  v_ms1 memberships;
  v_pay payments;
  v jsonb;
  v_hd health_declarations;
begin
  v_plan := plan_save(jsonb_build_object('name', 'Sec Monthly', 'plan_type', 'monthly', 'price_minor', 100000, 'duration_months', 1));
  perform set_config('sec.plan', v_plan.id::text, true);
  v_ms := membership_create(jsonb_build_object('member_id', 'e4000000-0000-0000-0000-000000000002', 'plan_id', v_plan.id,
    'start_date', current_date - 5));
  perform set_config('sec.ms2', v_ms.id::text, true);
  v_ms1 := membership_create(jsonb_build_object('member_id', 'e4000000-0000-0000-0000-000000000001', 'plan_id', v_plan.id,
    'start_date', current_date - 5));
  perform set_config('sec.ms1', v_ms1.id::text, true);
  v_pay := payment_record(jsonb_build_object('member_id', 'e4000000-0000-0000-0000-000000000002', 'membership_id', v_ms.id,
    'amount_minor', 40000, 'mode', 'cash'));
  perform set_config('sec.pay2', v_pay.id::text, true);
  v_hd := health_declaration_submit('e4000000-0000-0000-0000-000000000002', jsonb_build_object(
    'privacy_acknowledged', true, 'emergency_contact_name', 'Zyxwv Contact', 'emergency_contact_phone', '9800000002',
    'ongoing_conditions', 'HLTHSENTINEL asthma'));
  perform set_config('sec.hd2', v_hd.id::text, true);
  v := to_jsonb(task_create(jsonb_build_object('title', 'Call Zyxwv Victim', 'task_type', 'general',
    'member_id', 'e4000000-0000-0000-0000-000000000002', 'due_date', current_date + 1)));
  perform set_config('sec.task', coalesce(v ->> 'id', v -> 'task' ->> 'id'), true);
  v := to_jsonb(member_note_add('e4000000-0000-0000-0000-000000000002', 'NOTESENTINEL private note', 'front_desk'));
  perform set_config('sec.note', coalesce(v ->> 'id', v -> 'note' ->> 'id'), true);
  v := privacy_request_create('e4000000-0000-0000-0000-000000000002', 'access', 'Sec test privacy request');
  perform set_config('sec.priv', coalesce(v ->> 'id', v -> 'request' ->> 'id'), true);
end $$;
reset role;

insert into sec_ids values
  ('plan', current_setting('sec.plan')::uuid), ('ms2', current_setting('sec.ms2')::uuid), ('ms1', current_setting('sec.ms1')::uuid),
  ('pay2', current_setting('sec.pay2')::uuid), ('hd2', current_setting('sec.hd2')::uuid),
  ('task', current_setting('sec.task')::uuid), ('note', current_setting('sec.note')::uuid),
  ('priv', current_setting('sec.priv')::uuid);
insert into sec_ids select 'inv2', id from invoices where membership_id = current_setting('sec.ms2')::uuid order by created_at limit 1;

-- Rows that are simpler to insert directly.
insert into attendance_records (id, gym_id, staff_id, attendance_date, check_in_at, check_out_at, status, worked_minutes, shift_no)
values ('e5000000-0000-0000-0000-000000000001', 'e2000000-0000-0000-0000-00000000000a', 'e3000000-0000-0000-0000-000000000001',
  current_date - 1, now() - interval '30 hours', now() - interval '22 hours', 'present', 480, 1);
insert into notification_outbox (id, gym_id, member_id, membership_id, category, channel, template_key, scheduled_at, status, cycle_key, idempotency_key)
values ('e5000000-0000-0000-0000-000000000002', 'e2000000-0000-0000-0000-00000000000a', 'e4000000-0000-0000-0000-000000000002',
  current_setting('sec.ms2')::uuid, 'membership_due_3d', 'whatsapp', 'whatsapp_membership_due_3d', now() - interval '1 hour',
  'failed', 'sec', 'sec-outbox-1');
insert into coupons (id, gym_id, code, kind, amount_minor)
values ('e5000000-0000-0000-0000-000000000003', 'e2000000-0000-0000-0000-00000000000a', 'SECCODE', 'flat', 1000);
insert into invoice_share_links (id, gym_id, invoice_id, token_hash, expires_at)
values ('e5000000-0000-0000-0000-000000000004', 'e2000000-0000-0000-0000-00000000000a', (select id from sec_ids where k = 'inv2'),
  invoice_share_token_hash('sec-test-token-0123456789abcdef0123456789abcdef'), now() + interval '7 days');
insert into payment_orders (id, gym_id, order_ref, member_id, plan_id, plan_name_snapshot, kind, start_date, base_minor, taxable_minor,
  amount_minor, vpa_snapshot, payee_name_snapshot, status, expires_at, created_via)
select 'e5000000-0000-0000-0000-000000000005', 'e2000000-0000-0000-0000-00000000000a', 'RGP-SECABC', 'e4000000-0000-0000-0000-000000000002',
  (select id from sec_ids where k = 'plan'), 'Sec Monthly', 'new', current_date, 100000, 100000, 100000, 'secgym@upi', 'Sec A', 'pending',
  now() + interval '1 day', 'desk';
insert into import_batches (id, gym_id, kind, label, created_by)
values ('e5000000-0000-0000-0000-000000000006', 'e2000000-0000-0000-0000-00000000000a', 'members', 'Sec batch', 'e1000000-0000-0000-0000-000000000001');
insert into sec_ids values ('att', 'e5000000-0000-0000-0000-000000000001'), ('outbox', 'e5000000-0000-0000-0000-000000000002'),
  ('coupon', 'e5000000-0000-0000-0000-000000000003'), ('link', 'e5000000-0000-0000-0000-000000000004'),
  ('order', 'e5000000-0000-0000-0000-000000000005'), ('batch', 'e5000000-0000-0000-0000-000000000006');

-- 11.1 RPC authorization catalogue: every function executable by `authenticated`
-- is called as anon / member (other member's ids) / staff / admin of another gym /
-- suspended admin / owner, with plausible arguments that target gym A's victim
-- member M2. Each call runs in a rolled-back subtransaction. Outcomes go into
-- sec_obs(fn, persona, outcome) where outcome is ok[+LEAK_*][+MUTATED] or the
-- error code (FORBIDDEN, NOT_FOUND, VALIDATION, ..., DENIED = no privilege).
insert into sec_ids select 'tmpl', id from notification_templates
  where gym_id = 'e2000000-0000-0000-0000-00000000000a' and channel = 'whatsapp' order by template_key limit 1;
insert into sec_ids select 'rule', id from reminder_rules
  where gym_id = 'e2000000-0000-0000-0000-00000000000a' order by sort_order limit 1;

create temp table sec_obs (fn text, persona text, outcome text, primary key (fn, persona));

-- digest of gym A business data (log tables excluded: writing a log is not a data change)
create function pg_temp.sec_digest_a() returns text language plpgsql as $f$
declare r record; v text := ''; d text;
begin
  for r in
    select c.relname from pg_class c
    where c.relnamespace = 'public'::regnamespace and c.relkind = 'r'
      and exists (select 1 from pg_attribute a where a.attrelid = c.oid and a.attname = 'gym_id' and not a.attisdropped)
      and c.relname not in ('audit_logs', 'auth_security_events', 'health_access_log', 'rate_limit_counters')
    order by 1
  loop
    execute format('select md5(coalesce(string_agg(t::text, %L order by t::text), %L)) from public.%I t where gym_id = %L',
      '|', '', r.relname, 'e2000000-0000-0000-0000-00000000000a') into d;
    v := v || d;
  end loop;
  return md5(v);
end $f$;

-- argument list for one function
create function pg_temp.sec_args(p_oid oid) returns text language plpgsql as $f$
declare
  v_name text := (select proname from pg_proc where oid = p_oid);
  v_types oid[] := (select string_to_array(nullif(proargtypes::text, ''), ' ')::oid[] from pg_proc where oid = p_oid);
  v_names text[] := (select proargnames from pg_proc where oid = p_oid);
  v_args text[] := '{}';
  v_arg text;
  v_t text;
  n text;
  i integer;
  function_payload jsonb;
  id_of jsonb := (select jsonb_object_agg(k, id) from sec_ids);
begin
  function_payload := case v_name
    when 'member_create' then jsonb_build_object('full_name', 'Pwned Person', 'phone', '9811100777', 'emergency_contact_name', 'EC',
      'emergency_contact_phone', '9800000777', 'joined_on', current_date)
    when 'member_update' then jsonb_build_object('full_name', 'Pwned Name')
    when 'membership_create' then jsonb_build_object('member_id', id_of ->> 'm2', 'plan_id', id_of ->> 'plan', 'start_date', current_date + 60)
    when 'membership_renew' then jsonb_build_object('start_date', current_date + 60)
    when 'payment_record' then jsonb_build_object('member_id', id_of ->> 'm2', 'membership_id', id_of ->> 'ms2', 'amount_minor', 100, 'mode', 'cash')
    when 'plan_save' then jsonb_build_object('id', id_of ->> 'plan', 'name', 'Pwned plan', 'plan_type', 'monthly', 'price_minor', 1, 'duration_months', 1)
    when 'coupon_save' then jsonb_build_object('id', id_of ->> 'coupon', 'code', 'PWNED', 'kind', 'flat', 'amount_minor', 1)
    when 'notification_template_save' then jsonb_build_object('id', id_of ->> 'tmpl', 'name', 'Pwned', 'body', 'Pwned {{member_name}}')
    when 'reminder_rule_save' then jsonb_build_object('id', id_of ->> 'rule', 'label', 'Pwned rule', 'enabled', false, 'offset_days', -3,
      'channel_whatsapp', true)
    when 'settings_update' then jsonb_build_object('settings', jsonb_build_object('grace_days', 9))
    when 'staff_create' then jsonb_build_object('full_name', 'Pwned Staff', 'phone', '9811100888', 'designation', 'Trainer', 'joining_date', current_date)
    when 'staff_update' then jsonb_build_object('full_name', 'Pwned Staff')
    when 'task_create' then jsonb_build_object('title', 'Pwned task', 'member_id', id_of ->> 'm2')
    when 'attendance_settings_save' then jsonb_build_object('shift_start', '07:00')
    when 'health_declaration_submit' then jsonb_build_object('privacy_acknowledged', true, 'emergency_contact_name', 'Pwned',
      'emergency_contact_phone', '9800000002', 'ongoing_conditions', 'pwned')
    when 'notification_preferences_save' then jsonb_build_object('whatsapp_enabled', true)
    when 'member_portal_update_preferences' then jsonb_build_object('whatsapp_enabled', true)
    when 'member_portal_update_profile' then jsonb_build_object('emergency_contact_name', 'Self Updated')
    when 'public_site_settings_save' then jsonb_build_object('tagline', 'Pwned')
    when 'upi_order_create' then jsonb_build_object('plan_id', id_of ->> 'plan', 'member_id', id_of ->> 'm2')
    when 'user_role_update_permissions' then jsonb_build_object('health_access', true)
    else '{}'::jsonb
  end;
  for i in 1 .. coalesce(array_length(v_types, 1), 0) loop
    n := coalesce(v_names[i], '');
    v_t := format_type(v_types[i], null);
    v_arg := case
      when v_t = 'uuid' then case n
        when 'p_member_id' then quote_literal(id_of ->> 'm2')
        when 'p_source_id' then quote_literal(id_of ->> 'm2')
        when 'p_target_id' then quote_literal(id_of ->> 'm3')
        when 'p_exclude' then 'null'
        when 'p_membership_id' then quote_literal(id_of ->> 'ms2')
        when 'p_invoice_id' then quote_literal(id_of ->> 'inv2')
        when 'p_payment_id' then quote_literal(id_of ->> 'pay2')
        when 'p_plan_id' then quote_literal(id_of ->> 'plan')
        when 'p_staff_id' then quote_literal(id_of ->> 'staff_profile')
        when 'p_attendance_id' then quote_literal(id_of ->> 'att')
        when 'p_task_id' then quote_literal(id_of ->> 'task')
        when 'p_outbox_id' then quote_literal(id_of ->> 'outbox')
        when 'p_order_id' then quote_literal(id_of ->> 'order')
        when 'p_coupon_id' then quote_literal(id_of ->> 'coupon')
        when 'p_link_id' then quote_literal(id_of ->> 'link')
        when 'p_request_id' then quote_literal(id_of ->> 'priv')
        when 'p_declaration_id' then quote_literal(id_of ->> 'hd2')
        when 'p_note_id' then quote_literal(id_of ->> 'note')
        when 'p_batch_id' then quote_literal(id_of ->> 'batch')
        when 'p_user_id' then quote_literal(id_of ->> 'staff_a')
        when 'p_actor' then 'null'
        when 'p_gym_id' then quote_literal(id_of ->> 'gym_a')
        else 'null' end || '::uuid'
      when v_t = 'jsonb' then case
        when n = 'p_rows' and v_name = 'import_commit' then quote_literal(jsonb_build_array(jsonb_build_object(
          'full_name', 'Pwned Import', 'phone', '9811100999', 'joined_on', current_date::text))::text)
        when n = 'p_rows' then quote_literal('[]')
        when n = 'p_filters' then quote_literal('{}')
        when n = 'p_details' then 'null'
        else quote_literal(function_payload::text) end || '::jsonb'
      when v_t = 'date' then case when n = 'p_until' or n = 'p_due_date' or n = 'p_end' then 'current_date + 7'
        when n = 'p_start' then 'current_date + 1' else 'current_date' end
      when v_t in ('integer', 'bigint') then case n when 'p_days' then '3' when 'p_amount_minor' then '100' when 'p_rows' then '1' else '1' end
      when v_t = 'boolean' then case n when 'p_on_hold' then 'true' when 'p_include_archived' then 'true' else 'false' end
      when v_t = 'account_status' then quote_literal('suspended') || '::account_status'
      when v_t = 'attendance_status' then quote_literal('present') || '::attendance_status'
      when v_t = 'task_status' then quote_literal('completed') || '::task_status'
      when v_t = 'invoice_adjustment_type' then quote_literal('credit_note') || '::invoice_adjustment_type'
      when v_t = 'text' then quote_literal(case
        when n in ('p_reason', 'p_note', 'p_message', 'p_subject') then 'Security catalogue reason text'
        when n = 'p_details' then 'Security catalogue details'
        when n = 'p_type' and v_name like 'privacy%' then 'access'
        when n = 'p_type' and v_name = 'member_portal_privacy_submit' then 'access'
        when n = 'p_type' and v_name = 'report_run' then 'audit_logs'
        when n = 'p_type' then 'members'
        when n = 'p_kind' and v_name like 'import%' then 'members'
        when n = 'p_kind' then 'new'
        when n = 'p_label' then 'Pwned import'
        when n = 'p_format' then 'csv'
        when n = 'p_code' then 'SECCODE'
        when n = 'p_email' then 'sec.admin.a@example.test'
        when n = 'p_month' then to_char(current_date, 'YYYY-MM')
        when n = 'p_check_in' then '09:00'
        when n = 'p_check_out' then '10:00'
        when n = 'p_status' then 'completed'
        when n = 'p_resolution' then 'upheld'
        when n = 'p_utr' then '123456789012'
        when n = 'p_base_url' then 'https://example.test'
        when n = 'p_phone' then '+919811122233'
        when n = 'p_token' then 'sec-test-token-0123456789abcdef0123456789abcdef'
        when n = 'p_category' then 'front_desk'
        when n = 'p_body' then 'Pwned note body'
        when n = 'p_url' then 'https://example.test'
        when n = 'p_key' then 'health_access'
        else 'x' end)
      else 'null::' || v_t
    end;
    v_args := v_args || v_arg;
  end loop;
  return format('%I(%s)', v_name, array_to_string(v_args, ', '));
end $f$;

do $$
declare
  r record;
  pz record;
  v_call text;
  v_res text;
  v_out text;
  v_before text;
begin
  update profiles set account_status = 'suspended' where id = 'e1000000-0000-0000-0000-000000000005';
  v_before := pg_temp.sec_digest_a();
  for r in
    select p.oid, p.proname || '(' || oidvectortypes(p.proargtypes) || ')' as sig
    from pg_proc p
    where p.pronamespace = 'public'::regnamespace
      and not exists (select 1 from pg_depend d where d.classid = 'pg_proc'::regclass and d.objid = p.oid and d.deptype = 'e')
      and (has_function_privilege('authenticated', p.oid, 'execute') or has_function_privilege('anon', p.oid, 'execute'))
    order by 2
  loop
    v_call := 'select (' || pg_temp.sec_args(r.oid) || ')::text';
    for pz in select * from (values
        ('anon', null::uuid),
        ('member', 'e1000000-0000-0000-0000-000000000003'::uuid),
        ('staff', 'e1000000-0000-0000-0000-000000000002'::uuid),
        ('other_admin', 'e1000000-0000-0000-0000-000000000004'::uuid),
        ('suspended', 'e1000000-0000-0000-0000-000000000005'::uuid),
        ('admin', 'e1000000-0000-0000-0000-000000000001'::uuid)) x(persona, uid)
    loop
      begin
        if pz.uid is null then
          perform test.logout();
          execute 'set local role anon';
        else
          perform test.login(pz.uid);
          execute 'set local role authenticated';
        end if;
        execute v_call into v_res;
        execute 'reset role';
        v_out := 'ok';
        if v_res ilike '%zyxwv%' or v_res like '%9811122233%' then v_out := v_out || '+LEAK_MEMBER'; end if;
        if v_res like '%HLTHSENTINEL%' then v_out := v_out || '+LEAK_HEALTH'; end if;
        if v_res like '%NOTESENTINEL%' then v_out := v_out || '+LEAK_NOTE'; end if;
        if pg_temp.sec_digest_a() <> v_before then v_out := v_out || '+MUTATED'; end if;
        raise exception using errcode = 'RGT01', message = v_out;
      exception
        when sqlstate 'RGT01' then v_out := sqlerrm;
        when sqlstate 'P0001' then v_out := sqlerrm;
        when insufficient_privilege then v_out := 'DENIED';
        when others then v_out := 'ERR ' || sqlstate || ' ' || left(sqlerrm, 80);
      end;
      execute 'reset role';
      insert into sec_obs values (r.sig, pz.persona, v_out);
    end loop;
  end loop;
  perform test.logout();
end $$;

-- Expected access per persona. A function that starts answering `ok` for a
-- persona outside its list fails this test: add it here only after checking the
-- SOP (staff: no finance/health/settings; member: own records only).
do $$
declare
  -- pure helpers and "who am I" functions: callable by any signed-in account, no tenant data
  v_helpers text[] := array[
    'business_today()', 'can_send_whatsapp()', 'current_gym_id()', 'current_member_id()', 'current_profile()',
    'current_role_name()', 'current_staff_profile()',
    'effective_membership_status(date, date, integer, integer, date, date, boolean, boolean, date)',
    'financial_year_for(date)', 'format_inr(bigint)', 'gstin_is_valid(text)', 'has_app_permission(text)',
    'has_health_access()', 'is_admin()', 'is_member()', 'is_service_role()', 'is_staff()',
    'public_site_url_is_valid(text)', 'normalise_phone(text)', 'app_error(text, text, jsonb)'];
  v_public text[] := array['auth_login_failure_record(text, text)', 'invoice_public_get(text)', 'public_site_profile(uuid)'];
  v_member_ok text[] := array[
    'app_bootstrap()', 'attendance_today()', 'require_current_member()', 'task_list(jsonb)', 'upi_orders_list(jsonb)',
    'member_portal_history()', 'member_portal_invoices()', 'member_portal_notifications()', 'member_portal_payments()',
    'member_portal_privacy_requests()', 'member_portal_privacy_submit(text, text)', 'member_portal_request_renewal(text)',
    'member_portal_summary()', 'member_portal_support_request(text, text)', 'member_portal_update_preferences(jsonb)',
    'member_portal_update_profile(jsonb)',
    -- 11.9: members read the timetable (everyone + own personal entries)
    'timetable_list(jsonb)',
    -- 11.11: members list their own goals and in-app goal reminders
    'goal_my_list()', 'goal_notifications_my()',
    -- 11.13: members read and change their own steps, water and goals (no member-id argument)
    'activity_my_range(date, date)', 'activity_log_steps(jsonb)', 'activity_add_water(date, integer)', 'activity_set_goals(integer, integer)',
    -- 11.14: own profile photo
    'profile_set_my_photo(text)'];
  v_member_mutate text[] := array[
    'member_portal_privacy_submit(text, text)', 'member_portal_request_renewal(text)', 'member_portal_support_request(text, text)',
    'member_portal_update_preferences(jsonb)', 'member_portal_update_profile(jsonb)',
    -- 11.13: own daily activity row / own goals
    'activity_log_steps(jsonb)', 'activity_add_water(date, integer)', 'activity_set_goals(integer, integer)', 'profile_set_my_photo(text)'];
  -- SOP 2: staff work with member records, attendance, notes and tasks; no finance,
  -- health (without permission), settings, roles or reports.
  v_staff_ok text[] := array[
    'app_bootstrap()', 'assert_staff_or_admin()', 'attendance_check_in()', 'attendance_check_out()',
    'attendance_corrections_list(uuid)', 'attendance_history(uuid, date, date)', 'attendance_my_summary(text)',
    'attendance_settings_get()', 'attendance_today()', 'coupon_quote(text, uuid, uuid, text)',
    'member_create(jsonb)', 'member_get(uuid)', 'member_note_add(uuid, text, text)', 'member_notes_list(uuid, boolean)',
    'member_update(uuid, jsonb)', 'members_duplicates(text, uuid)', 'members_list(jsonb)', 'membership_get(uuid)',
    'memberships_for_member(uuid)', 'notification_preferences_get(uuid)', 'staff_member_summary(uuid)',
    'task_create(jsonb)', 'task_escalate(uuid, text)', 'task_list(jsonb)', 'task_reschedule(uuid, date, text)',
    'task_update_status(uuid, task_status)', 'upi_orders_list(jsonb)', 'upi_pending_count()', 'whatsapp_queue_counts()',
    -- 11.7: a staff member lists only their own finalised/paid payslips
    'payslip_my_list()',
    -- 11.9: staff read the timetable (trainers also manage it; the catalogue's arguments never succeed in writing)
    'timetable_list(jsonb)',
    -- 11.11: read-only view of a member's goals (weight goals only with health access)
    'goal_list_for_member(uuid)', 'profile_set_my_photo(text)'];
  v_staff_mutate text[] := array[
    'attendance_check_in()', 'attendance_check_out()', 'member_create(jsonb)', 'member_note_add(uuid, text, text)',
    'member_update(uuid, jsonb)', 'task_create(jsonb)', 'task_escalate(uuid, text)', 'task_reschedule(uuid, date, text)',
    'task_update_status(uuid, task_status)', 'profile_set_my_photo(text)'];
  -- suspended accounts: only data-free helpers (gym-scoped lists resolve to no gym and return nothing)
  v_suspended_ok text[] := array['attendance_history(uuid, date, date)', 'attendance_today()', 'task_list(jsonb)'];
  v_bad text;
  v_count integer;
begin
  select count(distinct fn) into v_count from sec_obs;
  if v_count < 150 or v_count <> (
    select count(*) from pg_proc p where p.pronamespace = 'public'::regnamespace
      and not exists (select 1 from pg_depend d where d.classid = 'pg_proc'::regclass and d.objid = p.oid and d.deptype = 'e')
      and (has_function_privilege('authenticated', p.oid, 'execute') or has_function_privilege('anon', p.oid, 'execute'))) then
    raise exception '11.1 catalogue covered % functions; expected every API-executable function', v_count;
  end if;

  -- no unexpected SQL errors (bad arguments would make the matrix meaningless)
  select string_agg(fn || ' [' || persona || '] ' || outcome, '; ') into v_bad from sec_obs where outcome like 'ERR %';
  if v_bad is not null then raise exception '11.1 catalogue: unexpected errors: %', v_bad; end if;

  -- anon: only the public allow-list
  select string_agg(fn || '=' || outcome, '; ') into v_bad from sec_obs
  where persona = 'anon' and outcome <> 'DENIED' and not (fn = any (v_public));
  if v_bad is not null then raise exception '11.1 anon reached: %', v_bad; end if;

  -- allow-lists per persona
  select string_agg(fn || ' [' || persona || ']=' || outcome, '; ') into v_bad from sec_obs
  where outcome like 'ok%' and not (fn = any (v_helpers || v_public)) and (
       (persona = 'member' and not (fn = any (v_member_ok)))
    or (persona = 'staff' and not (fn = any (v_staff_ok)))
    or (persona = 'suspended' and not (fn = any (v_suspended_ok))));
  if v_bad is not null then raise exception '11.1 functions answered for a persona outside its allow-list: %', v_bad; end if;

  -- data leaks: the victim's identity/health/notes never reach another member,
  -- another gym or a suspended account; health never reaches staff without permission
  select string_agg(fn || ' [' || persona || ']=' || outcome, '; ') into v_bad from sec_obs
  where fn <> 'invoice_public_get(text)' and (
       (persona in ('anon', 'member', 'other_admin', 'suspended') and outcome like '%LEAK%')
    or (persona = 'staff' and outcome like '%LEAK_HEALTH%'));
  if v_bad is not null then raise exception '11.1 data leak: %', v_bad; end if;

  -- writes to gym A data only by the owner, or by member/staff through their own actions
  select string_agg(fn || ' [' || persona || ']=' || outcome, '; ') into v_bad from sec_obs
  where outcome like '%MUTATED%' and fn <> 'invoice_public_get(text)' and (
       persona in ('anon', 'other_admin', 'suspended')
    or (persona = 'member' and not (fn = any (v_member_mutate)))
    or (persona = 'staff' and not (fn = any (v_staff_mutate))));
  if v_bad is not null then raise exception '11.1 unauthorised write to another tenant/member: %', v_bad; end if;

  -- positive controls: the arguments are realistic enough to succeed for the right persona
  select count(*) into v_count from sec_obs where persona = 'admin' and outcome like 'ok%';
  if v_count < 110 then raise exception '11.1 positive control: only % functions succeeded for the owner', v_count; end if;
  select string_agg(x, ', ') into v_bad from unnest(array[
      'member_portal_summary()', 'member_portal_invoices()', 'member_portal_update_preferences(jsonb)']) x
    where not exists (select 1 from sec_obs where fn = x and persona = 'member' and outcome like 'ok%');
  if v_bad is not null then raise exception '11.1 positive control: member could not use %', v_bad; end if;
  select string_agg(x, ', ') into v_bad from unnest(array[
      'members_list(jsonb)', 'member_get(uuid)', 'member_note_add(uuid, text, text)', 'attendance_check_in()', 'task_create(jsonb)']) x
    where not exists (select 1 from sec_obs where fn = x and persona = 'staff' and outcome like 'ok%');
  if v_bad is not null then raise exception '11.1 positive control: staff could not use %', v_bad; end if;
end $$;
rollback;

-- ===========================================================================
-- Part 2: targeted regressions for the 11.1 fixes
-- ===========================================================================
begin;
insert into auth.users (id, email) values
  ('e6000000-0000-0000-0000-000000000001', 'sec2.admin@example.test'),
  ('e6000000-0000-0000-0000-000000000002', 'sec2.member@example.test'),
  ('e6000000-0000-0000-0000-000000000003', 'sec2.staff@example.test'),
  ('e6000000-0000-0000-0000-000000000004', 'sec2.admin.nohealth@example.test');
insert into gyms (id, legal_name, display_name, address_line1, city, state, postal_code, phone, email) values
  ('e7000000-0000-0000-0000-000000000001', 'Sec Two LLP', 'Sec Two', 'Street', 'Pune', 'MH', '411001', '+919876522001', 's2@example.test');
insert into profiles (id, gym_id, email, display_name, account_status) values
  ('e6000000-0000-0000-0000-000000000001', 'e7000000-0000-0000-0000-000000000001', 'sec2.admin@example.test', 'Sec2 Admin', 'active'),
  ('e6000000-0000-0000-0000-000000000002', 'e7000000-0000-0000-0000-000000000001', 'sec2.member@example.test', 'Sec2 Member', 'active'),
  ('e6000000-0000-0000-0000-000000000003', 'e7000000-0000-0000-0000-000000000001', 'sec2.staff@example.test', 'Sec2 Staff', 'active'),
  ('e6000000-0000-0000-0000-000000000004', 'e7000000-0000-0000-0000-000000000001', 'sec2.admin.nohealth@example.test', 'Sec2 Admin NH', 'active');
insert into user_roles (user_id, gym_id, role, permissions) values
  ('e6000000-0000-0000-0000-000000000001', 'e7000000-0000-0000-0000-000000000001', 'admin', '{}'),
  ('e6000000-0000-0000-0000-000000000002', 'e7000000-0000-0000-0000-000000000001', 'member', '{}'),
  ('e6000000-0000-0000-0000-000000000003', 'e7000000-0000-0000-0000-000000000001', 'staff', '{"health_access": true}'),
  ('e6000000-0000-0000-0000-000000000004', 'e7000000-0000-0000-0000-000000000001', 'admin', '{"health_access": false}');
insert into members (id, gym_id, member_code, auth_user_id, full_name, phone, emergency_contact_name, emergency_contact_phone, joined_on) values
  ('e8000000-0000-0000-0000-000000000001', 'e7000000-0000-0000-0000-000000000001', 'S2-1', 'e6000000-0000-0000-0000-000000000002',
   'Sec2 Linked', '+919811133301', 'EC', '+919800000001', current_date),
  ('e8000000-0000-0000-0000-000000000002', 'e7000000-0000-0000-0000-000000000001', 'S2-2', null,
   'Sec2 Unlinked', '+919811133302', 'EC', '+919800000002', current_date);
insert into health_declarations (gym_id, member_id, version, ongoing_conditions, emergency_contact_name, emergency_contact_phone,
  privacy_acknowledged, acknowledgement_version, is_current) values
  ('e7000000-0000-0000-0000-000000000001', 'e8000000-0000-0000-0000-000000000001', 1, 'OWN-CONDITION', 'EC', '+919800000001', true, 'v1', true),
  ('e7000000-0000-0000-0000-000000000001', 'e8000000-0000-0000-0000-000000000002', 1, 'OTHER-CONDITION', 'EC', '+919800000002', true, 'v1', true);

-- 11.1.1 health_list: a member reads only their own declarations
select test.login('e6000000-0000-0000-0000-000000000002');
set local role authenticated;
do $$
declare v jsonb;
begin
  v := health_list('e8000000-0000-0000-0000-000000000001');
  if v::text not like '%OWN-CONDITION%' then raise exception 'Member must read own health declaration'; end if;
  begin
    v := health_list('e8000000-0000-0000-0000-000000000002');
    raise exception 'LEAK: member read the health declaration of a member without a login: %', v;
  exception when sqlstate 'P0001' then
    if sqlerrm <> 'FORBIDDEN' then raise; end if;
  end;
end $$;
reset role;

-- staff with explicit health permission may read; admin without it may not
select test.login('e6000000-0000-0000-0000-000000000003');
set local role authenticated;
do $$
begin
  if health_list('e8000000-0000-0000-0000-000000000002')::text not like '%OTHER-CONDITION%' then
    raise exception 'Staff with health_access must read health declarations';
  end if;
end $$;
reset role;
select test.login('e6000000-0000-0000-0000-000000000004');
set local role authenticated;
do $$
begin
  begin
    perform health_list('e8000000-0000-0000-0000-000000000002');
    raise exception 'Admin with health_access=false read health declarations';
  exception when sqlstate 'P0001' then
    if sqlerrm <> 'FORBIDDEN' then raise; end if;
  end;
  if member_get('e8000000-0000-0000-0000-000000000002') -> 'health_declaration' <> 'null'::jsonb then
    raise exception 'member_get must hide health from an admin without health_access';
  end if;
end $$;
reset role;

-- 11.1.2 member_get: a suspended admin with a still-valid JWT is refused
update profiles set account_status = 'suspended' where id = 'e6000000-0000-0000-0000-000000000001';
select test.login('e6000000-0000-0000-0000-000000000001');
set local role authenticated;
do $$
begin
  begin
    perform member_get('e8000000-0000-0000-0000-000000000002');
    raise exception 'Suspended admin could read a member record';
  exception when sqlstate 'P0001' then
    if sqlerrm <> 'FORBIDDEN' then raise; end if;
  end;
end $$;
reset role;
update profiles set account_status = 'active' where id = 'e6000000-0000-0000-0000-000000000001';

-- 11.1.3 password hook: attempt limit counts only real (hook-recorded) failures
do $$
declare
  v jsonb;
  i integer;
begin
  -- 25 anon-reported failures for the address must not lock the account
  for i in 1 .. 25 loop
    perform auth_login_failure_record('sec2.admin@example.test', 'invalid_credentials');
  end loop;
  v := hook_password_verification_attempt(jsonb_build_object('user_id', 'e6000000-0000-0000-0000-000000000001', 'valid', true));
  if v ->> 'decision' <> 'continue' then raise exception 'App-reported failures must not lock an account: %', v; end if;
  for i in 1 .. 9 loop
    v := hook_password_verification_attempt(jsonb_build_object('user_id', 'e6000000-0000-0000-0000-000000000001', 'valid', false));
    if v ->> 'decision' <> 'continue' then raise exception 'Rejected too early at attempt %', i; end if;
  end loop;
  v := hook_password_verification_attempt(jsonb_build_object('user_id', 'e6000000-0000-0000-0000-000000000001', 'valid', false));
  if v ->> 'decision' <> 'reject' then raise exception '10th failure must trigger the attempt limit: %', v; end if;
  v := hook_password_verification_attempt(jsonb_build_object('user_id', 'e6000000-0000-0000-0000-000000000001', 'valid', true));
  if v ->> 'decision' <> 'reject' then raise exception 'Correct password during the lock window must be rejected: %', v; end if;
  if not exists (select 1 from auth_security_events where user_id = 'e6000000-0000-0000-0000-000000000001'
                 and event_type = 'login_rate_limited' and reason = 'auth_hook') then
    raise exception 'Lockout must be recorded as a security event';
  end if;
  -- another account is unaffected; unknown users continue
  v := hook_password_verification_attempt(jsonb_build_object('user_id', 'e6000000-0000-0000-0000-000000000004', 'valid', true));
  if v ->> 'decision' <> 'continue' then raise exception 'Lockout leaked to another account'; end if;
  v := hook_password_verification_attempt(jsonb_build_object('user_id', gen_random_uuid(), 'valid', false));
  if v ->> 'decision' <> 'continue' then raise exception 'Unknown user must continue (no enumeration)'; end if;
  -- the window passes
  update auth_security_events set created_at = created_at - interval '16 minutes'
  where user_id = 'e6000000-0000-0000-0000-000000000001';
  v := hook_password_verification_attempt(jsonb_build_object('user_id', 'e6000000-0000-0000-0000-000000000001', 'valid', true));
  if v ->> 'decision' <> 'continue' then raise exception 'Lock must expire after 15 minutes'; end if;
  if has_function_privilege('authenticated', 'public.hook_password_verification_attempt(jsonb)', 'execute')
     or has_function_privilege('anon', 'public.hook_password_verification_attempt(jsonb)', 'execute') then
    raise exception 'The Auth hook must not be callable by API roles';
  end if;
end $$;

-- 11.1.4 client IP: the edge header wins over a spoofable X-Forwarded-For
do $$
begin
  perform set_config('request.headers', '{"x-forwarded-for": "1.2.3.4, 9.9.9.9", "cf-connecting-ip": "5.6.7.8"}', true);
  if request_client_ip() <> '5.6.7.8' then raise exception 'request_client_ip must prefer cf-connecting-ip'; end if;
  perform set_config('request.headers', '{"x-forwarded-for": "1.2.3.4, 9.9.9.9"}', true);
  if request_client_ip() <> '1.2.3.4' then raise exception 'request_client_ip fallback changed'; end if;
  perform set_config('request.headers', '', true);
  if request_client_ip() is not null then raise exception 'No headers must give no IP'; end if;
end $$;

-- 11.1.5 / 11.1.6 / 11.1.7 catalogue: search_path, server-only tables, one permissive policy per command
do $$
declare v_bad text;
begin
  select string_agg(p.oid::regprocedure::text, ', ') into v_bad
  from pg_proc p where p.pronamespace = 'public'::regnamespace
    and not exists (select 1 from pg_depend d where d.classid = 'pg_proc'::regclass and d.objid = p.oid and d.deptype = 'e')
    and not exists (select 1 from unnest(coalesce(p.proconfig, '{}')) c where c like 'search_path=%');
  if v_bad is not null then raise exception 'Functions without a fixed search_path: %', v_bad; end if;

  select string_agg(c.relname, ', ') into v_bad from pg_class c
  where c.relnamespace = 'public'::regnamespace and c.relkind = 'r' and c.relrowsecurity
    and not exists (select 1 from pg_policies p where p.schemaname = 'public' and p.tablename = c.relname);
  if v_bad is not null then raise exception 'RLS tables without any policy: %', v_bad; end if;
  select string_agg(t, ', ') into v_bad from unnest(array['health_declaration_reviews', 'invoice_share_links',
    'provider_webhook_events', 'rate_limit_counters']) t
  where not exists (select 1 from pg_policies p where p.schemaname = 'public' and p.tablename = t
                      and p.permissive = 'RESTRICTIVE' and p.qual = 'false')
     or exists (select 1 from pg_policies p where p.schemaname = 'public' and p.tablename = t and p.permissive = 'PERMISSIVE');
  if v_bad is not null then raise exception 'Server-only tables need exactly a deny-all policy: %', v_bad; end if;

  select string_agg(distinct a.tablename || ':' || b.cmd, ', ') into v_bad
  from pg_policies a join pg_policies b on b.schemaname = a.schemaname and b.tablename = a.tablename and b.policyname <> a.policyname
  where a.schemaname = 'public' and a.permissive = 'PERMISSIVE' and b.permissive = 'PERMISSIVE'
    and a.roles && b.roles and (a.cmd = b.cmd or a.cmd = 'ALL' or b.cmd = 'ALL');
  if v_bad is not null then raise exception 'Multiple permissive policies for one command: %', v_bad; end if;
end $$;

-- merged policies keep the same row access (grants are revoked in production;
-- granted here inside the rolled-back transaction only to exercise RLS)
grant select on members, health_declarations to authenticated;
select test.login('e6000000-0000-0000-0000-000000000002');
set local role authenticated;
do $$
begin
  if (select count(*) from health_declarations) <> 1 or (select count(*) from members) <> 1
     or (select count(*) from profiles) <> 1 or (select count(*) from user_roles) <> 1 then
    raise exception 'Member must see only own rows after the policy merge';
  end if;
end $$;
reset role;
select test.login('e6000000-0000-0000-0000-000000000003');
set local role authenticated;
do $$
begin
  if (select count(*) from members) <> 2 or (select count(*) from health_declarations) <> 2
     or (select count(*) from profiles) <> 1 then
    raise exception 'Staff row access changed after the policy merge';
  end if;
end $$;
reset role;
select test.login('e6000000-0000-0000-0000-000000000001');
set local role authenticated;
do $$
begin
  if (select count(*) from members) <> 2 or (select count(*) from profiles) <> 4
     or (select count(*) from user_roles) <> 4 then
    raise exception 'Admin row access changed after the policy merge';
  end if;
end $$;
reset role;
select test.login('e6000000-0000-0000-0000-000000000004');
set local role authenticated;
do $$
begin
  -- admin without health permission sees no health rows
  if (select count(*) from health_declarations) <> 0 then raise exception 'Admin without health_access sees health rows'; end if;
end $$;
reset role;
select test.login('e1000000-0000-0000-0000-0000000000ff');
set local role authenticated;
do $$
begin
  if (select count(*) from members) + (select count(*) from profiles) <> 0 then
    raise exception 'An unknown user sees rows';
  end if;
end $$;
reset role;
rollback;

-- ===== 11_2_correctness tests =====
-- 11.2 business-correctness tests. Parts 1-6 roll back; part 7 (concurrency)
-- commits its own fixtures because two real connections (dblink) must see them.

create or replace function test.c2_fixtures()
returns void
language plpgsql
as $$
begin
  insert into auth.users (id, email) values
    ('e5000000-0000-0000-0000-000000000001', 'c2.owner@example.test'),
    ('e5000000-0000-0000-0000-000000000002', 'c2.staff@example.test'),
    ('e5000000-0000-0000-0000-000000000003', 'c2.member@example.test'),
    ('e5000000-0000-0000-0000-000000000004', 'c2.other@example.test');
  insert into gyms (id, legal_name, display_name, address_line1, city, state, postal_code, phone, email) values
    ('e5100000-0000-0000-0000-000000000001', 'Correct Gym LLC', 'Correct Gym', 'One Street', 'Pune', 'MH', '411001', '+919876543210', 'cg2@example.test'),
    ('e5100000-0000-0000-0000-000000000002', 'Other Gym LLC', 'Other Gym', 'Two Street', 'Pune', 'MH', '411002', '+919876543211', 'og2@example.test');
  insert into profiles (id, gym_id, email, display_name, account_status) values
    ('e5000000-0000-0000-0000-000000000001', 'e5100000-0000-0000-0000-000000000001', 'c2.owner@example.test', 'Owner', 'active'),
    ('e5000000-0000-0000-0000-000000000002', 'e5100000-0000-0000-0000-000000000001', 'c2.staff@example.test', 'Staff', 'active'),
    ('e5000000-0000-0000-0000-000000000003', 'e5100000-0000-0000-0000-000000000001', 'c2.member@example.test', 'Member', 'active'),
    ('e5000000-0000-0000-0000-000000000004', 'e5100000-0000-0000-0000-000000000002', 'c2.other@example.test', 'Other Owner', 'active');
  insert into user_roles (user_id, gym_id, role, assigned_by) values
    ('e5000000-0000-0000-0000-000000000001', 'e5100000-0000-0000-0000-000000000001', 'admin', 'e5000000-0000-0000-0000-000000000001'),
    ('e5000000-0000-0000-0000-000000000002', 'e5100000-0000-0000-0000-000000000001', 'staff', 'e5000000-0000-0000-0000-000000000001'),
    ('e5000000-0000-0000-0000-000000000003', 'e5100000-0000-0000-0000-000000000001', 'member', 'e5000000-0000-0000-0000-000000000001'),
    ('e5000000-0000-0000-0000-000000000004', 'e5100000-0000-0000-0000-000000000002', 'admin', 'e5000000-0000-0000-0000-000000000004');
  insert into staff_profiles (id, gym_id, user_id, staff_code, full_name, phone, email, designation, joining_date) values
    ('e5200000-0000-0000-0000-000000000001', 'e5100000-0000-0000-0000-000000000001', 'e5000000-0000-0000-0000-000000000002', 'ST-01', 'Staff One', '+919876500101', 'c2.staff@example.test', 'Trainer', date '2026-01-01');
  insert into members (id, gym_id, member_code, auth_user_id, full_name, phone, emergency_contact_name, emergency_contact_phone, joined_on, status) values
    ('e5300000-0000-0000-0000-000000000001', 'e5100000-0000-0000-0000-000000000001', 'CG2-0001', 'e5000000-0000-0000-0000-000000000003', 'Member One', '+919876510001', 'E', '+919876510002', date '2026-01-01', 'active'),
    ('e5300000-0000-0000-0000-000000000002', 'e5100000-0000-0000-0000-000000000001', 'CG2-0002', null, 'Member Two', '+919876510003', 'E', '+919876510004', date '2026-01-01', 'active'),
    ('e5300000-0000-0000-0000-000000000003', 'e5100000-0000-0000-0000-000000000002', 'OG2-0001', null, 'Other Member', '+919876510005', 'E', '+919876510006', date '2026-01-01', 'active');
  insert into notification_preferences (member_id, gym_id, whatsapp_enabled, email_enabled, service_updates, payment_reminders, rejoining_marketing) values
    ('e5300000-0000-0000-0000-000000000001', 'e5100000-0000-0000-0000-000000000001', true, false, true, true, true),
    ('e5300000-0000-0000-0000-000000000002', 'e5100000-0000-0000-0000-000000000001', true, false, true, true, true);
  insert into membership_plans (id, gym_id, name, plan_type, duration_months, price_minor, tax_rate_bps, tax_inclusive, freeze_allowed, max_freeze_days, is_active) values
    ('e5400000-0000-0000-0000-000000000001', 'e5100000-0000-0000-0000-000000000001', 'Monthly', 'monthly', 1, 150000, 0, false, true, 10, true),
    ('e5400000-0000-0000-0000-000000000002', 'e5100000-0000-0000-0000-000000000001', 'Quarterly', 'quarterly', 3, 400000, 0, false, false, 0, true);
  update notification_templates set is_active = true where gym_id = 'e5100000-0000-0000-0000-000000000001' and channel = 'whatsapp';
  update gyms set settings = settings || '{"whatsapp_mode":"cloud_api"}'::jsonb where id = 'e5100000-0000-0000-0000-000000000001';
end;
$$;

create or replace function test.c2_expect(p_sql text, p_code text, p_label text)
returns void
language plpgsql
as $$
begin
  begin
    execute p_sql;
  exception when sqlstate 'P0001' then
    if sqlerrm <> p_code then
      declare v_hint text; begin get stacked diagnostics v_hint = pg_exception_hint;
      raise exception '%: expected %, got % (%)', p_label, p_code, sqlerrm, v_hint; end;
    end if;
    return;
  when others then
    raise exception '%: expected app error %, got SQLSTATE % (%)', p_label, p_code, sqlstate, sqlerrm;
  end;
  raise exception '%: expected error % but the call succeeded', p_label, p_code;
end;
$$;
grant execute on all functions in schema test to anon, authenticated, service_role;

-- ===========================================================================
-- Part 1: member merge moves every child record and the login
-- ===========================================================================
begin;
select test.c2_fixtures();
select test.login('e5000000-0000-0000-0000-000000000001');
do $$
declare
  v_src uuid := 'e5300000-0000-0000-0000-000000000001';  -- has the member login
  v_tgt uuid := 'e5300000-0000-0000-0000-000000000002';
  m memberships; i invoices; p payments; r record; v_left bigint; v_bad text := '';
begin
  -- source: an old paid period with a credit note; target: a later period
  m := membership_create(jsonb_build_object('member_id', v_src, 'plan_id', 'e5400000-0000-0000-0000-000000000001',
        'start_date', business_today() - 120));
  select * into i from invoices where membership_id = m.id;
  perform invoice_adjustment_create(i.id, 'credit_note', 10000, 'loyalty credit');
  p := payment_record(jsonb_build_object('member_id', v_src, 'membership_id', m.id, 'amount_minor', 140000, 'mode', 'cash'));
  perform membership_create(jsonb_build_object('member_id', v_tgt, 'plan_id', 'e5400000-0000-0000-0000-000000000001',
        'start_date', business_today()));
  perform member_note_add(v_src, 'Prefers morning batch', 'general');
  perform privacy_request_create(v_src, 'access', 'Wants a copy of records');
  insert into payment_orders (gym_id, order_ref, member_id, plan_id, kind, created_via, plan_name_snapshot, base_minor,
      discount_minor, taxable_minor, tax_minor, tax_rate_bps, tax_inclusive, amount_minor, start_date, expires_at, created_by,
      vpa_snapshot, payee_name_snapshot)
    values ('e5100000-0000-0000-0000-000000000001', 'RGP-AAAAAA', v_src, 'e5400000-0000-0000-0000-000000000001', 'new', 'desk',
      'Monthly', 150000, 0, 150000, 0, 0, false, 150000, business_today(), now() + interval '30 minutes', auth.uid(),
      'gym@okicici', 'Correct Gym');
  insert into coupons (gym_id, code, kind, amount_minor) values ('e5100000-0000-0000-0000-000000000001', 'MERGE1', 'flat', 500);
  insert into coupon_redemptions (gym_id, coupon_id, member_id, plan_id, kind, reference, base_minor, discount_minor)
    select gym_id, id, v_src, 'e5400000-0000-0000-0000-000000000001', 'new', 'merge-test', 150000, 500 from coupons where code = 'MERGE1';
  perform health_declaration_submit(v_src, jsonb_build_object('privacy_acknowledged', true,
        'emergency_contact_name', 'Contact', 'emergency_contact_phone', '9876510099'));
  insert into health_access_log (gym_id, member_id, accessed_by, actor_role, access_kind)
    values ('e5100000-0000-0000-0000-000000000001', v_src, auth.uid(), 'admin', 'profile_view');

  perform member_merge(v_src, v_tgt, 'Same person registered twice');

  -- every table with a foreign key to members (except the merge bookkeeping)
  for r in
    select c.conrelid::regclass::text as tbl, a.attname as col
    from pg_constraint c join pg_attribute a on a.attrelid = c.conrelid and a.attnum = c.conkey[1]
    where c.contype = 'f' and c.confrelid = 'members'::regclass and c.conrelid <> 'members'::regclass
  loop
    execute format('select count(*) from %s where %I = $1', r.tbl, r.col) into v_left using v_src;
    if v_left > 0 then v_bad := v_bad || format('%s.%s=%s ', r.tbl, r.col, v_left); end if;
  end loop;
  if (select count(*) from consent_records where subject_id = v_src) > 0 then v_bad := v_bad || 'consent_records '; end if;
  if v_bad <> '' then raise exception 'merge left records on the merged-away member: %', v_bad; end if;

  if (select auth_user_id from members where id = v_tgt) is distinct from 'e5000000-0000-0000-0000-000000000003'::uuid
     or (select auth_user_id from members where id = v_src) is not null then
    raise exception 'merge did not carry the member login to the kept record';
  end if;
  if (select merged_into_member_id from members where id = v_src) <> v_tgt then raise exception 'source not marked merged'; end if;
  if not exists (select 1 from invoice_adjustments where member_id = v_tgt) then raise exception 'credit note not moved'; end if;
  if not exists (select 1 from audit_logs where action = 'member.merged' and entity_id = v_tgt and (context ->> 'login') = 'moved') then
    raise exception 'merge audit missing login outcome';
  end if;
  -- the append-only guards still hold outside a merge
  begin
    update invoice_adjustments set reason = 'tampered' where member_id = v_tgt;
    raise exception 'invoice adjustment became editable';
  exception when check_violation then null; end;
  begin
    update health_access_log set member_id = v_src where member_id = v_tgt;
    raise exception 'health access log became editable';
  exception when check_violation then null; end;
end $$;
rollback;

begin;
select test.c2_fixtures();
select test.login('e5000000-0000-0000-0000-000000000001');
do $$
begin
  perform membership_create(jsonb_build_object('member_id', 'e5300000-0000-0000-0000-000000000001',
    'plan_id', 'e5400000-0000-0000-0000-000000000001', 'start_date', business_today()));
  perform membership_create(jsonb_build_object('member_id', 'e5300000-0000-0000-0000-000000000002',
    'plan_id', 'e5400000-0000-0000-0000-000000000001', 'start_date', business_today() + 10));
  perform test.c2_expect($q$select member_merge('e5300000-0000-0000-0000-000000000001', 'e5300000-0000-0000-0000-000000000002', 'duplicate record')$q$,
    'CONFLICT', 'merge with overlapping periods must be refused');
  perform test.c2_expect($q$select member_merge('e5300000-0000-0000-0000-000000000001', 'e5300000-0000-0000-0000-000000000003', 'duplicate record')$q$,
    'NOT_FOUND', 'merge across gyms');
end $$;
-- staff cannot merge
select test.login('e5000000-0000-0000-0000-000000000002');
do $$
begin
  perform test.c2_expect($q$select member_merge('e5300000-0000-0000-0000-000000000001', 'e5300000-0000-0000-0000-000000000002', 'duplicate record')$q$,
    'FORBIDDEN', 'staff merge');
end $$;
rollback;

-- ===========================================================================
-- Part 2: membership maths, plans, GST, freeze / extend / hold
-- ===========================================================================
begin;
select test.c2_fixtures();
select test.login('e5000000-0000-0000-0000-000000000001');
do $$
declare
  t record; m1 memberships; m2 memberships; m3 memberships; pl membership_plans; i invoices; v_next date;
begin
  -- End-date rule as implemented (owner decision pending on month-end starts):
  -- start + N calendar months - 1 day; PostgreSQL clamps 31 Jan + 1 month to
  -- 28 Feb, so a 31 Jan start ends 27 Feb.
  if membership_end_date('2026-01-15', 1, null) <> '2026-02-14' then raise exception 'monthly end date'; end if;
  if membership_end_date('2026-01-31', 1, null) <> '2026-02-27' then raise exception 'month-end rule changed: %', membership_end_date('2026-01-31', 1, null); end if;
  if membership_end_date('2028-01-31', 1, null) <> '2028-02-28' then raise exception 'leap-year month-end rule'; end if;
  if membership_end_date('2026-03-31', 1, null) <> '2026-04-29' then raise exception '31 Mar + 1 month'; end if;
  if membership_end_date('2026-03-01', 12, null) <> '2027-02-28' then raise exception 'yearly end date'; end if;
  if membership_end_date('2026-03-01', 0, 10) <> '2026-03-10' then raise exception 'custom days end date'; end if;

  -- GST maths: integer paise, half-up rounding, inclusive and exclusive
  select * into t from calc_invoice_totals(118000, 0, 1800, true);
  if (t.taxable_minor, t.tax_minor, t.total_minor) <> (100000, 18000, 118000) then raise exception 'inclusive GST %', t; end if;
  select * into t from calc_invoice_totals(100000, 0, 1800, false);
  if (t.taxable_minor, t.tax_minor, t.total_minor) <> (100000, 18000, 118000) then raise exception 'exclusive GST %', t; end if;
  select * into t from calc_invoice_totals(99999, 0, 1800, true);
  if (t.tax_minor, t.taxable_minor + t.tax_minor) <> (15254, 99999) then raise exception 'inclusive rounding %', t; end if;
  select * into t from calc_invoice_totals(33333, 0, 1800, false);
  if (t.tax_minor, t.total_minor) <> (6000, 39333) then raise exception 'exclusive rounding %', t; end if;
  select * into t from calc_invoice_totals(150000, 20000, 500, false);
  if (t.discount_minor, t.taxable_minor, t.tax_minor, t.total_minor) <> (20000, 130000, 6500, 136500) then raise exception 'discount before tax %', t; end if;

  -- Plans: tax is not stored while GST is off (SOP 12.3)
  pl := plan_save('{"name":"Taxed","plan_type":"monthly","duration_months":1,"price_minor":100000,"tax_rate_bps":1800,"tax_inclusive":false}');
  if pl.tax_rate_bps <> 0 then raise exception 'plan kept a tax rate while GST is off'; end if;
  perform test.c2_expect($q$select plan_save('{"name":"Bad","plan_type":"monthly","duration_months":1,"price_minor":100000,"grace_days":-1}')$q$,
    'VALIDATION', 'negative grace days');

  -- Discount equal to the price: clean validation error (was a raw check violation)
  perform test.c2_expect($q$select membership_create(jsonb_build_object('member_id','e5300000-0000-0000-0000-000000000002',
      'plan_id','e5400000-0000-0000-0000-000000000001','discount_minor',150000))$q$, 'VALIDATION', 'discount = price');

  -- Renewal starts the day after the current end; price snapshot survives a plan price change
  m1 := membership_create(jsonb_build_object('member_id','e5300000-0000-0000-0000-000000000001',
        'plan_id','e5400000-0000-0000-0000-000000000001','start_date', business_today() - 5, 'discount_minor', 10000));
  if m1.total_minor <> 140000 or m1.discount_minor <> 10000 then raise exception 'membership totals %', m1; end if;
  update membership_plans set price_minor = 175000 where id = 'e5400000-0000-0000-0000-000000000001';
  m2 := membership_renew(m1.id, '{"plan_id":"e5400000-0000-0000-0000-000000000001"}');
  if m2.start_date <> m1.end_date + 1 then raise exception 'renewal must start after the current end: % vs %', m2.start_date, m1.end_date; end if;
  if m2.price_minor <> 175000 or (select price_minor from memberships where id = m1.id) <> 150000 then raise exception 'price snapshot'; end if;
  select * into i from invoices where membership_id = m1.id;
  if i.total_minor <> 140000 or i.discount_minor <> 10000 then raise exception 'invoice snapshot %', i; end if;
  perform test.c2_expect(format($q$select membership_create(jsonb_build_object('member_id','e5300000-0000-0000-0000-000000000001',
      'plan_id','e5400000-0000-0000-0000-000000000001','start_date', %L))$q$, m1.end_date), 'CONFLICT', 'overlapping period');

  -- Freeze: may not run into the renewal that already starts after this period
  perform test.c2_expect(format($q$select membership_freeze(%L, business_today(), business_today() + 4, 'travel freeze')$q$, m1.id),
    'CONFLICT', 'freeze overlapping the next membership');
  -- Extension: same
  perform test.c2_expect(format($q$select membership_extend(%L, 3, 'goodwill extension')$q$, m1.id),
    'CONFLICT', 'extension overlapping the next membership');
  if exists (select 1 from memberships a join memberships b on a.member_id = b.member_id and a.id < b.id
             and a.status <> 'cancelled' and b.status <> 'cancelled' and a.start_date <= b.end_date and a.end_date >= b.start_date
             where a.member_id = 'e5300000-0000-0000-0000-000000000001') then
    raise exception 'overlapping memberships exist';
  end if;

  -- Hold release follows the dates (an expired period does not come back 'active')
  m3 := membership_create(jsonb_build_object('member_id','e5300000-0000-0000-0000-000000000002',
        'plan_id','e5400000-0000-0000-0000-000000000002','start_date', business_today() - 200));
  m3 := membership_set_hold(m3.id, true, 'medical leave');
  if m3.status <> 'on_hold' then raise exception 'hold not applied'; end if;
  m3 := membership_set_hold(m3.id, false, 'back from leave');
  if m3.status <> 'expired' then raise exception 'released hold on an ended period must be expired, got %', m3.status; end if;
  -- Extending an expired period re-derives the status
  m3 := membership_extend(m3.id, 120, 'compensation for closure');
  v_next := m3.end_date + 1;
  if m3.status not in ('active', 'expiring_soon') then raise exception 'extended period status %', m3.status; end if;
  if not exists (select 1 from audit_logs where entity_id = m3.id and action = 'membership.extended') then raise exception 'extension not audited'; end if;

  -- Freeze days are capped per membership (plan max 10), not per freeze
  m3 := membership_create(jsonb_build_object('member_id','e5300000-0000-0000-0000-000000000002',
        'plan_id','e5400000-0000-0000-0000-000000000001','start_date', v_next));
  m3 := membership_freeze(m3.id, v_next + 2, v_next + 7, 'travel freeze');   -- 6 days
  if m3.end_date <> membership_end_date(v_next, 1, null) + 6 or m3.freeze_days_used <> 6 then raise exception 'freeze maths %', m3; end if;
  if m3.status = 'frozen' then raise exception 'a freeze starting later must not mark the membership frozen today'; end if;
  perform test.c2_expect(format($q$select membership_freeze(%L, %L, %L, 'second freeze')$q$, m3.id, v_next + 10, v_next + 14),
    'VALIDATION', 'cumulative freeze days above the plan maximum');
  perform test.c2_expect(format($q$select membership_freeze(%L, %L, %L, 'overlapping freeze')$q$, m3.id, v_next + 5, v_next + 6),
    'CONFLICT', 'freeze overlapping the recorded freeze');
  m3 := membership_freeze(m3.id, v_next + 10, v_next + 13, 'second freeze');  -- 4 more = 10
  if m3.freeze_days_used <> 10 then raise exception 'freeze days used %', m3.freeze_days_used; end if;

end $$;
do $$
declare m memberships; i1 invoices; i2 invoices;
begin
  m := membership_create(jsonb_build_object('member_id','e5300000-0000-0000-0000-000000000002',
        'plan_id','e5400000-0000-0000-0000-000000000001','start_date', business_today() + 100, 'create_invoice', false));
  perform test.c2_expect(format($q$select invoice_finalize(%L, business_today() + 1)$q$, m.id), 'VALIDATION', 'future invoice date');
  perform test.c2_expect(format($q$select invoice_finalize(%L, business_today() - 400)$q$, m.id), 'VALIDATION', 'invoice dated in an earlier FY');
  i1 := invoice_finalize(m.id);
  i2 := invoice_finalize(m.id);
  if i1.id <> i2.id then raise exception 'invoice_finalize issued a second invoice'; end if;
  if i1.invoice_no !~ ('^RG/' || financial_year_for(business_today()) || '/[0-9]{5}$') then raise exception 'invoice number format %', i1.invoice_no; end if;
end $$;
rollback;

-- ===========================================================================
-- Part 3: part payments, balances, credit/debit notes, reversals, disputes,
-- cancellation, reminder stop
-- ===========================================================================
begin;
select test.c2_fixtures();
select test.login('e5000000-0000-0000-0000-000000000001');
do $$
declare
  v_mem uuid := 'e5300000-0000-0000-0000-000000000002';
  m memberships; i invoices; p1 payments; p2 payments; v_ovd uuid; v_manual uuid;
begin
  m := membership_create(jsonb_build_object('member_id', v_mem, 'plan_id', 'e5400000-0000-0000-0000-000000000001',
        'start_date', business_today() - 20));
  select * into i from invoices where membership_id = m.id;
  if (i.total_minor, i.amount_paid_minor, i.balance_minor) <> (150000, 0, 150000) then raise exception 'new invoice %', i; end if;
  insert into notification_outbox (gym_id, member_id, membership_id, category, channel, template_key, scheduled_at,
      cycle_key, idempotency_key, anchor_kind, anchor_date)
    values (m.gym_id, v_mem, m.id, 'membership_overdue', 'whatsapp', 'whatsapp_membership_overdue', now() + interval '1 day',
      m.id || ':x', 'c2-overdue-1', 'due', m.due_date) returning id into v_ovd;
  insert into notification_outbox (gym_id, member_id, membership_id, category, channel, template_key, scheduled_at,
      cycle_key, idempotency_key, anchor_kind, anchor_date, status)
    values (m.gym_id, v_mem, m.id, 'membership_overdue', 'whatsapp', 'whatsapp_membership_overdue', now() - interval '1 hour',
      m.id || ':y', 'c2-overdue-2', 'due', m.due_date, 'ready_manual') returning id into v_manual;

  -- part payment
  p1 := payment_record(jsonb_build_object('member_id', v_mem, 'membership_id', m.id, 'amount_minor', 50000, 'mode', 'upi', 'reference', '123456789012'));
  select * into i from invoices where id = i.id;
  if (i.amount_paid_minor, i.balance_minor) <> (50000, 100000) then raise exception 'part payment balance %', i; end if;
  if (select status from notification_outbox where id = v_ovd) <> 'scheduled' then raise exception 'part payment must not stop reminders'; end if;
  perform test.c2_expect(format($q$select payment_record(jsonb_build_object('member_id', %L, 'membership_id', %L, 'amount_minor', 100001, 'mode', 'cash'))$q$, v_mem, m.id),
    'VALIDATION', 'overpayment');
  perform test.c2_expect(format($q$select payment_record(jsonb_build_object('member_id', %L, 'membership_id', %L, 'amount_minor', 100, 'mode', 'card'))$q$, v_mem, m.id),
    'VALIDATION', 'card payment without reference');

  -- credit note 30000 then pay the remaining 70000: reminders stop (before: total - paid > 0 kept them)
  perform invoice_adjustment_create(i.id, 'credit_note', 30000, 'loyalty discount after invoicing');
  select * into i from invoices where id = i.id;
  if i.balance_minor <> 70000 then raise exception 'balance after credit note %', i.balance_minor; end if;
  p2 := payment_record(jsonb_build_object('member_id', v_mem, 'membership_id', m.id, 'amount_minor', 70000, 'mode', 'cash'));
  select * into i from invoices where id = i.id;
  if i.balance_minor <> 0 then raise exception 'not settled %', i; end if;
  if (select status from notification_outbox where id = v_ovd) <> 'cancelled' then raise exception 'settling after a credit note kept the overdue reminder'; end if;
  if (select status from notification_outbox where id = v_manual) <> 'cancelled' then raise exception 'own-WhatsApp queue row survived the payment'; end if;
  if ((select context ->> 'balance_after' from audit_logs where entity_id = p2.id and action = 'payment.recorded'))::integer <> 0 then
    raise exception 'payment audit balance_after wrong';
  end if;
  -- receipts: one per payment, sequential per FY
  if (select count(*) from receipts where payment_id in (p1.id, p2.id)) <> 2 then raise exception 'receipts missing'; end if;
  if p1.receipt_no !~ ('^RG/RCP/' || financial_year_for(business_today()) || '/[0-9]{5}$') then raise exception 'receipt format %', p1.receipt_no; end if;

  -- debit note re-opens a balance
  perform invoice_adjustment_create(i.id, 'debit_note', 5000, 'late fee agreed with member');
  select * into i from invoices where id = i.id;
  if i.balance_minor <> 5000 then raise exception 'debit note balance %', i.balance_minor; end if;
  perform test.c2_expect(format($q$select invoice_adjustment_create(%L, 'credit_note', 125001, 'too large credit')$q$, i.id),
    'VALIDATION', 'credit note above net value');

  -- dispute: flag keeps the payment counted until resolved; resolve reversed removes it
  perform payment_flag_dispute(p1.id, 'Bank says not received');
  select * into i from invoices where id = i.id;
  if i.amount_paid_minor <> 120000 then raise exception 'flagging a dispute must not change the balance'; end if;
  perform payment_dispute_resolve(p1.id, 'reversed', 'Bank confirmed failure');
  select * into i from invoices where id = i.id;
  if (i.amount_paid_minor, i.balance_minor) <> (70000, 55000) then raise exception 'after disputed reversal %', i; end if;
  if not exists (select 1 from tasks where membership_id = m.id and task_type = 'payment_follow_up' and status = 'open') then
    raise exception 'reversal with balance must open a follow-up';
  end if;
  perform test.c2_expect(format($q$select invoice_cancel(%L, 'cancel with payment')$q$, i.id), 'CONFLICT', 'cancel invoice with a paid payment');
end $$;
rollback;

begin;
select test.c2_fixtures();
select test.login('e5000000-0000-0000-0000-000000000001');
do $$
declare
  v_mem uuid := 'e5300000-0000-0000-0000-000000000002';
  m memberships; i invoices; p1 payments; p2 payments;
begin
  -- Fully paid, then a large credit note leaves a refund due. Reversing one
  -- payment only reduces the refund: no "balance outstanding" follow-up.
  m := membership_create(jsonb_build_object('member_id', v_mem, 'plan_id', 'e5400000-0000-0000-0000-000000000001'));
  select * into i from invoices where membership_id = m.id;
  p1 := payment_record(jsonb_build_object('member_id', v_mem, 'membership_id', m.id, 'amount_minor', 100000, 'mode', 'cash'));
  p2 := payment_record(jsonb_build_object('member_id', v_mem, 'membership_id', m.id, 'amount_minor', 50000, 'mode', 'cash'));
  perform invoice_adjustment_create(i.id, 'credit_note', 100000, 'plan downgraded after payment');
  select * into i from invoices where id = i.id;
  if (i.balance_minor, i.refund_due_minor) <> (0, 100000) then raise exception 'refund due %', i; end if;
  perform payment_reverse(p2.id, 'Duplicate cash entry');
  select * into i from invoices where id = i.id;
  if (i.balance_minor, i.refund_due_minor) <> (0, 50000) then raise exception 'after reversal %', i; end if;
  if exists (select 1 from tasks where membership_id = m.id and task_type = 'payment_follow_up') then
    raise exception 'reversal that leaves no balance opened a balance follow-up';
  end if;
  if not exists (select 1 from audit_logs where entity_id = p2.id and action = 'payment.reversed') then raise exception 'reversal not audited'; end if;
  -- refunds & adjustments report lists the credit note and the reversal
  if jsonb_array_length(report_run('refunds_adjustments', '{}') -> 'rows') < 2 then raise exception 'refunds report incomplete'; end if;
  -- cancellation: reverse the remaining payment, then cancel; the invoice is closed and reminders stop
  perform payment_reverse(p1.id, 'Member left, refunded');
  perform invoice_cancel(i.id, 'Membership cancelled by owner');
  select * into i from invoices where id = i.id;
  if i.status <> 'cancelled' or i.balance_minor <> 0 then raise exception 'cancelled invoice %', i; end if;
  if not exists (select 1 from invoice_adjustments where invoice_id = i.id and adjustment_type = 'cancellation') then
    raise exception 'cancellation adjustment missing';
  end if;
end $$;
-- staff cannot touch money (SOP 2)
select test.login('e5000000-0000-0000-0000-000000000002');
do $$
begin
  perform test.c2_expect($q$select payment_reverse(gen_random_uuid(), 'staff reversal')$q$, 'FORBIDDEN', 'staff reversal');
  perform test.c2_expect($q$select plan_save('{"name":"Cheap","plan_type":"monthly","duration_months":1,"price_minor":100}')$q$, 'FORBIDDEN', 'staff plan price');
end $$;
rollback;

-- ===========================================================================
-- Part 4: scheduler (overdue cadence per settings, idempotency across runs and
-- IST midnight, payment stop, rejoining rules, pause)
-- ===========================================================================
begin;
select test.c2_fixtures();
select test.login('e5000000-0000-0000-0000-000000000001');
create temporary table c2_ids (k text primary key, id uuid) on commit drop;
do $$
declare m memberships; e memberships;
begin
  -- IST business-date edges
  if (timestamptz '2026-12-03 18:29:59+00' at time zone 'Asia/Kolkata')::date <> '2026-12-03'
     or (timestamptz '2026-12-03 18:30:00+00' at time zone 'Asia/Kolkata')::date <> '2026-12-04' then
    raise exception 'IST midnight boundary';
  end if;
  if financial_year_for('2027-03-31') <> '26-27' or financial_year_for('2027-04-01') <> '27-28' then raise exception 'FY boundary'; end if;
  -- unpaid monthly period starting 01 Jun 2026 (fee due that day)
  m := membership_create(jsonb_build_object('member_id', 'e5300000-0000-0000-0000-000000000001',
        'plan_id', 'e5400000-0000-0000-0000-000000000001', 'start_date', '2026-06-01'));
  insert into c2_ids values ('overdue', m.id);
  -- a period that ended 31 May 2026 for the rejoin rules
  e := membership_create(jsonb_build_object('member_id', 'e5300000-0000-0000-0000-000000000002',
        'plan_id', 'e5400000-0000-0000-0000-000000000001', 'start_date', '2026-05-01'));
  perform payment_record(jsonb_build_object('member_id', e.member_id, 'membership_id', e.id, 'amount_minor', 150000, 'mode', 'cash'));
  insert into c2_ids values ('ended', e.id);
end $$;
select test.login_service();
do $$
declare v_m uuid := (select id from c2_ids where k = 'overdue'); v_e uuid := (select id from c2_ids where k = 'ended');
  v_days date[] := array['2026-06-04','2026-06-04','2026-06-05','2026-06-07','2026-06-07','2026-06-10','2026-06-13','2026-06-16']::date[];
  d date; v_occ int[];
begin
  foreach d in array v_days loop perform reminder_schedule(d); end loop;
  select array_agg(occurrence order by occurrence) into v_occ from notification_outbox
  where membership_id = v_m and category = 'membership_overdue' and channel = 'whatsapp';
  -- default policy (no settings stored): first notice due + 3 days, then every 3 days, at most 3
  if v_occ is distinct from array[1, 2, 3] then raise exception 'default overdue cadence produced %', v_occ; end if;
  if (select scheduled_at from notification_outbox where membership_id = v_m and category = 'membership_overdue' and occurrence = 1)
     <> timestamptz '2026-06-04 11:00:00+05:30' then raise exception 'overdue notice not scheduled at the rule send time (IST)'; end if;
  if (select count(*) from notification_outbox where membership_id = v_m and category = 'membership_overdue'
      and (scheduled_at at time zone 'Asia/Kolkata')::date = '2026-06-07') <> 1 then raise exception 'second run on the same day duplicated'; end if;
  -- rejoin: expiry notice on the end date, 7-day rejoin message + task (member opted in)
  perform reminder_schedule('2026-05-31');
  perform reminder_schedule('2026-05-31');
  if (select count(*) from notification_outbox where membership_id = v_e and category = 'membership_expired') <> 1 then
    raise exception 'expiry notice missing or duplicated';
  end if;
  if (select count(*) from notification_outbox where membership_id = v_e and category = 'membership_rejoin_7d') <> 1 then
    raise exception 'rejoin message missing';
  end if;
  if (select count(*) from tasks where membership_id = v_e and task_type = 'renewal_follow_up') <> 1 then
    raise exception 'rejoin follow-up task missing or duplicated';
  end if;
end $$;
rollback;

begin;
select test.c2_fixtures();
select test.login('e5000000-0000-0000-0000-000000000001');
create temporary table c2_ids (k text primary key, id uuid) on commit drop;
do $$
declare m memberships; e memberships;
begin
  perform settings_update(jsonb_build_object('settings', jsonb_build_object('reminder_policy', jsonb_build_object(
    'overdue_repeat_days', 2, 'overdue_max_reminders', 5, 'overdue_stop', 'paid_or_max', 'max_delivery_attempts', 5))));
  m := membership_create(jsonb_build_object('member_id', 'e5300000-0000-0000-0000-000000000001',
        'plan_id', 'e5400000-0000-0000-0000-000000000001', 'start_date', '2026-06-01'));
  insert into c2_ids values ('overdue', m.id);
  e := membership_create(jsonb_build_object('member_id', 'e5300000-0000-0000-0000-000000000002',
        'plan_id', 'e5400000-0000-0000-0000-000000000001', 'start_date', '2026-05-01'));
  perform payment_record(jsonb_build_object('member_id', e.member_id, 'membership_id', e.id, 'amount_minor', 150000, 'mode', 'cash'));
  insert into c2_ids values ('ended', e.id);
  -- the member opted out of rejoining messages: no message, but the internal task stays
  perform notification_preferences_save('e5300000-0000-0000-0000-000000000002', jsonb_build_object(
    'whatsapp_enabled', true, 'email_enabled', false, 'service_updates', true, 'payment_reminders', true, 'rejoining_marketing', false));
end $$;
select test.login_service();
do $$
declare v_m uuid := (select id from c2_ids where k = 'overdue'); v_e uuid := (select id from c2_ids where k = 'ended'); v_occ int[];
begin
  perform reminder_schedule('2026-06-04');
  perform reminder_schedule('2026-06-06');
  select array_agg(occurrence order by occurrence) into v_occ from notification_outbox where membership_id = v_m and category = 'membership_overdue';
  if v_occ is distinct from array[1, 2] then raise exception 'policy cadence (every 2 days) produced %', v_occ; end if;
  if exists (select 1 from notification_outbox where membership_id = v_m and max_attempts <> 5) then
    raise exception 'max_delivery_attempts policy not applied';
  end if;
  perform reminder_schedule('2026-06-07');
  if exists (select 1 from notification_outbox where membership_id = v_e and category::text like 'membership_rejoin%') then
    raise exception 'opted-out member received a rejoining message';
  end if;
  if (select count(*) from tasks where membership_id = v_e and task_type = 'renewal_follow_up') <> 1 then
    raise exception 'rejoin task must be created regardless of marketing permission';
  end if;
end $$;
-- pay the balance: the remaining cadence stops
select test.login('e5000000-0000-0000-0000-000000000001');
do $$
declare v_m uuid := (select id from c2_ids where k = 'overdue');
begin
  perform payment_record(jsonb_build_object('member_id', 'e5300000-0000-0000-0000-000000000001', 'membership_id', v_m, 'amount_minor', 150000, 'mode', 'cash'));
end $$;
select test.login_service();
do $$
declare v_m uuid := (select id from c2_ids where k = 'overdue');
begin
  perform reminder_schedule('2026-06-08');
  if (select count(*) from notification_outbox where membership_id = v_m and category = 'membership_overdue') <> 2 then
    raise exception 'overdue reminders continued after payment';
  end if;
  if exists (select 1 from notification_outbox where membership_id = v_m and category = 'membership_overdue' and status = 'scheduled') then
    raise exception 'pending overdue reminders not cancelled by payment';
  end if;
end $$;
rollback;

-- ===========================================================================
-- Part 5: attendance (server time, after-midnight check-out, duplicates,
-- corrections, monthly maths)
-- ===========================================================================
begin;
select test.c2_fixtures();
insert into attendance_records (id, gym_id, staff_id, attendance_date, shift_no, check_in_at, status)
values ('e5500000-0000-0000-0000-000000000001', 'e5100000-0000-0000-0000-000000000001', 'e5200000-0000-0000-0000-000000000001',
  business_today() - 1, 1, now() - interval '2 hours', 'present');
select test.login('e5000000-0000-0000-0000-000000000002');
do $$
declare r attendance_records;
begin
  perform test.c2_expect('select attendance_check_in()', 'CONFLICT', 'check-in while the overnight shift is open');
  r := attendance_check_out();
  if r.id <> 'e5500000-0000-0000-0000-000000000001' or r.check_out_at is null or r.worked_minutes not between 119 and 121 then
    raise exception 'overnight shift was not closed: %', r;
  end if;
  r := attendance_check_in();
  if r.attendance_date <> business_today() or r.check_in_at <> now() then raise exception 'check-in must use server time'; end if;
  perform test.c2_expect('select attendance_check_in()', 'CONFLICT', 'second open check-in');
end $$;
select test.login('e5000000-0000-0000-0000-000000000001');
do $$
declare r attendance_records;
begin
  perform test.c2_expect($q$select attendance_correct('e5500000-0000-0000-0000-000000000001', '25:00', null, 'present', 'typo fix')$q$,
    'VALIDATION', 'invalid correction time');
  r := attendance_correct('e5500000-0000-0000-0000-000000000001', '22:00', '02:00', 'present', 'night shift entered late');
  if r.worked_minutes <> 240 or not r.is_corrected then raise exception 'overnight correction %', r; end if;
  if (select count(*) from attendance_corrections where attendance_id = r.id) <> 1 then raise exception 'correction history missing'; end if;
  if not exists (select 1 from audit_logs where entity_id = r.id and action = 'attendance.corrected') then raise exception 'correction not audited'; end if;
end $$;
rollback;

begin;
select test.c2_fixtures();
-- November 2026: 30 days, Sundays (weekly off 0) on 1, 8, 15, 22, 29
insert into attendance_records (gym_id, staff_id, attendance_date, shift_no, check_in_at, check_out_at, status, worked_minutes, late_minutes) values
  ('e5100000-0000-0000-0000-000000000001', 'e5200000-0000-0000-0000-000000000001', '2026-11-02', 1, '2026-11-02 06:00+05:30', '2026-11-02 14:00+05:30', 'present', 480, 0),
  ('e5100000-0000-0000-0000-000000000001', 'e5200000-0000-0000-0000-000000000001', '2026-11-03', 1, '2026-11-03 09:45+05:30', '2026-11-03 17:45+05:30', 'late', 480, 30),
  ('e5100000-0000-0000-0000-000000000001', 'e5200000-0000-0000-0000-000000000001', '2026-11-04', 1, '2026-11-04 06:00+05:30', '2026-11-04 09:20+05:30', 'half_day', 200, 0),
  ('e5100000-0000-0000-0000-000000000001', 'e5200000-0000-0000-0000-000000000001', '2026-11-05', 1, null, null, 'leave', null, 0),
  ('e5100000-0000-0000-0000-000000000001', 'e5200000-0000-0000-0000-000000000001', '2026-11-06', 1, '2026-11-06 06:00+05:30', '2026-11-06 09:00+05:30', 'present', 180, 0),
  ('e5100000-0000-0000-0000-000000000001', 'e5200000-0000-0000-0000-000000000001', '2026-11-06', 2, '2026-11-06 17:00+05:30', '2026-11-06 20:00+05:30', 'present', 180, 0);
select test.login('e5000000-0000-0000-0000-000000000001');
do $$
declare v jsonb;
begin
  v := attendance_monthly('2026-11', 'e5200000-0000-0000-0000-000000000001') -> 0;
  if (v ->> 'working_days')::int <> 25 or (v ->> 'present_days')::int <> 4 or (v ->> 'late_marks')::int <> 1
     or (v ->> 'half_days')::int <> 1 or (v ->> 'leave_days')::int <> 1 or (v ->> 'absent_days')::int <> 20
     or (v ->> 'weekly_offs')::int <> 5 or (v ->> 'recorded_minutes')::int <> 1520 then
    raise exception 'monthly summary maths: %', v;
  end if;
end $$;
rollback;

-- ===========================================================================
-- Part 6: health versions + access log, privacy requests, tasks, audit trail
-- ===========================================================================
begin;
select test.c2_fixtures();
select test.login('e5000000-0000-0000-0000-000000000003');  -- the member themself
do $$
declare d1 health_declarations; d2 health_declarations;
begin
  d1 := health_declaration_submit('e5300000-0000-0000-0000-000000000001', jsonb_build_object('privacy_acknowledged', true,
        'emergency_contact_name', 'Contact', 'emergency_contact_phone', '9876510099', 'injuries', 'Knee'));
  d2 := health_declaration_submit('e5300000-0000-0000-0000-000000000001', jsonb_build_object('privacy_acknowledged', true,
        'emergency_contact_name', 'Contact', 'emergency_contact_phone', '9876510099', 'injuries', 'None now'));
  if (d1.version, d2.version) <> (1, 2) then raise exception 'declaration versions % %', d1.version, d2.version; end if;
  perform test.c2_expect($q$select health_declaration_submit('e5300000-0000-0000-0000-000000000002', '{"privacy_acknowledged":true,"emergency_contact_name":"Xy","emergency_contact_phone":"9876510099"}')$q$,
    'FORBIDDEN', 'member submitting for someone else');
  perform member_portal_privacy_submit('correction', 'Please fix my date of birth');
end $$;
select test.login('e5000000-0000-0000-0000-000000000001');
do $$
declare v_req uuid; v_task tasks;
begin
  if (select count(*) from health_declarations where member_id = 'e5300000-0000-0000-0000-000000000001' and is_current) <> 1 then
    raise exception 'exactly one current declaration expected';
  end if;
  perform health_list('e5300000-0000-0000-0000-000000000001');
  if not exists (select 1 from health_access_log where member_id = 'e5300000-0000-0000-0000-000000000001' and accessed_by = auth.uid()) then
    raise exception 'health access was not logged';
  end if;
  select id into v_req from privacy_requests where member_id = 'e5300000-0000-0000-0000-000000000001';
  perform test.c2_expect(format($q$select privacy_request_resolve(%L, 'completed', null)$q$, v_req), 'VALIDATION', 'closing a privacy request needs a note');
  perform privacy_request_resolve(v_req, 'completed', 'Date of birth corrected');
  perform test.c2_expect(format($q$select privacy_request_resolve(%L, 'rejected', 'changed my mind')$q$, v_req), 'CONFLICT', 'reopen closed request');
  v_task := task_create(jsonb_build_object('member_id', 'e5300000-0000-0000-0000-000000000002', 'title', 'Call about renewal',
    'assigned_to', 'e5000000-0000-0000-0000-000000000002'));
  perform test.c2_expect(format($q$select task_reschedule(%L, business_today() - 1, 'member asked later')$q$, v_task.id), 'VALIDATION', 'reschedule into the past');
  v_task := task_reschedule(v_task.id, business_today() + 3, 'member asked later');
  if v_task.due_date <> business_today() + 3 then raise exception 'reschedule'; end if;
  v_task := task_escalate(v_task.id, 'member unhappy, owner to call');
  if v_task.status <> 'escalated' or v_task.assigned_to <> 'e5000000-0000-0000-0000-000000000001' then raise exception 'escalation %', v_task; end if;
  -- SOP 6 audit list: each sensitive action leaves an audit row
  if (select count(distinct action) from audit_logs where gym_id = 'e5100000-0000-0000-0000-000000000001' and action in (
      'health_declaration.submitted', 'privacy.request_submitted', 'privacy.request_completed', 'task.rescheduled', 'task.escalated')) <> 5 then
    raise exception 'audit trail incomplete: %', (select array_agg(distinct action) from audit_logs where gym_id = 'e5100000-0000-0000-0000-000000000001');
  end if;
end $$;
rollback;

-- ===========================================================================
-- Part 6b: registration welcome in own-WhatsApp mode (IT-1); scheduler
-- reports reminders skipped for inactive templates (IT-2)
-- ===========================================================================
begin;
select test.c2_fixtures();
update gyms set settings = settings || '{"whatsapp_mode":"own_click","whatsapp_own_number":"+919876543210"}'::jsonb
where id = 'e5100000-0000-0000-0000-000000000001';
select test.login('e5000000-0000-0000-0000-000000000001');
do $$
declare v jsonb; v_id uuid; r jsonb;
begin
  v := member_create(jsonb_build_object('full_name', 'Welcome Person', 'phone', '9876519999',
    'emergency_contact_name', 'Contact', 'emergency_contact_phone', '9876519998',
    'whatsapp_enabled', true, 'service_updates', true));
  v_id := (v -> 'member' ->> 'id')::uuid;
  if (select status::text from notification_outbox where member_id = v_id and category = 'welcome' and channel = 'whatsapp')
     is distinct from 'ready_manual' then
    raise exception 'welcome for a new (enquiry) member must wait in the WhatsApp queue, got %: %',
      (select status from notification_outbox where member_id = v_id and category = 'welcome'),
      (select cancel_reason from notification_outbox where member_id = v_id and category = 'welcome');
  end if;
  -- other categories are still refused for an enquiry
  insert into notification_outbox (gym_id, member_id, category, channel, template_key, scheduled_at, cycle_key, idempotency_key)
  values ('e5100000-0000-0000-0000-000000000001', v_id, 'invoice_ready', 'whatsapp', 'whatsapp_invoice_ready', now(), 'x', 'c2-enquiry-invoice');
  if (select status::text from notification_outbox where idempotency_key = 'c2-enquiry-invoice') <> 'cancelled' then
    raise exception 'non-welcome message for an enquiry should be withdrawn';
  end if;
  -- IT-2: with every WhatsApp template off, the run explains why nothing was queued
  update notification_templates set is_active = false where gym_id = 'e5100000-0000-0000-0000-000000000001';
  perform membership_create(jsonb_build_object('member_id', 'e5300000-0000-0000-0000-000000000001',
        'plan_id', 'e5400000-0000-0000-0000-000000000001', 'start_date', business_today()));  -- fee due today
  r := reminder_schedule();
  if (r ->> 'skipped_inactive_template')::int < 1 or (r ->> 'queued')::int <> 0 then
    raise exception 'scheduler did not report inactive templates: %', r;
  end if;
end $$;
rollback;

-- ===========================================================================
-- Part 7: concurrency (two real sessions via dblink; fixtures committed)
-- ===========================================================================
create extension if not exists dblink;
create or replace function test.c2_try(p_sql text)
returns text
language plpgsql
as $$
declare v text;
begin
  execute p_sql into v;
  return 'ok:' || coalesce(v, '');
exception when others then
  return 'error:' || sqlerrm;
end;
$$;
grant execute on all functions in schema test to anon, authenticated, service_role;

begin;
select test.c2_fixtures();
commit;

create or replace function test.c2_new_invoice(p_member uuid)
returns text
language plpgsql
as $$
declare m memberships;
begin
  m := membership_create(jsonb_build_object('member_id', p_member, 'plan_id', 'e5400000-0000-0000-0000-000000000001', 'start_date', business_today()));
  return (select invoice_no from invoices where membership_id = m.id);
end;
$$;
grant execute on all functions in schema test to anon, authenticated, service_role;

create or replace function test.c2_race(p_a text, p_b text, out a text, out b text, out busy integer)
language plpgsql
as $$
declare
  v_conn text := 'dbname=' || current_database();
  v_setup text := $s$select set_config('request.jwt.claim.sub', 'e5000000-0000-0000-0000-000000000001', false),
                          set_config('request.jwt.claims', '{"sub":"e5000000-0000-0000-0000-000000000001","role":"authenticated"}', false)$s$;
begin
  perform dblink_connect('c2_a', v_conn);
  perform dblink_connect('c2_b', v_conn);
  perform * from dblink('c2_a', v_setup) as t(x text, y text);
  perform * from dblink('c2_b', v_setup) as t(x text, y text);
  perform dblink_exec('c2_a', 'begin');
  select r into a from dblink('c2_a', format('select test.c2_try(%L)', p_a)) as t(r text);
  perform dblink_send_query('c2_b', format('select test.c2_try(%L)', p_b));
  perform pg_sleep(0.3);
  busy := dblink_is_busy('c2_b');
  perform dblink_exec('c2_a', 'commit');
  select r into b from dblink_get_result('c2_b') as t(r text);
  perform * from dblink_get_result('c2_b') as t(r text);
  perform dblink_disconnect('c2_a');
  perform dblink_disconnect('c2_b');
end;
$$;

-- 7a: invoice FY numbering: two admins finalise at once -> consecutive, no gap, no duplicate
do $$
declare r record; v_nos text[];
begin
  select * into r from test.c2_race(
    $q$select test.c2_new_invoice('e5300000-0000-0000-0000-000000000001')$q$,
    $q$select test.c2_new_invoice('e5300000-0000-0000-0000-000000000002')$q$);
  if r.a not like 'ok:%' or r.b not like 'ok:%' then raise exception 'invoice race failed: % / %', r.a, r.b; end if;
  if r.busy <> 1 then raise exception 'second invoice did not wait for the FY counter lock'; end if;
  select array_agg(invoice_no order by invoice_no) into v_nos from invoices where gym_id = 'e5100000-0000-0000-0000-000000000001';
  if cardinality(v_nos) <> 2 or v_nos[1] = v_nos[2]
     or right(v_nos[2], 5)::int - right(v_nos[1], 5)::int <> 1 then
    raise exception 'invoice numbers not consecutive/unique: %', v_nos;
  end if;
end $$;

-- 7b: two overlapping memberships for one member at once -> exactly one wins
do $$
declare r record;
begin
  select * into r from test.c2_race(
    $q$select (membership_create(jsonb_build_object('member_id','e5300000-0000-0000-0000-000000000001','plan_id','e5400000-0000-0000-0000-000000000001','start_date', business_today() + 400, 'create_invoice', false))).id::text$q$,
    $q$select (membership_create(jsonb_build_object('member_id','e5300000-0000-0000-0000-000000000001','plan_id','e5400000-0000-0000-0000-000000000002','start_date', business_today() + 410, 'create_invoice', false))).id::text$q$);
  if r.a not like 'ok:%' or r.b <> 'error:CONFLICT' then raise exception 'overlap race: % / %', r.a, r.b; end if;
  if (select count(*) from memberships where member_id = 'e5300000-0000-0000-0000-000000000001' and start_date >= business_today() + 400) <> 1 then
    raise exception 'concurrent creates produced overlapping memberships';
  end if;
end $$;

-- 7c: the same mobile number registered at two desks at once -> second sees the duplicate
do $$
declare r record;
begin
  select * into r from test.c2_race(
    $q$select (member_create('{"full_name":"Race One","phone":"9876577777","emergency_contact_name":"Contact","emergency_contact_phone":"9876577778"}') -> 'member' ->> 'member_code')$q$,
    $q$select (member_create('{"full_name":"Race Two","phone":"+91 98765 77777","emergency_contact_name":"Contact","emergency_contact_phone":"9876577778"}') -> 'member' ->> 'member_code')$q$);
  if r.a not like 'ok:%' or r.b <> 'error:DUPLICATE_MEMBER' then raise exception 'duplicate race: % / %', r.a, r.b; end if;
  if r.busy <> 1 then raise exception 'second registration did not wait'; end if;
  if (select count(*) from members where phone = '+919876577777') <> 1 then raise exception 'duplicate member created'; end if;
end $$;

-- 7d: member codes stay unique under concurrent registrations of different people
do $$
declare r record;
begin
  select * into r from test.c2_race(
    $q$select (member_create('{"full_name":"Code One","phone":"9876566661","emergency_contact_name":"Contact","emergency_contact_phone":"9876577778"}') -> 'member' ->> 'member_code')$q$,
    $q$select (member_create('{"full_name":"Code Two","phone":"9876566662","emergency_contact_name":"Contact","emergency_contact_phone":"9876577778"}') -> 'member' ->> 'member_code')$q$);
  if r.a not like 'ok:%' or r.b not like 'ok:%' or r.a = r.b then raise exception 'member code race: % / %', r.a, r.b; end if;
end $$;

-- 7e: two health declarations at once -> versions 1 and 2, no raw unique violation
do $$
declare r record;
begin
  select * into r from test.c2_race(
    $q$select (health_declaration_submit('e5300000-0000-0000-0000-000000000002', '{"privacy_acknowledged":true,"emergency_contact_name":"Contact","emergency_contact_phone":"9876510099"}')).version::text$q$,
    $q$select (health_declaration_submit('e5300000-0000-0000-0000-000000000002', '{"privacy_acknowledged":true,"emergency_contact_name":"Contact","emergency_contact_phone":"9876510099"}')).version::text$q$);
  if r.a <> 'ok:1' or r.b <> 'ok:2' then raise exception 'health version race: % / %', r.a, r.b; end if;
end $$;

-- ===== 11_3_scale tests =====
-- 11.3 scale tests. Everything runs in one transaction and rolls back.
-- Each block fails on the code before 11.3 and passes after it.
\set ON_ERROR_STOP 1
begin;

create or replace function test.c3_fixtures()
returns void
language plpgsql
as $$
declare
  v_gym constant uuid := 'e6100000-0000-0000-0000-000000000001';
begin
  insert into auth.users (id, email) values
    ('e6000000-0000-0000-0000-000000000001', 'c3.owner@example.test'),
    ('e6000000-0000-0000-0000-000000000002', 'c3.staff@example.test');
  insert into gyms (id, legal_name, display_name, address_line1, city, state, postal_code, phone, email) values
    (v_gym, 'Scale Gym LLP', 'Scale Gym', 'One Street', 'Pune', 'MH', '411001', '+919876543210', 'sg3@example.test');
  insert into profiles (id, gym_id, email, display_name, account_status) values
    ('e6000000-0000-0000-0000-000000000001', v_gym, 'c3.owner@example.test', 'Owner', 'active'),
    ('e6000000-0000-0000-0000-000000000002', v_gym, 'c3.staff@example.test', 'Staff', 'active');
  insert into user_roles (user_id, gym_id, role, assigned_by) values
    ('e6000000-0000-0000-0000-000000000001', v_gym, 'admin', 'e6000000-0000-0000-0000-000000000001'),
    ('e6000000-0000-0000-0000-000000000002', v_gym, 'staff', 'e6000000-0000-0000-0000-000000000001');
  insert into staff_profiles (id, gym_id, user_id, staff_code, full_name, phone, email, designation, joining_date) values
    ('e6200000-0000-0000-0000-000000000001', v_gym, 'e6000000-0000-0000-0000-000000000002', 'ST-01', 'Staff One',
     '+919876500101', 'c3.staff@example.test', 'Trainer', date '2024-01-01');
  insert into members (id, gym_id, member_code, full_name, phone, emergency_contact_name, emergency_contact_phone, joined_on, status)
  select ('e6300000-0000-0000-0000-' || lpad(g::text, 12, '0'))::uuid, v_gym, 'SG-' || lpad(g::text, 5, '0'),
    'Scale Member ' || g, '+9198765' || lpad(g::text, 5, '0'), 'E', '+919876500000', current_date - 400, 'active'
  from generate_series(1, 60) g;
  insert into notification_preferences (member_id, gym_id, whatsapp_enabled, email_enabled, service_updates, payment_reminders, rejoining_marketing)
  select id, gym_id, true, false, true, true, true from members where gym_id = v_gym;
  insert into membership_plans (id, gym_id, name, plan_type, duration_months, price_minor) values
    ('e6400000-0000-0000-0000-000000000001', v_gym, 'Monthly', 'monthly', 1, 150000);
  update notification_templates set is_active = true where gym_id = v_gym and channel = 'whatsapp';
  -- 60 members with one membership + finalised invoice each
  insert into memberships (gym_id, member_id, plan_id, plan_name_snapshot, start_date, end_date, due_date, price_minor, total_minor, status)
  select v_gym, m.id, 'e6400000-0000-0000-0000-000000000001', 'Monthly', current_date - 20, current_date + 10, current_date - 20, 150000, 150000, 'active'
  from members m where m.gym_id = v_gym;
  insert into invoices (gym_id, member_id, membership_id, invoice_no, financial_year, invoice_date, status, member_name_snapshot,
    member_phone_snapshot, plan_name_snapshot, service_period_start, service_period_end, taxable_minor, total_minor, balance_minor, due_date, finalised_at)
  select v_gym, ms.member_id, ms.id, 'SG/' || row_number() over (order by ms.id), financial_year_for(current_date - 20), current_date - 20 + (row_number() over (order by ms.id))::int % 5,
    'finalised', 'Scale', '+919876500000', 'Monthly', ms.start_date, ms.end_date, 150000, 150000, 150000, ms.start_date, now()
  from memberships ms where ms.gym_id = v_gym;

  insert into payments (gym_id, member_id, membership_id, invoice_id, receipt_no, amount_minor, mode, status, received_at, recorded_by)
  select i.gym_id, i.member_id, i.membership_id, i.id, 'SGR/' || row_number() over (order by i.id), 1000 * (row_number() over (order by i.id))::int,
    'cash', 'paid', now() - make_interval(days => 3 * (row_number() over (order by i.id))::int), 'e6000000-0000-0000-0000-000000000001'
  from invoices i where i.gym_id = v_gym;
end;
$$;

select test.c3_fixtures();

-- ---------------------------------------------------------------------------
-- 1. Every foreign key has an index led by its columns (advisor 0001)
-- ---------------------------------------------------------------------------
do $$
declare v_bad text;
begin
  select string_agg(c.conrelid::regclass || '.' || c.conname, ', ') into v_bad
  from pg_constraint c
  where c.contype = 'f' and c.connamespace = 'public'::regnamespace
    and not exists (
      select 1 from pg_index i
      where i.indrelid = c.conrelid and i.indisvalid
        and (string_to_array(i.indkey::text, ' ')::smallint[])[1:cardinality(c.conkey)] = c.conkey::smallint[]);
  if v_bad is not null then raise exception '11.3 unindexed foreign keys: %', v_bad; end if;
end $$;

-- ---------------------------------------------------------------------------
-- 2. Import member lookup by code has an index (was a sequential scan per row;
--    the 5,000-member plan check is in loadtest/RESULTS.md)
-- ---------------------------------------------------------------------------
do $$
begin
  if not exists (select 1 from pg_indexes where schemaname = 'public' and tablename = 'members'
                 and indexdef like '%(gym_id, upper(member_code))%') then
    raise exception '11.3 no index on members (gym_id, upper(member_code)) for import lookups';
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- 3. task_list is bounded: closed tasks older than 90 days are left out of
--    'all', at most 500 rows by default, 'active' group, limit/offset
-- ---------------------------------------------------------------------------
do $$
declare
  v_gym constant uuid := 'e6100000-0000-0000-0000-000000000001';
  v jsonb;
  v2 jsonb;
begin
  -- 5 open, 2 escalated, 700 closed long ago, 3 closed recently
  insert into tasks (gym_id, member_id, assigned_to, task_type, title, due_date, status, created_at, completed_at)
  select v_gym, ('e6300000-0000-0000-0000-' || lpad((1 + g % 60)::text, 12, '0'))::uuid, 'e6000000-0000-0000-0000-000000000002',
    'renewal_follow_up', 'T' || g, current_date + g,
    case when g <= 5 then 'open' when g <= 7 then 'escalated' else 'completed' end::task_status,
    now() - interval '400 days',
    case when g <= 7 then null when g <= 10 then now() - interval '2 days' else now() - interval '300 days' end
  from generate_series(1, 710) g;
  update tasks set updated_at = completed_at where gym_id = v_gym and completed_at is not null;

  perform test.login('e6000000-0000-0000-0000-000000000001');
  execute 'set local role authenticated';
  v := task_list('{}');
  if jsonb_array_length(v) <> 10 then raise exception '11.3 task_list default: expected 10 rows (7 open + 3 recent), got %', jsonb_array_length(v); end if;
  if (v -> 0 ->> 'status') <> 'open' or (v -> 9 ->> 'status') <> 'completed' then
    raise exception '11.3 task_list order: open work first, closed last';
  end if;
  v := task_list('{"status":"all","closed_days":3650}');
  if jsonb_array_length(v) <> 500 then raise exception '11.3 task_list cap: expected 500, got %', jsonb_array_length(v); end if;
  v := task_list('{"status":"active"}');
  if jsonb_array_length(v) <> 7 or exists (select 1 from jsonb_array_elements(v) e where e ->> 'status' not in ('open', 'in_progress', 'escalated')) then
    raise exception '11.3 task_list active group wrong: %', jsonb_array_length(v);
  end if;
  v := task_list('{"status":"completed","limit":5}');
  if jsonb_array_length(v) <> 5 then raise exception '11.3 task_list limit ignored'; end if;
  v2 := task_list('{"status":"completed","limit":5,"offset":5}');
  if (v -> 4 ->> 'id') = (v2 -> 0 ->> 'id') or jsonb_array_length(v2) <> 5 then raise exception '11.3 task_list offset ignored'; end if;
  begin
    perform task_list('{"status":"bogus"}');
    raise exception '11.3 task_list accepted an unknown status';
  exception when sqlstate 'P0001' then
    if sqlerrm <> 'VALIDATION' then raise; end if;
  end;
  -- staff still see only their own tasks
  perform test.login('e6000000-0000-0000-0000-000000000002');
  v := task_list('{"status":"active"}');
  if jsonb_array_length(v) <> 7 then raise exception '11.3 task_list staff scope: %', jsonb_array_length(v); end if;
  execute 'reset role';
end $$;

-- ---------------------------------------------------------------------------
-- 4. report_run pages in the database; totals cover every row; chunks add up
--    to the unpaged result; without limit nothing changes
-- ---------------------------------------------------------------------------
do $$
declare
  v_gym constant uuid := 'e6100000-0000-0000-0000-000000000001';
  v_full jsonb;
  v_page jsonb;
  v_rows jsonb := '[]';
  v_off integer := 0;
  v_type text;
begin
  perform test.login('e6000000-0000-0000-0000-000000000001');
  execute 'set local role authenticated';
  foreach v_type in array array['member_register', 'invoice_register', 'outstanding_fees', 'active_members'] loop
    v_full := report_run(v_type, '{}');
    if jsonb_array_length(v_full -> 'rows') <> 60 then
      raise exception '11.3 % unpaged: expected 60 rows, got %', v_type, jsonb_array_length(v_full -> 'rows');
    end if;
    if (v_full ->> 'total_rows')::integer is distinct from 60 then raise exception '11.3 % total_rows missing', v_type; end if;
    v_page := report_run(v_type, '{"limit":25}');
    if jsonb_array_length(v_page -> 'rows') <> 25 or (v_page ->> 'total_rows')::integer <> 60 then
      raise exception '11.3 % limit: rows %, total_rows %', v_type, jsonb_array_length(v_page -> 'rows'), v_page ->> 'total_rows';
    end if;
    if (v_page -> 'totals') <> (v_full -> 'totals') then
      raise exception '11.3 % paged totals differ: % vs %', v_type, v_page -> 'totals', v_full -> 'totals';
    end if;
    v_rows := '[]'; v_off := 0;
    loop
      v_page := report_run(v_type, jsonb_build_object('limit', 25, 'offset', v_off));
      exit when jsonb_array_length(v_page -> 'rows') = 0;
      v_rows := v_rows || (v_page -> 'rows');
      v_off := v_off + 25;
    end loop;
    if (select array_agg(e::text order by e::text) from jsonb_array_elements(v_rows) e)
       <> (select array_agg(e::text order by e::text) from jsonb_array_elements(v_full -> 'rows') e) then
      raise exception '11.3 % chunks do not add up to the full report', v_type;
    end if;
  end loop;
  -- report types answered by report_run itself page too
  v_page := report_run('payment_disputes', '{"limit":1}');
  if (v_page ->> 'total_rows') is null then raise exception '11.3 payment_disputes has no total_rows'; end if;
  execute 'reset role';
end $$;

-- ---------------------------------------------------------------------------
-- 5. attendance_history without dates is bounded to the last 62 days
-- ---------------------------------------------------------------------------
do $$
declare v jsonb;
begin
  insert into attendance_records (gym_id, staff_id, attendance_date, status, shift_no)
  select 'e6100000-0000-0000-0000-000000000001', 'e6200000-0000-0000-0000-000000000001', d::date, 'absent', 1
  from generate_series(current_date - 199, current_date - 1, interval '1 day') d;
  perform test.login('e6000000-0000-0000-0000-000000000001');
  execute 'set local role authenticated';
  v := attendance_history(null, null, null);
  if jsonb_array_length(v) <> 61 then raise exception '11.3 attendance_history undated: expected 61 rows, got %', jsonb_array_length(v); end if;
  v := attendance_history(null, current_date - 300, null);
  if jsonb_array_length(v) <> 199 then raise exception '11.3 attendance_history with dates changed: %', jsonb_array_length(v); end if;
  execute 'reset role';
end $$;

-- ---------------------------------------------------------------------------
-- 6. dashboard trend equals a direct per-month computation
-- ---------------------------------------------------------------------------
do $$
declare
  v_gym constant uuid := 'e6100000-0000-0000-0000-000000000001';
  v jsonb;
  r record;
  v_expect bigint;
begin
  perform test.login('e6000000-0000-0000-0000-000000000001');
  execute 'set local role authenticated';
  v := dashboard_data();
  execute 'reset role';
  for r in select e from jsonb_array_elements(v -> 'collection_trend') e loop
    select coalesce(sum(amount_minor), 0) into v_expect from payments
    where gym_id = v_gym and status = 'paid' and to_char(received_at at time zone 'Asia/Kolkata', 'YYYY-MM') = r.e ->> 'month';
    if (r.e ->> 'collected_minor')::bigint <> v_expect then
      raise exception '11.3 dashboard trend % collected % <> %', r.e ->> 'month', r.e ->> 'collected_minor', v_expect;
    end if;
  end loop;
  if jsonb_array_length(v -> 'collection_trend') <> 6 then raise exception '11.3 dashboard trend length'; end if;
end $$;

-- ---------------------------------------------------------------------------
-- 7. whatsapp_queue_list re-checks only the page it shows; rows past the
--    7-day window are retired in bulk
-- ---------------------------------------------------------------------------
do $$
declare
  v_gym constant uuid := 'e6100000-0000-0000-0000-000000000001';
  v jsonb;
  v_far uuid;
  v_old uuid;
begin
  update gyms set settings = settings || '{"whatsapp_mode":"own_click"}'::jsonb where id = v_gym;
  -- 60 receipts waiting in the queue (members' own payments)
  insert into notification_outbox (gym_id, member_id, category, channel, template_key, scheduled_at, status, cycle_key, idempotency_key)
  select p.gym_id, p.member_id, 'payment_receipt', 'whatsapp', 'payment_receipt', now() - make_interval(mins => (row_number() over (order by p.id))::int),
    'scheduled', 'payment:' || p.id, 'c3r:' || p.id
  from payments p where p.gym_id = v_gym;
  if (select count(*) from notification_outbox where gym_id = v_gym and status::text = 'ready_manual') <> 60 then
    raise exception '11.3 fixture: receipts did not reach the WhatsApp queue';
  end if;
  -- the newest row sorts last (page 2 of 50); make it ineligible
  select id, member_id into v_far from notification_outbox where gym_id = v_gym and status::text = 'ready_manual' order by scheduled_at desc limit 1;
  update notification_preferences set whatsapp_enabled = false
  where member_id = (select member_id from notification_outbox where id = v_far);
  -- one row is 8 days old
  select id into v_old from notification_outbox where gym_id = v_gym and status::text = 'ready_manual' and id <> v_far order by scheduled_at limit 1;
  update notification_outbox set scheduled_at = now() - interval '8 days' where id = v_old;

  perform test.login('e6000000-0000-0000-0000-000000000001');
  execute 'set local role authenticated';
  v := whatsapp_queue_list('{"page":1,"page_size":50}');
  execute 'reset role';
  if (select status::text from notification_outbox where id = v_old) <> 'cancelled' then
    raise exception '11.3 whatsapp queue: row past the 7-day window was not retired';
  end if;
  if (select status::text from notification_outbox where id = v_far) <> 'ready_manual' then
    raise exception '11.3 whatsapp queue: page 1 re-checked a row it does not show (per-call work is not bounded)';
  end if;
  execute 'set local role authenticated';
  v := whatsapp_queue_list('{"page":2,"page_size":50}');
  execute 'reset role';
  if (select status::text from notification_outbox where id = v_far) <> 'cancelled' then
    raise exception '11.3 whatsapp queue: the shown page was not re-checked';
  end if;
  if exists (select 1 from jsonb_array_elements(v -> 'rows') e where (e ->> 'id')::uuid = v_far) then
    raise exception '11.3 whatsapp queue: an ineligible row was shown';
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- 8. payments_list / invoices_list: totals over the whole filter, one page of rows
-- ---------------------------------------------------------------------------
do $$
declare
  v jsonb;
  v2 jsonb;
begin
  perform test.login('e6000000-0000-0000-0000-000000000001');
  execute 'set local role authenticated';
  v := payments_list('{"page":2,"page_size":25}');
  v2 := payments_list('{"page":1,"page_size":100}');
  if (v ->> 'total')::integer <> 60 or jsonb_array_length(v -> 'rows') <> 25 or (v -> 'totals') <> (v2 -> 'totals')
     or (v -> 'rows' -> 0 ->> 'id') <> (v2 -> 'rows' -> 25 ->> 'id') or (v -> 'rows' -> 0 ->> 'member_code') is null then
    raise exception '11.3 payments_list paging wrong';
  end if;
  v := invoices_list('{"page":3,"page_size":25}');
  v2 := invoices_list('{"page":1,"page_size":100}');
  if (v ->> 'total')::integer <> 60 or jsonb_array_length(v -> 'rows') <> 10 or (v -> 'totals') <> (v2 -> 'totals')
     or (v -> 'rows' -> 0 ->> 'id') <> (v2 -> 'rows' -> 50 ->> 'id') or (v -> 'rows' -> 0 ->> 'member_code') is null then
    raise exception '11.3 invoices_list paging wrong';
  end if;
  execute 'reset role';
end $$;

rollback;

-- 11.4 Admin-managed logins: staff cannot change their own password
do $$
declare
  v_gym uuid;
  v_staff uuid := gen_random_uuid();
  v_member uuid := gen_random_uuid();
  v_hash text;
begin
  insert into public.gyms (legal_name, display_name, address_line1, city, state, postal_code, phone, email)
  values ('Guard Gym', 'Guard Gym', 'Line 1', 'City', 'State', '400001', '9100000040', 'guard@example.com')
  returning id into v_gym;
  insert into auth.users (id, email, encrypted_password) values
    (v_staff, '9100000041@login.rangade.invalid', 'old-staff'),
    (v_member, '9100000042@login.rangade.invalid', 'old-member');
  insert into public.profiles (id, gym_id, email, display_name, account_status) values
    (v_staff, v_gym, '9100000041@login.rangade.invalid', 'Guard Staff', 'active'),
    (v_member, v_gym, '9100000042@login.rangade.invalid', 'Guard Member', 'active');
  insert into public.user_roles (user_id, gym_id, role) values (v_staff, v_gym, 'staff'), (v_member, v_gym, 'member');

  update auth.users set encrypted_password = 'self-change' where id = v_staff;
  select encrypted_password into v_hash from auth.users where id = v_staff;
  if v_hash <> 'old-staff' then raise exception '11.4: staff changed own password without admin allowance'; end if;

  perform public.account_password_change_allow(v_staff);
  update auth.users set encrypted_password = 'admin-set' where id = v_staff;
  select encrypted_password into v_hash from auth.users where id = v_staff;
  if v_hash <> 'admin-set' then raise exception '11.4: admin-allowed staff password change was blocked'; end if;

  -- allowance is single use
  update auth.users set encrypted_password = 'again' where id = v_staff;
  select encrypted_password into v_hash from auth.users where id = v_staff;
  if v_hash <> 'admin-set' then raise exception '11.4: password allowance was reusable'; end if;

  -- expired allowance does not count
  insert into public.password_change_allowances values (v_staff, now() - interval '1 second');
  update auth.users set encrypted_password = 'late' where id = v_staff;
  select encrypted_password into v_hash from auth.users where id = v_staff;
  if v_hash <> 'admin-set' then raise exception '11.4: expired allowance was honoured'; end if;
  delete from public.password_change_allowances where user_id = v_staff;

  -- members change their own password freely
  update auth.users set encrypted_password = 'member-new' where id = v_member;
  select encrypted_password into v_hash from auth.users where id = v_member;
  if v_hash <> 'member-new' then raise exception '11.4: member could not change own password'; end if;

  if has_function_privilege('authenticated', 'public.account_password_change_allow(uuid)', 'execute')
     or has_function_privilege('anon', 'public.account_password_change_allow(uuid)', 'execute') then
    raise exception '11.4: account_password_change_allow must be service-role only';
  end if;
  if has_table_privilege('authenticated', 'public.password_change_allowances', 'select') then
    raise exception '11.4: password_change_allowances must not be readable by clients';
  end if;

  delete from public.user_roles where user_id in (v_staff, v_member);
  delete from public.profiles where id in (v_staff, v_member);
  delete from auth.users where id in (v_staff, v_member);
  raise notice '11.4 admin-managed logins: ok';
end;
$$;

-- 11.5 Member sign-in by full name: resolve, rate limit, self-link, reset targets
begin;
do $$
declare
  v_gym uuid;
  v_other_gym uuid;
  v_a uuid;           -- Ravi Kumar, no login yet, has an email
  v_b uuid;           -- Ravi Kumar (another person), has a login with a changed password
  v_c uuid;           -- Ravi Kumar, cancelled, no login
  v_b_user uuid := gen_random_uuid();
  v_a_user uuid := gen_random_uuid();
  v_spare uuid := gen_random_uuid();
  v jsonb;
  v_err text;
  fn text;
begin
  -- server-only: nothing here is callable or readable by the API roles
  foreach fn in array array['public.member_login_name_key(text)', 'public.member_login_resolve(text,text)',
                            'public.member_self_link_login(uuid,uuid)', 'public.member_reset_email_targets(text)'] loop
    if has_function_privilege('anon', fn, 'execute') or has_function_privilege('authenticated', fn, 'execute') then
      raise exception '11.5: % must be service-role only', fn;
    end if;
    if not has_function_privilege('service_role', fn, 'execute') then
      raise exception '11.5: % must be executable by service_role', fn;
    end if;
  end loop;
  if has_table_privilege('authenticated', 'public.member_login_attempts', 'select')
     or has_table_privilege('anon', 'public.member_login_attempts', 'select') then
    raise exception '11.5: member_login_attempts must not be readable by clients';
  end if;

  if public.member_login_name_key(E'  Ravi \t  KUMAR ') <> 'ravi kumar' or public.member_login_name_key(null) <> '' then
    raise exception '11.5: member_login_name_key normalisation wrong';
  end if;

  insert into public.gyms (legal_name, display_name, address_line1, city, state, postal_code, phone, email)
  values ('Name Gym', 'Name Gym', 'Line 1', 'City', 'State', '400001', '9100000050', 'name@example.com')
  returning id into v_gym;
  insert into public.gyms (legal_name, display_name, address_line1, city, state, postal_code, phone, email)
  values ('Other Gym', 'Other Gym', 'Line 1', 'City', 'State', '400001', '9100000060', 'other@example.com')
  returning id into v_other_gym;

  insert into auth.users (id, email, encrypted_password) values
    (v_b_user, '9100000052@login.rangade.invalid', crypt('Changed2026x', gen_salt('bf', 4)));
  insert into public.profiles (id, gym_id, email, display_name, account_status)
  values (v_b_user, v_gym, '9100000052@login.rangade.invalid', 'Ravi Kumar', 'active');
  insert into public.user_roles (user_id, gym_id, role) values (v_b_user, v_gym, 'member');

  insert into public.members (gym_id, member_code, full_name, phone, email, emergency_contact_name,
                              emergency_contact_phone, joined_on, status, auth_user_id, created_at)
  values (v_gym, 'NG-1', 'Ravi  Kumar', '+919100000051', ' Ravi@Example.com', 'Kin', '+919100000059', current_date, 'active', null, now() - interval '3 days')
  returning id into v_a;
  insert into public.members (gym_id, member_code, full_name, phone, emergency_contact_name,
                              emergency_contact_phone, joined_on, status, auth_user_id, created_at)
  values (v_gym, 'NG-2', 'ravi kumar', '+919100000052', 'Kin', '+919100000059', current_date, 'active', v_b_user, now() - interval '2 days')
  returning id into v_b;
  insert into public.members (gym_id, member_code, full_name, phone, emergency_contact_name,
                              emergency_contact_phone, joined_on, status, created_at)
  values (v_gym, 'NG-3', 'Ravi Kumar', '+919100000053', 'Kin', '+919100000059', current_date, 'cancelled', now() - interval '1 day')
  returning id into v_c;

  -- callers other than the service role are refused
  perform test.logout();
  v_err := null;
  begin
    v := public.member_login_resolve('Ravi Kumar', '9100000051');
  exception when others then v_err := sqlerrm;
  end;
  if v_err is distinct from 'FORBIDDEN' then raise exception '11.5: resolve without service role gave %', coalesce(v_err, 'no error'); end if;
  v_err := null;
  begin
    v := public.member_self_link_login(v_a, v_spare);
  exception when others then v_err := sqlerrm;
  end;
  if v_err is distinct from 'FORBIDDEN' then raise exception '11.5: self link without service role gave %', coalesce(v_err, 'no error'); end if;
  v_err := null;
  begin
    v := public.member_reset_email_targets('ravi@example.com');
  exception when others then v_err := sqlerrm;
  end;
  if v_err is distinct from 'FORBIDDEN' then raise exception '11.5: reset targets without service role gave %', coalesce(v_err, 'no error'); end if;

  perform test.login_service();

  -- existing login, changed password: name in any case/spacing + that password
  v := public.member_login_resolve('  RAVI   kumar ', 'Changed2026x');
  if v ->> 'status' <> 'ok' or v ->> 'email' <> '9100000052@login.rangade.invalid' then
    raise exception '11.5: existing login not resolved: %', v;
  end if;
  -- the old mobile-number password does not open a login that changed its password
  v := public.member_login_resolve('Ravi Kumar', '9100000052');
  if v ->> 'status' <> 'invalid' then raise exception '11.5: changed password still accepted the mobile number: %', v; end if;

  -- no login yet + registered mobile (any common format) -> create
  v := public.member_login_resolve('Ravi Kumar', '+91 91000-00051');
  if v ->> 'status' <> 'create' or (v ->> 'member_id')::uuid <> v_a or (v ->> 'gym_id')::uuid <> v_gym
     or v ->> 'mobile' <> '9100000051' or v ->> 'email' <> 'ravi@example.com' or v ->> 'full_name' <> 'Ravi  Kumar' then
    raise exception '11.5: create not resolved: %', v;
  end if;
  -- wrong name, cancelled member, letters around the number, too-short name: invalid
  if public.member_login_resolve('Ravi Kumarr', '9100000051') ->> 'status' <> 'invalid'
     or public.member_login_resolve('Ravi Kumar', '9100000053') ->> 'status' <> 'invalid'
     or public.member_login_resolve('Ravi Kumar', 'x9100000051') ->> 'status' <> 'invalid'
     or public.member_login_resolve(' R ', '9100000051') ->> 'status' <> 'invalid' then
    raise exception '11.5: a non-matching sign-in was accepted';
  end if;
  if (select count(*) from public.member_login_attempts where name_key = 'ravi kumar') <> 3 then
    raise exception '11.5: failed attempts were not recorded';
  end if;

  -- rate limit: 10 failures in 15 minutes block even the right password; old ones do not count
  insert into public.member_login_attempts (name_key, attempted_at)
  select 'ravi kumar', now() - interval '20 minutes' from generate_series(1, 20);
  insert into public.member_login_attempts (name_key)
  select 'ravi kumar' from generate_series(1, 6);
  v := public.member_login_resolve('Ravi Kumar', 'Changed2026x');
  if v ->> 'status' <> 'ok' then raise exception '11.5: 9 recent failures already blocked: %', v; end if;
  if exists (select 1 from public.member_login_attempts where name_key = 'ravi kumar') then
    raise exception '11.5: a successful sign-in did not clear the failures';
  end if;
  insert into public.member_login_attempts (name_key) select 'ravi kumar' from generate_series(1, 10);
  v := public.member_login_resolve('Ravi Kumar', 'Changed2026x');
  if v ->> 'status' <> 'rate_limited' then raise exception '11.5: rate limit not applied: %', v; end if;
  if public.member_login_resolve('Other Name', '9100000051') ->> 'status' <> 'invalid' then
    raise exception '11.5: rate limit leaked to another name';
  end if;
  delete from public.member_login_attempts;

  -- self link: the login the function created (invited, same gym, unused)
  insert into auth.users (id, email, encrypted_password) values
    (v_a_user, 'ravi@example.com', crypt('9100000051', gen_salt('bf', 4))),
    (v_spare, '9100000061@login.rangade.invalid', crypt('9100000061', gen_salt('bf', 4)));
  insert into public.profiles (id, gym_id, email, display_name, phone, account_status) values
    (v_a_user, v_gym, 'ravi@example.com', 'Ravi  Kumar', '+919100000051', 'invited'),
    (v_spare, v_other_gym, '9100000061@login.rangade.invalid', 'Spare', '+919100000061', 'invited');

  v_err := null;
  begin
    v := public.member_self_link_login(v_a, v_spare);
  exception when others then v_err := sqlerrm;
  end;
  if v_err is distinct from 'CONFLICT' then raise exception '11.5: self link accepted a login from another gym (%)', coalesce(v_err, 'no error'); end if;
  v_err := null;
  begin
    v := public.member_self_link_login(v_c, v_a_user);
  exception when others then v_err := sqlerrm;
  end;
  if v_err is distinct from 'CONFLICT' then raise exception '11.5: self link accepted a cancelled member (%)', coalesce(v_err, 'no error'); end if;

  v := public.member_self_link_login(v_a, v_a_user);
  if (v ->> 'member_id')::uuid <> v_a or (v ->> 'user_id')::uuid <> v_a_user then
    raise exception '11.5: self link result wrong: %', v;
  end if;
  if (select auth_user_id from public.members where id = v_a) is distinct from v_a_user
     or (select account_status::text from public.profiles where id = v_a_user) <> 'active'
     or not exists (select 1 from public.user_roles where user_id = v_a_user and gym_id = v_gym and role = 'member' and assigned_by is null)
     or not exists (select 1 from public.audit_logs where action = 'member.login_self_created' and entity_id = v_a and actor_id is null) then
    raise exception '11.5: self link did not link, activate and audit the login';
  end if;
  v_err := null;
  begin
    v := public.member_self_link_login(v_a, v_a_user);
  exception when others then v_err := sqlerrm;
  end;
  if v_err is distinct from 'CONFLICT' then raise exception '11.5: a member was linked twice (%)', coalesce(v_err, 'no error'); end if;

  -- after linking, the mobile number signs in as a normal login
  v := public.member_login_resolve('ravi kumar', '9100000051');
  if v ->> 'status' <> 'ok' or v ->> 'email' <> 'ravi@example.com' then
    raise exception '11.5: linked login not resolved: %', v;
  end if;

  -- reset targets: active member logins with that member email, nothing else
  v := public.member_reset_email_targets('  RAVI@example.COM ');
  if jsonb_array_length(v) <> 1 or (v -> 0 ->> 'user_id')::uuid <> v_a_user
     or v -> 0 ->> 'member_email' <> 'ravi@example.com' or v -> 0 ->> 'auth_email' <> 'ravi@example.com' then
    raise exception '11.5: reset targets wrong: %', v;
  end if;
  if jsonb_array_length(public.member_reset_email_targets('nobody@example.com')) <> 0
     or jsonb_array_length(public.member_reset_email_targets('')) <> 0 then
    raise exception '11.5: reset targets matched an unknown email';
  end if;
  update public.profiles set account_status = 'suspended' where id = v_a_user;
  if jsonb_array_length(public.member_reset_email_targets('ravi@example.com')) <> 0 then
    raise exception '11.5: reset targets included a suspended login';
  end if;

  raise notice '11.5 member sign-in by full name: ok';
end;
$$;
rollback;

-- 11.6 Editable membership and joining dates
begin;
create function pg_temp.t116_err(p_sql text) returns text language plpgsql as $f$
begin
  execute p_sql;
  return null;
exception when others then
  return sqlerrm;
end $f$;

do $$
declare
  v_gym uuid;
  v_other_gym uuid;
  v_admin uuid := gen_random_uuid();
  v_staff uuid := gen_random_uuid();
  v_member_user uuid := gen_random_uuid();
  v_other_admin uuid := gen_random_uuid();
  v_plan uuid;
  v_mem uuid;           -- registered with the wrong start date
  v_mem2 uuid;          -- second member: overlap / freeze / draft invoice cases
  v_ms memberships;
  v_ms2 memberships;
  v_next memberships;
  v_today date := business_today();
  v jsonb;
  v_err text;
  v_invoice invoices;
  v_code text;
  fn text := 'public.membership_change_dates(uuid,jsonb)';
begin
  if has_function_privilege('anon', fn, 'execute') or not has_function_privilege('authenticated', fn, 'execute') then
    raise exception '11.6: membership_change_dates must be callable by authenticated only';
  end if;

  insert into public.gyms (legal_name, display_name, address_line1, city, state, postal_code, phone, email)
  values ('Dates Gym', 'Dates Gym', 'Line 1', 'City', 'State', '400001', '9100000070', 'dates@example.com')
  returning id into v_gym;
  insert into public.gyms (legal_name, display_name, address_line1, city, state, postal_code, phone, email)
  values ('Dates Other', 'Dates Other', 'Line 1', 'City', 'State', '400001', '9100000071', 'dates.other@example.com')
  returning id into v_other_gym;
  insert into auth.users (id, email) values
    (v_admin, 'dates.owner@example.test'), (v_staff, 'dates.staff@example.test'),
    (v_member_user, 'dates.member@example.test'), (v_other_admin, 'dates.other@example.test');
  insert into public.profiles (id, gym_id, email, display_name, account_status) values
    (v_admin, v_gym, 'dates.owner@example.test', 'Dates Owner', 'active'),
    (v_staff, v_gym, 'dates.staff@example.test', 'Dates Staff', 'active'),
    (v_member_user, v_gym, 'dates.member@example.test', 'Dates Member', 'active'),
    (v_other_admin, v_other_gym, 'dates.other@example.test', 'Other Owner', 'active');
  insert into public.user_roles (user_id, gym_id, role) values
    (v_admin, v_gym, 'admin'), (v_staff, v_gym, 'staff'), (v_member_user, v_gym, 'member'), (v_other_admin, v_other_gym, 'admin');
  insert into public.membership_plans (gym_id, name, plan_type, duration_months, price_minor)
  values (v_gym, 'Dates Yearly', 'yearly', 12, 1200000) returning id into v_plan;
  insert into public.members (gym_id, member_code, auth_user_id, full_name, phone, emergency_contact_name,
                              emergency_contact_phone, joined_on, status)
  values (v_gym, 'DG-2026-0001', v_member_user, 'Asha Dates', '+919100000072', 'Kin', '+919100000079', v_today - 30, 'active')
  returning id into v_mem;
  insert into public.members (gym_id, member_code, full_name, phone, emergency_contact_name,
                              emergency_contact_phone, joined_on, status)
  values (v_gym, 'DG-2026-0002', 'Ravi Dates', '+919100000073', 'Kin', '+919100000079', v_today, 'active')
  returning id into v_mem2;

  perform test.login(v_admin);
  -- the reported case: joined 30 days ago, but the yearly period was entered from today
  v_ms := public.membership_create(jsonb_build_object('member_id', v_mem, 'plan_id', v_plan, 'start_date', v_today,
    'due_date', v_today + 2));
  select * into v_invoice from invoices where membership_id = v_ms.id;
  insert into notification_outbox (gym_id, member_id, membership_id, category, channel, template_key, scheduled_at,
                                   status, cycle_key, idempotency_key)
  values (v_gym, v_mem, v_ms.id, 'membership_due_3d', 'whatsapp', 'whatsapp_membership_due_3d', now() + interval '1 day',
          'scheduled', 'old-cycle', 't116-' || v_ms.id);

  -- reason is required; dates must make sense
  v_err := pg_temp.t116_err(format($q$select public.membership_change_dates(%L, '{"start_date":"%s","reason":"oops"}')$q$, v_ms.id, v_today - 30));
  if v_err is distinct from 'VALIDATION' then raise exception '11.6: short reason gave %', coalesce(v_err, 'no error'); end if;
  v_err := pg_temp.t116_err(format($q$select public.membership_change_dates(%L, '{"reason":"Registration typo"}')$q$, v_ms.id));
  if v_err is distinct from 'VALIDATION' then raise exception '11.6: missing start gave %', coalesce(v_err, 'no error'); end if;
  v_err := pg_temp.t116_err(format($q$select public.membership_change_dates(%L, '{"start_date":"2026-02-30","reason":"Registration typo"}')$q$, v_ms.id));
  if v_err is distinct from 'VALIDATION' then raise exception '11.6: impossible date gave %', coalesce(v_err, 'no error'); end if;
  v_err := pg_temp.t116_err(format($q$select public.membership_change_dates(%L, jsonb_build_object('start_date', %L, 'end_date', %L, 'reason', 'Registration typo'))$q$,
    v_ms.id, v_today, v_today - 1));
  if v_err is distinct from 'VALIDATION' then raise exception '11.6: end before start gave %', coalesce(v_err, 'no error'); end if;
  v_err := pg_temp.t116_err(format($q$select public.membership_change_dates(%L, jsonb_build_object('start_date', %L, 'reason', 'Registration typo'))$q$,
    v_ms.id, v_today - 800));
  if v_err is distinct from 'VALIDATION' then raise exception '11.6: start 2+ years ago gave %', coalesce(v_err, 'no error'); end if;
  v_err := pg_temp.t116_err(format($q$select public.membership_change_dates(%L, jsonb_build_object('start_date', %L, 'reason', 'Registration typo'))$q$,
    v_ms.id, v_today + 400));
  if v_err is distinct from 'VALIDATION' then raise exception '11.6: start 1+ year ahead gave %', coalesce(v_err, 'no error'); end if;

  -- staff, members and another gym's owner cannot change dates
  perform test.login(v_staff);
  v_err := pg_temp.t116_err(format($q$select public.membership_change_dates(%L, jsonb_build_object('start_date', %L, 'reason', 'Registration typo'))$q$, v_ms.id, v_today - 30));
  if v_err is distinct from 'FORBIDDEN' then raise exception '11.6: staff gave %', coalesce(v_err, 'no error'); end if;
  perform test.login(v_member_user);
  v_err := pg_temp.t116_err(format($q$select public.membership_change_dates(%L, jsonb_build_object('start_date', %L, 'reason', 'Registration typo'))$q$, v_ms.id, v_today - 30));
  if v_err is distinct from 'FORBIDDEN' then raise exception '11.6: member gave %', coalesce(v_err, 'no error'); end if;
  perform test.login(v_other_admin);
  v_err := pg_temp.t116_err(format($q$select public.membership_change_dates(%L, jsonb_build_object('start_date', %L, 'reason', 'Registration typo'))$q$, v_ms.id, v_today - 30));
  if v_err is distinct from 'NOT_FOUND' then raise exception '11.6: other gym owner gave %', coalesce(v_err, 'no error'); end if;
  if (select start_date from memberships where id = v_ms.id) <> v_today then raise exception '11.6: a refused call changed the dates'; end if;

  -- owner: end date auto-computed from the plan (+ extension days); due keeps its offset
  perform test.login(v_admin);
  v_ms := public.membership_extend(v_ms.id, 5, 'goodwill days');
  v := public.membership_change_dates(v_ms.id, jsonb_build_object('start_date', v_today - 30, 'reason', 'Registration typo'));
  if (v ->> 'id')::uuid <> v_ms.id or (v ->> 'start_date')::date <> v_today - 30
     or (v ->> 'end_date')::date <> membership_end_date(v_today - 30, 12, null) + 5
     or (v ->> 'due_date')::date <> v_today - 28
     or v ->> 'member_code' <> 'DG-2026-0001' or not (v ? 'effective_status') or not (v ? 'outstanding_minor') then
    raise exception '11.6: auto end / due / shape wrong: %', v;
  end if;
  select * into v_ms from memberships where id = v_ms.id;
  if v_ms.status not in ('active', 'expiring_soon') or v_ms.extension_days <> 5 then raise exception '11.6: status/extension after change %', v_ms; end if;
  -- the finalised invoice is a legal document: unchanged
  if (select (service_period_start, service_period_end, invoice_no, invoice_date, total_minor)
        from invoices where id = v_invoice.id)
     is distinct from (v_invoice.service_period_start, v_invoice.service_period_end, v_invoice.invoice_no, v_invoice.invoice_date, v_invoice.total_minor) then
    raise exception '11.6: finalised invoice was changed';
  end if;
  if (select status from notification_outbox where idempotency_key = 't116-' || v_ms.id) <> 'cancelled' then
    raise exception '11.6: pending reminder keyed to the old dates was not cancelled';
  end if;
  if not exists (select 1 from audit_logs where action = 'membership.dates_changed' and entity_id = v_ms.id
                 and actor_id = v_admin and reason = 'Registration typo'
                 and (context -> 'old' ->> 'start_date')::date = v_today
                 and (context -> 'new' ->> 'start_date')::date = v_today - 30
                 and context ->> 'end_date_source' = 'plan'
                 and context -> 'invoices_unchanged' ? v_invoice.invoice_no) then
    raise exception '11.6: date change not audited with old/new dates and reason';
  end if;

  -- an entered end date is kept as is
  v := public.membership_change_dates(v_ms.id, jsonb_build_object('start_date', v_today - 30, 'end_date', v_today + 300, 'reason', 'Agreed shorter year'));
  if (v ->> 'end_date')::date <> v_today + 300 then raise exception '11.6: entered end date ignored: %', v; end if;
  v_err := pg_temp.t116_err(format($q$select public.membership_change_dates(%L, jsonb_build_object('start_date', %L, 'end_date', %L, 'reason', 'No change at all'))$q$,
    v_ms.id, v_today - 30, v_today + 300));
  if v_err is distinct from 'VALIDATION' then raise exception '11.6: unchanged dates gave %', coalesce(v_err, 'no error'); end if;

  -- overlap with the member's next period is refused (the period itself is excluded)
  v_next := public.membership_renew(v_ms.id, jsonb_build_object('plan_id', v_plan));
  v_err := pg_temp.t116_err(format($q$select public.membership_change_dates(%L, jsonb_build_object('start_date', %L, 'reason', 'Move to later start'))$q$,
    v_ms.id, v_today));
  if v_err is distinct from 'CONFLICT' then raise exception '11.6: overlap gave %', coalesce(v_err, 'no error'); end if;
  v := public.membership_change_dates(v_ms.id, jsonb_build_object('start_date', v_today - 29, 'end_date', v_today + 300, 'reason', 'One day later'));
  if (v ->> 'start_date')::date <> v_today - 29 then raise exception '11.6: moving inside its own period failed: %', v; end if;

  -- cancelled and frozen memberships are refused
  update memberships set status = 'cancelled' where id = v_next.id;
  v_err := pg_temp.t116_err(format($q$select public.membership_change_dates(%L, jsonb_build_object('start_date', %L, 'reason', 'Cancelled period'))$q$,
    v_next.id, v_today + 330));
  if v_err is distinct from 'CONFLICT' then raise exception '11.6: cancelled membership gave %', coalesce(v_err, 'no error'); end if;
  v_ms2 := public.membership_create(jsonb_build_object('member_id', v_mem2, 'plan_id', v_plan, 'start_date', v_today, 'create_invoice', false));
  update memberships set freeze_start = v_today + 10, freeze_end = v_today + 14 where id = v_ms2.id;
  v_err := pg_temp.t116_err(format($q$select public.membership_change_dates(%L, jsonb_build_object('start_date', %L, 'reason', 'Frozen period'))$q$,
    v_ms2.id, v_today - 10));
  if v_err is distinct from 'CONFLICT' then raise exception '11.6: frozen membership gave %', coalesce(v_err, 'no error'); end if;
  update memberships set freeze_start = null, freeze_end = null where id = v_ms2.id;

  -- a draft invoice follows the new period (lines too)
  insert into invoices (gym_id, member_id, membership_id, invoice_no, financial_year, invoice_date, status, member_name_snapshot,
    member_phone_snapshot, plan_name_snapshot, service_period_start, service_period_end, taxable_minor, total_minor, balance_minor, due_date)
  values (v_gym, v_mem2, v_ms2.id, 'DRAFT-116', financial_year_for(v_today), v_today, 'draft', 'Ravi Dates', '+919100000073',
    'Dates Yearly', v_ms2.start_date, v_ms2.end_date, 1200000, 1200000, 1200000, v_today)
  returning * into v_invoice;
  insert into invoice_lines (invoice_id, description, period_start, period_end, amount_minor)
  values (v_invoice.id, 'Dates Yearly membership', v_ms2.start_date, v_ms2.end_date, 1200000);
  v := public.membership_change_dates(v_ms2.id, jsonb_build_object('start_date', v_today + 10, 'reason', 'Starts after travel'));
  if (v ->> 'effective_status') <> 'upcoming' then raise exception '11.6: future start should be upcoming: %', v; end if;
  if (select (service_period_start, service_period_end, invoice_no, total_minor) from invoices where id = v_invoice.id)
     is distinct from (v_today + 10, membership_end_date(v_today + 10, 12, null), 'DRAFT-116'::text, 1200000)
     or (select period_start from invoice_lines where invoice_id = v_invoice.id) <> v_today + 10 then
    raise exception '11.6: draft invoice did not follow the new period';
  end if;

  -- joined_on: the owner can correct it; not in the future; staff cannot change it; member code unchanged
  select member_code into v_code from members where id = v_mem;
  perform public.member_update(v_mem, jsonb_build_object('joined_on', v_today - 60, 'joined_on_reason', 'Registration typo'));
  if (select (joined_on, member_code) from members where id = v_mem) is distinct from (v_today - 60, v_code) then
    raise exception '11.6: joined_on not saved or member code changed';
  end if;
  if not exists (select 1 from audit_logs where action = 'member.joined_on_changed' and entity_id = v_mem
                 and (context ->> 'old_joined_on')::date = v_today - 30 and (context ->> 'new_joined_on')::date = v_today - 60
                 and reason = 'Registration typo') then
    raise exception '11.6: joined_on change not audited';
  end if;
  v_err := pg_temp.t116_err(format($q$select public.member_update(%L, jsonb_build_object('joined_on', %L))$q$, v_mem, v_today + 1));
  if v_err is distinct from 'VALIDATION' then raise exception '11.6: future joined_on gave %', coalesce(v_err, 'no error'); end if;
  v_err := pg_temp.t116_err(format($q$select public.member_update(%L, '{"joined_on":"not-a-date"}')$q$, v_mem));
  if v_err is distinct from 'VALIDATION' then raise exception '11.6: bad joined_on gave %', coalesce(v_err, 'no error'); end if;
  perform test.login(v_staff);
  v_err := pg_temp.t116_err(format($q$select public.member_update(%L, jsonb_build_object('joined_on', %L))$q$, v_mem, v_today - 90));
  if v_err is distinct from 'FORBIDDEN' then raise exception '11.6: staff joined_on change gave %', coalesce(v_err, 'no error'); end if;
  -- staff resending the unchanged date with other edits is fine
  perform public.member_update(v_mem, jsonb_build_object('joined_on', v_today - 60, 'notes', 'Front desk note'));
  if (select (joined_on, notes) from members where id = v_mem) is distinct from (v_today - 60, 'Front desk note'::text) then
    raise exception '11.6: staff edit with unchanged joined_on failed';
  end if;

  perform test.logout();
  raise notice '11.6 editable membership and joining dates: ok';
end;
$$;
rollback;

-- 11.8 WhatsApp sending fixes: own_click gyms get usable WhatsApp templates
begin;
do $$
declare
  v_gym uuid;
  v_cloud_gym uuid;
  v_admin uuid := gen_random_uuid();
  v_cloud_admin uuid := gen_random_uuid();
  v_plan uuid;
  v_mem uuid;
  v_ms memberships;
  v_edited uuid;
  v_row notification_outbox;
  v_page jsonb;
  v_today date := business_today();
begin
  if has_function_privilege('authenticated', 'public.whatsapp_own_click_activate_templates(uuid)', 'execute')
     or has_function_privilege('anon', 'public.whatsapp_own_click_activate_templates(uuid)', 'execute') then
    raise exception '11.8: template activation helper must be internal';
  end if;

  insert into public.gyms (legal_name, display_name, address_line1, city, state, postal_code, phone, email)
  values ('Own WA Gym', 'Own WA Gym', 'Line 1', 'City', 'State', '400001', '9100000080', 'ownwa@example.com')
  returning id into v_gym;
  insert into public.gyms (legal_name, display_name, address_line1, city, state, postal_code, phone, email)
  values ('Cloud WA Gym', 'Cloud WA Gym', 'Line 1', 'City', 'State', '400001', '9100000081', 'cloudwa@example.com')
  returning id into v_cloud_gym;
  insert into auth.users (id, email) values (v_admin, 'ownwa.owner@example.test'), (v_cloud_admin, 'cloudwa.owner@example.test');
  insert into public.profiles (id, gym_id, email, display_name, account_status) values
    (v_admin, v_gym, 'ownwa.owner@example.test', 'Own WA Owner', 'active'),
    (v_cloud_admin, v_cloud_gym, 'cloudwa.owner@example.test', 'Cloud WA Owner', 'active');
  insert into public.user_roles (user_id, gym_id, role) values (v_admin, v_gym, 'admin'), (v_cloud_admin, v_cloud_gym, 'admin');

  -- New gym, no WhatsApp number yet: seeded templates stay inactive.
  if exists (select 1 from notification_templates where gym_id = v_gym and is_active) then
    raise exception '11.8: a gym without a WhatsApp number must keep its templates inactive';
  end if;

  perform test.login(v_admin);
  -- An admin-edited WhatsApp template keeps the admin's choice (inactive).
  select id into v_edited from notification_templates where gym_id = v_gym and channel = 'whatsapp' and template_key = 'membership_rejoin_final';
  perform notification_template_save(jsonb_build_object('id', v_edited, 'channel', 'whatsapp', 'template_key', 'membership_rejoin_final',
    'name', 'Final rejoining invitation', 'body', 'Hello {{member_name}}, come back to {{gym_name}} any time.', 'is_active', false));

  -- Owner sets up the own-WhatsApp queue: default WhatsApp templates switch on.
  perform settings_update('{"settings":{"whatsapp_mode":"own_click","whatsapp_own_number":"+919100000080"}}'::jsonb);
  if (select count(*) from notification_templates where gym_id = v_gym and channel = 'whatsapp' and is_active) <> 11 then
    raise exception '11.8: own_click setup must activate the 11 untouched WhatsApp templates, got %',
      (select count(*) from notification_templates where gym_id = v_gym and channel = 'whatsapp' and is_active);
  end if;
  if (select is_active from notification_templates where id = v_edited) then
    raise exception '11.8: an admin-edited template must not be switched on';
  end if;
  if exists (select 1 from notification_templates where gym_id = v_gym and channel = 'email' and is_active) then
    raise exception '11.8: email templates must not be activated';
  end if;
  if exists (select 1 from notification_templates where gym_id = v_gym and approved_at is not null) then
    raise exception '11.8: activation must not mark templates provider-approved';
  end if;
  if not exists (select 1 from audit_logs where gym_id = v_gym and action = 'notification.templates_activated_own_whatsapp'
                   and (context ->> 'count')::integer = 11 and actor_id = v_admin) then
    raise exception '11.8: template activation must be audited';
  end if;

  -- An admin can still switch one off; re-saving settings / re-running does not turn it back on.
  perform notification_template_save((select jsonb_build_object('id', id, 'channel', 'whatsapp', 'template_key', template_key,
    'name', name, 'body', body, 'is_active', false) from notification_templates
    where gym_id = v_gym and channel = 'whatsapp' and template_key = 'membership_rejoin_7d'));
  perform settings_update('{"settings":{"whatsapp_mode":"own_click","whatsapp_own_number":"+919100000080"}}'::jsonb);
  if whatsapp_own_click_activate_templates(v_gym) <> 0
     or (select is_active from notification_templates where gym_id = v_gym and channel = 'whatsapp' and template_key = 'membership_rejoin_7d') then
    raise exception '11.8: a template switched off by the admin must stay off';
  end if;

  -- End to end: the daily scheduler queues a renewal reminder into the own-WhatsApp queue.
  insert into public.membership_plans (gym_id, name, plan_type, duration_months, price_minor)
  values (v_gym, 'Own WA Monthly', 'monthly', 1, 150000) returning id into v_plan;
  insert into public.members (gym_id, member_code, full_name, phone, emergency_contact_name, emergency_contact_phone, joined_on, status)
  values (v_gym, 'OW-2026-0001', 'Meera Own', '+919100000082', 'Kin', '+919100000089', v_today, 'active')
  returning id into v_mem;
  -- consent recorded at the desk (rows for directly inserted members start all off)
  insert into notification_preferences (member_id, gym_id, whatsapp_enabled, service_updates, payment_reminders)
  values (v_mem, v_gym, true, true, true)
  on conflict (member_id) do update set whatsapp_enabled = true, service_updates = true, payment_reminders = true;
  v_ms := public.membership_create(jsonb_build_object('member_id', v_mem, 'plan_id', v_plan, 'start_date', v_today, 'due_date', v_today));
  perform test.login_service();
  perform reminder_schedule(v_ms.end_date - 4);
  select * into v_row from notification_outbox
    where membership_id = v_ms.id and category = 'membership_due_4d' and channel = 'whatsapp';
  if v_row.id is null or v_row.status::text <> 'ready_manual' or v_row.provider <> 'own_whatsapp'
     or v_row.rendered_text not like 'Hello Meera Own, your Own WA Monthly membership at Own WA Gym ends on%' then
    raise exception '11.8: reminder not prepared for the WhatsApp queue: % % %', v_row.status, v_row.provider, v_row.rendered_text;
  end if;
  perform test.login(v_admin);
  v_page := whatsapp_queue_list('{}'::jsonb);
  if not exists (select 1 from jsonb_array_elements(v_page -> 'rows') r where (r ->> 'id')::uuid = v_row.id) then
    raise exception '11.8: the prepared reminder must be listed in the WhatsApp queue';
  end if;

  -- Cloud API gyms keep the approval rules: no automatic activation.
  perform test.login(v_cloud_admin);
  perform settings_update('{"settings":{"whatsapp_mode":"cloud_api","whatsapp_own_number":"+919100000081"}}'::jsonb);
  if exists (select 1 from notification_templates where gym_id = v_cloud_gym and is_active) then
    raise exception '11.8: cloud_api mode must not activate templates';
  end if;
  if whatsapp_own_click_activate_templates(v_cloud_gym) <> 0 then
    raise exception '11.8: helper must do nothing for cloud_api gyms';
  end if;
  -- Switching that gym to own_click later activates its defaults.
  perform settings_update('{"settings":{"whatsapp_mode":"own_click"}}'::jsonb);
  if (select count(*) from notification_templates where gym_id = v_cloud_gym and channel = 'whatsapp' and is_active) <> 12 then
    raise exception '11.8: switching to own_click must activate the WhatsApp templates';
  end if;

  perform test.logout();
  raise notice '11.8 WhatsApp own_click templates: ok';
end;
$$;
rollback;

-- 11.7 Staff salary and payroll: permissions (staff never see others' pay),
-- calculation (half days, paid leave, proration, per-day, joiner, rounding),
-- line items, override, states, re-open, paid, advances.
begin;
create function pg_temp.t117_err(p_sql text) returns text language plpgsql as $f$
begin
  execute p_sql;
  return null;
exception when others then
  return sqlerrm;
end $f$;

create function pg_temp.t117_expect(p_sql text, p_code text, p_what text) returns void language plpgsql as $f$
declare v_err text := pg_temp.t117_err(p_sql);
begin
  if v_err is distinct from p_code then
    raise exception '11.7: % expected %, got %', p_what, p_code, coalesce(v_err, 'success');
  end if;
end $f$;

do $$
declare
  v_gym uuid := 'f7100000-0000-0000-0000-000000000001';
  v_other uuid := 'f7100000-0000-0000-0000-000000000002';
begin
  insert into auth.users (id, email) values
    ('f7000000-0000-0000-0000-000000000001', 'pay.owner@example.test'),
    ('f7000000-0000-0000-0000-000000000002', 'pay.admin2@example.test'),
    ('f7000000-0000-0000-0000-000000000003', 'pay.staffa@example.test'),
    ('f7000000-0000-0000-0000-000000000004', 'pay.staffb@example.test'),
    ('f7000000-0000-0000-0000-000000000005', 'pay.staffc@example.test'),
    ('f7000000-0000-0000-0000-000000000006', 'pay.other@example.test'),
    ('f7000000-0000-0000-0000-000000000007', 'pay.member@example.test');
  insert into gyms (id, legal_name, display_name, address_line1, city, state, postal_code, phone, email, settings) values
    (v_gym, 'Payroll Gym LLP', 'Payroll Gym', 'One Street', 'Pune', 'MH', '411001', '+919876543210', 'pay@example.test',
      '{"weekly_off_day": 0, "attendance_half_day_hours": 4}'),
    (v_other, 'Other Pay Gym LLP', 'Other Pay Gym', 'Two Street', 'Pune', 'MH', '411002', '+919876543211', 'pay2@example.test', '{}');
  insert into profiles (id, gym_id, email, display_name, account_status) values
    ('f7000000-0000-0000-0000-000000000001', v_gym, 'pay.owner@example.test', 'Owner', 'active'),
    ('f7000000-0000-0000-0000-000000000002', v_gym, 'pay.admin2@example.test', 'Admin Two', 'active'),
    ('f7000000-0000-0000-0000-000000000003', v_gym, 'pay.staffa@example.test', 'Asha', 'active'),
    ('f7000000-0000-0000-0000-000000000004', v_gym, 'pay.staffb@example.test', 'Bala', 'active'),
    ('f7000000-0000-0000-0000-000000000005', v_gym, 'pay.staffc@example.test', 'Chetan', 'active'),
    ('f7000000-0000-0000-0000-000000000006', v_other, 'pay.other@example.test', 'Other Owner', 'active'),
    ('f7000000-0000-0000-0000-000000000007', v_gym, 'pay.member@example.test', 'Member', 'active');
  insert into user_roles (user_id, gym_id, role, permissions) values
    ('f7000000-0000-0000-0000-000000000001', v_gym, 'admin', '{}'),
    ('f7000000-0000-0000-0000-000000000002', v_gym, 'admin', '{"manage_roles": false}'),
    -- staff with manage_staff granted still never manage payroll
    ('f7000000-0000-0000-0000-000000000003', v_gym, 'staff', '{"manage_staff": true}'),
    ('f7000000-0000-0000-0000-000000000004', v_gym, 'staff', '{}'),
    ('f7000000-0000-0000-0000-000000000005', v_gym, 'staff', '{}'),
    ('f7000000-0000-0000-0000-000000000006', v_other, 'admin', '{}'),
    ('f7000000-0000-0000-0000-000000000007', v_gym, 'member', '{}');
  insert into staff_profiles (id, gym_id, user_id, staff_code, full_name, phone, email, designation, joining_date) values
    ('f7200000-0000-0000-0000-000000000001', v_gym, 'f7000000-0000-0000-0000-000000000003', 'PG-01', 'Asha', '+919876500201', 'pay.staffa@example.test', 'Trainer', '2024-01-01'),
    ('f7200000-0000-0000-0000-000000000002', v_gym, 'f7000000-0000-0000-0000-000000000004', 'PG-02', 'Bala', '+919876500202', 'pay.staffb@example.test', 'Front desk', '2026-11-10'),
    ('f7200000-0000-0000-0000-000000000003', v_gym, 'f7000000-0000-0000-0000-000000000005', 'PG-03', 'Chetan', '+919876500203', 'pay.staffc@example.test', 'Cleaner', '2025-01-01');

  -- November 2026: 30 days, Sundays 1, 8, 15, 22, 29 -> 25 working days.
  -- Asha: present on 20 working days (3 late; Nov 2 is a split shift = one day),
  -- half days 24 and 25, leave 26, no record 27 and 28 (absent), worked Sunday 29.
  insert into attendance_records (gym_id, staff_id, attendance_date, shift_no, check_in_at, check_out_at, status, worked_minutes, late_minutes)
  select v_gym, 'f7200000-0000-0000-0000-000000000001', d::date, 1, d + time '06:00', d + time '14:00',
    case when extract(day from d)::int in (3, 4, 5) then 'late'::attendance_status else 'present'::attendance_status end,
    480, case when extract(day from d)::int in (3, 4, 5) then 20 else 0 end
  from generate_series(date '2026-11-02', date '2026-11-30', interval '1 day') d
  where extract(dow from d) <> 0 and extract(day from d)::int not in (24, 25, 26, 27, 28);
  insert into attendance_records (gym_id, staff_id, attendance_date, shift_no, check_in_at, check_out_at, status, worked_minutes) values
    (v_gym, 'f7200000-0000-0000-0000-000000000001', '2026-11-02', 2, '2026-11-02 17:00+05:30', '2026-11-02 20:00+05:30', 'present', 180),
    (v_gym, 'f7200000-0000-0000-0000-000000000001', '2026-11-24', 1, '2026-11-24 06:00+05:30', '2026-11-24 09:00+05:30', 'half_day', 180),
    (v_gym, 'f7200000-0000-0000-0000-000000000001', '2026-11-25', 1, '2026-11-25 06:00+05:30', '2026-11-25 08:00+05:30', 'half_day', 120),
    (v_gym, 'f7200000-0000-0000-0000-000000000001', '2026-11-26', 1, null, null, 'leave', null),
    (v_gym, 'f7200000-0000-0000-0000-000000000001', '2026-11-29', 1, '2026-11-29 06:00+05:30', '2026-11-29 14:00+05:30', 'present', 480);
  -- Bala joined 10 Nov (per-day pay): present 10-14, half day 16, nothing else.
  insert into attendance_records (gym_id, staff_id, attendance_date, shift_no, check_in_at, check_out_at, status, worked_minutes)
  select v_gym, 'f7200000-0000-0000-0000-000000000002', d::date, 1, d + time '06:00', d + time '14:00', 'present', 480
  from generate_series(date '2026-11-10', date '2026-11-14', interval '1 day') d;
  insert into attendance_records (gym_id, staff_id, attendance_date, shift_no, check_in_at, check_out_at, status, worked_minutes) values
    (v_gym, 'f7200000-0000-0000-0000-000000000002', '2026-11-16', 1, '2026-11-16 06:00+05:30', '2026-11-16 08:00+05:30', 'half_day', 120);
end $$;

-- Privileges and who may manage pay
do $$
declare
  fn text;
begin
  foreach fn in array array['public.payroll_month(text)', 'public.payslip_get(uuid)', 'public.staff_salary_save(uuid,jsonb)',
    'public.payslip_unfinalise(uuid,text)', 'public.payslip_my_list()'] loop
    if has_function_privilege('anon', fn, 'execute') or not has_function_privilege('authenticated', fn, 'execute') then
      raise exception '11.7: % must be callable by authenticated only', fn;
    end if;
  end loop;
  foreach fn in array array['public.payslip_compute_internal(uuid)', 'public.payroll_attendance_internal(uuid,text)',
    'public.payroll_gross_internal(text,integer,integer,numeric)', 'public.payslip_items_guard()', 'public.payslips_guard()'] loop
    if has_function_privilege('authenticated', fn, 'execute') or has_function_privilege('anon', fn, 'execute') then
      raise exception '11.7: % must not be callable by clients', fn;
    end if;
  end loop;
  if has_table_privilege('authenticated', 'public.payslips', 'select') or has_table_privilege('authenticated', 'public.staff_salaries', 'select') then
    raise exception '11.7: clients must not read pay tables directly';
  end if;

  -- rounding helper: half-up to the rupee
  if payroll_gross_internal('per_day', 60000, 25, 5.5) <> 330000
     or payroll_gross_internal('monthly', 1500100, 25, 24) <> 1440100   -- 14400.96 -> 14401
     or payroll_gross_internal('monthly', 1000000, 0, 10) <> 0
     or payroll_gross_internal('monthly', 1000000, 26, 0) <> 0
     or payroll_gross_internal('monthly', 1000000, 26, 26) <> 1000000 then
    raise exception '11.7: gross rounding';
  end if;

  -- staff (even with manage_staff), members and other gyms cannot manage pay
  perform test.login('f7000000-0000-0000-0000-000000000003');
  perform pg_temp.t117_expect($q$select payroll_month('2026-11')$q$, 'FORBIDDEN', 'staff payroll_month');
  perform pg_temp.t117_expect($q$select staff_salary_list('f7200000-0000-0000-0000-000000000002')$q$, 'FORBIDDEN', 'staff reading another salary');
  perform pg_temp.t117_expect($q$select staff_salary_list('f7200000-0000-0000-0000-000000000001')$q$, 'FORBIDDEN', 'staff reading own salary setup');
  perform pg_temp.t117_expect($q$select staff_salary_save('f7200000-0000-0000-0000-000000000001', '{"pay_type":"monthly","amount_minor":9900000}')$q$, 'FORBIDDEN', 'staff raising own salary');
  perform pg_temp.t117_expect($q$select salary_advance_list(null)$q$, 'FORBIDDEN', 'staff listing advances');
  perform pg_temp.t117_expect($q$select payroll_generate('2026-11', null)$q$, 'FORBIDDEN', 'staff generating payroll');
  perform test.login('f7000000-0000-0000-0000-000000000007');
  perform pg_temp.t117_expect($q$select payroll_month('2026-11')$q$, 'FORBIDDEN', 'member payroll_month');
  perform pg_temp.t117_expect($q$select payslip_my_list()$q$, 'FORBIDDEN', 'member payslip_my_list');
  perform test.login('f7000000-0000-0000-0000-000000000006');
  perform pg_temp.t117_expect($q$select staff_salary_list('f7200000-0000-0000-0000-000000000001')$q$, 'NOT_FOUND', 'other gym salary');
  perform test.logout();
end $$;

-- Salary setup, advances, generation and the calculation
do $$
declare
  v jsonb;
  a jsonb;
  b jsonb;
  v_a uuid;
  v_b uuid;
  v_sug jsonb;
begin
  perform test.login('f7000000-0000-0000-0000-000000000001');
  perform pg_temp.t117_expect($q$select staff_salary_save('f7200000-0000-0000-0000-000000000001', '{"pay_type":"hourly","amount_minor":100}')$q$, 'VALIDATION', 'bad pay type');
  perform pg_temp.t117_expect($q$select staff_salary_save('f7200000-0000-0000-0000-000000000001', '{"pay_type":"monthly","amount_minor":0}')$q$, 'VALIDATION', 'zero salary');
  -- hardening: 31 days x a per-day rate must fit integer paise (was an "integer out of range" error)
  perform pg_temp.t117_expect($q$select staff_salary_save('f7200000-0000-0000-0000-000000000001', '{"pay_type":"per_day","amount_minor":100000000}')$q$, 'VALIDATION', 'per-day rate above cap');
  -- history: the latest salary effective by the month end applies
  perform staff_salary_save('f7200000-0000-0000-0000-000000000001', jsonb_build_object('pay_type', 'monthly', 'amount_minor', 1200000, 'effective_from', '2026-01-01'));
  perform staff_salary_save('f7200000-0000-0000-0000-000000000001', jsonb_build_object('pay_type', 'monthly', 'amount_minor', 1500100,
    'effective_from', '2026-11-15', 'paid_leave_days', 2, 'payment_mode', 'upi', 'notes', 'Raise from mid November'));
  perform staff_salary_save('f7200000-0000-0000-0000-000000000001', jsonb_build_object('pay_type', 'monthly', 'amount_minor', 2000000, 'effective_from', '2027-01-01'));
  perform staff_salary_save('f7200000-0000-0000-0000-000000000002', jsonb_build_object('pay_type', 'per_day', 'amount_minor', 60000, 'effective_from', '2026-11-10'));
  v := staff_salary_list('f7200000-0000-0000-0000-000000000001');
  if jsonb_array_length(v -> 'history') <> 3 or (v -> 'current' ->> 'amount_minor')::int <> 1500100 then
    raise exception '11.7: salary history/current %', v;
  end if;
  if not exists (select 1 from audit_logs where action = 'payroll.salary_saved' and entity_id = 'f7200000-0000-0000-0000-000000000001') then
    raise exception '11.7: salary change not audited';
  end if;

  -- advance of Rs 2,000 for Asha
  perform pg_temp.t117_expect($q$select salary_advance_create('{"staff_id":"f7200000-0000-0000-0000-000000000001","amount_minor":100,"advance_date":"2999-01-01"}')$q$, 'VALIDATION', 'future advance');
  a := salary_advance_create(jsonb_build_object('staff_id', 'f7200000-0000-0000-0000-000000000001', 'amount_minor', 200000, 'advance_date', '2026-11-20', 'note', 'Medical'));
  if a ->> 'status' <> 'open' or (a ->> 'outstanding_minor')::int <> 200000 then raise exception '11.7: advance %', a; end if;

  perform pg_temp.t117_expect($q$select payroll_generate('2999-01', null)$q$, 'VALIDATION', 'future month');
  perform pg_temp.t117_expect($q$select payroll_month('2026-13')$q$, 'VALIDATION', 'bad month');
  v := payroll_generate('2026-11', null);
  if (v ->> 'created')::int <> 2 or jsonb_array_length(v -> 'skipped_no_salary') <> 1
     or v -> 'skipped_no_salary' -> 0 ->> 'staff_name' <> 'Chetan' then
    raise exception '11.7: generate counts %', v - 'payroll';
  end if;
  if (v -> 'payroll' ->> 'working_days')::int <> 25 or jsonb_array_length(v -> 'payroll' -> 'rows') <> 3 then
    raise exception '11.7: payroll month %', v -> 'payroll';
  end if;

  select id into v_a from payslips where staff_id = 'f7200000-0000-0000-0000-000000000001' and month = '2026-11';
  select id into v_b from payslips where staff_id = 'f7200000-0000-0000-0000-000000000002' and month = '2026-11';
  a := payslip_get(v_a);
  -- full = 20 + worked Sunday = 21; half = 2; present 22; shortfall = leave 1 + absent 2 + 0.5 x 2 = 4;
  -- paid leave min(2, 4) = 2; payable 24; gross = 15001 x 24 / 25 = 14400.96 -> Rs 14,401
  if (a ->> 'working_days')::int <> 25 or (a ->> 'full_days')::int <> 21 or (a ->> 'half_days')::int <> 2
     or (a ->> 'leave_days')::int <> 1 or (a ->> 'absent_days')::int <> 2 or (a ->> 'late_count')::int <> 3
     or (a ->> 'weekly_offs')::int <> 4 or (a ->> 'pending_days')::int <> 0
     or (a ->> 'present_days')::numeric <> 22 or (a ->> 'paid_leave_applied')::numeric <> 2
     or (a ->> 'payable_days')::numeric <> 24 or (a ->> 'gross_minor')::int <> 1440100
     or (a ->> 'salary_amount_minor')::int <> 1500100 or a ->> 'status' <> 'draft'
     or jsonb_array_length(a -> 'attendance_days') <> 30 then
    raise exception '11.7: Asha calculation %', a - 'attendance_days' - 'items';
  end if;
  -- outstanding advance suggested as a deduction
  v_sug := (select i from jsonb_array_elements(a -> 'items') i where i ->> 'kind' = 'advance_recovery');
  if v_sug is null or (v_sug ->> 'amount_minor')::int <> 200000 or not (v_sug ->> 'is_suggested')::boolean
     or (a ->> 'net_minor')::int <> 1240100 then
    raise exception '11.7: suggested advance recovery %', a -> 'items';
  end if;

  -- per-day, mid-month joiner: 5 full + 1 half = 5.5 x Rs 600 = Rs 3,300; 9 days before joining
  b := payslip_get(v_b);
  if (b ->> 'payable_days')::numeric <> 5.5 or (b ->> 'gross_minor')::int <> 330000 or (b ->> 'not_joined_days')::int <> 9
     or (b ->> 'absent_days')::int <> 12 or (b ->> 'net_minor')::int <> 330000 then
    raise exception '11.7: Bala calculation %', b - 'attendance_days' - 'items';
  end if;

  -- a monthly salary for a mid-month joiner is prorated over the whole month's working days
  perform staff_salary_save('f7200000-0000-0000-0000-000000000002', jsonb_build_object('pay_type', 'monthly', 'amount_minor', 1000000, 'effective_from', '2026-11-30'));
  b := payslip_get(v_b);   -- the open draft followed the new salary: 10000 x 5.5 / 25 = 2200
  if b ->> 'pay_type' <> 'monthly' or (b ->> 'gross_minor')::int <> 220000 then
    raise exception '11.7: salary change did not recalculate the draft %', b - 'attendance_days' - 'items';
  end if;
  perform test.logout();
end $$;

-- Line items, override, finalise, staff visibility, re-open, paid
do $$
declare
  v_a uuid := (select id from payslips where staff_id = 'f7200000-0000-0000-0000-000000000001' and month = '2026-11');
  v_b uuid := (select id from payslips where staff_id = 'f7200000-0000-0000-0000-000000000002' and month = '2026-11');
  v_adv uuid := (select id from salary_advances where staff_id = 'f7200000-0000-0000-0000-000000000001');
  v_item uuid;
  a jsonb;
begin
  perform test.login('f7000000-0000-0000-0000-000000000001');
  a := payslip_item_add(v_a, jsonb_build_object('kind', 'bonus', 'label', 'Diwali bonus', 'amount_minor', 50000));
  if (a ->> 'additions_minor')::int <> 50000 or (a ->> 'net_minor')::int <> 1290100 then raise exception '11.7: bonus %', a - 'attendance_days'; end if;
  perform pg_temp.t117_expect(format('select payslip_item_add(%L, %L)', v_a, '{"kind":"gift","amount_minor":100}'), 'VALIDATION', 'unknown item kind');
  perform pg_temp.t117_expect(format('select payslip_item_add(%L, %L)', v_a, '{"kind":"penalty","amount_minor":-5}'), 'VALIDATION', 'negative item');
  -- hardening: additions (or deductions) cannot total more than integer-safe Rs 1 crore
  -- (ten Rs 10 lakh bonuses on top of the Rs 500 one; the failing statement rolls back all ten)
  perform pg_temp.t117_expect(format('select count(payslip_item_add(%L, %L)) from generate_series(1, 10)', v_a,
    '{"kind":"bonus","amount_minor":100000000}'), 'VALIDATION', 'additions above cap');
  if (select count(*) from payslip_items where payslip_id = v_a and kind = 'bonus') <> 1 then raise exception '11.7: capped bonuses kept'; end if;
  -- removing the suggestion dismisses it: recalculation does not bring it back
  select id into v_item from payslip_items where payslip_id = v_a and is_suggested;
  perform payslip_item_remove(v_item);
  a := payslip_recalculate(v_a);
  if exists (select 1 from payslip_items where payslip_id = v_a and kind = 'advance_recovery') or (a ->> 'net_minor')::int <> 1490100 then
    raise exception '11.7: dismissed suggestion came back %', a -> 'items';
  end if;
  -- manual partial recovery; more than outstanding is refused
  perform pg_temp.t117_expect(format('select payslip_item_add(%L, %L)', v_a,
    jsonb_build_object('kind', 'advance_recovery', 'amount_minor', 200001, 'advance_id', v_adv)), 'VALIDATION', 'over-recovery');
  a := payslip_item_add(v_a, jsonb_build_object('kind', 'advance_recovery', 'amount_minor', 100000, 'advance_id', v_adv));
  a := payslip_item_add(v_a, jsonb_build_object('kind', 'penalty', 'label', 'Late marks', 'amount_minor', 15000));
  if (a ->> 'deductions_minor')::int <> 115000 or (a ->> 'net_minor')::int <> 1440100 + 50000 - 115000 then
    raise exception '11.7: deductions %', a - 'attendance_days';
  end if;

  -- override payable days (reason required, half-day steps), then clear it
  perform pg_temp.t117_expect(format('select payslip_set_override(%L, 25, null)', v_a), 'VALIDATION', 'override without reason');
  perform pg_temp.t117_expect(format('select payslip_set_override(%L, 24.3, %L)', v_a, 'Odd days'), 'VALIDATION', 'override not in half days');
  a := payslip_set_override(v_a, 25, 'Leave approved in advance');
  if (a ->> 'payable_days')::numeric <> 25 or (a ->> 'computed_payable_days')::numeric <> 24 or (a ->> 'gross_minor')::int <> 1500100 then
    raise exception '11.7: override %', a - 'attendance_days' - 'items';
  end if;
  a := payslip_set_override(v_a, null, null);
  if (a ->> 'payable_days')::numeric <> 24 or (a ->> 'gross_minor')::int <> 1440100 or a ->> 'payable_days_override' is not null then
    raise exception '11.7: override clear %', a - 'attendance_days' - 'items';
  end if;

  -- staff cannot see a draft, even their own
  perform test.login('f7000000-0000-0000-0000-000000000003');
  if jsonb_array_length(payslip_my_list()) <> 0 then raise exception '11.7: staff sees a draft payslip'; end if;
  perform pg_temp.t117_expect(format('select payslip_get(%L)', v_a), 'NOT_FOUND', 'staff reading own draft');

  perform test.login('f7000000-0000-0000-0000-000000000001');
  a := payslip_finalise(v_a);
  perform payslip_finalise(v_b);
  if a ->> 'status' <> 'finalised' or a ->> 'finalised_at' is null then raise exception '11.7: finalise %', a ->> 'status'; end if;
  perform pg_temp.t117_expect(format('select payslip_finalise(%L)', v_a), 'CONFLICT', 'finalise twice');
  perform pg_temp.t117_expect(format('select payslip_item_add(%L, %L)', v_a, '{"kind":"bonus","amount_minor":100}'), 'CONFLICT', 'item on finalised');
  perform pg_temp.t117_expect(format('select payslip_recalculate(%L)', v_a), 'CONFLICT', 'recalculate finalised');
  perform pg_temp.t117_expect(format('select payslip_set_override(%L, 20, %L)', v_a, 'Not allowed now'), 'CONFLICT', 'override finalised');
  perform pg_temp.t117_expect(format('select payslip_discard(%L, %L)', v_a, 'Wrong month'), 'CONFLICT', 'discard finalised');
  perform pg_temp.t117_expect(format('update payslips set gross_minor = 1, net_minor = 1 + additions_minor - deductions_minor where id = %L', v_a),
    'CONFLICT', 'direct edit of a finalised payslip');
  -- the recovery is counted once finalised
  if (salary_advance_list('f7200000-0000-0000-0000-000000000001') -> 0 ->> 'outstanding_minor')::int <> 100000 then
    raise exception '11.7: advance outstanding after finalise';
  end if;
  perform pg_temp.t117_expect(format('select salary_advance_cancel(%L, %L)', v_adv, 'Entered twice'), 'CONFLICT', 'cancel a part-recovered advance');

  -- staff: own finalised payslip only
  perform test.login('f7000000-0000-0000-0000-000000000003');
  a := payslip_my_list();
  if jsonb_array_length(a) <> 1 or a -> 0 ->> 'id' <> v_a::text or (a -> 0 ->> 'net_minor')::int <> 1375100 then
    raise exception '11.7: staff own payslips %', a;
  end if;
  a := payslip_get(v_a);
  if (a ->> 'net_minor')::int <> 1375100 or jsonb_array_length(a -> 'items') <> 3 or a ? 'override_reason' then
    raise exception '11.7: staff own payslip detail %', a - 'attendance_days';
  end if;
  perform pg_temp.t117_expect(format('select payslip_get(%L)', v_b), 'NOT_FOUND', 'staff reading a colleague''s payslip');
  perform test.login('f7000000-0000-0000-0000-000000000004');
  perform pg_temp.t117_expect(format('select payslip_get(%L)', v_a), 'NOT_FOUND', 'colleague reading Asha''s payslip');
  if jsonb_array_length(payslip_my_list()) <> 1 then raise exception '11.7: Bala own list'; end if;
  perform test.login('f7000000-0000-0000-0000-000000000006');
  perform pg_temp.t117_expect(format('select payslip_get(%L)', v_a), 'NOT_FOUND', 'other gym owner');

  -- re-open: owner only (manage_roles), reason required, audited
  perform test.login('f7000000-0000-0000-0000-000000000002');
  if payslip_get(v_a) ->> 'can_reopen' <> 'false' then raise exception '11.7: admin2 can_reopen'; end if;
  perform pg_temp.t117_expect(format('select payslip_unfinalise(%L, %L)', v_a, 'Wrong bonus'), 'FORBIDDEN', 'admin without manage_roles re-opens');
  perform test.login('f7000000-0000-0000-0000-000000000001');
  perform pg_temp.t117_expect(format('select payslip_unfinalise(%L, %L)', v_a, 'no'), 'VALIDATION', 're-open without reason');
  a := payslip_unfinalise(v_a, 'Bonus amount was wrong');
  if a ->> 'status' <> 'draft' or a ->> 'finalised_at' is not null then raise exception '11.7: re-open %', a ->> 'status'; end if;
  if not exists (select 1 from audit_logs where action = 'payroll.payslip_unfinalised' and entity_id = v_a and reason = 'Bonus amount was wrong') then
    raise exception '11.7: re-open not audited';
  end if;
  if (salary_advance_list('f7200000-0000-0000-0000-000000000001') -> 0 ->> 'outstanding_minor')::int <> 200000 then
    raise exception '11.7: re-opened payslip still counts as recovered';
  end if;
  perform pg_temp.t117_expect(format('select payslip_mark_paid(%L, %L)', v_a, '{}'), 'CONFLICT', 'pay a draft');
  perform payslip_finalise(v_a);

  -- paid
  perform pg_temp.t117_expect(format('select payslip_mark_paid(%L, %L)', v_a, '{"paid_on":"2999-01-01"}'), 'VALIDATION', 'future paid date');
  perform pg_temp.t117_expect(format('select payslip_mark_paid(%L, %L)', v_a, '{"payment_mode":"cheque"}'), 'VALIDATION', 'bad mode');
  a := payslip_mark_paid(v_a, jsonb_build_object('paid_on', '2026-12-01', 'reference', 'UPI-123'));
  if a ->> 'status' <> 'paid' or a ->> 'payment_mode' <> 'upi' or a ->> 'payment_reference' <> 'UPI-123' or a ->> 'paid_on' <> '2026-12-01' then
    raise exception '11.7: paid %', a - 'attendance_days' - 'items';
  end if;
  perform pg_temp.t117_expect(format('select payslip_mark_paid(%L, %L)', v_a, '{}'), 'CONFLICT', 'pay twice');
  perform pg_temp.t117_expect(format('select payslip_unfinalise(%L, %L)', v_a, 'After payment'), 'CONFLICT', 're-open a paid payslip');
  if (payroll_month('2026-11') -> 'totals' ->> 'paid')::int <> 1 or (payroll_month('2026-11') -> 'totals' ->> 'finalised')::int <> 1 then
    raise exception '11.7: month totals %', payroll_month('2026-11') -> 'totals';
  end if;
  perform test.logout();
end $$;

-- RLS as defence in depth (grants exist only inside this rolled-back transaction)
grant select on payslips, payslip_items, staff_salaries, salary_advances to authenticated;
select test.login('f7000000-0000-0000-0000-000000000003');
set local role authenticated;
do $$
begin
  if (select count(*) from payslips) <> 1 or (select count(*) from payslips where staff_id <> 'f7200000-0000-0000-0000-000000000001') <> 0
     or (select count(*) from payslip_items) <> 3 or (select count(*) from staff_salaries) <> 0 or (select count(*) from salary_advances) <> 0 then
    raise exception '11.7: staff RLS leaks pay rows';
  end if;
end $$;
reset role;
select test.login('f7000000-0000-0000-0000-000000000001');
set local role authenticated;
do $$
begin
  if (select count(*) from payslips) <> 2 or (select count(*) from staff_salaries) <> 5 then
    raise exception '11.7: owner RLS view';
  end if;
end $$;
reset role;
select test.login('f7000000-0000-0000-0000-000000000006');
set local role authenticated;
do $$
begin
  if (select count(*) from payslips) <> 0 or (select count(*) from staff_salaries) <> 0 then
    raise exception '11.7: other gym sees pay rows';
  end if;
end $$;
reset role;

-- Next month: remaining advance suggested again; cancelling a fresh advance drops its suggestion
do $$
declare
  v jsonb;
  v_new jsonb;
  v_dec uuid;
begin
  perform test.login('f7000000-0000-0000-0000-000000000001');
  v := payroll_generate('2026-12', 'f7200000-0000-0000-0000-000000000001');
  if (v ->> 'created')::int <> 1 then raise exception '11.7: december generate %', v - 'payroll'; end if;
  select id into v_dec from payslips where staff_id = 'f7200000-0000-0000-0000-000000000001' and month = '2026-12';
  if coalesce((select sum(amount_minor) from payslip_items where payslip_id = v_dec and kind = 'advance_recovery'), 0)
     <> least(100000, (select gross_minor + additions_minor from payslips where id = v_dec)) then
    raise exception '11.7: remaining advance not suggested in December';
  end if;
  v_new := salary_advance_create(jsonb_build_object('staff_id', 'f7200000-0000-0000-0000-000000000001', 'amount_minor', 5000, 'advance_date', business_today()));
  perform salary_advance_cancel((v_new ->> 'id')::uuid, 'Recorded by mistake');
  if exists (select 1 from payslip_items where advance_id = (v_new ->> 'id')::uuid)
     or salary_advance_json_internal((v_new ->> 'id')::uuid) ->> 'status' <> 'cancelled' then
    raise exception '11.7: cancelled advance still suggested';
  end if;
  perform payslip_discard(v_dec, 'Run again after month end');
  if exists (select 1 from payslips where id = v_dec) then raise exception '11.7: discard'; end if;
  perform test.logout();
  raise notice '11.7 staff salary and payroll: ok';
end $$;
rollback;

-- 11.10 BMI and body measurements: member isolation, health-access gating for
-- staff/admin (and the access log), validation, same-day replace, last height,
-- latest helper, merge, RLS and privileges.
begin;
create function pg_temp.t1110_err(p_sql text) returns text language plpgsql as $f$
begin
  execute p_sql;
  return null;
exception when others then
  return sqlerrm;
end $f$;

create function pg_temp.t1110_expect(p_sql text, p_code text, p_what text) returns void language plpgsql as $f$
declare v_err text := pg_temp.t1110_err(p_sql);
begin
  if v_err is distinct from p_code then
    raise exception '11.10: % expected %, got %', p_what, p_code, coalesce(v_err, 'success');
  end if;
end $f$;

do $$
declare
  v_gym uuid := 'fb100000-0000-0000-0000-000000000001';
  v_other uuid := 'fb100000-0000-0000-0000-000000000002';
begin
  insert into auth.users (id, email) values
    ('fb000000-0000-0000-0000-000000000001', 'bmi.owner@example.test'),
    ('fb000000-0000-0000-0000-000000000002', 'bmi.admin2@example.test'),
    ('fb000000-0000-0000-0000-000000000003', 'bmi.staff@example.test'),
    ('fb000000-0000-0000-0000-000000000004', 'bmi.staffh@example.test'),
    ('fb000000-0000-0000-0000-000000000005', 'bmi.member1@example.test'),
    ('fb000000-0000-0000-0000-000000000006', 'bmi.member2@example.test'),
    ('fb000000-0000-0000-0000-000000000007', 'bmi.other@example.test');
  insert into gyms (id, legal_name, display_name, address_line1, city, state, postal_code, phone, email) values
    (v_gym, 'BMI Gym LLP', 'BMI Gym', 'One Street', 'Pune', 'MH', '411001', '+919876543210', 'bmi@example.test'),
    (v_other, 'Other BMI Gym LLP', 'Other BMI Gym', 'Two Street', 'Pune', 'MH', '411002', '+919876543211', 'bmi2@example.test');
  insert into profiles (id, gym_id, email, display_name, account_status) values
    ('fb000000-0000-0000-0000-000000000001', v_gym, 'bmi.owner@example.test', 'Owner', 'active'),
    ('fb000000-0000-0000-0000-000000000002', v_gym, 'bmi.admin2@example.test', 'Restricted Admin', 'active'),
    ('fb000000-0000-0000-0000-000000000003', v_gym, 'bmi.staff@example.test', 'Desk Staff', 'active'),
    ('fb000000-0000-0000-0000-000000000004', v_gym, 'bmi.staffh@example.test', 'Trainer With Health', 'active'),
    ('fb000000-0000-0000-0000-000000000005', v_gym, 'bmi.member1@example.test', 'Member One', 'active'),
    ('fb000000-0000-0000-0000-000000000006', v_gym, 'bmi.member2@example.test', 'Member Two', 'active'),
    ('fb000000-0000-0000-0000-000000000007', v_other, 'bmi.other@example.test', 'Other Owner', 'active');
  insert into user_roles (user_id, gym_id, role, permissions) values
    ('fb000000-0000-0000-0000-000000000001', v_gym, 'admin', '{}'),
    ('fb000000-0000-0000-0000-000000000002', v_gym, 'admin', '{"health_access": false}'),
    ('fb000000-0000-0000-0000-000000000003', v_gym, 'staff', '{}'),
    ('fb000000-0000-0000-0000-000000000004', v_gym, 'staff', '{"health_access": true}'),
    ('fb000000-0000-0000-0000-000000000005', v_gym, 'member', '{}'),
    ('fb000000-0000-0000-0000-000000000006', v_gym, 'member', '{}'),
    ('fb000000-0000-0000-0000-000000000007', v_other, 'admin', '{}');
  insert into members (id, gym_id, member_code, auth_user_id, full_name, phone, emergency_contact_name, emergency_contact_phone, joined_on, status) values
    ('fb200000-0000-0000-0000-000000000001', v_gym, 'BMI-0001', 'fb000000-0000-0000-0000-000000000005', 'Member One', '+919876500301', 'EC One', '+919876500311', current_date, 'active'),
    ('fb200000-0000-0000-0000-000000000002', v_gym, 'BMI-0002', 'fb000000-0000-0000-0000-000000000006', 'Member Two', '+919876500302', 'EC Two', '+919876500312', current_date, 'active'),
    ('fb200000-0000-0000-0000-000000000003', v_other, 'BMI-0003', null, 'Other Gym Member', '+919876500303', 'EC Three', '+919876500313', current_date, 'active');
end $$;

-- Member: own entries only; validation; same-day replace; last height remembered
do $$
declare
  v jsonb;
  v_first uuid;
begin
  perform test.login('fb000000-0000-0000-0000-000000000005');
  v := body_measurement_list(null);
  if v ->> 'member_id' <> 'fb200000-0000-0000-0000-000000000001' or jsonb_array_length(v -> 'entries') <> 0 or v -> 'latest' <> 'null'::jsonb then
    raise exception '11.10: empty list %', v;
  end if;
  if body_measurement_latest(null) is not null then raise exception '11.10: latest should be null before any entry'; end if;

  -- validation
  perform pg_temp.t1110_expect($q$select body_measurement_save(null, '{"weight_kg": 70}')$q$, 'VALIDATION', 'first entry needs a height');
  perform pg_temp.t1110_expect($q$select body_measurement_save(null, '{"height_cm": 170}')$q$, 'VALIDATION', 'weight required');
  perform pg_temp.t1110_expect($q$select body_measurement_save(null, '{"height_cm": 170, "weight_kg": 7}')$q$, 'VALIDATION', 'weight too low');
  perform pg_temp.t1110_expect($q$select body_measurement_save(null, '{"height_cm": 170, "weight_kg": 400}')$q$, 'VALIDATION', 'weight too high');
  perform pg_temp.t1110_expect($q$select body_measurement_save(null, '{"height_cm": 30, "weight_kg": 70}')$q$, 'VALIDATION', 'height too low');
  perform pg_temp.t1110_expect($q$select body_measurement_save(null, '{"height_cm": "abc", "weight_kg": 70}')$q$, 'VALIDATION', 'height not a number');
  perform pg_temp.t1110_expect($q$select body_measurement_save(null, '{"height_cm": 100, "weight_kg": 290}')$q$, 'VALIDATION', 'implausible BMI');
  perform pg_temp.t1110_expect($q$select body_measurement_save(null, '{"height_cm": 170, "weight_kg": 70, "waist_cm": 10}')$q$, 'VALIDATION', 'waist range');
  perform pg_temp.t1110_expect($q$select body_measurement_save(null, '{"height_cm": 170, "weight_kg": 70, "body_fat_pct": 90}')$q$, 'VALIDATION', 'body fat range');
  perform pg_temp.t1110_expect(format('select body_measurement_save(null, %L)', jsonb_build_object('height_cm', 170, 'weight_kg', 70, 'measured_on', business_today() + 1)),
    'VALIDATION', 'future date');
  perform pg_temp.t1110_expect($q$select body_measurement_save(null, '{"height_cm": 170, "weight_kg": 70, "measured_on": "2026-02-30"}')$q$, 'VALIDATION', 'invalid date');
  perform pg_temp.t1110_expect(format('select body_measurement_save(null, %L)', jsonb_build_object('height_cm', 170, 'weight_kg', 70, 'notes', repeat('x', 301))),
    'VALIDATION', 'long note');
  if exists (select 1 from body_measurements) then raise exception '11.10: a rejected entry was stored'; end if;

  -- first entry: BMI 70 / 1.7^2 = 24.22 -> 24.2
  v := body_measurement_save(null, jsonb_build_object('height_cm', 170, 'weight_kg', 70, 'waist_cm', 84.25, 'measured_on', business_today() - 10));
  v_first := (v ->> 'id')::uuid;
  if (v ->> 'bmi')::numeric <> 24.2 or (v ->> 'waist_cm')::numeric <> 84.3 or v ->> 'recorded_role' <> 'member' then
    raise exception '11.10: first entry %', v;
  end if;
  -- next time only the weight: height comes from the last entry
  v := body_measurement_save(null, '{"weight_kg": 68.44}');
  if (v ->> 'height_cm')::numeric <> 170 or (v ->> 'weight_kg')::numeric <> 68.4 or (v ->> 'bmi')::numeric <> 23.7
     or (v ->> 'measured_on')::date <> business_today() then
    raise exception '11.10: weight-only entry %', v;
  end if;
  -- same date again replaces the entry
  v := body_measurement_save(null, '{"weight_kg": 68}');
  if (select count(*) from body_measurements where member_id = 'fb200000-0000-0000-0000-000000000001') <> 2 or (v ->> 'weight_kg')::numeric <> 68 then
    raise exception '11.10: same-day save did not replace';
  end if;
  -- edit by id; moving onto a date that already has an entry is a conflict
  v := body_measurement_save(null, jsonb_build_object('id', v_first, 'weight_kg', 71, 'height_cm', 170));
  if (v ->> 'weight_kg')::numeric <> 71 or (v ->> 'measured_on')::date <> business_today() - 10 then raise exception '11.10: edit %', v; end if;
  perform pg_temp.t1110_expect(format('select body_measurement_save(null, %L)', jsonb_build_object('id', v_first, 'weight_kg', 71, 'measured_on', business_today())),
    'CONFLICT', 'edit onto an existing date');

  v := body_measurement_list(null);
  if jsonb_array_length(v -> 'entries') <> 2 or (v -> 'latest' ->> 'weight_kg')::numeric <> 68 or (v ->> 'last_height_cm')::numeric <> 170
     or (v -> 'entries' -> 1 ->> 'id')::uuid <> v_first then
    raise exception '11.10: list %', v;
  end if;
  v := body_measurement_latest(null);
  if (v ->> 'bmi')::numeric <> 23.5 or (v ->> 'weight_kg')::numeric <> 68 then raise exception '11.10: latest %', v; end if;
  if (body_latest_for_member('fb200000-0000-0000-0000-000000000001') ->> 'bmi')::numeric <> 23.5 then
    raise exception '11.10: body_latest_for_member for self';
  end if;
  if body_latest_for_member('fb200000-0000-0000-0000-000000000002') is not null then
    raise exception '11.10: body_latest_for_member leaked another member';
  end if;

  -- a member's own reads and writes are not health-access-logged
  if exists (select 1 from health_access_log where member_id = 'fb200000-0000-0000-0000-000000000001') then
    raise exception '11.10: own access was logged';
  end if;
  -- the audit trail never carries the measurements
  if exists (select 1 from audit_logs where action like 'body_measurement.%' and (context ? 'weight_kg' or context ? 'bmi' or context ? 'height_cm')) then
    raise exception '11.10: audit context carries measurements';
  end if;

  -- isolation: another member, another gym, another member's entry
  perform pg_temp.t1110_expect($q$select body_measurement_list('fb200000-0000-0000-0000-000000000002')$q$, 'FORBIDDEN', 'member lists another member');
  perform pg_temp.t1110_expect($q$select body_measurement_save('fb200000-0000-0000-0000-000000000002', '{"height_cm": 160, "weight_kg": 60}')$q$, 'FORBIDDEN', 'member records for another member');
  perform pg_temp.t1110_expect($q$select body_measurement_latest('fb200000-0000-0000-0000-000000000003')$q$, 'FORBIDDEN', 'member reads another gym');

  perform test.login('fb000000-0000-0000-0000-000000000006');
  v := body_measurement_list(null);
  if jsonb_array_length(v -> 'entries') <> 0 then raise exception '11.10: member two sees member one entries'; end if;
  perform pg_temp.t1110_expect(format('select body_measurement_delete(%L)', v_first), 'FORBIDDEN', 'member deletes another member entry');
  perform pg_temp.t1110_expect(format('select body_measurement_save(null, %L)', jsonb_build_object('id', v_first, 'weight_kg', 50)), 'NOT_FOUND', 'member edits another member entry by id');
  perform test.logout();
end $$;

-- Staff/admin: need health access; every view and entry is logged
do $$
declare
  v jsonb;
  v_entry uuid;
  v_logs integer;
begin
  -- staff without health access
  perform test.login('fb000000-0000-0000-0000-000000000003');
  perform pg_temp.t1110_expect($q$select body_measurement_list('fb200000-0000-0000-0000-000000000001')$q$, 'FORBIDDEN', 'staff without health access lists');
  perform pg_temp.t1110_expect($q$select body_measurement_latest('fb200000-0000-0000-0000-000000000001')$q$, 'FORBIDDEN', 'staff without health access reads latest');
  perform pg_temp.t1110_expect($q$select body_measurement_save('fb200000-0000-0000-0000-000000000001', '{"weight_kg": 69}')$q$, 'FORBIDDEN', 'staff without health access records');
  perform pg_temp.t1110_expect($q$select body_measurement_list(null)$q$, 'VALIDATION', 'staff must name a member');
  select id into v_entry from body_measurements where member_id = 'fb200000-0000-0000-0000-000000000001' order by measured_on limit 1;
  perform pg_temp.t1110_expect(format('select body_measurement_delete(%L)', v_entry), 'FORBIDDEN', 'staff without health access deletes');
  if body_latest_for_member('fb200000-0000-0000-0000-000000000001') is not null then
    raise exception '11.10: body_latest_for_member leaked to staff without health access';
  end if;

  -- admin with health_access switched off
  perform test.login('fb000000-0000-0000-0000-000000000002');
  perform pg_temp.t1110_expect($q$select body_measurement_list('fb200000-0000-0000-0000-000000000001')$q$, 'FORBIDDEN', 'restricted admin lists');

  -- other gym's owner
  perform test.login('fb000000-0000-0000-0000-000000000007');
  perform pg_temp.t1110_expect($q$select body_measurement_list('fb200000-0000-0000-0000-000000000001')$q$, 'NOT_FOUND', 'other gym lists');
  perform pg_temp.t1110_expect(format('select body_measurement_delete(%L)', v_entry), 'NOT_FOUND', 'other gym deletes');
  if body_latest_for_member('fb200000-0000-0000-0000-000000000001') is not null then
    raise exception '11.10: body_latest_for_member crossed gyms';
  end if;
  if exists (select 1 from health_access_log where member_id = 'fb200000-0000-0000-0000-000000000001') then
    raise exception '11.10: denied attempts wrote access log rows';
  end if;

  -- staff with health access: view and record, both logged
  perform test.login('fb000000-0000-0000-0000-000000000004');
  v := body_measurement_list('fb200000-0000-0000-0000-000000000001');
  if jsonb_array_length(v -> 'entries') <> 2 then raise exception '11.10: authorised staff list %', v; end if;
  if not exists (select 1 from health_access_log where member_id = 'fb200000-0000-0000-0000-000000000001'
                   and accessed_by = 'fb000000-0000-0000-0000-000000000004' and access_kind = 'body_view') then
    raise exception '11.10: staff view not logged';
  end if;
  v := body_measurement_save('fb200000-0000-0000-0000-000000000002', jsonb_build_object('height_cm', 160, 'weight_kg', 55, 'measured_on', business_today() - 1));
  if v ->> 'recorded_role' <> 'staff' or v ->> 'recorded_by_name' <> 'Trainer With Health' or (v ->> 'bmi')::numeric <> 21.5 then
    raise exception '11.10: staff record %', v;
  end if;
  if not exists (select 1 from health_access_log where member_id = 'fb200000-0000-0000-0000-000000000002' and access_kind = 'body_record') then
    raise exception '11.10: staff entry not logged';
  end if;

  -- owner (health access by default)
  perform test.login('fb000000-0000-0000-0000-000000000001');
  select count(*) into v_logs from health_access_log;
  v := body_measurement_latest('fb200000-0000-0000-0000-000000000002');
  if (v ->> 'weight_kg')::numeric <> 55 then raise exception '11.10: owner latest %', v; end if;
  if (select count(*) from health_access_log) <> v_logs + 1 then raise exception '11.10: owner latest view not logged'; end if;
  v := body_measurement_delete((select id from body_measurements where member_id = 'fb200000-0000-0000-0000-000000000002'));
  if not (v ->> 'deleted')::boolean or exists (select 1 from body_measurements where member_id = 'fb200000-0000-0000-0000-000000000002') then
    raise exception '11.10: owner delete';
  end if;
  if not exists (select 1 from audit_logs where action = 'body_measurement.deleted' and context ->> 'member_id' = 'fb200000-0000-0000-0000-000000000002') then
    raise exception '11.10: delete not audited';
  end if;
  perform pg_temp.t1110_expect($q$select body_measurement_list('fb200000-0000-0000-0000-000000000003')$q$, 'NOT_FOUND', 'owner lists another gym');
  -- the access log lists the new kinds
  if not exists (select 1 from jsonb_array_elements(health_access_log_list('fb200000-0000-0000-0000-000000000001')) e where e ->> 'access_kind' = 'body_view') then
    raise exception '11.10: body_view missing from the access log list';
  end if;
  perform test.logout();
  -- server context (no signed-in user) may read the latest for other sections
  if (body_latest_for_member('fb200000-0000-0000-0000-000000000001') ->> 'weight_kg')::numeric <> 68 then
    raise exception '11.10: body_latest_for_member in server context';
  end if;
end $$;

-- Privileges and RLS (grants exist only inside this rolled-back transaction)
do $$
begin
  if has_table_privilege('authenticated', 'public.body_measurements', 'select')
     or has_table_privilege('anon', 'public.body_measurements', 'select') then
    raise exception '11.10: clients must not read body_measurements directly';
  end if;
  if has_function_privilege('authenticated', 'public.body_latest_for_member(uuid)', 'execute')
     or has_function_privilege('anon', 'public.body_measurement_list(uuid)', 'execute')
     or not has_function_privilege('authenticated', 'public.body_measurement_save(uuid, jsonb)', 'execute') then
    raise exception '11.10: function privileges';
  end if;
end $$;
grant select on body_measurements to authenticated;
-- one entry for member two so isolation is visible both ways
insert into body_measurements (gym_id, member_id, measured_on, height_cm, weight_kg)
values ('fb100000-0000-0000-0000-000000000001', 'fb200000-0000-0000-0000-000000000002', current_date - 3, 165, 60);
select test.login('fb000000-0000-0000-0000-000000000005');
set local role authenticated;
do $$
begin
  if (select count(*) from body_measurements) <> 2 or exists (select 1 from body_measurements where member_id <> 'fb200000-0000-0000-0000-000000000001') then
    raise exception '11.10: member RLS leaks other members';
  end if;
end $$;
reset role;
select test.login('fb000000-0000-0000-0000-000000000003');
set local role authenticated;
do $$
begin
  if (select count(*) from body_measurements) <> 0 then raise exception '11.10: staff without health access sees rows'; end if;
end $$;
reset role;
select test.login('fb000000-0000-0000-0000-000000000004');
set local role authenticated;
do $$
begin
  if (select count(*) from body_measurements) <> 3 then raise exception '11.10: authorised staff RLS view'; end if;
end $$;
reset role;
select test.login('fb000000-0000-0000-0000-000000000007');
set local role authenticated;
do $$
begin
  if (select count(*) from body_measurements) <> 0 then raise exception '11.10: other gym sees rows'; end if;
end $$;
reset role;

-- Merge: measurements follow the kept record; a date both have keeps the kept entry
do $$
begin
  perform test.login('fb000000-0000-0000-0000-000000000001');
  insert into body_measurements (gym_id, member_id, measured_on, height_cm, weight_kg)
  values ('fb100000-0000-0000-0000-000000000001', 'fb200000-0000-0000-0000-000000000002', business_today(), 165, 61);
  perform member_merge('fb200000-0000-0000-0000-000000000002', 'fb200000-0000-0000-0000-000000000001', 'Same person registered twice');
  if exists (select 1 from body_measurements where member_id = 'fb200000-0000-0000-0000-000000000002')
     or (select count(*) from body_measurements where member_id = 'fb200000-0000-0000-0000-000000000001') <> 3
     or (select weight_kg from body_measurements where member_id = 'fb200000-0000-0000-0000-000000000001' and measured_on = business_today()) <> 68 then
    raise exception '11.10: merge did not move measurements correctly';
  end if;
  perform test.logout();
  raise notice '11.10 BMI and body measurements: ok';
end $$;
rollback;

-- ===========================================================================
-- 11.9 Exercise timetable (gym-wide): who manages (admin, trainer designation
-- or manage_timetable), every member/staff/admin of the gym reads the same
-- timetable, members see active entries only, reference links, validation,
-- duplicate/delete, audit, tenant isolation, RLS.
-- ===========================================================================
begin;
create function pg_temp.t119_err(p_sql text) returns text language plpgsql as $f$
begin
  execute p_sql;
  return null;
exception when others then
  return sqlerrm;
end $f$;

create function pg_temp.t119_expect(p_sql text, p_code text, p_what text) returns void language plpgsql as $f$
declare v_err text := pg_temp.t119_err(p_sql);
begin
  if v_err is distinct from p_code then
    raise exception '11.9: % expected %, got %', p_what, p_code, coalesce(v_err, 'success');
  end if;
end $f$;

do $$
declare
  v_gym uuid := 'f9100000-0000-0000-0000-000000000001';
  v_other uuid := 'f9100000-0000-0000-0000-000000000002';
begin
  insert into auth.users (id, email) values
    ('f9000000-0000-0000-0000-000000000001', 'tt.owner@example.test'),
    ('f9000000-0000-0000-0000-000000000002', 'tt.trainer@example.test'),
    ('f9000000-0000-0000-0000-000000000003', 'tt.desk@example.test'),
    ('f9000000-0000-0000-0000-000000000004', 'tt.desk.granted@example.test'),
    ('f9000000-0000-0000-0000-000000000005', 'tt.trainer.revoked@example.test'),
    ('f9000000-0000-0000-0000-000000000006', 'tt.member1@example.test'),
    ('f9000000-0000-0000-0000-000000000007', 'tt.member2@example.test'),
    ('f9000000-0000-0000-0000-000000000008', 'tt.other@example.test');
  insert into gyms (id, legal_name, display_name, address_line1, city, state, postal_code, phone, email) values
    (v_gym, 'Timetable Gym LLP', 'Timetable Gym', 'One Street', 'Pune', 'MH', '411001', '+919876543210', 'tt@example.test'),
    (v_other, 'Other TT Gym LLP', 'Other TT Gym', 'Two Street', 'Pune', 'MH', '411002', '+919876543211', 'tt2@example.test');
  insert into profiles (id, gym_id, email, display_name, account_status) values
    ('f9000000-0000-0000-0000-000000000001', v_gym, 'tt.owner@example.test', 'Owner', 'active'),
    ('f9000000-0000-0000-0000-000000000002', v_gym, 'tt.trainer@example.test', 'Tara', 'active'),
    ('f9000000-0000-0000-0000-000000000003', v_gym, 'tt.desk@example.test', 'Dev', 'active'),
    ('f9000000-0000-0000-0000-000000000004', v_gym, 'tt.desk.granted@example.test', 'Gita', 'active'),
    ('f9000000-0000-0000-0000-000000000005', v_gym, 'tt.trainer.revoked@example.test', 'Ravi', 'active'),
    ('f9000000-0000-0000-0000-000000000006', v_gym, 'tt.member1@example.test', 'Member One', 'active'),
    ('f9000000-0000-0000-0000-000000000007', v_gym, 'tt.member2@example.test', 'Member Two', 'suspended'),
    ('f9000000-0000-0000-0000-000000000008', v_other, 'tt.other@example.test', 'Other Owner', 'active');
  insert into user_roles (user_id, gym_id, role, permissions) values
    ('f9000000-0000-0000-0000-000000000001', v_gym, 'admin', '{}'),
    ('f9000000-0000-0000-0000-000000000002', v_gym, 'staff', '{}'),
    ('f9000000-0000-0000-0000-000000000003', v_gym, 'staff', '{}'),
    ('f9000000-0000-0000-0000-000000000004', v_gym, 'staff', '{"manage_timetable": true}'),
    ('f9000000-0000-0000-0000-000000000005', v_gym, 'staff', '{"manage_timetable": false}'),
    ('f9000000-0000-0000-0000-000000000006', v_gym, 'member', '{}'),
    ('f9000000-0000-0000-0000-000000000007', v_gym, 'member', '{}'),
    ('f9000000-0000-0000-0000-000000000008', v_other, 'admin', '{}');
  insert into staff_profiles (id, gym_id, user_id, staff_code, full_name, phone, email, designation, joining_date) values
    ('f9200000-0000-0000-0000-000000000001', v_gym, 'f9000000-0000-0000-0000-000000000002', 'TT-01', 'Tara Trainer', '+919876500301', 'tt.trainer@example.test', 'Fitness Trainer', '2025-01-01'),
    ('f9200000-0000-0000-0000-000000000002', v_gym, 'f9000000-0000-0000-0000-000000000003', 'TT-02', 'Dev Desk', '+919876500302', 'tt.desk@example.test', 'Front desk', '2025-01-01'),
    ('f9200000-0000-0000-0000-000000000003', v_gym, 'f9000000-0000-0000-0000-000000000004', 'TT-03', 'Gita Granted', '+919876500303', 'tt.desk.granted@example.test', 'Front desk', '2025-01-01'),
    ('f9200000-0000-0000-0000-000000000004', v_gym, 'f9000000-0000-0000-0000-000000000005', 'TT-04', 'Ravi Revoked', '+919876500304', 'tt.trainer.revoked@example.test', 'Floor trainer', '2025-01-01'),
    ('f9200000-0000-0000-0000-000000000009', v_other, 'f9000000-0000-0000-0000-000000000008', 'OT-01', 'Other Trainer', '+919876500309', 'tt.other@example.test', 'Trainer', '2025-01-01');
  insert into members (id, gym_id, member_code, auth_user_id, full_name, phone, emergency_contact_name, emergency_contact_phone, joined_on, status) values
    ('f9300000-0000-0000-0000-000000000001', v_gym, 'TT-M1', 'f9000000-0000-0000-0000-000000000006', 'Member One', '+919876510301', 'E', '+919876510302', '2026-01-01', 'active'),
    ('f9300000-0000-0000-0000-000000000002', v_gym, 'TT-M2', 'f9000000-0000-0000-0000-000000000007', 'Member Two', '+919876510303', 'E', '+919876510304', '2026-01-01', 'active');
end $$;

do $$
declare
  fn text;
  v jsonb;
  v_chest uuid;
  v_cardio uuid;
  v_off uuid;
  v_copy uuid;
  v_ids text[];
begin
  foreach fn in array array['public.timetable_list(jsonb)', 'public.timetable_save(jsonb)',
    'public.timetable_duplicate(uuid,integer)', 'public.timetable_delete(uuid)'] loop
    if has_function_privilege('anon', fn, 'execute') or not has_function_privilege('authenticated', fn, 'execute') then
      raise exception '11.9: % must be callable by authenticated only', fn;
    end if;
  end loop;
  foreach fn in array array['public.timetable_can_manage_internal()', 'public.timetable_assert_manager_internal()',
    'public.timetable_url_internal(text)', 'public.timetable_entry_json_internal(uuid)', 'public.timetable_clean_internal(jsonb,uuid)'] loop
    if has_function_privilege('authenticated', fn, 'execute') or has_function_privilege('anon', fn, 'execute') then
      raise exception '11.9: % must not be callable by clients', fn;
    end if;
  end loop;
  if has_table_privilege('authenticated', 'public.timetable_entries', 'select')
     or has_table_privilege('anon', 'public.timetable_entries', 'select') then
    raise exception '11.9: clients must not read timetable_entries directly';
  end if;
  -- no per-member or per-branch dimension (owner: one timetable for everyone)
  if exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'timetable_entries'
               and column_name in ('member_id', 'branch')) then
    raise exception '11.9: the timetable must be gym-wide';
  end if;

  -- owner creates entries with reference links; validation
  perform test.login('f9000000-0000-0000-0000-000000000001');
  v := timetable_save(jsonb_build_object('day_of_week', 1, 'start_time', '07:00', 'end_time', '08:00',
    'title', 'Chest & triceps', 'focus', 'Chest', 'trainer_id', 'f9200000-0000-0000-0000-000000000001',
    'reference_url', '  https://www.youtube.com/watch?v=abc123  ',
    'exercises', jsonb_build_array(jsonb_build_object('name', 'Bench press', 'sets', 4, 'reps', '10', 'url', 'https://youtu.be/xyz'),
                                   jsonb_build_object('name', '  ', 'sets', 3),
                                   jsonb_build_object('name', 'Dips', 'reps', '30 sec', 'notes', 'Assisted if needed', 'url', ''))));
  v_chest := (v ->> 'id')::uuid;
  if v ->> 'start_time' <> '07:00' or v ->> 'trainer_name' <> 'Tara Trainer' or jsonb_array_length(v -> 'exercises') <> 2
     or v -> 'exercises' -> 0 ->> 'sets' <> '4' or v -> 'exercises' -> 0 ->> 'url' <> 'https://youtu.be/xyz'
     or v -> 'exercises' -> 1 ->> 'url' is not null
     or v ->> 'reference_url' <> 'https://www.youtube.com/watch?v=abc123' or not (v ->> 'is_active')::boolean then
    raise exception '11.9: created entry %', v;
  end if;
  v_cardio := (timetable_save(jsonb_build_object('day_of_week', 2, 'start_time', '06:30', 'end_time', '07:15',
    'title', 'Cardio + core', 'reference_url', '')) ->> 'id')::uuid;
  if (timetable_entry_json_internal(v_cardio) ->> 'reference_url') is not null then raise exception '11.9: empty link stored'; end if;
  v_off := (timetable_save(jsonb_build_object('day_of_week', 2, 'start_time', '09:00', 'end_time', '10:00',
    'title', 'Retired class', 'is_active', false)) ->> 'id')::uuid;

  perform pg_temp.t119_expect($q$select timetable_save('{"day_of_week":1,"start_time":"09:00","end_time":"08:00","title":"Legs"}')$q$, 'VALIDATION', 'end before start');
  perform pg_temp.t119_expect($q$select timetable_save('{"day_of_week":7,"start_time":"08:00","end_time":"09:00","title":"Legs"}')$q$, 'VALIDATION', 'day 7');
  perform pg_temp.t119_expect($q$select timetable_save('{"day_of_week":1,"start_time":"08:00","end_time":"09:00","title":"L"}')$q$, 'VALIDATION', 'short title');
  perform pg_temp.t119_expect($q$select timetable_save('{"day_of_week":1,"start_time":"8 o clock","end_time":"09:00","title":"Legs"}')$q$, 'VALIDATION', 'bad time');
  perform pg_temp.t119_expect($q$select timetable_save('{"day_of_week":1,"start_time":"08:00","end_time":"09:00","title":"Legs","exercises":[{"name":"Squat","sets":99}]}')$q$, 'VALIDATION', 'sets out of range');
  perform pg_temp.t119_expect($q$select timetable_save('{"day_of_week":1,"start_time":"08:00","end_time":"09:00","title":"Legs","reference_url":"javascript:alert(1)"}')$q$, 'VALIDATION', 'javascript link');
  perform pg_temp.t119_expect($q$select timetable_save('{"day_of_week":1,"start_time":"08:00","end_time":"09:00","title":"Legs","reference_url":"ftp://example.test/x"}')$q$, 'VALIDATION', 'ftp link');
  perform pg_temp.t119_expect($q$select timetable_save('{"day_of_week":1,"start_time":"08:00","end_time":"09:00","title":"Legs","reference_url":"https://exa mple.test"}')$q$, 'VALIDATION', 'link with a space');
  perform pg_temp.t119_expect(format('select timetable_save(%L)', jsonb_build_object('day_of_week', 1, 'start_time', '08:00', 'end_time', '09:00',
    'title', 'Legs', 'reference_url', 'https://example.test/' || repeat('a', 500))), 'VALIDATION', 'link too long');
  perform pg_temp.t119_expect($q$select timetable_save('{"day_of_week":1,"start_time":"08:00","end_time":"09:00","title":"Legs","exercises":[{"name":"Squat","url":"data:text/html,x"}]}')$q$, 'VALIDATION', 'exercise data: link');
  perform pg_temp.t119_expect($q$select timetable_save('{"day_of_week":1,"start_time":"08:00","end_time":"09:00","title":"Legs","trainer_id":"f9200000-0000-0000-0000-000000000009"}')$q$, 'VALIDATION', 'trainer from another gym');
  perform pg_temp.t119_expect($q$select timetable_save('{"id":"f9900000-0000-0000-0000-000000000000","day_of_week":1,"start_time":"08:00","end_time":"09:00","title":"Legs"}')$q$, 'NOT_FOUND', 'update unknown id');
  if not (timetable_list('{}') ->> 'can_manage')::boolean then raise exception '11.9: owner can_manage'; end if;
  if not exists (select 1 from audit_logs where action = 'timetable.entry_created' and entity_id = v_chest) then
    raise exception '11.9: create not audited';
  end if;

  -- admin/staff read every entry; inactive only on request; day filter
  if jsonb_array_length(timetable_list('{}') -> 'entries') <> 2 then raise exception '11.9: owner list'; end if;
  if jsonb_array_length(timetable_list('{"include_inactive": true}') -> 'entries') <> 3 then raise exception '11.9: include_inactive'; end if;
  select array_agg(e ->> 'title') into v_ids from jsonb_array_elements(timetable_list('{"day_of_week": 2}') -> 'entries') e;
  if v_ids is distinct from array['Cardio + core'] then raise exception '11.9: day filter %', v_ids; end if;

  -- trainer (designation) manages; desk staff cannot; granted desk can; revoked trainer cannot
  perform test.login('f9000000-0000-0000-0000-000000000002');
  if not (timetable_list('{}') ->> 'can_manage')::boolean then raise exception '11.9: trainer can_manage'; end if;
  v := timetable_save(jsonb_build_object('id', v_chest, 'day_of_week', 1, 'start_time', '07:00', 'end_time', '08:30',
    'title', 'Chest & triceps', 'exercises', jsonb_build_array(jsonb_build_object('name', 'Bench press', 'sets', 5, 'reps', '5'))));
  if v ->> 'end_time' <> '08:30' or v ->> 'updated_by_name' <> 'Tara' or v ->> 'trainer_id' is not null or v ->> 'reference_url' is not null then
    raise exception '11.9: trainer update %', v;
  end if;
  if not exists (select 1 from audit_logs where action = 'timetable.entry_updated' and entity_id = v_chest
                   and actor_id = 'f9000000-0000-0000-0000-000000000002') then
    raise exception '11.9: update not audited';
  end if;

  perform test.login('f9000000-0000-0000-0000-000000000003');
  if (timetable_list('{}') ->> 'can_manage')::boolean then raise exception '11.9: desk staff can_manage'; end if;
  if jsonb_array_length(timetable_list('{}') -> 'entries') <> 2 then raise exception '11.9: desk staff reads the timetable'; end if;
  perform pg_temp.t119_expect($q$select timetable_save('{"day_of_week":1,"start_time":"08:00","end_time":"09:00","title":"Legs"}')$q$, 'FORBIDDEN', 'desk staff create');
  perform pg_temp.t119_expect(format('select timetable_duplicate(%L, 3)', v_chest), 'FORBIDDEN', 'desk staff duplicate');
  perform pg_temp.t119_expect(format('select timetable_delete(%L)', v_chest), 'FORBIDDEN', 'desk staff delete');

  perform test.login('f9000000-0000-0000-0000-000000000005');
  perform pg_temp.t119_expect($q$select timetable_save('{"day_of_week":1,"start_time":"08:00","end_time":"09:00","title":"Legs"}')$q$, 'FORBIDDEN', 'trainer with manage_timetable=false');

  perform test.login('f9000000-0000-0000-0000-000000000004');
  v_copy := (timetable_duplicate(v_chest, 3) ->> 'id')::uuid;
  v := timetable_entry_json_internal(v_copy);
  if (v ->> 'day_of_week')::int <> 3 or v ->> 'title' <> 'Chest & triceps' or v ->> 'end_time' <> '08:30'
     or jsonb_array_length(v -> 'exercises') <> 1 then
    raise exception '11.9: duplicate %', v;
  end if;
  perform pg_temp.t119_expect(format('select timetable_duplicate(%L, 9)', v_chest), 'VALIDATION', 'duplicate to day 9');
  perform timetable_delete(v_copy);
  if exists (select 1 from timetable_entries where id = v_copy)
     or not exists (select 1 from audit_logs where action = 'timetable.entry_deleted' and entity_id = v_copy) then
    raise exception '11.9: delete';
  end if;

  -- member: the same gym-wide timetable, active entries only, read-only
  perform test.login('f9000000-0000-0000-0000-000000000006');
  v := timetable_list('{"include_inactive": true}');
  select array_agg(e ->> 'title' order by e ->> 'title') into v_ids from jsonb_array_elements(v -> 'entries') e;
  if v_ids <> array['Cardio + core', 'Chest & triceps'] or (v ->> 'can_manage')::boolean then
    raise exception '11.9: member sees %', v_ids;
  end if;
  perform pg_temp.t119_expect($q$select timetable_save('{"day_of_week":1,"start_time":"08:00","end_time":"09:00","title":"Legs"}')$q$, 'FORBIDDEN', 'member create');
  perform pg_temp.t119_expect(format('select timetable_save(%L)', jsonb_build_object('id', v_chest, 'day_of_week', 1,
    'start_time', '08:00', 'end_time', '09:00', 'title', 'Member edit')), 'FORBIDDEN', 'member update');
  perform pg_temp.t119_expect(format('select timetable_delete(%L)', v_chest), 'FORBIDDEN', 'member delete');
  perform pg_temp.t119_expect(format('select timetable_duplicate(%L, 4)', v_chest), 'FORBIDDEN', 'member duplicate');

  -- a suspended member cannot read
  perform test.login('f9000000-0000-0000-0000-000000000007');
  perform pg_temp.t119_expect($q$select timetable_list('{}')$q$, 'FORBIDDEN', 'suspended member list');

  -- another gym's admin sees nothing of this gym and cannot change it
  perform test.login('f9000000-0000-0000-0000-000000000008');
  if jsonb_array_length(timetable_list('{"include_inactive": true}') -> 'entries') <> 0 then raise exception '11.9: other gym reads entries'; end if;
  perform pg_temp.t119_expect(format('select timetable_delete(%L)', v_chest), 'NOT_FOUND', 'other gym delete');
  perform pg_temp.t119_expect(format('select timetable_duplicate(%L, 2)', v_chest), 'NOT_FOUND', 'other gym duplicate');
  perform pg_temp.t119_expect(format('select timetable_save(%L)', jsonb_build_object('id', v_chest, 'day_of_week', 1,
    'start_time', '08:00', 'end_time', '09:00', 'title', 'Hijack')), 'NOT_FOUND', 'other gym update');

  -- signed out
  perform test.logout();
  perform pg_temp.t119_expect($q$select timetable_list('{}')$q$, 'FORBIDDEN', 'anonymous list');

  -- the admin can grant/revoke manage_timetable
  perform test.login('f9000000-0000-0000-0000-000000000001');
  v := user_role_update_permissions('f9000000-0000-0000-0000-000000000003'::uuid, '{"manage_timetable": true}'::jsonb);
  if not (v -> 'permissions' ->> 'manage_timetable')::boolean then raise exception '11.9: grant manage_timetable %', v; end if;
  perform test.login('f9000000-0000-0000-0000-000000000003');
  if not (timetable_list('{}') ->> 'can_manage')::boolean then raise exception '11.9: granted desk staff can_manage'; end if;
  perform test.logout();
end $$;

-- RLS defence in depth (select granted only inside this rolled-back transaction)
grant select on timetable_entries to authenticated;
select test.login('f9000000-0000-0000-0000-000000000006');
set local role authenticated;
do $$
begin
  if (select count(*) from timetable_entries) <> 2 or exists (select 1 from timetable_entries where not is_active) then
    raise exception '11.9: member RLS rows';
  end if;
end $$;
reset role;
select test.login('f9000000-0000-0000-0000-000000000003');
set local role authenticated;
do $$
begin
  if (select count(*) from timetable_entries) <> 3 then raise exception '11.9: staff RLS rows'; end if;
end $$;
reset role;
select test.login('f9000000-0000-0000-0000-000000000008');
set local role authenticated;
do $$
begin
  if (select count(*) from timetable_entries) <> 0 then raise exception '11.9: other gym RLS rows'; end if;
  raise notice '11.9 exercise timetable: ok';
end $$;
reset role;
select test.logout();
rollback;

-- ===========================================================================
-- 11.11 Fitness goals and goal reminders: isolation (members see only their
-- own goals; staff/admin read-only, weight goals only with health_access),
-- validation, progress, scheduler idempotency, preferences / opt-outs,
-- own_click template activation, outbox withdrawal, merge.
-- ===========================================================================
begin;
create function pg_temp.t1111_err(p_sql text) returns text language plpgsql as $f$
begin
  execute p_sql;
  return null;
exception when others then
  return sqlerrm;
end $f$;

create function pg_temp.t1111_expect(p_sql text, p_code text, p_what text) returns void language plpgsql as $f$
declare v_err text := pg_temp.t1111_err(p_sql);
begin
  if v_err is distinct from p_code then
    raise exception '11.11: % expected %, got %', p_what, p_code, coalesce(v_err, 'success');
  end if;
end $f$;

create temp table t1111_ids (k text primary key, id uuid not null);

-- IST wall-clock time on business_today() + p_days (reminders are evaluated in Asia/Kolkata).
create function pg_temp.t1111_at(p_days integer, p_time text) returns timestamptz language sql as $f$
  select ((business_today() + p_days) + p_time::time) at time zone 'Asia/Kolkata';
$f$;

do $$
declare
  v_gym uuid := 'f1100000-0000-0000-0000-000000000001';
  v_other uuid := 'f1100000-0000-0000-0000-000000000002';
begin
  insert into auth.users (id, email) values
    ('f1000000-0000-0000-0000-000000000001', 'goal.owner@example.test'),
    ('f1000000-0000-0000-0000-000000000002', 'goal.admin2@example.test'),
    ('f1000000-0000-0000-0000-000000000003', 'goal.staff@example.test'),
    ('f1000000-0000-0000-0000-000000000004', 'goal.staffh@example.test'),
    ('f1000000-0000-0000-0000-000000000005', 'goal.m1@example.test'),
    ('f1000000-0000-0000-0000-000000000006', 'goal.m2@example.test'),
    ('f1000000-0000-0000-0000-000000000007', 'goal.other@example.test'),
    ('f1000000-0000-0000-0000-000000000008', 'goal.m3@example.test');
  -- Gym 1: own_click with the gym's own number (WhatsApp template switched on);
  -- gym 2: no own number (templates stay off).
  insert into gyms (id, legal_name, display_name, address_line1, city, state, postal_code, phone, email, settings) values
    (v_gym, 'Goal Gym LLP', 'Goal Gym', 'One Street', 'Pune', 'MH', '411001', '+919876543210', 'goal@example.test',
      '{"whatsapp_mode": "own_click", "whatsapp_own_number": "+919876500000"}'),
    (v_other, 'Other Goal Gym LLP', 'Other Goal Gym', 'Two Street', 'Pune', 'MH', '411002', '+919876543211', 'goal2@example.test', '{}');
  insert into profiles (id, gym_id, email, display_name, account_status) values
    ('f1000000-0000-0000-0000-000000000001', v_gym, 'goal.owner@example.test', 'Owner', 'active'),
    ('f1000000-0000-0000-0000-000000000002', v_gym, 'goal.admin2@example.test', 'Admin No Health', 'active'),
    ('f1000000-0000-0000-0000-000000000003', v_gym, 'goal.staff@example.test', 'Trainer', 'active'),
    ('f1000000-0000-0000-0000-000000000004', v_gym, 'goal.staffh@example.test', 'Trainer Health', 'active'),
    ('f1000000-0000-0000-0000-000000000005', v_gym, 'goal.m1@example.test', 'Goal Member One', 'active'),
    ('f1000000-0000-0000-0000-000000000006', v_gym, 'goal.m2@example.test', 'Goal Member Two', 'active'),
    ('f1000000-0000-0000-0000-000000000007', v_other, 'goal.other@example.test', 'Other Owner', 'active'),
    ('f1000000-0000-0000-0000-000000000008', v_other, 'goal.m3@example.test', 'Other Gym Member', 'active');
  insert into user_roles (user_id, gym_id, role, permissions) values
    ('f1000000-0000-0000-0000-000000000001', v_gym, 'admin', '{}'),
    ('f1000000-0000-0000-0000-000000000002', v_gym, 'admin', '{"health_access": false}'),
    ('f1000000-0000-0000-0000-000000000003', v_gym, 'staff', '{}'),
    ('f1000000-0000-0000-0000-000000000004', v_gym, 'staff', '{"health_access": true}'),
    ('f1000000-0000-0000-0000-000000000005', v_gym, 'member', '{}'),
    ('f1000000-0000-0000-0000-000000000006', v_gym, 'member', '{}'),
    ('f1000000-0000-0000-0000-000000000007', v_other, 'admin', '{}'),
    ('f1000000-0000-0000-0000-000000000008', v_other, 'member', '{}');
  insert into members (id, gym_id, member_code, auth_user_id, full_name, phone, email, emergency_contact_name, emergency_contact_phone, joined_on, status) values
    ('f1200000-0000-0000-0000-000000000001', v_gym, 'RG-GOAL-0001', 'f1000000-0000-0000-0000-000000000005', 'Goal Member One', '+919811000001', null, 'EC', '+919811000091', current_date, 'active'),
    ('f1200000-0000-0000-0000-000000000002', v_gym, 'RG-GOAL-0002', 'f1000000-0000-0000-0000-000000000006', 'Goal Member Two', '+919811000002', 'goal.m2@example.test', 'EC', '+919811000092', current_date, 'active'),
    ('f1200000-0000-0000-0000-000000000003', v_other, 'RG-GOAL-0003', 'f1000000-0000-0000-0000-000000000008', 'Other Gym Member', '+919811000003', 'goal.m3@example.test', 'EC', '+919811000093', current_date, 'active');
  -- member 1: WhatsApp + service updates on; member 2: everything on; member 3: WhatsApp on.
  insert into notification_preferences (member_id, gym_id, whatsapp_enabled, email_enabled, service_updates, payment_reminders) values
    ('f1200000-0000-0000-0000-000000000001', v_gym, true, true, true, true),
    ('f1200000-0000-0000-0000-000000000002', v_gym, true, true, true, true),
    ('f1200000-0000-0000-0000-000000000003', v_other, true, true, true, true);
end $$;

-- Privileges and catalogue
do $$
declare fn text;
begin
  foreach fn in array array['public.goal_my_list()', 'public.goal_save(uuid,jsonb)', 'public.goal_set_status(uuid,text)',
    'public.goal_delete(uuid)', 'public.goal_checkin_save(uuid,jsonb)', 'public.goal_checkin_delete(uuid)',
    'public.goal_notifications_my()', 'public.goal_list_for_member(uuid)'] loop
    if not has_function_privilege('authenticated', fn, 'execute') or has_function_privilege('anon', fn, 'execute') then
      raise exception '11.11: % must be executable by authenticated only', fn;
    end if;
  end loop;
  foreach fn in array array['public.goal_reminders_due(timestamptz)', 'public.cron_goal_reminders()',
    'public.goal_json_internal(uuid,integer)', 'public.goal_cancel_outbox_internal(uuid,text,text)',
    'public.goal_reminder_templates_ensure_internal(uuid)', 'public.member_goals_follow_merge()'] loop
    if has_function_privilege('authenticated', fn, 'execute') or has_function_privilege('anon', fn, 'execute') then
      raise exception '11.11: % must not be executable by API roles', fn;
    end if;
  end loop;
  if has_table_privilege('authenticated', 'public.member_goals', 'select')
     or has_table_privilege('authenticated', 'public.member_goal_checkins', 'select')
     or has_table_privilege('authenticated', 'public.member_goal_notifications', 'select') then
    raise exception '11.11: goal tables must not be readable directly';
  end if;
  if exists (select 1 from pg_class where relname in ('member_goals', 'member_goal_checkins', 'member_goal_notifications')
               and relnamespace = 'public'::regnamespace and not relrowsecurity) then
    raise exception '11.11: goal tables need RLS';
  end if;
  if goal_progress_internal('decrease', 80, 70, 75) <> 50 or goal_progress_internal('decrease', 80, 70, 69) <> 100
     or goal_progress_internal('decrease', 80, 70, 82) <> 0 or goal_progress_internal('increase', 0, 4, 3) <> 75
     or goal_progress_internal('increase', 10, 13, 12.99) <> 99 or goal_reached_internal('increase', 13, 12.99)
     or not goal_reached_internal('decrease', 70, 70) then
    raise exception '11.11: progress rule';
  end if;
end $$;

-- Member 1 creates goals; validation
do $$
declare
  v jsonb;
begin
  perform test.login('f1000000-0000-0000-0000-000000000005');
  perform pg_temp.t1111_expect($q$select goal_save(null, '{"goal_type": "weight", "start_value": 80, "target_value": 400}')$q$, 'VALIDATION', 'weight out of range');
  perform pg_temp.t1111_expect($q$select goal_save(null, '{"goal_type": "weight", "start_value": 80, "target_value": 80}')$q$, 'VALIDATION', 'target equals start');
  perform pg_temp.t1111_expect($q$select goal_save(null, '{"goal_type": "custom", "target_value": 5, "unit": "km"}')$q$, 'VALIDATION', 'custom needs a title');
  perform pg_temp.t1111_expect($q$select goal_save(null, '{"goal_type": "attendance", "target_value": 2.5}')$q$, 'VALIDATION', 'fractional workouts');
  perform pg_temp.t1111_expect($q$select goal_save(null, '{"goal_type": "custom", "title": "Run", "target_value": "abc", "unit": "km"}')$q$, 'VALIDATION', 'non-numeric target');
  perform pg_temp.t1111_expect($q$select goal_save(null, '{"goal_type": "attendance", "target_value": 4, "reminder": {"frequency": "weekly", "weekdays": []}}')$q$, 'VALIDATION', 'weekly without days');
  perform pg_temp.t1111_expect($q$select goal_save(null, '{"goal_type": "attendance", "target_value": 4, "reminder": {"frequency": "daily", "time": "07:10"}}')$q$, 'VALIDATION', 'time off the quarter hour');
  perform pg_temp.t1111_expect($q$select goal_save(null, '{"goal_type": "attendance", "target_value": 4, "reminder": {"frequency": "daily", "weekdays": [7]}}')$q$, 'VALIDATION', 'weekday 7');
  perform pg_temp.t1111_expect($q$select goal_save(null, '{"goal_type": "attendance", "target_value": 4, "target_date": "2000-01-01"}')$q$, 'VALIDATION', 'target date in the past');
  perform pg_temp.t1111_expect($q$select goal_save(null, '{"goal_type": "attendance", "target_value": 4, "reminder": {"whatsapp": "yes"}}')$q$, 'VALIDATION', 'non-boolean channel');

  v := goal_save(null, jsonb_build_object('goal_type', 'weight', 'start_value', 80, 'target_value', 70,
    'target_date', business_today() + 60, 'reminder', jsonb_build_object('frequency', 'daily', 'time', '07:00', 'whatsapp', true, 'email', true, 'stale_after_days', 0)));
  if v ->> 'title' <> 'Reach 70 kg' or v ->> 'unit' <> 'kg' or v ->> 'direction' <> 'decrease' or (v ->> 'progress_pct')::int <> 0
     or v -> 'reminder' ->> 'frequency' <> 'daily' or v -> 'reminder' ->> 'time' <> '07:00' then
    raise exception '11.11: weight goal json %', v;
  end if;
  insert into t1111_ids values ('w', (v ->> 'id')::uuid);
  -- start 10 days ago so earlier check-ins are allowed
  v := goal_save((v ->> 'id')::uuid, jsonb_build_object('start_date', business_today() - 10));
  if (v ->> 'start_date')::date <> business_today() - 10 or (v ->> 'target_value')::numeric <> 70 then
    raise exception '11.11: partial update lost values %', v;
  end if;

  v := goal_save(null, jsonb_build_object('goal_type', 'attendance', 'target_value', 4,
    'reminder', jsonb_build_object('frequency', 'weekly', 'weekdays', jsonb_build_array(extract(dow from business_today() + 2)::int),
      'time', '18:00', 'stale_after_days', 0)));
  if v ->> 'title' <> 'Work out 4 times a week' or (v ->> 'start_value')::numeric <> 0 or v ->> 'unit' <> 'workouts/week' then
    raise exception '11.11: attendance goal json %', v;
  end if;
  insert into t1111_ids values ('a', (v ->> 'id')::uuid);

  v := goal_save(null, jsonb_build_object('goal_type', 'custom', 'title', 'Run 5 km', 'unit', 'km', 'start_value', 2,
    'target_value', 5, 'target_date', business_today() + 20, 'reminder', jsonb_build_object('stale_after_days', 3)));
  if v -> 'reminder' ->> 'frequency' <> 'off' or (v -> 'reminder' ->> 'deadline_nudges')::boolean is not true then
    raise exception '11.11: custom goal defaults %', v;
  end if;
  insert into t1111_ids values ('c', (v ->> 'id')::uuid);
  perform pg_temp.t1111_expect(format($q$select goal_save(%L, '{"goal_type": "weight"}')$q$, v ->> 'id'), 'VALIDATION', 'type change');

  -- Progress check-ins (one per day; a second save replaces the day)
  v := goal_checkin_save((select id from t1111_ids where k = 'w'), jsonb_build_object('checkin_date', business_today() - 5, 'value', 78));
  v := goal_checkin_save((select id from t1111_ids where k = 'w'), jsonb_build_object('value', 76));
  v := goal_checkin_save((select id from t1111_ids where k = 'w'), jsonb_build_object('value', 75, 'note', 'Felt good'));
  if (v ->> 'current_value')::numeric <> 75 or (v ->> 'progress_pct')::int <> 50 or (v ->> 'checkin_count')::int <> 2
     or (v ->> 'last_checkin_date')::date <> business_today() then
    raise exception '11.11: check-in progress %', v;
  end if;
  perform pg_temp.t1111_expect(format($q$select goal_checkin_save(%L, jsonb_build_object('checkin_date', business_today() + 1, 'value', 74))$q$,
    (select id from t1111_ids where k = 'w')), 'VALIDATION', 'future check-in');
  perform pg_temp.t1111_expect(format($q$select goal_checkin_save(%L, jsonb_build_object('checkin_date', business_today() - 11, 'value', 74))$q$,
    (select id from t1111_ids where k = 'w')), 'VALIDATION', 'check-in before start');
  v := goal_checkin_delete((select c.id from member_goal_checkins c where c.goal_id = (select id from t1111_ids where k = 'w') and c.checkin_date = business_today()));
  if (v ->> 'current_value')::numeric <> 78 or (v ->> 'progress_pct')::int <> 20 then raise exception '11.11: delete check-in %', v; end if;
  v := goal_checkin_save((select id from t1111_ids where k = 'w'), jsonb_build_object('value', 75));
  perform test.logout();
end $$;

-- Isolation: other members, staff (health-gated weight goals), other gyms
do $$
declare
  v jsonb;
  v_w uuid := (select id from t1111_ids where k = 'w');
  v_logs integer;
begin
  perform test.login('f1000000-0000-0000-0000-000000000006');
  if jsonb_array_length(goal_my_list()) <> 0 then raise exception '11.11: member 2 sees member 1 goals'; end if;
  perform pg_temp.t1111_expect(format($q$select goal_save(%L, '{"title": "Hijack"}')$q$, v_w), 'NOT_FOUND', 'edit another member''s goal');
  perform pg_temp.t1111_expect(format($q$select goal_checkin_save(%L, '{"value": 60}')$q$, v_w), 'NOT_FOUND', 'log on another member''s goal');
  perform pg_temp.t1111_expect(format($q$select goal_set_status(%L, 'abandoned')$q$, v_w), 'NOT_FOUND', 'status of another member''s goal');
  perform pg_temp.t1111_expect(format($q$select goal_delete(%L)$q$, v_w), 'NOT_FOUND', 'delete another member''s goal');
  perform pg_temp.t1111_expect(format($q$select goal_checkin_delete(%L)$q$, (select id from member_goal_checkins where goal_id = v_w limit 1)), 'NOT_FOUND', 'delete another member''s check-in');
  perform pg_temp.t1111_expect($q$select goal_list_for_member('f1200000-0000-0000-0000-000000000001')$q$, 'FORBIDDEN', 'member reads staff view');
  -- RLS (defence in depth): even with table privileges a member sees only own rows
  execute 'set local role authenticated';
  begin
    perform count(*) from member_goals;
    raise exception '11.11: authenticated read member_goals directly';
  exception when insufficient_privilege then null;
  end;
  execute 'reset role';

  perform test.login('f1000000-0000-0000-0000-000000000005');
  if jsonb_array_length(goal_my_list()) <> 3 then raise exception '11.11: member 1 own list'; end if;

  -- staff without health access: weight goal hidden
  perform test.login('f1000000-0000-0000-0000-000000000003');
  perform pg_temp.t1111_expect($q$select goal_my_list()$q$, 'FORBIDDEN', 'staff goal_my_list');
  perform pg_temp.t1111_expect(format($q$select goal_save(%L, '{"title": "Staff edit"}')$q$, v_w), 'FORBIDDEN', 'staff edits a goal');
  v := goal_list_for_member('f1200000-0000-0000-0000-000000000001');
  if jsonb_array_length(v -> 'goals') <> 2 or (v ->> 'hidden_count')::int <> 1 or not (v ->> 'health_restricted')::boolean
     or v::text like '%"weight"%' then
    raise exception '11.11: staff without health access %', v;
  end if;
  perform test.login('f1000000-0000-0000-0000-000000000002');
  v := goal_list_for_member('f1200000-0000-0000-0000-000000000001');
  if jsonb_array_length(v -> 'goals') <> 2 or (v ->> 'hidden_count')::int <> 1 then raise exception '11.11: admin without health %', v; end if;

  -- with health access: everything, and the view is logged
  select count(*) into v_logs from health_access_log where member_id = 'f1200000-0000-0000-0000-000000000001';
  perform test.login('f1000000-0000-0000-0000-000000000004');
  v := goal_list_for_member('f1200000-0000-0000-0000-000000000001');
  if jsonb_array_length(v -> 'goals') <> 3 or (v ->> 'health_restricted')::boolean then raise exception '11.11: staff with health %', v; end if;
  perform test.login('f1000000-0000-0000-0000-000000000001');
  v := goal_list_for_member('f1200000-0000-0000-0000-000000000001');
  if jsonb_array_length(v -> 'goals') <> 3 then raise exception '11.11: owner %', v; end if;
  if (select count(*) from health_access_log where member_id = 'f1200000-0000-0000-0000-000000000001' and access_kind = 'history_view') <> v_logs + 2 then
    raise exception '11.11: weight goal views were not logged as health access';
  end if;

  -- other gym
  perform test.login('f1000000-0000-0000-0000-000000000007');
  perform pg_temp.t1111_expect($q$select goal_list_for_member('f1200000-0000-0000-0000-000000000001')$q$, 'NOT_FOUND', 'other gym admin');
  perform test.login('f1000000-0000-0000-0000-000000000008');
  perform pg_temp.t1111_expect(format($q$select goal_checkin_save(%L, '{"value": 60}')$q$, v_w), 'NOT_FOUND', 'other gym member');
  perform test.logout();
  perform pg_temp.t1111_expect($q$select goal_reminders_due(null)$q$, 'FORBIDDEN', 'scheduler without service role');
end $$;

-- Scheduler: timing rules, one per goal per day, idempotent re-runs
do $$
declare
  v jsonb;
  v_w uuid := (select id from t1111_ids where k = 'w');
  v_a uuid := (select id from t1111_ids where k = 'a');
  v_c uuid := (select id from t1111_ids where k = 'c');
  v_m1 uuid := 'f1200000-0000-0000-0000-000000000001';
  v_n record;
begin
  perform test.login_service();
  v := goal_reminders_due(pg_temp.t1111_at(1, '06:45'));
  if (v ->> 'in_app')::int <> 0 then raise exception '11.11: reminder before its time %', v; end if;

  -- templates created per gym on the first run: WhatsApp on only in own_click with a number (11.8 rule)
  if not exists (select 1 from notification_templates where gym_id = 'f1100000-0000-0000-0000-000000000001' and channel = 'whatsapp' and template_key::text = 'goal_reminder' and is_active)
     or exists (select 1 from notification_templates where gym_id = 'f1100000-0000-0000-0000-000000000001' and channel = 'email' and template_key::text = 'goal_reminder' and is_active)
     or exists (select 1 from notification_templates where gym_id = 'f1100000-0000-0000-0000-000000000002' and template_key::text = 'goal_reminder' and is_active)
     or (select count(*) from notification_templates where template_key::text = 'goal_reminder'
           and gym_id in ('f1100000-0000-0000-0000-000000000001', 'f1100000-0000-0000-0000-000000000002')) <> 4 then
    raise exception '11.11: goal_reminder templates';
  end if;

  v := goal_reminders_due(pg_temp.t1111_at(1, '07:05'));
  if (v ->> 'in_app')::int <> 1 or (v ->> 'whatsapp')::int <> 1 or (v ->> 'email')::int <> 0 then raise exception '11.11: first daily reminder %', v; end if;
  select * into v_n from member_goal_notifications where goal_id = v_w;
  if v_n.kind <> 'scheduled' or v_n.local_date <> business_today() + 1 or v_n.channels ->> 'whatsapp' <> 'queued'
     or v_n.channels ->> 'email' <> 'no_email' or v_n.title <> 'Time to log your weight' or v_n.body not like 'Reach 70 kg:%70 kg.' then
    raise exception '11.11: scheduled reminder row %', row_to_json(v_n);
  end if;
  if (select count(*) from notification_outbox where member_id = v_m1 and category::text = 'goal_reminder' and channel = 'whatsapp'
        and status::text = 'ready_manual' and cycle_key = 'goal:' || v_w || ':scheduled:' || (business_today() + 1)::text) <> 1 then
    raise exception '11.11: WhatsApp copy not queued once in the own-WhatsApp queue';
  end if;
  -- re-runs at the same time and later the same day do nothing
  v := goal_reminders_due(pg_temp.t1111_at(1, '07:05'));
  if (v ->> 'in_app')::int <> 0 then raise exception '11.11: re-run duplicated %', v; end if;
  v := goal_reminders_due(pg_temp.t1111_at(1, '07:20'));
  if (v ->> 'in_app')::int <> 0 or (select count(*) from member_goal_notifications where goal_id = v_w) <> 1
     or (select count(*) from notification_outbox where member_id = v_m1 and category::text = 'goal_reminder') <> 1 then
    raise exception '11.11: second run the same day duplicated %', v;
  end if;

  -- weekly goal fires on its weekday at 18:00; the daily one is more than 6 hours late by then
  v := goal_reminders_due(pg_temp.t1111_at(2, '18:00'));
  if (v ->> 'in_app')::int <> 1 or not exists (select 1 from member_goal_notifications where goal_id = v_a and kind = 'scheduled' and local_date = business_today() + 2)
     or exists (select 1 from member_goal_notifications where goal_id = v_w and local_date = business_today() + 2) then
    raise exception '11.11: weekly reminder / late window %', v;
  end if;
  if (select channels from member_goal_notifications where goal_id = v_a) <> '{"in_app": true}'::jsonb then
    raise exception '11.11: in-app only goal queued a channel copy';
  end if;
  v := goal_reminders_due(pg_temp.t1111_at(3, '18:00'));
  if exists (select 1 from member_goal_notifications where goal_id = v_a and local_date = business_today() + 3) then
    raise exception '11.11: weekly reminder fired on another weekday';
  end if;

  -- no check-in for 3 days -> stale nudge (it went out with the day-3 run), once per gap, repeating every 3 days
  if not exists (select 1 from member_goal_notifications where goal_id = v_c and kind = 'stale' and local_date = business_today() + 3
                   and slot_key = business_today()::text || ':1' and title = 'Keep your goal on track') then
    raise exception '11.11: stale nudge missing %', (select jsonb_agg(to_jsonb(n)) from member_goal_notifications n where goal_id = v_c);
  end if;
  v := goal_reminders_due(pg_temp.t1111_at(4, '07:00'));
  v := goal_reminders_due(pg_temp.t1111_at(5, '07:00'));
  if exists (select 1 from member_goal_notifications where goal_id = v_c and local_date in (business_today() + 4, business_today() + 5)) then
    raise exception '11.11: stale nudge repeated before the next gap';
  end if;
  v := goal_reminders_due(pg_temp.t1111_at(6, '07:00'));
  if not exists (select 1 from member_goal_notifications where goal_id = v_c and kind = 'stale' and local_date = business_today() + 6) then
    raise exception '11.11: stale nudge did not repeat after another 3 days';
  end if;
  -- a check-in resets the gap
  perform test.login('f1000000-0000-0000-0000-000000000005');
  perform goal_checkin_save(v_c, jsonb_build_object('value', 3));
  update member_goals set last_checkin_date = business_today() + 6 where id = v_c;  -- as if logged on day 6
  perform test.login_service();
  v := goal_reminders_due(pg_temp.t1111_at(8, '07:00'));
  if exists (select 1 from member_goal_notifications where goal_id = v_c and local_date = business_today() + 8) then
    raise exception '11.11: stale nudge despite a recent check-in';
  end if;

  -- target date near: 7 days and 1 day before (deadline beats stale on the same day)
  v := goal_reminders_due(pg_temp.t1111_at(13, '07:30'));
  if not exists (select 1 from member_goal_notifications where goal_id = v_c and kind = 'deadline_7d' and local_date = business_today() + 13
                   and slot_key = (business_today() + 20)::text and title = 'One week to go') then
    raise exception '11.11: 7-day deadline nudge %', v;
  end if;
  v := goal_reminders_due(pg_temp.t1111_at(19, '07:30'));
  v := goal_reminders_due(pg_temp.t1111_at(19, '09:00'));
  if (select count(*) from member_goal_notifications where goal_id = v_c and kind = 'deadline_1d') <> 1 then
    raise exception '11.11: 1-day deadline nudge';
  end if;
  -- after the target date: no scheduled or stale reminders
  v := goal_reminders_due(pg_temp.t1111_at(25, '07:30'));
  if exists (select 1 from member_goal_notifications where goal_id = v_c and local_date = business_today() + 25) then
    raise exception '11.11: reminder after the target date';
  end if;
  -- at most one per goal per day overall
  if exists (select 1 from member_goal_notifications group by goal_id, local_date having count(*) > 1) then
    raise exception '11.11: more than one reminder for a goal on a day';
  end if;
  perform test.logout();
end $$;

-- Preferences and opt-outs decide the WhatsApp/email copies (in-app always)
do $$
declare
  v jsonb;
  v_w uuid := (select id from t1111_ids where k = 'w');
  v_m1 uuid := 'f1200000-0000-0000-0000-000000000001';
  v_m2_goal uuid;
  v_m3_goal uuid;
  v_before integer;
begin
  select count(*) into v_before from notification_outbox where member_id = v_m1 and category::text = 'goal_reminder';
  update notification_preferences set whatsapp_enabled = false where member_id = v_m1;
  perform test.login_service();
  perform goal_reminders_due(pg_temp.t1111_at(30, '07:00'));
  update notification_preferences set whatsapp_enabled = true, service_updates = false where member_id = v_m1;
  perform goal_reminders_due(pg_temp.t1111_at(31, '07:00'));
  update notification_preferences set service_updates = true, paused_until = business_today() + 40 where member_id = v_m1;
  perform goal_reminders_due(pg_temp.t1111_at(32, '07:00'));
  if (select string_agg(channels ->> 'whatsapp', ',' order by local_date) from member_goal_notifications
      where goal_id = v_w and local_date between business_today() + 30 and business_today() + 32) <> 'whatsapp_off,service_updates_off,paused' then
    raise exception '11.11: opt-outs not respected: %', (select jsonb_agg(channels order by local_date) from member_goal_notifications where goal_id = v_w);
  end if;
  if (select count(*) from notification_outbox where member_id = v_m1 and category::text = 'goal_reminder') <> v_before then
    raise exception '11.11: a copy was queued despite an opt-out';
  end if;
  update notification_preferences set paused_until = null where member_id = v_m1;

  -- member 2 (email on file) and the other gym's member: inactive templates are not used
  perform test.login('f1000000-0000-0000-0000-000000000006');
  v := goal_save(null, '{"goal_type": "attendance", "target_value": 3, "reminder": {"frequency": "daily", "time": "08:00", "email": true, "stale_after_days": 0}}');
  v_m2_goal := (v ->> 'id')::uuid;
  perform test.login('f1000000-0000-0000-0000-000000000008');
  v := goal_save(null, '{"goal_type": "attendance", "target_value": 3, "reminder": {"frequency": "daily", "time": "08:00", "whatsapp": true, "stale_after_days": 0}}');
  v_m3_goal := (v ->> 'id')::uuid;
  perform test.login_service();
  perform goal_reminders_due(pg_temp.t1111_at(33, '08:00'));
  if (select channels ->> 'email' from member_goal_notifications where goal_id = v_m2_goal) <> 'template_inactive'
     or (select channels ->> 'whatsapp' from member_goal_notifications where goal_id = v_m3_goal) <> 'template_inactive' then
    raise exception '11.11: inactive templates %', (select jsonb_agg(channels) from member_goal_notifications where goal_id in (v_m2_goal, v_m3_goal));
  end if;
  update notification_templates set is_active = true
  where gym_id = 'f1100000-0000-0000-0000-000000000001' and channel = 'email' and template_key::text = 'goal_reminder';
  perform goal_reminders_due(pg_temp.t1111_at(34, '08:00'));
  if (select channels ->> 'email' from member_goal_notifications where goal_id = v_m2_goal and local_date = business_today() + 34) <> 'queued'
     or not exists (select 1 from notification_outbox where member_id = 'f1200000-0000-0000-0000-000000000002' and channel = 'email'
                      and category::text = 'goal_reminder' and status = 'scheduled') then
    raise exception '11.11: active email template not used';
  end if;

  -- in-app feed: own reminders only, due ones only
  update member_goal_notifications set due_at = now() - interval '1 hour' where member_id = 'f1200000-0000-0000-0000-000000000002';
  perform test.login('f1000000-0000-0000-0000-000000000006');
  v := goal_notifications_my();
  if jsonb_array_length(v) <> 2 or exists (select 1 from jsonb_array_elements(v) e where (e ->> 'goal_id')::uuid <> v_m2_goal) then
    raise exception '11.11: in-app feed %', v;
  end if;
  perform test.login('f1000000-0000-0000-0000-000000000005');
  if jsonb_array_length(goal_notifications_my()) <> 0 then raise exception '11.11: future reminders shown in-app'; end if;

  -- switching a channel off / finishing a goal withdraws queued copies; finished goals get no reminders
  perform test.login('f1000000-0000-0000-0000-000000000006');
  perform goal_save(v_m2_goal, '{"reminder": {"email": false}}');
  if exists (select 1 from notification_outbox where member_id = 'f1200000-0000-0000-0000-000000000002' and category::text = 'goal_reminder' and status = 'scheduled') then
    raise exception '11.11: switching email off left a queued copy';
  end if;
  perform test.login('f1000000-0000-0000-0000-000000000005');
  v := goal_set_status(v_w, 'achieved');
  if v ->> 'status' <> 'achieved' or v ->> 'achieved_at' is null then raise exception '11.11: achieved %', v; end if;
  if exists (select 1 from notification_outbox where member_id = v_m1 and category::text = 'goal_reminder' and status in ('scheduled', 'ready_manual')) then
    raise exception '11.11: achieving a goal left queued copies';
  end if;
  perform pg_temp.t1111_expect(format($q$select goal_checkin_save(%L, '{"value": 70}')$q$, v_w), 'CONFLICT', 'check-in on an achieved goal');
  perform test.login_service();
  perform goal_reminders_due(pg_temp.t1111_at(35, '08:00'));
  if exists (select 1 from member_goal_notifications where goal_id = v_w and local_date = business_today() + 35) then
    raise exception '11.11: reminder for an achieved goal';
  end if;
  -- a cancelled member gets nothing
  update members set status = 'cancelled' where id = 'f1200000-0000-0000-0000-000000000002';
  perform goal_reminders_due(pg_temp.t1111_at(36, '08:00'));
  if exists (select 1 from member_goal_notifications where goal_id = v_m2_goal and local_date = business_today() + 36) then
    raise exception '11.11: reminder for a cancelled member';
  end if;
  perform test.logout();
end $$;

-- Delete, active-goal limit, merge moves goals to the kept record
do $$
declare
  v jsonb;
  i integer;
  v_goal uuid;
begin
  perform test.login('f1000000-0000-0000-0000-000000000005');
  perform goal_delete((select id from t1111_ids where k = 'a'));
  if exists (select 1 from member_goals where id = (select id from t1111_ids where k = 'a'))
     or exists (select 1 from member_goal_notifications where goal_id = (select id from t1111_ids where k = 'a')) then
    raise exception '11.11: delete left rows';
  end if;
  if not exists (select 1 from audit_logs where action = 'goal.deleted' and entity_id = (select id from t1111_ids where k = 'a')) then
    raise exception '11.11: delete not audited';
  end if;
  for i in 1 .. 9 loop
    perform goal_save(null, jsonb_build_object('goal_type', 'custom', 'title', 'Push-ups ' || i, 'unit', 'push-ups', 'target_value', 100));
  end loop;
  perform pg_temp.t1111_expect($q$select goal_save(null, '{"goal_type": "custom", "title": "One too many", "unit": "x", "target_value": 1}')$q$, 'CONFLICT', 'eleventh active goal');
  -- a weight goal without a start value starts from the latest body measurement (11.10)
  perform goal_set_status((select id from member_goals where member_id = 'f1200000-0000-0000-0000-000000000001' and title = 'Push-ups 9'), 'abandoned');
  insert into body_measurements (gym_id, member_id, measured_on, height_cm, weight_kg)
  values ('f1100000-0000-0000-0000-000000000001', 'f1200000-0000-0000-0000-000000000001', business_today() - 1, 170, 82.4);
  v := goal_save(null, '{"goal_type": "weight", "target_value": 75}');
  if (v ->> 'start_value')::numeric <> 82.4 or (v ->> 'current_value')::numeric <> 82.4 then
    raise exception '11.11: weight goal did not start from the latest body measurement %', v;
  end if;

  insert into members (id, gym_id, member_code, full_name, phone, emergency_contact_name, emergency_contact_phone, joined_on, status)
  values ('f1200000-0000-0000-0000-000000000009', 'f1100000-0000-0000-0000-000000000001', 'RG-GOAL-0009', 'Goal Duplicate', '+919811000009', 'EC', '+919811000099', current_date, 'active');
  insert into member_goals (gym_id, member_id, goal_type, title, unit, direction, start_value, target_value, current_value, start_date)
  values ('f1100000-0000-0000-0000-000000000001', 'f1200000-0000-0000-0000-000000000009', 'custom', 'Plank', 'minutes', 'increase', 1, 5, 1, current_date)
  returning id into v_goal;
  insert into member_goal_checkins (gym_id, goal_id, member_id, checkin_date, value)
  values ('f1100000-0000-0000-0000-000000000001', v_goal, 'f1200000-0000-0000-0000-000000000009', current_date, 2);
  perform test.login('f1000000-0000-0000-0000-000000000001');
  perform member_merge('f1200000-0000-0000-0000-000000000009', 'f1200000-0000-0000-0000-000000000001', 'Same person registered twice');
  if (select member_id from member_goals where id = v_goal) <> 'f1200000-0000-0000-0000-000000000001'
     or exists (select 1 from member_goal_checkins where member_id = 'f1200000-0000-0000-0000-000000000009') then
    raise exception '11.11: merge did not move goals';
  end if;
  perform test.logout();
  raise notice '11.11 fitness goals and goal reminders: ok';
end $$;
rollback;

-- ===========================================================================
-- 11.12 Preferred language: own profile only, validated, returned by
-- app_bootstrap; suspended and signed-out callers are refused.
-- ===========================================================================
begin;
insert into auth.users (id, email) values
  ('fc000000-0000-0000-0000-000000000001', 'lang.owner@example.test'),
  ('fc000000-0000-0000-0000-000000000002', 'lang.member@example.test'),
  ('fc000000-0000-0000-0000-000000000003', 'lang.staff@example.test'),
  ('fc000000-0000-0000-0000-000000000004', 'lang.suspended@example.test');
insert into gyms (id, legal_name, display_name, address_line1, city, state, postal_code, phone, email) values
  ('fc100000-0000-0000-0000-000000000001', 'Lang Gym LLP', 'Lang Gym', 'Street', 'Pune', 'MH', '411001', '+919876512001', 'lang@example.test');
insert into profiles (id, gym_id, email, display_name, account_status) values
  ('fc000000-0000-0000-0000-000000000001', 'fc100000-0000-0000-0000-000000000001', 'lang.owner@example.test', 'Lang Owner', 'active'),
  ('fc000000-0000-0000-0000-000000000002', 'fc100000-0000-0000-0000-000000000001', 'lang.member@example.test', 'Lang Member', 'active'),
  ('fc000000-0000-0000-0000-000000000003', 'fc100000-0000-0000-0000-000000000001', 'lang.staff@example.test', 'Lang Staff', 'active'),
  ('fc000000-0000-0000-0000-000000000004', 'fc100000-0000-0000-0000-000000000001', 'lang.suspended@example.test', 'Lang Suspended', 'suspended');
insert into user_roles (user_id, gym_id, role) values
  ('fc000000-0000-0000-0000-000000000001', 'fc100000-0000-0000-0000-000000000001', 'admin'),
  ('fc000000-0000-0000-0000-000000000002', 'fc100000-0000-0000-0000-000000000001', 'member'),
  ('fc000000-0000-0000-0000-000000000003', 'fc100000-0000-0000-0000-000000000001', 'staff'),
  ('fc000000-0000-0000-0000-000000000004', 'fc100000-0000-0000-0000-000000000001', 'member');

create function pg_temp.t1112_expect(p_sql text, p_code text, p_label text) returns void language plpgsql as $f$
begin
  begin
    execute p_sql;
  exception
    when sqlstate 'P0001' then
      if sqlerrm <> p_code then raise exception '11.12 %: expected %, got % (%)', p_label, p_code, sqlerrm, p_sql; end if;
      return;
    when insufficient_privilege then
      if p_code <> 'DENIED' then raise exception '11.12 %: expected %, got DENIED', p_label, p_code; end if;
      return;
  end;
  raise exception '11.12 %: expected %, but it succeeded', p_label, p_code;
end $f$;
grant execute on function pg_temp.t1112_expect(text, text, text) to anon, authenticated;

-- new and existing profiles start with no choice (= English)
do $$
begin
  if exists (select 1 from profiles where id::text like 'fc000000-%' and preferred_language is not null) then
    raise exception '11.12: preferred_language must default to null';
  end if;
  begin
    update profiles set preferred_language = 'fr' where id = 'fc000000-0000-0000-0000-000000000001';
    raise exception '11.12: check constraint accepted fr';
  exception when check_violation then null;
  end;
end $$;

-- a member sets their own language; bootstrap returns it; nobody else changes
select test.login('fc000000-0000-0000-0000-000000000002');
set local role authenticated;
do $$
declare v jsonb;
begin
  if app_bootstrap() -> 'user' ->> 'preferred_language' is not null then raise exception '11.12: bootstrap before choice'; end if;
  v := profile_set_language(' MR ');
  if v ->> 'preferred_language' <> 'mr' then raise exception '11.12: member set %', v; end if;
  if app_bootstrap() -> 'user' ->> 'preferred_language' <> 'mr' then raise exception '11.12: bootstrap after choice'; end if;
  perform profile_set_language('hi');
  perform pg_temp.t1112_expect($q$select profile_set_language('fr')$q$, 'VALIDATION', 'unsupported language');
  perform pg_temp.t1112_expect($q$select profile_set_language(null)$q$, 'VALIDATION', 'null language');
  -- no direct writes to profiles from the client
  perform pg_temp.t1112_expect($q$update profiles set preferred_language = 'en' where id = 'fc000000-0000-0000-0000-000000000002'$q$, 'DENIED', 'direct update');
end $$;
reset role;

-- staff and the owner set only their own row
select test.login('fc000000-0000-0000-0000-000000000003');
set local role authenticated;
select profile_set_language('mr');
reset role;
select test.login('fc000000-0000-0000-0000-000000000001');
set local role authenticated;
select profile_set_language('en');
reset role;
do $$
begin
  if (select preferred_language from profiles where id = 'fc000000-0000-0000-0000-000000000002') <> 'hi'
     or (select preferred_language from profiles where id = 'fc000000-0000-0000-0000-000000000003') <> 'mr'
     or (select preferred_language from profiles where id = 'fc000000-0000-0000-0000-000000000001') <> 'en'
     or (select preferred_language from profiles where id = 'fc000000-0000-0000-0000-000000000004') is not null then
    raise exception '11.12: a call changed someone else''s language';
  end if;
end $$;

-- suspended account, anonymous caller and the function signature (no user id argument)
select test.login('fc000000-0000-0000-0000-000000000004');
set local role authenticated;
select pg_temp.t1112_expect($q$select profile_set_language('hi')$q$, 'FORBIDDEN', 'suspended account');
reset role;
select test.logout();
set local role anon;
select pg_temp.t1112_expect($q$select profile_set_language('hi')$q$, 'DENIED', 'anonymous');
reset role;
do $$
begin
  if (select preferred_language from profiles where id = 'fc000000-0000-0000-0000-000000000004') is not null then
    raise exception '11.12: suspended/anonymous call changed a profile';
  end if;
  if (select count(*) from pg_proc where proname = 'profile_set_language' and pronamespace = 'public'::regnamespace) <> 1
     or to_regprocedure('public.profile_set_language(text)') is null then
    raise exception '11.12: profile_set_language must take only the language (no user id)';
  end if;
  raise notice '11.12 preferred language: ok';
end $$;
rollback;

-- ===========================================================================
-- 11.13 Steps and water intake: members only, own data only, step log
-- (completed days only, idempotent, manual correction, caps, no today / old
-- days), water +/- with floor and
-- daily cap, goals, merge, RLS and privileges.
-- ===========================================================================
begin;
create function pg_temp.t1113_err(p_sql text) returns text language plpgsql as $f$
begin
  execute p_sql;
  return null;
exception
  when insufficient_privilege then return 'DENIED';
  when others then return sqlerrm;
end $f$;

create function pg_temp.t1113_expect(p_sql text, p_code text, p_what text) returns void language plpgsql as $f$
declare v_err text := pg_temp.t1113_err(p_sql);
begin
  if v_err is distinct from p_code then
    raise exception '11.13: % expected %, got %', p_what, p_code, coalesce(v_err, 'success');
  end if;
end $f$;
grant execute on function pg_temp.t1113_expect(text, text, text) to anon, authenticated;
grant execute on function pg_temp.t1113_err(text) to anon, authenticated;

do $$
declare
  v_gym uuid := 'fd100000-0000-0000-0000-000000000001';
  v_other uuid := 'fd100000-0000-0000-0000-000000000002';
begin
  insert into auth.users (id, email) values
    ('fd000000-0000-0000-0000-000000000001', 'act.owner@example.test'),
    ('fd000000-0000-0000-0000-000000000002', 'act.staff@example.test'),
    ('fd000000-0000-0000-0000-000000000003', 'act.member1@example.test'),
    ('fd000000-0000-0000-0000-000000000004', 'act.member2@example.test'),
    ('fd000000-0000-0000-0000-000000000005', 'act.other@example.test');
  insert into gyms (id, legal_name, display_name, address_line1, city, state, postal_code, phone, email) values
    (v_gym, 'Activity Gym LLP', 'Activity Gym', 'One Street', 'Pune', 'MH', '411001', '+919876543220', 'act@example.test'),
    (v_other, 'Other Activity Gym LLP', 'Other Activity Gym', 'Two Street', 'Pune', 'MH', '411002', '+919876543221', 'act2@example.test');
  insert into profiles (id, gym_id, email, display_name, account_status) values
    ('fd000000-0000-0000-0000-000000000001', v_gym, 'act.owner@example.test', 'Owner', 'active'),
    ('fd000000-0000-0000-0000-000000000002', v_gym, 'act.staff@example.test', 'Staff', 'active'),
    ('fd000000-0000-0000-0000-000000000003', v_gym, 'act.member1@example.test', 'Member One', 'active'),
    ('fd000000-0000-0000-0000-000000000004', v_gym, 'act.member2@example.test', 'Member Two', 'active'),
    ('fd000000-0000-0000-0000-000000000005', v_other, 'act.other@example.test', 'Other Owner', 'active');
  insert into user_roles (user_id, gym_id, role, permissions) values
    ('fd000000-0000-0000-0000-000000000001', v_gym, 'admin', '{}'),
    ('fd000000-0000-0000-0000-000000000002', v_gym, 'staff', '{"health_access": true}'),
    ('fd000000-0000-0000-0000-000000000003', v_gym, 'member', '{}'),
    ('fd000000-0000-0000-0000-000000000004', v_gym, 'member', '{}'),
    ('fd000000-0000-0000-0000-000000000005', v_other, 'admin', '{}');
  insert into members (id, gym_id, member_code, auth_user_id, full_name, phone, emergency_contact_name, emergency_contact_phone, joined_on, status) values
    ('fd200000-0000-0000-0000-000000000001', v_gym, 'ACT-0001', 'fd000000-0000-0000-0000-000000000003', 'Member One', '+919876500401', 'EC One', '+919876500411', current_date, 'active'),
    ('fd200000-0000-0000-0000-000000000002', v_gym, 'ACT-0002', 'fd000000-0000-0000-0000-000000000004', 'Member Two', '+919876500402', 'EC Two', '+919876500412', current_date, 'active');
end $$;

-- Member: empty start, step sync, water, goals, validation
do $$
declare
  v jsonb;
begin
  perform test.login('fd000000-0000-0000-0000-000000000003');
  v := activity_my_range(null, null);
  if jsonb_array_length(v -> 'days') <> 0 or (v ->> 'from')::date <> business_today() - 6 or (v ->> 'to')::date <> business_today()
     or (v -> 'goals' ->> 'step_goal')::int <> 8000 or (v -> 'goals' ->> 'water_goal_ml')::int <> 2500 then
    raise exception '11.13: empty range %', v;
  end if;

  -- step sync: validation
  perform pg_temp.t1113_expect($q$select activity_log_steps('{}')$q$, 'VALIDATION', 'object instead of list');
  perform pg_temp.t1113_expect($q$select activity_log_steps(null)$q$, 'VALIDATION', 'null list');
  perform pg_temp.t1113_expect(format('select activity_log_steps(%L)', jsonb_build_array(jsonb_build_object('day', business_today() + 1, 'steps', 10))),
    'VALIDATION', 'future day');
  perform pg_temp.t1113_expect(format('select activity_log_steps(%L)', jsonb_build_array(jsonb_build_object('day', business_today(), 'steps', 10))),
    'VALIDATION', 'today is never logged');
  perform pg_temp.t1113_expect(format('select activity_log_steps(%L)', jsonb_build_array(jsonb_build_object('day', business_today() - 32, 'steps', 10))),
    'VALIDATION', 'more than 31 days back');
  perform pg_temp.t1113_expect(format('select activity_log_steps(%L)', jsonb_build_array(jsonb_build_object('day', business_today() - 1, 'steps', 100001))),
    'VALIDATION', 'too many steps');
  perform pg_temp.t1113_expect(format('select activity_log_steps(%L)', jsonb_build_array(jsonb_build_object('day', business_today() - 1, 'steps', -5))),
    'VALIDATION', 'negative steps');
  perform pg_temp.t1113_expect(format('select activity_log_steps(%L)', jsonb_build_array(jsonb_build_object('day', business_today() - 1, 'steps', 12.5))),
    'VALIDATION', 'fractional steps');
  perform pg_temp.t1113_expect(format('select activity_log_steps(%L)', jsonb_build_array(jsonb_build_object('day', business_today() - 1, 'steps', 5, 'source', 'fitbit'))),
    'VALIDATION', 'unknown source');
  perform pg_temp.t1113_expect(format('select activity_log_steps(%L)', jsonb_build_array(jsonb_build_object('steps', 5))),
    'VALIDATION', 'missing day');
  perform pg_temp.t1113_expect(format('select activity_log_steps(%L)', jsonb_build_array(
      jsonb_build_object('day', business_today() - 1, 'steps', 5), jsonb_build_object('day', business_today() - 1, 'steps', 6))),
    'VALIDATION', 'duplicate day');
  perform pg_temp.t1113_expect(format('select activity_log_steps(%L)', (select jsonb_agg(jsonb_build_object('day', business_today() - 1, 'steps', 1)) from generate_series(1, 41))),
    'VALIDATION', 'too many days');

  -- step log: completed days, once per day; a manual entry corrects
  v := activity_log_steps(jsonb_build_array(
    jsonb_build_object('day', business_today() - 2, 'steps', 9000, 'source', 'health_connect'),
    jsonb_build_object('day', business_today() - 1, 'steps', 1200, 'source', 'health_connect')));
  if (v ->> 'logged')::int <> 2 or (v ->> 'ignored')::int <> 0 then raise exception '11.13: log result %', v; end if;
  v := activity_log_steps(jsonb_build_array(jsonb_build_object('day', business_today() - 1, 'steps', 4000, 'source', 'healthkit')));
  if (v ->> 'logged')::int <> 0 or (v ->> 'ignored')::int <> 1
     or (select steps from member_daily_activity where member_id = 'fd200000-0000-0000-0000-000000000001' and day = business_today() - 1) <> 1200 then
    raise exception '11.13: re-logging a day must be ignored %', v;
  end if;
  v := activity_log_steps(jsonb_build_array(jsonb_build_object('day', business_today() - 1, 'steps', 4321, 'source', 'manual')));
  if (v ->> 'logged')::int <> 1
     or (select steps from member_daily_activity where member_id = 'fd200000-0000-0000-0000-000000000001' and day = business_today() - 1) <> 4321
     or (select steps_source from member_daily_activity where member_id = 'fd200000-0000-0000-0000-000000000001' and day = business_today() - 1) <> 'manual'
     or (select count(*) from member_daily_activity where member_id = 'fd200000-0000-0000-0000-000000000001') <> 2 then
    raise exception '11.13: manual correction';
  end if;

  -- water: +/-, floor at zero, daily cap, validation
  v := activity_add_water(null, 250);
  if (v ->> 'water_ml')::int <> 250 or (v ->> 'steps')::int <> 0 or v ->> 'steps_source' is not null then raise exception '11.13: water add %', v; end if;
  v := activity_add_water(business_today(), 500);
  if (v ->> 'water_ml')::int <> 750 then raise exception '11.13: water add 2 %', v; end if;
  v := activity_add_water(business_today(), -500);
  if (v ->> 'water_ml')::int <> 250 then raise exception '11.13: water undo %', v; end if;
  v := activity_add_water(business_today(), -1000);
  if (v ->> 'water_ml')::int <> 0 then raise exception '11.13: water floor %', v; end if;
  v := activity_add_water(business_today() - 2, 300);
  if (v ->> 'water_ml')::int <> 300 or (v ->> 'steps')::int <> 9000 then raise exception '11.13: water past day %', v; end if;
  -- a water-only past day can still get its step log
  perform activity_add_water(business_today() - 3, 200);
  v := activity_log_steps(jsonb_build_array(jsonb_build_object('day', business_today() - 3, 'steps', 500, 'source', 'health_connect')));
  if (v ->> 'logged')::int <> 1 then raise exception '11.13: log after water %', v; end if;
  perform pg_temp.t1113_expect('select activity_add_water(business_today(), 0)', 'VALIDATION', 'zero water');
  perform pg_temp.t1113_expect('select activity_add_water(business_today(), 5001)', 'VALIDATION', 'water per call');
  perform pg_temp.t1113_expect('select activity_add_water(business_today() + 1, 250)', 'VALIDATION', 'future water');
  perform pg_temp.t1113_expect('select activity_add_water(business_today() - 40, 250)', 'VALIDATION', 'old water');
  perform activity_add_water(business_today(), 5000);
  perform activity_add_water(business_today(), 5000);
  perform pg_temp.t1113_expect('select activity_add_water(business_today(), 1)', 'VALIDATION', 'daily water cap');

  -- goals
  perform pg_temp.t1113_expect('select activity_set_goals(999, null)', 'VALIDATION', 'step goal too low');
  perform pg_temp.t1113_expect('select activity_set_goals(null, 7000)', 'VALIDATION', 'water goal too high');
  v := activity_set_goals(10000, null);
  if (v ->> 'step_goal')::int <> 10000 or (v ->> 'water_goal_ml')::int <> 2500 then raise exception '11.13: goals %', v; end if;
  v := activity_set_goals(null, 3000);
  if (v ->> 'step_goal')::int <> 10000 or (v ->> 'water_goal_ml')::int <> 3000 then raise exception '11.13: goals keep %', v; end if;

  -- range
  v := activity_my_range(business_today() - 6, business_today());
  if jsonb_array_length(v -> 'days') <> 4 or (v -> 'days' -> 0 ->> 'day')::date <> business_today() - 3
     or (v -> 'goals' ->> 'step_goal')::int <> 10000 then
    raise exception '11.13: range %', v;
  end if;
  perform pg_temp.t1113_expect('select activity_my_range(business_today(), business_today() - 1)', 'VALIDATION', 'reversed range');
  perform pg_temp.t1113_expect('select activity_my_range(business_today() - 400, business_today())', 'VALIDATION', 'range too long');
  perform test.logout();
end $$;

-- Member two sees nothing of member one; staff, owner and anonymous are refused
do $$
declare v jsonb;
begin
  perform test.login('fd000000-0000-0000-0000-000000000004');
  v := activity_my_range(business_today() - 30, business_today());
  if jsonb_array_length(v -> 'days') <> 0 or (v -> 'goals' ->> 'step_goal')::int <> 8000 then raise exception '11.13: member two sees %', v; end if;
  perform activity_add_water(business_today(), 400);
  perform test.login('fd000000-0000-0000-0000-000000000002');
  perform pg_temp.t1113_expect('select activity_my_range(null, null)', 'FORBIDDEN', 'staff range');
  perform pg_temp.t1113_expect('select activity_add_water(null, 250)', 'FORBIDDEN', 'staff water');
  perform test.login('fd000000-0000-0000-0000-000000000001');
  perform pg_temp.t1113_expect('select activity_log_steps(''[]'')', 'FORBIDDEN', 'owner sync');
  perform test.logout();
  if (select water_ml from member_daily_activity where member_id = 'fd200000-0000-0000-0000-000000000001' and day = business_today()) <> 10000 then
    raise exception '11.13: member two changed member one';
  end if;
end $$;
select test.logout();
set local role anon;
select pg_temp.t1113_expect('select activity_my_range(null, null)', 'DENIED', 'anonymous');
reset role;

-- Privileges and RLS (grants exist only inside this rolled-back transaction)
do $$
begin
  if has_table_privilege('authenticated', 'public.member_daily_activity', 'select')
     or has_table_privilege('authenticated', 'public.member_activity_goals', 'select')
     or has_table_privilege('anon', 'public.member_daily_activity', 'select') then
    raise exception '11.13: clients must not read the tables directly';
  end if;
  if has_function_privilege('authenticated', 'public.activity_day_internal(text)', 'execute')
     or has_function_privilege('authenticated', 'public.activity_goals_json_internal(uuid)', 'execute')
     or has_function_privilege('anon', 'public.activity_add_water(date, integer)', 'execute')
     or not has_function_privilege('authenticated', 'public.activity_log_steps(jsonb)', 'execute') then
    raise exception '11.13: function privileges';
  end if;
end $$;
grant select on member_daily_activity, member_activity_goals to authenticated;
select test.login('fd000000-0000-0000-0000-000000000003');
set local role authenticated;
do $$
begin
  if (select count(*) from member_daily_activity) <> 4 or exists (select 1 from member_daily_activity where member_id <> 'fd200000-0000-0000-0000-000000000001')
     or (select count(*) from member_activity_goals) <> 1 then
    raise exception '11.13: member RLS';
  end if;
end $$;
reset role;
select test.login('fd000000-0000-0000-0000-000000000002');
set local role authenticated;
do $$
begin
  if (select count(*) from member_daily_activity) + (select count(*) from member_activity_goals) <> 0 then raise exception '11.13: staff RLS'; end if;
end $$;
reset role;
select test.login('fd000000-0000-0000-0000-000000000005');
set local role authenticated;
do $$
begin
  if (select count(*) from member_daily_activity) <> 0 then raise exception '11.13: other gym RLS'; end if;
end $$;
reset role;

-- Merge: days both have keep the higher steps and summed (capped) water; goals stay with the kept record
do $$
begin
  perform test.login('fd000000-0000-0000-0000-000000000004');
  perform activity_log_steps(jsonb_build_array(jsonb_build_object('day', business_today() - 1, 'steps', 12000, 'source', 'manual'),
                                                jsonb_build_object('day', business_today() - 5, 'steps', 700, 'source', 'manual')));
  perform activity_set_goals(6000, 2000);
  perform test.login('fd000000-0000-0000-0000-000000000001');
  perform member_merge('fd200000-0000-0000-0000-000000000002', 'fd200000-0000-0000-0000-000000000001', 'Same person registered twice');
  perform test.logout();
  if exists (select 1 from member_daily_activity where member_id = 'fd200000-0000-0000-0000-000000000002')
     or exists (select 1 from member_activity_goals where member_id = 'fd200000-0000-0000-0000-000000000002')
     or (select count(*) from member_daily_activity where member_id = 'fd200000-0000-0000-0000-000000000001') <> 5
     or (select steps from member_daily_activity where member_id = 'fd200000-0000-0000-0000-000000000001' and day = business_today() - 1) <> 12000
     or (select water_ml from member_daily_activity where member_id = 'fd200000-0000-0000-0000-000000000001' and day = business_today()) <> 10000
     or (select step_goal from member_activity_goals where member_id = 'fd200000-0000-0000-0000-000000000001') <> 10000 then
    raise exception '11.13: merge did not move activity correctly';
  end if;
  raise notice '11.13 steps and water intake: ok';
end $$;
rollback;

-- ===========================================================================
-- 11.14 Logo and profile photos: own photo only, refs must point into the
-- caller's gym and own folder, admin-only member photos and logo.
-- ===========================================================================
begin;
create function pg_temp.t1114_err(p_sql text) returns text language plpgsql as $f$
begin
  execute p_sql;
  return null;
exception
  when insufficient_privilege then return 'DENIED';
  when others then return sqlerrm;
end $f$;
create function pg_temp.t1114_expect(p_sql text, p_code text, p_what text) returns void language plpgsql as $f$
declare v_err text := pg_temp.t1114_err(p_sql);
begin
  if v_err is distinct from p_code then
    raise exception '11.14: % expected %, got %', p_what, p_code, coalesce(v_err, 'success');
  end if;
end $f$;

do $$
declare
  v_gym uuid := 'fe100000-0000-0000-0000-000000000001';
  v_other uuid := 'fe100000-0000-0000-0000-000000000002';
begin
  insert into auth.users (id, email) values
    ('fe000000-0000-0000-0000-000000000001', 'img.owner@example.test'),
    ('fe000000-0000-0000-0000-000000000002', 'img.staff@example.test'),
    ('fe000000-0000-0000-0000-000000000003', 'img.member@example.test'),
    ('fe000000-0000-0000-0000-000000000005', 'img.other@example.test');
  insert into gyms (id, legal_name, display_name, address_line1, city, state, postal_code, phone, email) values
    (v_gym, 'Image Gym LLP', 'Image Gym', 'One Street', 'Pune', 'MH', '411001', '+919876543230', 'img@example.test'),
    (v_other, 'Other Image Gym LLP', 'Other Image Gym', 'Two Street', 'Pune', 'MH', '411002', '+919876543231', 'img2@example.test');
  insert into profiles (id, gym_id, email, display_name, account_status) values
    ('fe000000-0000-0000-0000-000000000001', v_gym, 'img.owner@example.test', 'Owner', 'active'),
    ('fe000000-0000-0000-0000-000000000002', v_gym, 'img.staff@example.test', 'Staff', 'active'),
    ('fe000000-0000-0000-0000-000000000003', v_gym, 'img.member@example.test', 'Member', 'active'),
    ('fe000000-0000-0000-0000-000000000005', v_other, 'img.other@example.test', 'Other Owner', 'active');
  insert into user_roles (user_id, gym_id, role, permissions) values
    ('fe000000-0000-0000-0000-000000000001', v_gym, 'admin', '{}'),
    ('fe000000-0000-0000-0000-000000000002', v_gym, 'staff', '{}'),
    ('fe000000-0000-0000-0000-000000000003', v_gym, 'member', '{}'),
    ('fe000000-0000-0000-0000-000000000005', v_other, 'admin', '{}');
  insert into members (id, gym_id, member_code, auth_user_id, full_name, phone, emergency_contact_name, emergency_contact_phone, joined_on, status) values
    ('fe200000-0000-0000-0000-000000000001', v_gym, 'IMG-0001', 'fe000000-0000-0000-0000-000000000003', 'Member', '+919876500501', 'EC', '+919876500511', current_date, 'active'),
    ('fe200000-0000-0000-0000-000000000002', v_gym, 'IMG-0002', null, 'Walk In', '+919876500502', 'EC', '+919876500512', current_date, 'active');
end $$;

do $$
declare
  v_gym text := 'fe100000-0000-0000-0000-000000000001';
  v_ref text;
begin
  -- member: own member-photos folder only
  perform test.login('fe000000-0000-0000-0000-000000000003');
  perform pg_temp.t1114_expect(format('select profile_set_my_photo(%L)', 'profile-photos/' || v_gym || '/fe000000-0000-0000-0000-000000000003/p.webp'), 'VALIDATION', 'member using staff bucket');
  perform pg_temp.t1114_expect(format('select profile_set_my_photo(%L)', 'member-photos/' || v_gym || '/fe200000-0000-0000-0000-000000000002/p.webp'), 'VALIDATION', 'another member folder');
  perform pg_temp.t1114_expect(format('select profile_set_my_photo(%L)', 'member-photos/fe100000-0000-0000-0000-000000000002/fe200000-0000-0000-0000-000000000001/p.webp'), 'VALIDATION', 'other gym');
  perform pg_temp.t1114_expect(format('select profile_set_my_photo(%L)', 'https://evil.example/p.webp'), 'VALIDATION', 'url');
  perform pg_temp.t1114_expect(format('select profile_set_my_photo(%L)', 'member-photos/' || v_gym || '/fe200000-0000-0000-0000-000000000001/../x.webp'), 'VALIDATION', 'dot dot');
  perform pg_temp.t1114_expect(format('select profile_set_my_photo(%L)', 'member-photos/' || v_gym || '/fe200000-0000-0000-0000-000000000001/p.svg'), 'VALIDATION', 'svg');
  v_ref := 'member-photos/' || v_gym || '/fe200000-0000-0000-0000-000000000001/photo-1.webp';
  perform profile_set_my_photo(v_ref);
  if (select photo_url from members where id = 'fe200000-0000-0000-0000-000000000001') is distinct from v_ref
     or (select avatar_url from profiles where id = 'fe000000-0000-0000-0000-000000000003') is distinct from v_ref then
    raise exception '11.14: member photo not saved';
  end if;
  perform pg_temp.t1114_expect($q$select admin_set_member_photo('fe200000-0000-0000-0000-000000000002', null)$q$, 'FORBIDDEN', 'member sets member photo');
  perform pg_temp.t1114_expect($q$select admin_set_gym_logo(null)$q$, 'FORBIDDEN', 'member sets logo');
  perform profile_set_my_photo(null);
  if (select photo_url from members where id = 'fe200000-0000-0000-0000-000000000001') is not null then
    raise exception '11.14: member photo not removed';
  end if;

  -- staff: own profile-photos folder
  perform test.login('fe000000-0000-0000-0000-000000000002');
  perform pg_temp.t1114_expect(format('select profile_set_my_photo(%L)', 'profile-photos/' || v_gym || '/fe000000-0000-0000-0000-000000000001/p.webp'), 'VALIDATION', 'staff using owner folder');
  perform profile_set_my_photo('profile-photos/' || v_gym || '/fe000000-0000-0000-0000-000000000002/photo-2.webp');
  perform pg_temp.t1114_expect($q$select admin_set_gym_logo(null)$q$, 'FORBIDDEN', 'staff sets logo');

  -- admin: member photo and logo
  perform test.login('fe000000-0000-0000-0000-000000000001');
  perform admin_set_member_photo('fe200000-0000-0000-0000-000000000002', 'member-photos/' || v_gym || '/fe200000-0000-0000-0000-000000000002/photo-3.webp');
  perform pg_temp.t1114_expect(format('select admin_set_member_photo(%L, %L)', 'fe200000-0000-0000-0000-000000000002', 'member-photos/' || v_gym || '/fe200000-0000-0000-0000-000000000001/p.webp'), 'VALIDATION', 'wrong member folder');
  perform admin_set_gym_logo('https://abc.supabase.co/storage/v1/object/public/branding/' || v_gym || '/logo-1.webp');
  perform pg_temp.t1114_expect(format('select admin_set_gym_logo(%L)', 'https://abc.supabase.co/storage/v1/object/public/branding/fe100000-0000-0000-0000-000000000002/logo.webp'), 'VALIDATION', 'other gym logo');
  perform pg_temp.t1114_expect(format('select admin_set_gym_logo(%L)', 'javascript:alert(1)'), 'VALIDATION', 'script url');
  if (select logo_url from gyms where id = v_gym::uuid) not like 'https://abc.supabase.co/%' then
    raise exception '11.14: logo not saved';
  end if;

  -- other gym's admin cannot touch this gym's member
  perform test.login('fe000000-0000-0000-0000-000000000005');
  perform pg_temp.t1114_expect($q$select admin_set_member_photo('fe200000-0000-0000-0000-000000000002', null)$q$, 'NOT_FOUND', 'other gym admin');
  perform test.logout();
  raise notice '11.14 logo and profile photos: ok';
end $$;
rollback;
