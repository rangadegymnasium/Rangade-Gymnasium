-- Least-privilege grants and row-level security.
-- The browser never receives table write access. Reads that need field-level
-- masking (staff financial/health data) go through security-definer RPCs.

alter table gyms enable row level security;
alter table profiles enable row level security;
alter table user_roles enable row level security;
alter table staff_profiles enable row level security;
alter table members enable row level security;
alter table health_declarations enable row level security;
alter table consent_records enable row level security;
alter table membership_plans enable row level security;
alter table memberships enable row level security;
alter table invoices enable row level security;
alter table invoice_lines enable row level security;
alter table invoice_adjustments enable row level security;
alter table payments enable row level security;
alter table payment_allocations enable row level security;
alter table receipts enable row level security;
alter table notification_preferences enable row level security;
alter table notification_templates enable row level security;
alter table reminder_rules enable row level security;
alter table notification_outbox enable row level security;
alter table notification_attempts enable row level security;
alter table provider_webhook_events enable row level security;
alter table attendance_records enable row level security;
alter table attendance_corrections enable row level security;
alter table tasks enable row level security;
alter table audit_logs enable row level security;
alter table document_counters enable row level security;
alter table member_merge_log enable row level security;

create policy gyms_select on gyms for select to authenticated
  using (id = current_gym_id());
create policy gyms_update on gyms for update to authenticated
  using (is_admin() and id = current_gym_id())
  with check (is_admin() and id = current_gym_id());

create policy profiles_select on profiles for select to authenticated
  using (id = auth.uid() or is_admin());
create policy profiles_update_self on profiles for update to authenticated
  using (id = auth.uid())
  with check (id = auth.uid() and gym_id = current_gym_id());
create policy profiles_admin on profiles for all to authenticated
  using (is_admin()) with check (is_admin());

create policy user_roles_select on user_roles for select to authenticated
  using (user_id = auth.uid() or is_admin());
create policy user_roles_admin on user_roles for all to authenticated
  using (is_admin()) with check (is_admin());

create policy staff_select on staff_profiles for select to authenticated
  using (gym_id = current_gym_id() and (is_admin() or user_id = auth.uid()));
create policy staff_admin on staff_profiles for all to authenticated
  using (is_admin()) with check (is_admin());

create policy members_select on members for select to authenticated
  using (
    gym_id = current_gym_id()
    and (is_admin() or auth_user_id = auth.uid() or (is_staff() and status <> 'cancelled'))
  );
create policy members_admin on members for all to authenticated
  using (is_admin()) with check (is_admin());

create policy health_select on health_declarations for select to authenticated
  using (
    gym_id = current_gym_id()
    and (
      is_admin()
      or (is_staff() and has_health_access())
      or exists (select 1 from members m where m.id = health_declarations.member_id and m.auth_user_id = auth.uid())
    )
  );
create policy health_admin on health_declarations for all to authenticated
  using (is_admin()) with check (is_admin());

create policy consent_admin on consent_records for all to authenticated
  using (is_admin()) with check (is_admin());

create policy plans_select on membership_plans for select to authenticated
  using (gym_id = current_gym_id());
create policy plans_admin on membership_plans for all to authenticated
  using (is_admin()) with check (is_admin());

create policy memberships_select on memberships for select to authenticated
  using (
    gym_id = current_gym_id()
    and (is_admin() or is_staff() or exists (select 1 from members m where m.id = memberships.member_id and m.auth_user_id = auth.uid()))
  );
create policy memberships_admin on memberships for all to authenticated
  using (is_admin()) with check (is_admin());

create policy invoices_select on invoices for select to authenticated
  using (
    gym_id = current_gym_id()
    and (is_admin() or exists (select 1 from members m where m.id = invoices.member_id and m.auth_user_id = auth.uid()))
  );
create policy invoices_admin on invoices for all to authenticated
  using (is_admin()) with check (is_admin());

create policy invoice_lines_select on invoice_lines for select to authenticated
  using (exists (select 1 from invoices i where i.id = invoice_lines.invoice_id));
create policy invoice_lines_admin on invoice_lines for all to authenticated
  using (is_admin()) with check (is_admin());

create policy adjustments_admin on invoice_adjustments for all to authenticated
  using (is_admin()) with check (is_admin());

create policy payments_select on payments for select to authenticated
  using (
    gym_id = current_gym_id()
    and (is_admin() or exists (select 1 from members m where m.id = payments.member_id and m.auth_user_id = auth.uid()))
  );
