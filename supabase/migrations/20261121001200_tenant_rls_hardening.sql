-- Keep role identity and RLS policies bound to the caller's active gym.

create or replace function current_role_name()
returns user_role
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select ur.role
  from user_roles ur
  join profiles p on p.id = ur.user_id and p.gym_id = ur.gym_id
  where ur.user_id = auth.uid() and p.account_status = 'active';
$$;

create or replace function is_admin()
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1 from user_roles ur
    join profiles p on p.id = ur.user_id and p.gym_id = ur.gym_id
    where ur.user_id = auth.uid() and p.account_status = 'active' and ur.role = 'admin'
  );
$$;

create or replace function is_staff()
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1 from user_roles ur
    join profiles p on p.id = ur.user_id and p.gym_id = ur.gym_id
    where ur.user_id = auth.uid() and p.account_status = 'active' and ur.role = 'staff'
  );
$$;

create or replace function is_member()
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1 from user_roles ur
    join profiles p on p.id = ur.user_id and p.gym_id = ur.gym_id
    where ur.user_id = auth.uid() and p.account_status = 'active' and ur.role = 'member'
  );
$$;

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
    from user_roles ur
    join profiles p on p.id = ur.user_id and p.gym_id = ur.gym_id
    where ur.user_id = auth.uid() and p.account_status = 'active'
  ), false);
$$;

create or replace function enforce_user_role_tenant()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_profile_gym uuid;
begin
  select gym_id into v_profile_gym from profiles where id = new.user_id;
  if v_profile_gym is null or new.gym_id is distinct from v_profile_gym then
    raise exception using errcode = '23514', message = 'user_roles gym_id must match its profile gym_id';
  end if;
  return new;
end;
$$;

drop trigger if exists user_roles_enforce_tenant on user_roles;
create trigger user_roles_enforce_tenant
before insert or update of user_id, gym_id on user_roles
for each row execute function enforce_user_role_tenant();

drop policy if exists profiles_select on profiles;
create policy profiles_select on profiles for select to authenticated
  using (id = auth.uid() or (is_admin() and gym_id = current_gym_id()));
drop policy if exists profiles_admin on profiles;
create policy profiles_admin on profiles for all to authenticated
  using (is_admin() and gym_id = current_gym_id())
  with check (is_admin() and gym_id = current_gym_id());

drop policy if exists user_roles_select on user_roles;
create policy user_roles_select on user_roles for select to authenticated
  using (user_id = auth.uid() or (is_admin() and gym_id = current_gym_id()));
drop policy if exists user_roles_admin on user_roles;
create policy user_roles_admin on user_roles for all to authenticated
  using (is_admin() and gym_id = current_gym_id())
  with check (is_admin() and gym_id = current_gym_id());

drop policy if exists staff_admin on staff_profiles;
create policy staff_admin on staff_profiles for all to authenticated
  using (is_admin() and gym_id = current_gym_id())
  with check (is_admin() and gym_id = current_gym_id());
drop policy if exists members_admin on members;
create policy members_admin on members for all to authenticated
  using (is_admin() and gym_id = current_gym_id())
  with check (is_admin() and gym_id = current_gym_id());
drop policy if exists health_admin on health_declarations;
create policy health_admin on health_declarations for all to authenticated
  using (is_admin() and gym_id = current_gym_id())
  with check (is_admin() and gym_id = current_gym_id());
drop policy if exists consent_admin on consent_records;
create policy consent_admin on consent_records for all to authenticated
  using (is_admin() and gym_id = current_gym_id())
  with check (is_admin() and gym_id = current_gym_id());
drop policy if exists plans_admin on membership_plans;
create policy plans_admin on membership_plans for all to authenticated
  using (is_admin() and gym_id = current_gym_id())
  with check (is_admin() and gym_id = current_gym_id());
drop policy if exists memberships_admin on memberships;
create policy memberships_admin on memberships for all to authenticated
  using (is_admin() and gym_id = current_gym_id())
  with check (is_admin() and gym_id = current_gym_id());
drop policy if exists invoices_admin on invoices;
create policy invoices_admin on invoices for all to authenticated
  using (is_admin() and gym_id = current_gym_id())
  with check (is_admin() and gym_id = current_gym_id());
