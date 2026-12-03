-- Negative access tests run against a disposable local PostgreSQL database.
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
on conflict (gym_id, channel, template_key) do nothing;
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