create policy payments_admin on payments for all to authenticated
  using (is_admin()) with check (is_admin());

create policy allocations_admin on payment_allocations for all to authenticated
  using (is_admin()) with check (is_admin());

create policy receipts_select on receipts for select to authenticated
  using (
    gym_id = current_gym_id()
    and (is_admin() or exists (select 1 from members m where m.id = receipts.member_id and m.auth_user_id = auth.uid()))
  );
create policy receipts_admin on receipts for all to authenticated
  using (is_admin()) with check (is_admin());

create policy prefs_select on notification_preferences for select to authenticated
  using (
    gym_id = current_gym_id()
    and (is_admin() or is_staff() or exists (select 1 from members m where m.id = notification_preferences.member_id and m.auth_user_id = auth.uid()))
  );
create policy prefs_admin on notification_preferences for all to authenticated
  using (is_admin()) with check (is_admin());

create policy templates_admin on notification_templates for all to authenticated
  using (is_admin()) with check (is_admin());
create policy rules_admin on reminder_rules for all to authenticated
  using (is_admin()) with check (is_admin());

create policy outbox_select on notification_outbox for select to authenticated
  using (
    gym_id = current_gym_id()
    and (is_admin() or exists (select 1 from members m where m.id = notification_outbox.member_id and m.auth_user_id = auth.uid()))
  );
create policy outbox_admin on notification_outbox for all to authenticated
  using (is_admin()) with check (is_admin());

create policy attempts_admin on notification_attempts for all to authenticated
  using (is_admin()) with check (is_admin());
create policy webhooks_admin on provider_webhook_events for all to authenticated
  using (is_admin()) with check (is_admin());

create policy attendance_select on attendance_records for select to authenticated
  using (
    gym_id = current_gym_id()
    and (is_admin() or exists (select 1 from staff_profiles s where s.id = attendance_records.staff_id and s.user_id = auth.uid()))
  );
create policy attendance_admin on attendance_records for all to authenticated
  using (is_admin()) with check (is_admin());

create policy corrections_admin on attendance_corrections for all to authenticated
  using (is_admin()) with check (is_admin());

create policy tasks_select on tasks for select to authenticated
  using (
    gym_id = current_gym_id()
    and (is_admin() or assigned_to = auth.uid() or exists (select 1 from members m where m.id = tasks.member_id and m.auth_user_id = auth.uid()))
  );
create policy tasks_admin on tasks for all to authenticated
  using (is_admin()) with check (is_admin());

create policy audit_admin on audit_logs for all to authenticated
  using (is_admin()) with check (is_admin());
create policy counters_admin on document_counters for all to authenticated
  using (is_admin()) with check (is_admin());
create policy merge_admin on member_merge_log for all to authenticated
  using (is_admin()) with check (is_admin());

-- Table grants: only safe reference reads are exposed directly.
revoke all on all tables in schema public from anon, authenticated;
grant select on gyms, membership_plans to authenticated;
grant select on profiles, user_roles to authenticated;
grant all on all tables in schema public to service_role;

-- Functions: remove public execute, then grant only the API surface.
revoke execute on all functions in schema public from public;
revoke execute on all functions in schema public from anon;
grant execute on function app_error(text, text, jsonb) to authenticated, service_role;
grant execute on function business_today() to authenticated, service_role;
grant execute on function financial_year_for(date) to authenticated, service_role;
grant execute on function normalise_phone(text) to authenticated, service_role;
grant execute on function current_profile() to authenticated, service_role;
grant execute on function is_service_role() to authenticated, service_role;
grant execute on function current_role_name() to authenticated, service_role;
grant execute on function current_gym_id() to authenticated, service_role;
grant execute on function is_admin() to authenticated, service_role;
grant execute on function is_staff() to authenticated, service_role;
grant execute on function is_member() to authenticated, service_role;
grant execute on function current_member_id() to authenticated, service_role;
grant execute on function has_health_access() to authenticated, service_role;
grant execute on function assert_admin() to authenticated, service_role;
grant execute on function assert_staff_or_admin() to authenticated, service_role;
grant execute on function derive_member_status(uuid) to authenticated, service_role;
grant execute on function effective_membership_status(date, date, integer, integer, date, date, boolean, boolean, date) to authenticated, service_role;
grant execute on function member_outstanding(uuid) to authenticated, service_role;
grant execute on function current_membership_for(uuid) to authenticated, service_role;
grant execute on function current_staff_profile() to authenticated, service_role;
grant execute on function require_current_member() to authenticated, service_role;