drop policy if exists invoice_lines_admin on invoice_lines;
create policy invoice_lines_admin on invoice_lines for all to authenticated
  using (is_admin() and exists (
    select 1 from invoices i where i.id = invoice_lines.invoice_id and i.gym_id = current_gym_id()
  ))
  with check (is_admin() and exists (
    select 1 from invoices i where i.id = invoice_lines.invoice_id and i.gym_id = current_gym_id()
  ));
drop policy if exists adjustments_admin on invoice_adjustments;
create policy adjustments_admin on invoice_adjustments for all to authenticated
  using (is_admin() and gym_id = current_gym_id())
  with check (is_admin() and gym_id = current_gym_id());
drop policy if exists payments_admin on payments;
create policy payments_admin on payments for all to authenticated
  using (is_admin() and gym_id = current_gym_id())
  with check (is_admin() and gym_id = current_gym_id());
drop policy if exists allocations_admin on payment_allocations;
create policy allocations_admin on payment_allocations for all to authenticated
  using (is_admin() and exists (
    select 1 from invoices i where i.id = payment_allocations.invoice_id and i.gym_id = current_gym_id()
  ))
  with check (is_admin() and exists (
    select 1 from invoices i where i.id = payment_allocations.invoice_id and i.gym_id = current_gym_id()
  ));
drop policy if exists receipts_admin on receipts;
create policy receipts_admin on receipts for all to authenticated
  using (is_admin() and gym_id = current_gym_id())
  with check (is_admin() and gym_id = current_gym_id());
drop policy if exists prefs_admin on notification_preferences;
create policy prefs_admin on notification_preferences for all to authenticated
  using (is_admin() and gym_id = current_gym_id())
  with check (is_admin() and gym_id = current_gym_id());
drop policy if exists templates_admin on notification_templates;
create policy templates_admin on notification_templates for all to authenticated
  using (is_admin() and gym_id = current_gym_id())
  with check (is_admin() and gym_id = current_gym_id());
drop policy if exists rules_admin on reminder_rules;
create policy rules_admin on reminder_rules for all to authenticated
  using (is_admin() and gym_id = current_gym_id())
  with check (is_admin() and gym_id = current_gym_id());
drop policy if exists outbox_admin on notification_outbox;
create policy outbox_admin on notification_outbox for all to authenticated
  using (is_admin() and gym_id = current_gym_id())
  with check (is_admin() and gym_id = current_gym_id());
drop policy if exists attempts_admin on notification_attempts;
create policy attempts_admin on notification_attempts for all to authenticated
  using (is_admin() and exists (
    select 1 from notification_outbox o where o.id = notification_attempts.outbox_id and o.gym_id = current_gym_id()
  ))
  with check (is_admin() and exists (
    select 1 from notification_outbox o where o.id = notification_attempts.outbox_id and o.gym_id = current_gym_id()
  ));
drop policy if exists webhooks_admin on provider_webhook_events;
drop policy if exists attendance_admin on attendance_records;
create policy attendance_admin on attendance_records for all to authenticated
  using (is_admin() and gym_id = current_gym_id())
  with check (is_admin() and gym_id = current_gym_id());
drop policy if exists corrections_admin on attendance_corrections;
create policy corrections_admin on attendance_corrections for all to authenticated
  using (is_admin() and gym_id = current_gym_id())
  with check (is_admin() and gym_id = current_gym_id());
drop policy if exists tasks_admin on tasks;
create policy tasks_admin on tasks for all to authenticated
  using (is_admin() and gym_id = current_gym_id())
  with check (is_admin() and gym_id = current_gym_id());
drop policy if exists audit_admin on audit_logs;
create policy audit_admin on audit_logs for all to authenticated
  using (is_admin() and gym_id = current_gym_id())
  with check (is_admin() and gym_id = current_gym_id());
drop policy if exists counters_admin on document_counters;
create policy counters_admin on document_counters for all to authenticated
  using (is_admin() and gym_id = current_gym_id())
  with check (is_admin() and gym_id = current_gym_id());
drop policy if exists merge_admin on member_merge_log;
create policy merge_admin on member_merge_log for all to authenticated
  using (is_admin() and gym_id = current_gym_id())
  with check (is_admin() and gym_id = current_gym_id());
