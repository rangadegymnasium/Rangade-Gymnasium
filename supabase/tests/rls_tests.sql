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