-- Public RPC surface.
grant execute on function members_list(jsonb) to authenticated;
grant execute on function members_duplicates(text, uuid) to authenticated;
grant execute on function member_create(jsonb) to authenticated;
grant execute on function member_update(uuid, jsonb) to authenticated;
grant execute on function member_deactivate(uuid, text) to authenticated;
grant execute on function member_get(uuid) to authenticated;
grant execute on function member_merge(uuid, uuid, text) to authenticated;
grant execute on function health_declaration_submit(uuid, jsonb) to authenticated;
grant execute on function plan_save(jsonb) to authenticated;
grant execute on function plan_deactivate(uuid, text) to authenticated;
grant execute on function membership_create(jsonb) to authenticated;
grant execute on function membership_renew(uuid, jsonb) to authenticated;
grant execute on function membership_freeze(uuid, date, date, text) to authenticated;
grant execute on function membership_extend(uuid, integer, text) to authenticated;
grant execute on function membership_set_hold(uuid, boolean, text) to authenticated;
grant execute on function membership_list(jsonb) to authenticated;
grant execute on function memberships_for_member(uuid) to authenticated;
grant execute on function invoice_finalize(uuid, date) to authenticated;
grant execute on function invoice_cancel(uuid, text) to authenticated;
grant execute on function payment_record(jsonb) to authenticated;
grant execute on function payment_reverse(uuid, text) to authenticated;
grant execute on function payments_list(jsonb) to authenticated;
grant execute on function invoices_list(jsonb) to authenticated;
grant execute on function staff_list() to authenticated;
grant execute on function staff_create(jsonb) to authenticated;
grant execute on function staff_update(uuid, jsonb) to authenticated;
grant execute on function staff_deactivate(uuid, text) to authenticated;
grant execute on function attendance_today() to authenticated;
grant execute on function attendance_check_in() to authenticated;
grant execute on function attendance_check_out() to authenticated;
grant execute on function attendance_history(uuid, date, date) to authenticated;
grant execute on function attendance_daily(date) to authenticated;
grant execute on function attendance_monthly(text, uuid) to authenticated;
grant execute on function attendance_correct(uuid, text, text, attendance_status, text) to authenticated;
grant execute on function attendance_exceptions(date) to authenticated;
grant execute on function task_list(jsonb) to authenticated;
grant execute on function task_create(jsonb) to authenticated;
grant execute on function task_update_status(uuid, task_status) to authenticated;
grant execute on function dashboard_data() to authenticated;
grant execute on function settings_gym() to authenticated;
grant execute on function settings_update(jsonb) to authenticated;
grant execute on function settings_audit(jsonb) to authenticated;
grant execute on function member_portal_summary() to authenticated;
grant execute on function member_portal_history() to authenticated;
grant execute on function member_portal_payments() to authenticated;
grant execute on function member_portal_invoices() to authenticated;
grant execute on function member_portal_notifications() to authenticated;
grant execute on function member_portal_update_profile(jsonb) to authenticated;
grant execute on function member_portal_update_preferences(jsonb) to authenticated;
grant execute on function member_portal_request_renewal(text) to authenticated;
grant execute on function member_portal_support_request(text, text) to authenticated;
grant execute on function notifications_list(jsonb) to authenticated;
grant execute on function notification_attempts(uuid) to authenticated;
grant execute on function notification_templates_list() to authenticated;
grant execute on function notification_template_save(jsonb) to authenticated;
grant execute on function notification_preferences_get(uuid) to authenticated;
grant execute on function notification_preferences_save(uuid, jsonb) to authenticated;
grant execute on function notification_pause(uuid, date, text) to authenticated;
grant execute on function notification_resume(uuid) to authenticated;
grant execute on function reminder_rules_list() to authenticated;
grant execute on function reminder_rule_save(jsonb) to authenticated;
grant execute on function reminder_schedule() to authenticated, service_role;
grant execute on function notification_claim_due(integer) to service_role;
grant execute on function notification_complete(uuid, text, text, text, text, text) to service_role;
grant execute on function notification_retry(uuid) to authenticated;
grant execute on function notification_cancel(uuid, text) to authenticated;
grant execute on function notification_webhook_update(text, text, text, text, text, text) to service_role;
grant execute on function report_run(text, jsonb) to authenticated;
grant execute on function report_export_log(text, jsonb, integer, text) to authenticated;

-- Health read RPC.
create or replace function health_list(p_member_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_role user_role;
  v_member members;
  v_rows jsonb;
begin
  select role into v_role from user_roles where user_id = auth.uid();
  select * into v_member from members where id = p_member_id and gym_id = current_gym_id();
  if v_member.id is null then perform app_error('NOT_FOUND', 'Member record not found.'); end if;
  if not (v_role = 'admin' or (v_role = 'member' and v_member.auth_user_id = auth.uid()) or (v_role = 'staff' and has_health_access())) then
    perform app_error('FORBIDDEN', 'You do not have permission to view this health information.');
  end if;
  select coalesce(jsonb_agg(to_jsonb(h) order by h.version desc), '[]'::jsonb) into v_rows
  from health_declarations h where h.member_id = p_member_id;
  perform write_audit('health_declaration.viewed', 'health_declaration', null, null, jsonb_build_object('member_id', p_member_id));
  return v_rows;
end;
$$;
grant execute on function health_list(uuid) to authenticated;

create or replace function invoice_get(p_invoice_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_role user_role;
  v_invoice invoices;
  v_member members;
begin
  select role into v_role from user_roles where user_id = auth.uid();
  select * into v_invoice from invoices where id = p_invoice_id and gym_id = current_gym_id();
  if v_invoice.id is null then perform app_error('NOT_FOUND', 'Invoice not found.'); end if;
  select * into v_member from members where id = v_invoice.member_id;
  if v_role = 'staff' then perform app_error('FORBIDDEN', 'Staff cannot view invoices.'); end if;
  if v_role = 'member' and v_member.auth_user_id is distinct from auth.uid() then
    perform app_error('FORBIDDEN', 'You can only view your own invoices.');
  end if;
  if v_role not in ('admin', 'member') then perform app_error('FORBIDDEN', 'You do not have permission to view invoices.'); end if;
  return to_jsonb(v_invoice) || jsonb_build_object('member_code', v_member.member_code);
end;
$$;
grant execute on function invoice_get(uuid) to authenticated;

create or replace function app_bootstrap()
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_profile profiles;
  v_role user_role;
  v_permissions jsonb;
  v_member members;
  v_staff staff_profiles;
  v_gym gyms;
begin
  select * into v_profile from profiles where id = auth.uid();
  if v_profile.id is null then return jsonb_build_object('user', null, 'gym', null, 'member', null, 'staff', null); end if;
  if v_profile.account_status <> 'active' then
    perform app_error('FORBIDDEN', 'This account is not active. Contact the gym owner.');
  end if;
  select * into v_role from user_roles where user_id = auth.uid();
  select permissions into v_permissions from user_roles where user_id = auth.uid();
  select * into v_gym from gyms where id = v_profile.gym_id;
  select * into v_member from members where auth_user_id = auth.uid() and status <> 'cancelled';
  select * into v_staff from staff_profiles where user_id = auth.uid();
  return jsonb_build_object(
    'user', jsonb_build_object(
      'id', v_profile.id,
      'email', v_profile.email,
      'display_name', v_profile.display_name,
      'role', v_role,
      'account_status', v_profile.account_status,
      'gym_id', v_profile.gym_id,
      'member_id', v_member.id,
      'staff_id', v_staff.id,
      'permissions', coalesce(v_permissions, '{}'::jsonb)
    ),
    'gym', to_jsonb(v_gym),
    'member', case when v_member.id is null then null else to_jsonb(v_member) end,
    'staff', case when v_staff.id is null then null else to_jsonb(v_staff) end
  );
end;
$$;
grant execute on function app_bootstrap() to authenticated;

create or replace function integration_status()
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
begin
  perform assert_admin();
  return jsonb_build_object(
    'whatsapp', jsonb_build_object(
      'configured', false, 'enabled', false, 'provider', 'Meta WhatsApp Cloud API',
      'sender', null, 'webhook_verified', false, 'mode', 'disabled'
    ),
    'email', jsonb_build_object(
      'configured', false, 'enabled', false, 'provider', 'Resend',
      'sender', null, 'webhook_verified', false, 'mode', 'disabled'
    ),
    'supabase', jsonb_build_object(
      'configured', true, 'project_url', null, 'environment', 'production'
    )
  );
end;
$$;
grant execute on function integration_status() to authenticated;
