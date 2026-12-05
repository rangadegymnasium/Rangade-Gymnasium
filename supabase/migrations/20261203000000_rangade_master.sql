-- ===========================================================================
-- Rangade Gymnasium: master database script (single migration)
--
-- Runs top-to-bottom on an EMPTY Supabase project, either
--   * pasted into Dashboard > SQL Editor and run once, or
--   * with the Supabase CLI: `supabase link --project-ref <ref>` then
--     `supabase db push` (this file is the only migration).
-- It is not re-runnable on a populated database (types and tables are created
-- without IF NOT EXISTS). See docs/deployment.md for the full runbook,
-- including bootstrap_first_owner() to create the first gym and owner.
--
-- Conventions: timestamps are timestamptz (UTC) and business dates are
-- Asia/Kolkata; money is integer paise; every API entry point is a SECURITY
-- DEFINER RPC that checks the caller's role and gym; tables are protected by
-- RLS. Supabase-only features (storage schema, pg_cron, pg_net, Vault) are
-- guarded so the same file also runs on plain PostgreSQL for the SQL tests.
--
-- Sections
--   1. Extensions
--   2. Schema: types, tables, indexes, integrity triggers
--   3. Helpers: tenant/role checks, audit, counters, date logic
--   4. RPCs by domain: members, finance, operations, dashboard/portal/settings,
--      notifications, reports
--   5. RLS policies and grants
--   6. Domain revisions in dependency order: API completeness, admin
--      configuration, tenant hardening, receipts, consent and reminder
--      lifecycle, reminder pipeline, adjustments and disputes, security and
--      privacy, attendance shifts, staff tasks, list/settings/portal extras
--   7. Storage (private buckets, guarded)
--   8. Scheduled jobs (pg_cron + pg_net + Vault, guarded)
--   9. Seed: per-gym defaults (reminder rules, inactive templates), the
--      new-gym trigger and the one-time first-owner bootstrap. No gym row is
--      inserted here: bootstrap_first_owner() creates the gym with your real
--      details (no placeholder GSTIN or business data is invented).
-- ===========================================================================

-- ===========================================================================
-- 1. EXTENSIONS
-- ===========================================================================

create extension if not exists pgcrypto;

-- ===========================================================================
-- 2. SCHEMA: types, tables, indexes, integrity triggers
-- ===========================================================================

-- Rangade Gymnasium — core schema
-- All timestamps are stored in UTC. Business dates are interpreted in Asia/Kolkata
-- by the application and by the date helpers in section 3.
-- Money is stored as integer paise. No floating point is used for money.


create type user_role as enum ('admin', 'staff', 'member');
create type account_status as enum ('invited', 'active', 'suspended', 'deactivated');
create type member_status as enum ('enquiry', 'active', 'expiring_soon', 'expired', 'on_hold', 'cancelled');
create type membership_status as enum ('upcoming', 'active', 'expiring_soon', 'frozen', 'on_hold', 'expired', 'cancelled');
create type plan_type as enum ('monthly', 'quarterly', 'half_yearly', 'yearly', 'custom');
create type payment_mode as enum ('cash', 'upi', 'card', 'bank_transfer', 'other');
create type payment_status as enum ('pending', 'partially_paid', 'paid', 'disputed', 'reversed', 'adjusted');
create type invoice_status as enum ('draft', 'finalised', 'cancelled', 'adjusted');
create type attendance_status as enum ('present', 'late', 'half_day', 'absent', 'leave', 'weekly_off');
create type notification_channel as enum ('whatsapp', 'email');
create type notification_status as enum ('scheduled', 'processing', 'sent', 'delivered', 'failed', 'suppressed', 'cancelled');
create type notification_category as enum (
  'welcome',
  'membership_due_4d',
  'membership_due_3d',
  'membership_due_date',
  'membership_overdue',
  'membership_expired',
  'membership_rejoin_7d',
  'membership_rejoin_final',
  'payment_receipt',
  'invoice_ready',
  'renewal_confirmed',
  'renewal_request'
);
create type task_status as enum ('open', 'in_progress', 'completed', 'cancelled', 'escalated');
create type task_type as enum ('renewal_follow_up', 'support_request', 'payment_follow_up', 'general');
create type task_priority as enum ('low', 'normal', 'high');
create type preferred_channel as enum ('whatsapp', 'email', 'sms', 'none');
create type employment_status as enum ('active', 'suspended', 'deactivated');
create type invoice_adjustment_type as enum ('credit_note', 'debit_note', 'cancellation');

create table gyms (
  id uuid primary key default gen_random_uuid(),
  legal_name text not null check (length(trim(legal_name)) >= 2),
  display_name text not null check (length(trim(display_name)) >= 2),
  address_line1 text not null,
  address_line2 text,
  city text not null,
  state text not null,
  postal_code text not null,
  country text not null default 'India',
  phone text not null,
  email text not null,
  logo_url text,
  timezone text not null default 'Asia/Kolkata',
  currency text not null default 'INR',
  gst_enabled boolean not null default false,
  gstin text,
  gst_rate_bps integer not null default 0 check (gst_rate_bps between 0 and 5000),
  invoice_prefix text not null default 'RG' check (invoice_prefix ~ '^[A-Z0-9]{2,6}$'),
  settings jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  gym_id uuid not null references gyms (id) on delete restrict,
  email text not null,
  display_name text not null,
  phone text,
  account_status account_status not null default 'active',
  avatar_url text,
  last_login_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table user_roles (
  user_id uuid primary key references profiles (id) on delete cascade,
  gym_id uuid not null references gyms (id) on delete restrict,
  role user_role not null,
  permissions jsonb not null default '{}'::jsonb,
  assigned_by uuid references profiles (id) on delete set null,
  assigned_at timestamptz not null default now()
);

create table staff_profiles (
  id uuid primary key default gen_random_uuid(),
  gym_id uuid not null references gyms (id) on delete restrict,
  user_id uuid not null unique references profiles (id) on delete restrict,
  staff_code text not null,
  full_name text not null,
  phone text not null,
  email text not null,
  designation text not null,
  joining_date date not null,
  employment_status employment_status not null default 'active',
  created_by uuid references profiles (id) on delete set null,
  updated_by uuid references profiles (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (gym_id, staff_code),
  unique (gym_id, email)
);

create table members (
  id uuid primary key default gen_random_uuid(),
  gym_id uuid not null references gyms (id) on delete restrict,
  member_code text not null,
  auth_user_id uuid unique references profiles (id) on delete set null,
  full_name text not null check (length(trim(full_name)) >= 2),
  phone text not null check (phone ~ '^\+91[6-9][0-9]{9}$'),
  email text,
  date_of_birth date,
  address text,
  emergency_contact_name text not null,
  emergency_contact_phone text not null,
  joined_on date not null,
  photo_url text,
  preferred_channel preferred_channel not null default 'whatsapp',
  status member_status not null default 'active',
  notes text,
  deactivated_at timestamptz,
  merged_into_member_id uuid references members (id) on delete set null,
  created_by uuid references profiles (id) on delete set null,
  updated_by uuid references profiles (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (gym_id, member_code),
  check (merged_into_member_id is null or merged_into_member_id <> id)
);

create table health_declarations (
  id uuid primary key default gen_random_uuid(),
  gym_id uuid not null references gyms (id) on delete restrict,
  member_id uuid not null references members (id) on delete cascade,
  version integer not null check (version > 0),
  injuries text,
  physical_limitations text,
  allergies text,
  ongoing_conditions text,
  medical_clearance_note text,
  emergency_contact_name text not null,
  emergency_contact_phone text not null,
  privacy_acknowledged boolean not null default false,
  acknowledgement_version text not null,
  submitted_at timestamptz not null default now(),
  submitted_by uuid references profiles (id) on delete set null,
  is_current boolean not null default true,
  created_at timestamptz not null default now(),
  unique (member_id, version)
);

create unique index health_one_current_per_member on health_declarations (member_id) where is_current;

create table consent_records (
  id uuid primary key default gen_random_uuid(),
  gym_id uuid not null references gyms (id) on delete restrict,
  subject_id uuid not null,
  purpose text not null,
  channel text not null,
  choice boolean not null,
  wording_version text not null,
  captured_at timestamptz not null default now(),
  source text not null
);

create table membership_plans (
  id uuid primary key default gen_random_uuid(),
  gym_id uuid not null references gyms (id) on delete restrict,
  name text not null,
  description text,
  plan_type plan_type not null,
  duration_months integer not null default 1 check (duration_months >= 0),
  duration_days integer check (duration_days is null or duration_days > 0),
  price_minor integer not null check (price_minor > 0),
  tax_rate_bps integer not null default 0 check (tax_rate_bps between 0 and 5000),
  tax_inclusive boolean not null default false,
  freeze_allowed boolean not null default false,
  max_freeze_days integer not null default 0 check (max_freeze_days >= 0),
  grace_days integer not null default 0 check (grace_days >= 0),
  is_active boolean not null default true,
  created_by uuid references profiles (id) on delete set null,
  updated_by uuid references profiles (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (gym_id, name),
  check (plan_type <> 'custom' or duration_days is not null),
  check (plan_type = 'custom' or duration_months > 0)
);

create table memberships (
  id uuid primary key default gen_random_uuid(),
  gym_id uuid not null references gyms (id) on delete restrict,
  member_id uuid not null references members (id) on delete restrict,
  plan_id uuid not null references membership_plans (id) on delete restrict,
  plan_name_snapshot text not null,
  start_date date not null,
  end_date date not null,
  due_date date not null,
  price_minor integer not null check (price_minor > 0),
  discount_minor integer not null default 0 check (discount_minor >= 0),
  tax_minor integer not null default 0 check (tax_minor >= 0),
  tax_rate_bps integer not null default 0 check (tax_rate_bps between 0 and 5000),
  tax_inclusive boolean not null default false,
  total_minor integer not null check (total_minor > 0),
  status membership_status not null default 'active',
  freeze_start date,
  freeze_end date,
  extension_days integer not null default 0,
  grace_days integer not null default 0,
  renewed_from_id uuid references memberships (id) on delete set null,
  notes text,
  created_by uuid references profiles (id) on delete set null,
  updated_by uuid references profiles (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (end_date >= start_date),
  check (due_date >= start_date),
  check (discount_minor <= price_minor),
  check (freeze_start is null or freeze_end is null or freeze_end >= freeze_start)
);

create table invoices (
  id uuid primary key default gen_random_uuid(),
  gym_id uuid not null references gyms (id) on delete restrict,
  member_id uuid not null references members (id) on delete restrict,
  membership_id uuid not null references memberships (id) on delete restrict,
  invoice_no text not null,
  financial_year text not null,
  invoice_date date not null,
  status invoice_status not null default 'finalised',
  member_name_snapshot text not null,
  member_phone_snapshot text not null,
  member_address_snapshot text,
  plan_name_snapshot text not null,
  service_period_start date not null,
  service_period_end date not null,
  taxable_minor integer not null check (taxable_minor >= 0),
  discount_minor integer not null default 0 check (discount_minor >= 0),
  tax_rate_bps integer not null default 0 check (tax_rate_bps between 0 and 5000),
  tax_minor integer not null default 0 check (tax_minor >= 0),
  total_minor integer not null check (total_minor > 0),
  amount_paid_minor integer not null default 0 check (amount_paid_minor >= 0),
  balance_minor integer not null default 0 check (balance_minor >= 0),
  due_date date not null,
  pdf_path text,
  finalised_at timestamptz,
  cancelled_at timestamptz,
  cancellation_reason text,
  created_by uuid references profiles (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (gym_id, invoice_no),
  check (amount_paid_minor <= total_minor),
  check (balance_minor = total_minor - amount_paid_minor)
);

create table invoice_lines (
  id uuid primary key default gen_random_uuid(),
  invoice_id uuid not null references invoices (id) on delete cascade,
  description text not null,
  period_start date not null,
  period_end date not null,
  amount_minor integer not null check (amount_minor > 0),
  sort_order integer not null default 1
);

create table invoice_adjustments (
  id uuid primary key default gen_random_uuid(),
  gym_id uuid not null references gyms (id) on delete restrict,
  invoice_id uuid not null references invoices (id) on delete restrict,
  adjustment_type invoice_adjustment_type not null,
  amount_minor integer not null check (amount_minor > 0),
  reason text not null,
  approved_by uuid references profiles (id) on delete set null,
  created_at timestamptz not null default now()
);

create table payments (
  id uuid primary key default gen_random_uuid(),
  gym_id uuid not null references gyms (id) on delete restrict,
  member_id uuid not null references members (id) on delete restrict,
  membership_id uuid not null references memberships (id) on delete restrict,
  invoice_id uuid not null references invoices (id) on delete restrict,
  receipt_no text,
  amount_minor integer not null check (amount_minor > 0),
  mode payment_mode not null,
  reference text,
  status payment_status not null default 'paid',
  received_at timestamptz not null,
  notes text,
  recorded_by uuid references profiles (id) on delete set null,
  reversed_at timestamptz,
  reversal_reason text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (mode = 'cash' or reference is not null),
  check (status <> 'reversed' or (reversed_at is not null and reversal_reason is not null))
);

create table payment_allocations (
  id uuid primary key default gen_random_uuid(),
  payment_id uuid not null references payments (id) on delete cascade,
  invoice_id uuid not null references invoices (id) on delete restrict,
  amount_minor integer not null check (amount_minor > 0),
  created_at timestamptz not null default now()
);

create table receipts (
  id uuid primary key default gen_random_uuid(),
  gym_id uuid not null references gyms (id) on delete restrict,
  receipt_no text not null,
  payment_id uuid not null unique references payments (id) on delete restrict,
  member_id uuid not null references members (id) on delete restrict,
  invoice_id uuid references invoices (id) on delete set null,
  amount_minor integer not null check (amount_minor > 0),
  issued_at timestamptz not null,
  pdf_path text,
  created_at timestamptz not null default now(),
  unique (gym_id, receipt_no)
);

create table notification_preferences (
  member_id uuid primary key references members (id) on delete cascade,
  gym_id uuid not null references gyms (id) on delete restrict,
  whatsapp_enabled boolean not null default true,
  email_enabled boolean not null default true,
  service_updates boolean not null default true,
  payment_reminders boolean not null default true,
  rejoining_marketing boolean not null default false,
  paused_until date,
  pause_reason text,
  updated_by uuid references profiles (id) on delete set null,
  updated_at timestamptz not null default now()
);

create table notification_templates (
  id uuid primary key default gen_random_uuid(),
  gym_id uuid not null references gyms (id) on delete restrict,
  channel notification_channel not null,
  template_key notification_category not null,
  name text not null,
  provider_template_name text,
  language text not null default 'en',
  subject text,
  body text not null,
  version integer not null default 1 check (version > 0),
  is_active boolean not null default true,
  approved_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (gym_id, channel, template_key),
  check (channel <> 'email' or subject is not null)
);

create table reminder_rules (
  id uuid primary key default gen_random_uuid(),
  gym_id uuid not null references gyms (id) on delete restrict,
  trigger_key notification_category not null,
  label text not null,
  offset_days integer not null check (offset_days between -60 and 90),
  channel_whatsapp boolean not null default true,
  channel_email boolean not null default true,
  enabled boolean not null default true,
  send_time time not null default '10:00',
  is_marketing boolean not null default false,
  sort_order integer not null default 1,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (gym_id, trigger_key),
  check (channel_whatsapp or channel_email)
);

create table notification_outbox (
  id uuid primary key default gen_random_uuid(),
  gym_id uuid not null references gyms (id) on delete restrict,
  member_id uuid not null references members (id) on delete cascade,
  membership_id uuid references memberships (id) on delete set null,
  category notification_category not null,
  channel notification_channel not null,
  template_key text not null,
  scheduled_at timestamptz not null,
  status notification_status not null default 'scheduled',
  attempts integer not null default 0 check (attempts >= 0),
  max_attempts integer not null default 3 check (max_attempts between 1 and 10),
  next_attempt_at timestamptz,
  provider_message_id text,
  last_error text,
  sent_at timestamptz,
  delivered_at timestamptz,
  cancelled_at timestamptz,
  cancel_reason text,
  cycle_key text not null,
  idempotency_key text not null unique,
  locked_at timestamptz,
  locked_by text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table notification_attempts (
  id uuid primary key default gen_random_uuid(),
  outbox_id uuid not null references notification_outbox (id) on delete cascade,
  provider text not null,
  attempt_number integer not null check (attempt_number > 0),
  attempted_at timestamptz not null default now(),
  result text not null,
  error_code text,
  error_message text,
  provider_message_id text,
  created_at timestamptz not null default now()
);

create table provider_webhook_events (
  id uuid primary key default gen_random_uuid(),
  provider text not null,
  provider_event_id text not null,
  event_type text not null,
  received_at timestamptz not null default now(),
  processed_at timestamptz,
  payload_hash text not null,
  unique (provider, provider_event_id)
);

create table attendance_records (
  id uuid primary key default gen_random_uuid(),
  gym_id uuid not null references gyms (id) on delete restrict,
  staff_id uuid not null references staff_profiles (id) on delete restrict,
  attendance_date date not null,
  check_in_at timestamptz,
  check_out_at timestamptz,
  status attendance_status not null default 'present',
  worked_minutes integer check (worked_minutes is null or worked_minutes >= 0),
  is_corrected boolean not null default false,
  correction_note text,
  notes text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (staff_id, attendance_date),
  check (check_out_at is null or check_in_at is not null),
  check (check_out_at is null or check_out_at >= check_in_at)
);

create table attendance_corrections (
  id uuid primary key default gen_random_uuid(),
  gym_id uuid not null references gyms (id) on delete restrict,
  attendance_id uuid not null references attendance_records (id) on delete cascade,
  old_values jsonb not null,
  new_values jsonb not null,
  reason text not null,
  corrected_by uuid references profiles (id) on delete set null,
  created_at timestamptz not null default now()
);

create table tasks (
  id uuid primary key default gen_random_uuid(),
  gym_id uuid not null references gyms (id) on delete restrict,
  member_id uuid not null references members (id) on delete cascade,
  membership_id uuid references memberships (id) on delete set null,
  assigned_to uuid references profiles (id) on delete set null,
  task_type task_type not null default 'general',
  title text not null,
  description text,
  due_date date not null,
  status task_status not null default 'open',
  priority task_priority not null default 'normal',
  created_by uuid references profiles (id) on delete set null,
  completed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table audit_logs (
  id uuid primary key default gen_random_uuid(),
  gym_id uuid not null references gyms (id) on delete restrict,
  actor_id uuid references profiles (id) on delete set null,
  actor_role user_role,
  action text not null,
  entity_type text not null,
  entity_id uuid,
  reason text,
  context jsonb,
  created_at timestamptz not null default now()
);

create table document_counters (
  gym_id uuid not null references gyms (id) on delete restrict,
  counter_type text not null check (counter_type in ('member', 'invoice', 'receipt', 'staff')),
  period_key text not null,
  last_value bigint not null default 0 check (last_value >= 0),
  primary key (gym_id, counter_type, period_key)
);

create table member_merge_log (
  id uuid primary key default gen_random_uuid(),
  gym_id uuid not null references gyms (id) on delete restrict,
  source_member_id uuid not null,
  target_member_id uuid not null,
  reason text not null,
  merged_by uuid references profiles (id) on delete set null,
  moved_records jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create index members_gym_status_idx on members (gym_id, status);
create index members_gym_phone_idx on members (gym_id, phone);
create index members_gym_name_idx on members (gym_id, lower(full_name));
create index memberships_member_idx on memberships (member_id, end_date desc);
create index memberships_gym_status_idx on memberships (gym_id, status, end_date);
create index memberships_plan_idx on memberships (plan_id);
create index invoices_member_idx on invoices (member_id, invoice_date desc);
create index invoices_gym_status_idx on invoices (gym_id, status, due_date);
create index payments_member_idx on payments (member_id, received_at desc);
create index payments_invoice_idx on payments (invoice_id);
create index receipts_member_idx on receipts (member_id, issued_at desc);
create index health_member_idx on health_declarations (member_id, version desc);
create index outbox_status_idx on notification_outbox (gym_id, status, scheduled_at);
create index outbox_member_idx on notification_outbox (member_id, scheduled_at desc);
create index attempts_outbox_idx on notification_attempts (outbox_id, attempt_number);
create index attendance_date_idx on attendance_records (gym_id, attendance_date);
create index tasks_assignee_idx on tasks (gym_id, assigned_to, status);
create index tasks_member_idx on tasks (member_id, status);
create index audit_gym_created_idx on audit_logs (gym_id, created_at desc);
create index audit_entity_idx on audit_logs (entity_type, entity_id);

create or replace function set_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

create trigger gyms_set_updated_at before update on gyms for each row execute function set_updated_at();
create trigger profiles_set_updated_at before update on profiles for each row execute function set_updated_at();
create trigger staff_profiles_set_updated_at before update on staff_profiles for each row execute function set_updated_at();
create trigger members_set_updated_at before update on members for each row execute function set_updated_at();
create trigger membership_plans_set_updated_at before update on membership_plans for each row execute function set_updated_at();
create trigger memberships_set_updated_at before update on memberships for each row execute function set_updated_at();
create trigger invoices_set_updated_at before update on invoices for each row execute function set_updated_at();
create trigger payments_set_updated_at before update on payments for each row execute function set_updated_at();
create trigger notification_templates_set_updated_at before update on notification_templates for each row execute function set_updated_at();
create trigger reminder_rules_set_updated_at before update on reminder_rules for each row execute function set_updated_at();
create trigger notification_outbox_set_updated_at before update on notification_outbox for each row execute function set_updated_at();
create trigger attendance_records_set_updated_at before update on attendance_records for each row execute function set_updated_at();
create trigger tasks_set_updated_at before update on tasks for each row execute function set_updated_at();

-- Finalised invoices are immutable. Only the cancellation state fields may change.
create or replace function protect_finalised_invoice()
returns trigger
language plpgsql
as $$
begin
  if old.status = 'finalised' and new.status = 'finalised' then
    if new.invoice_no <> old.invoice_no
      or new.membership_id <> old.membership_id
      or new.invoice_date <> old.invoice_date
      or new.total_minor <> old.total_minor
      or new.tax_minor <> old.tax_minor
      or new.taxable_minor <> old.taxable_minor
      or new.service_period_start <> old.service_period_start
      or new.service_period_end <> old.service_period_end
      or new.member_name_snapshot <> old.member_name_snapshot
      or new.plan_name_snapshot <> old.plan_name_snapshot
    then
      raise exception 'Finalised invoices are immutable. Use an adjustment or cancellation.' using errcode = 'check_violation';
    end if;
  end if;
  if old.status = 'cancelled' then
    raise exception 'Cancelled invoices cannot be modified.' using errcode = 'check_violation';
  end if;
  return new;
end;
$$;

create trigger invoices_protect_finalised before update on invoices for each row execute function protect_finalised_invoice();

-- Health declarations are append-only.
create or replace function protect_health_declaration()
returns trigger
language plpgsql
as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'Health declarations are append-only.' using errcode = 'check_violation';
  end if;
  if new.member_id = old.member_id
     and (new.version <> old.version or new.submitted_at <> old.submitted_at) then
    raise exception 'Health declaration identity fields cannot be changed.' using errcode = 'check_violation';
  end if;
  return new;
end;
$$;

create trigger health_protect before update or delete on health_declarations for each row execute function protect_health_declaration();

-- Audit records are append-only.
create or replace function protect_audit_log()
returns trigger
language plpgsql
as $$
begin
  raise exception 'Audit logs are append-only.' using errcode = 'check_violation';
end;
$$;

create trigger audit_protect before update or delete on audit_logs for each row execute function protect_audit_log();

-- ===========================================================================
-- 3. HELPERS
-- ===========================================================================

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
  return (p_start + make_interval(months => greatest(1, p_months)))::date - 1;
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

-- ===========================================================================
-- 4. RPCs BY DOMAIN
-- ===========================================================================


-- ---------------------------------------------------------------------------
-- 4.1 Members
-- (formerly 20260101000300_members.sql)
-- ---------------------------------------------------------------------------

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

-- ---------------------------------------------------------------------------
-- 4.2 Finance: plans, memberships, invoices, payments
-- (formerly 20260101000400_finance.sql)
-- ---------------------------------------------------------------------------

-- Membership, invoice and payment workflows. All financial mutations happen in
-- one transaction. Finalised invoices are never rewritten.

create or replace function membership_json(p_membership memberships, p_include_financial boolean)
returns jsonb
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select jsonb_build_object(
    'id', m.id,
    'gym_id', m.gym_id,
    'member_id', m.member_id,
    'plan_id', m.plan_id,
    'plan_name', m.plan_name_snapshot,
    'start_date', m.start_date,
    'end_date', m.end_date,
    'due_date', m.due_date,
    'price_minor', case when p_include_financial then m.price_minor else 0 end,
    'discount_minor', case when p_include_financial then m.discount_minor else 0 end,
    'tax_minor', case when p_include_financial then m.tax_minor else 0 end,
    'total_minor', case when p_include_financial then m.total_minor else 0 end,
    'status', m.status,
    'freeze_start', m.freeze_start,
    'freeze_end', m.freeze_end,
    'extension_days', m.extension_days,
    'grace_days', m.grace_days,
    'renewed_from_id', m.renewed_from_id,
    'notes', m.notes,
    'created_at', m.created_at,
    'updated_at', m.updated_at,
    'member_name', mem.full_name,
    'member_code', mem.member_code,
    'invoice', case when p_include_financial and inv.id is not null then to_jsonb(inv) else null end,
    'paid_minor', case when p_include_financial then coalesce(inv.amount_paid_minor, 0) else 0 end,
    'outstanding_minor', case when p_include_financial then coalesce(inv.balance_minor, 0) else 0 end,
    'days_remaining', (m.end_date - business_today()),
    'effective_status', effective_membership_status(
      m.start_date, m.end_date, m.grace_days,
      coalesce((g.settings ->> 'expiring_soon_days')::integer, 7),
      m.freeze_start, m.freeze_end, m.status = 'on_hold', m.status = 'cancelled'
    )
  )
  from memberships m
  join members mem on mem.id = m.member_id
  join gyms g on g.id = m.gym_id
  left join lateral (
    select * from invoices i where i.membership_id = m.id and i.status <> 'cancelled' order by i.invoice_date desc limit 1
  ) inv on true
  where mem.id = m.member_id;
$$;

create or replace function plan_save(p_payload jsonb)
returns membership_plans
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_before membership_plans;
  v_plan membership_plans;
  v_id uuid := nullif(p_payload ->> 'id', '')::uuid;
  v_type plan_type := (p_payload ->> 'plan_type')::plan_type;
  v_name text := trim(coalesce(p_payload ->> 'name', ''));
  v_price integer := (p_payload ->> 'price_minor')::integer;
  v_months integer := coalesce((p_payload ->> 'duration_months')::integer, 1);
  v_days integer := nullif(p_payload ->> 'duration_days', '')::integer;
begin
  perform assert_admin();
  if length(v_name) < 2 then perform app_error('VALIDATION', 'Enter a plan name.'); end if;
  if v_price is null or v_price <= 0 then perform app_error('VALIDATION', 'Plan price must be greater than zero.'); end if;
  if v_type = 'custom' and (v_days is null or v_days < 1) then
    perform app_error('VALIDATION', 'Custom plans need a duration in days.');
  end if;
  if v_type <> 'custom' and v_months < 1 then
    perform app_error('VALIDATION', 'Plan duration must be at least one month.');
  end if;
  if v_id is null then
    insert into membership_plans (
      gym_id, name, description, plan_type, duration_months, duration_days,
      price_minor, tax_rate_bps, tax_inclusive, freeze_allowed, max_freeze_days,
      grace_days, is_active, created_by, updated_by
    ) values (
      current_gym_id(), v_name, nullif(trim(p_payload ->> 'description'), ''), v_type,
      case when v_type = 'custom' then 0 else v_months end,
      case when v_type = 'custom' then v_days else null end,
      v_price, coalesce((p_payload ->> 'tax_rate_bps')::integer, 0),
      coalesce((p_payload ->> 'tax_inclusive')::boolean, false),
      coalesce((p_payload ->> 'freeze_allowed')::boolean, false),
      coalesce((p_payload ->> 'max_freeze_days')::integer, 0),
      coalesce((p_payload ->> 'grace_days')::integer, 0),
      coalesce((p_payload ->> 'is_active')::boolean, true),
      auth.uid(), auth.uid()
    ) returning * into v_plan;
    perform write_audit('plan.created', 'membership_plan', v_plan.id, null, jsonb_build_object('name', v_plan.name, 'price_minor', v_plan.price_minor));
  else
    select * into v_before from membership_plans where id = v_id and gym_id = current_gym_id();
    if v_before.id is null then perform app_error('NOT_FOUND', 'Membership plan not found.'); end if;
    update membership_plans set
      name = v_name,
      description = nullif(trim(p_payload ->> 'description'), ''),
      plan_type = v_type,
      duration_months = case when v_type = 'custom' then 0 else v_months end,
      duration_days = case when v_type = 'custom' then v_days else null end,
      price_minor = v_price,
      tax_rate_bps = coalesce((p_payload ->> 'tax_rate_bps')::integer, 0),
      tax_inclusive = coalesce((p_payload ->> 'tax_inclusive')::boolean, false),
      freeze_allowed = coalesce((p_payload ->> 'freeze_allowed')::boolean, false),
      max_freeze_days = coalesce((p_payload ->> 'max_freeze_days')::integer, 0),
      grace_days = coalesce((p_payload ->> 'grace_days')::integer, 0),
      is_active = coalesce((p_payload ->> 'is_active')::boolean, true),
      updated_by = auth.uid()
    where id = v_id returning * into v_plan;
    perform write_audit('plan.updated', 'membership_plan', v_plan.id, null, jsonb_build_object('before', to_jsonb(v_before), 'after', to_jsonb(v_plan)));
  end if;
  return v_plan;
end;
$$;

create or replace function plan_deactivate(p_plan_id uuid, p_reason text)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_plan membership_plans;
begin
  perform assert_admin();
  if length(trim(coalesce(p_reason, ''))) < 5 then perform app_error('VALIDATION', 'Add a short reason for deactivating this plan.'); end if;
  select * into v_plan from membership_plans where id = p_plan_id and gym_id = current_gym_id();
  if v_plan.id is null then perform app_error('NOT_FOUND', 'Membership plan not found.'); end if;
  update membership_plans set is_active = false, updated_by = auth.uid() where id = p_plan_id;
  perform write_audit('plan.deactivated', 'membership_plan', p_plan_id, p_reason, jsonb_build_object('name', v_plan.name));
end;
$$;

create or replace function invoice_finalize(p_membership_id uuid, p_invoice_date date default business_today())
returns invoices
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_membership memberships;
  v_member members;
  v_plan membership_plans;
  v_existing invoices;
  v_invoice invoices;
  v_fy text;
  v_seq bigint;
  v_prefix text;
begin
  perform assert_admin();
  select * into v_membership from memberships where id = p_membership_id and gym_id = current_gym_id();
  if v_membership.id is null then perform app_error('NOT_FOUND', 'Membership not found.'); end if;
  if v_membership.status = 'cancelled' then perform app_error('CONFLICT', 'A cancelled membership cannot be invoiced.'); end if;
  select * into v_existing from invoices where membership_id = p_membership_id and status <> 'cancelled' order by invoice_date desc limit 1;
  if v_existing.id is not null then return v_existing; end if;
  select * into v_member from members where id = v_membership.member_id;
  select * into v_plan from membership_plans where id = v_membership.plan_id;
  select invoice_prefix into v_prefix from gyms where id = v_membership.gym_id;
  v_fy := financial_year_for(p_invoice_date);
  v_seq := next_counter(v_membership.gym_id, 'invoice', v_fy);
  insert into invoices (
    gym_id, member_id, membership_id, invoice_no, financial_year, invoice_date, status,
    member_name_snapshot, member_phone_snapshot, member_address_snapshot, plan_name_snapshot,
    service_period_start, service_period_end, taxable_minor, discount_minor,
    tax_rate_bps, tax_minor, total_minor, amount_paid_minor, balance_minor,
    due_date, finalised_at, created_by
  ) values (
    v_membership.gym_id, v_member.id, v_membership.id,
    v_prefix || '/' || v_fy || '/' || lpad(v_seq::text, 5, '0'),
    v_fy, p_invoice_date, 'finalised',
    v_member.full_name, v_member.phone, v_member.address, v_membership.plan_name_snapshot,
    v_membership.start_date, v_membership.end_date,
    v_membership.total_minor - v_membership.tax_minor, v_membership.discount_minor,
    v_membership.tax_rate_bps, v_membership.tax_minor, v_membership.total_minor, 0, v_membership.total_minor,
    v_membership.due_date, now(), auth.uid()
  ) returning * into v_invoice;
  insert into invoice_lines (invoice_id, description, period_start, period_end, amount_minor, sort_order)
  values (
    v_invoice.id,
    v_membership.plan_name_snapshot || ' membership',
    v_membership.start_date,
    v_membership.end_date,
    v_invoice.taxable_minor,
    1
  );
  perform write_audit('invoice.finalised', 'invoice', v_invoice.id, null, jsonb_build_object(
    'invoice_no', v_invoice.invoice_no,
    'total_minor', v_invoice.total_minor,
    'membership_id', v_membership.id
  ));
  perform queue_notification(v_member.id, v_membership.id, 'invoice_ready', 'whatsapp', now(), v_membership.id::text || ':' || v_invoice.id::text);
  perform queue_notification(v_member.id, v_membership.id, 'invoice_ready', 'email', now(), v_membership.id::text || ':' || v_invoice.id::text);
  return v_invoice;
end;
$$;

create or replace function membership_create(p_payload jsonb)
returns memberships
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_member members;
  v_plan membership_plans;
  v_start date := coalesce(nullif(p_payload ->> 'start_date', '')::date, business_today());
  v_due date;
  v_end date;
  v_discount integer := coalesce((p_payload ->> 'discount_minor')::integer, 0);
  v_totals record;
  v_membership memberships;
begin
  perform assert_admin();
  select * into v_member from members where id = (p_payload ->> 'member_id')::uuid and gym_id = current_gym_id();
  if v_member.id is null then perform app_error('NOT_FOUND', 'Member record not found.'); end if;
  if v_member.status = 'cancelled' then perform app_error('CONFLICT', 'A cancelled member cannot be assigned a membership.'); end if;
  select * into v_plan from membership_plans where id = (p_payload ->> 'plan_id')::uuid and gym_id = current_gym_id();
  if v_plan.id is null then perform app_error('NOT_FOUND', 'Membership plan not found.'); end if;
  if not v_plan.is_active then perform app_error('CONFLICT', 'This membership plan is inactive.'); end if;
  v_end := membership_end_date(v_start, v_plan.duration_months, v_plan.duration_days);
  v_due := coalesce(nullif(p_payload ->> 'due_date', '')::date, v_start);
  if v_due < v_start or v_due > v_end then
    perform app_error('VALIDATION', 'The due date must fall within the membership period.');
  end if;
  if v_discount < 0 or v_discount > v_plan.price_minor then
    perform app_error('VALIDATION', 'Discount cannot exceed the plan price.');
  end if;
  perform assert_no_membership_overlap(v_member.id, v_start, v_end, null);
  select * into v_totals from calc_invoice_totals(v_plan.price_minor, v_discount, v_plan.tax_rate_bps, v_plan.tax_inclusive);
  insert into memberships (
    gym_id, member_id, plan_id, plan_name_snapshot, start_date, end_date, due_date,
    price_minor, discount_minor, tax_minor, tax_rate_bps, tax_inclusive, total_minor,
    status, grace_days, renewed_from_id, notes, created_by, updated_by
  ) values (
    v_member.gym_id, v_member.id, v_plan.id, v_plan.name, v_start, v_end, v_due,
    v_plan.price_minor, v_totals.discount_minor, v_totals.tax_minor, v_plan.tax_rate_bps,
    v_plan.tax_inclusive, v_totals.total_minor,
    case when v_start > business_today() then 'upcoming'::membership_status else 'active'::membership_status end,
    v_plan.grace_days, nullif(p_payload ->> 'renewed_from_id', '')::uuid,
    nullif(trim(p_payload ->> 'notes'), ''), auth.uid(), auth.uid()
  ) returning * into v_membership;
  update members set status = case when status = 'enquiry' then 'active' else status end, updated_by = auth.uid() where id = v_member.id;
  perform write_audit('membership.created', 'membership', v_membership.id, null, jsonb_build_object(
    'member_id', v_member.id,
    'plan_id', v_plan.id,
    'start_date', v_start,
    'end_date', v_end,
    'total_minor', v_totals.total_minor,
    'renewed_from_id', v_membership.renewed_from_id
  ));
  if coalesce((p_payload ->> 'create_invoice')::boolean, true) then
    perform invoice_finalize(v_membership.id, business_today());
  end if;
  select * into v_membership from memberships where id = v_membership.id;
  return v_membership;
end;
$$;

create or replace function membership_renew(p_membership_id uuid, p_payload jsonb)
returns memberships
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_previous memberships;
  v_start date;
begin
  perform assert_admin();
  select * into v_previous from memberships where id = p_membership_id and gym_id = current_gym_id();
  if v_previous.id is null then perform app_error('NOT_FOUND', 'Membership not found.'); end if;
  if v_previous.status = 'cancelled' then perform app_error('CONFLICT', 'A cancelled membership cannot be renewed.'); end if;
  v_start := coalesce(nullif(p_payload ->> 'start_date', '')::date, greatest(v_previous.end_date + 1, business_today()));
  return membership_create(
    (p_payload - 'start_date') || jsonb_build_object(
      'member_id', v_previous.member_id,
      'start_date', v_start,
      'renewed_from_id', v_previous.id
    )
  );
end;
$$;

create or replace function membership_freeze(p_membership_id uuid, p_start date, p_end date, p_reason text)
returns memberships
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_membership memberships;
  v_plan membership_plans;
  v_days integer;
  v_before jsonb;
begin
  perform assert_admin();
  if length(trim(coalesce(p_reason, ''))) < 5 then perform app_error('VALIDATION', 'A reason is required for a freeze.'); end if;
  if p_start is null or p_end is null or p_end < p_start then perform app_error('VALIDATION', 'Enter a valid freeze period.'); end if;
  select * into v_membership from memberships where id = p_membership_id and gym_id = current_gym_id() for update;
  if v_membership.id is null then perform app_error('NOT_FOUND', 'Membership not found.'); end if;
  if v_membership.status in ('cancelled', 'expired') then perform app_error('CONFLICT', 'Only an active or upcoming membership can be frozen.'); end if;
  if p_start < v_membership.start_date or p_start > v_membership.end_date then
    perform app_error('VALIDATION', 'The freeze must start inside the membership period.');
  end if;
  select * into v_plan from membership_plans where id = v_membership.plan_id;
  if not v_plan.freeze_allowed then perform app_error('CONFLICT', 'Freezing is not allowed on this plan.'); end if;
  v_days := (p_end - p_start) + 1;
  if v_days > v_plan.max_freeze_days then
    perform app_error('VALIDATION', 'This plan allows at most ' || v_plan.max_freeze_days || ' freeze days.');
  end if;
  v_before := to_jsonb(v_membership);
  update memberships set
    freeze_start = p_start,
    freeze_end = p_end,
    end_date = end_date + v_days,
    status = 'frozen',
    updated_by = auth.uid()
  where id = p_membership_id returning * into v_membership;
  perform cancel_fee_reminders(p_membership_id, 'Membership freeze applied; reminder schedule recalculated.');
  perform write_audit('membership.frozen', 'membership', p_membership_id, p_reason, jsonb_build_object('before', v_before, 'after', to_jsonb(v_membership), 'freeze_days', v_days));
  return v_membership;
end;
$$;

create or replace function membership_extend(p_membership_id uuid, p_days integer, p_reason text)
returns memberships
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_membership memberships;
  v_before jsonb;
begin
  perform assert_admin();
  if p_days is null or p_days < 1 or p_days > 365 then perform app_error('VALIDATION', 'Enter an extension between 1 and 365 days.'); end if;
  if length(trim(coalesce(p_reason, ''))) < 5 then perform app_error('VALIDATION', 'A reason is required for an extension.'); end if;
  select * into v_membership from memberships where id = p_membership_id and gym_id = current_gym_id() for update;
  if v_membership.id is null then perform app_error('NOT_FOUND', 'Membership not found.'); end if;
  if v_membership.status = 'cancelled' then perform app_error('CONFLICT', 'A cancelled membership cannot be extended.'); end if;
  v_before := to_jsonb(v_membership);
  update memberships set
    end_date = end_date + p_days,
    extension_days = extension_days + p_days,
    updated_by = auth.uid()
  where id = p_membership_id returning * into v_membership;
  perform cancel_fee_reminders(p_membership_id, 'Membership extended; reminder schedule recalculated.');
  perform write_audit('membership.extended', 'membership', p_membership_id, p_reason, jsonb_build_object('before', v_before, 'after', to_jsonb(v_membership), 'extension_days', p_days));
  return v_membership;
end;
$$;

create or replace function membership_set_hold(p_membership_id uuid, p_on_hold boolean, p_reason text)
returns memberships
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_membership memberships;
begin
  perform assert_admin();
  if length(trim(coalesce(p_reason, ''))) < 5 then perform app_error('VALIDATION', 'A reason is required to change a hold.'); end if;
  select * into v_membership from memberships where id = p_membership_id and gym_id = current_gym_id() for update;
  if v_membership.id is null then perform app_error('NOT_FOUND', 'Membership not found.'); end if;
  if v_membership.status = 'cancelled' then perform app_error('CONFLICT', 'A cancelled membership cannot be changed.'); end if;
  update memberships set status = case when p_on_hold then 'on_hold'::membership_status else 'active'::membership_status end, updated_by = auth.uid()
  where id = p_membership_id returning * into v_membership;
  if p_on_hold then
    perform cancel_fee_reminders(p_membership_id, 'Membership placed on hold.');
  end if;
  perform write_audit(case when p_on_hold then 'membership.held' else 'membership.hold_released' end, 'membership', p_membership_id, p_reason, null);
  return v_membership;
end;
$$;

create or replace function membership_list(p_filters jsonb default '{}'::jsonb)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_search text := lower(trim(coalesce(p_filters ->> 'search', '')));
  v_status text := coalesce(p_filters ->> 'status', 'all');
  v_member uuid := nullif(p_filters ->> 'member_id', '')::uuid;
  v_page integer := greatest(1, coalesce((p_filters ->> 'page')::integer, 1));
  v_page_size integer := least(100, greatest(1, coalesce((p_filters ->> 'page_size')::integer, 20)));
  v_rows jsonb;
  v_total integer;
begin
  perform assert_admin();
  with base as (
    select m.*, membership_json(m, true) as payload
    from memberships m
    join members mem on mem.id = m.member_id
    where m.gym_id = current_gym_id()
      and (v_member is null or m.member_id = v_member)
      and (v_search = '' or lower(mem.full_name) like '%' || v_search || '%'
           or lower(mem.member_code) like '%' || v_search || '%'
           or lower(m.plan_name_snapshot) like '%' || v_search || '%')
  ),
  filtered as (
    select * from base
    where v_status = 'all' or (payload ->> 'effective_status') = v_status
  )
  select count(*)::integer into v_total from filtered;
  select coalesce(jsonb_agg(payload order by start_date desc), '[]'::jsonb) into v_rows
  from (
    select payload, start_date from filtered
    order by start_date desc
    limit v_page_size offset (v_page - 1) * v_page_size
  ) paged;
  return jsonb_build_object('rows', v_rows, 'total', v_total, 'page', v_page, 'page_size', v_page_size);
end;
$$;

create or replace function memberships_for_member(p_member_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_role user_role;
  v_member members;
  v_include boolean;
begin
  select role into v_role from user_roles where user_id = auth.uid();
  select * into v_member from members where id = p_member_id and gym_id = current_gym_id();
  if v_member.id is null then perform app_error('NOT_FOUND', 'Member record not found.'); end if;
  if v_role = 'member' and v_member.auth_user_id is distinct from auth.uid() then
    perform app_error('FORBIDDEN', 'You can only view your own membership history.');
  end if;
  v_include := v_role = 'admin' or (v_role = 'member' and v_member.auth_user_id = auth.uid());
  return coalesce((
    select jsonb_agg(membership_json(m, v_include) order by m.start_date desc)
    from memberships m where m.member_id = p_member_id
  ), '[]'::jsonb);
end;
$$;

create or replace function payment_record(p_payload jsonb)
returns payments
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_membership memberships;
  v_member members;
  v_invoice invoices;
  v_payment payments;
  v_amount integer := (p_payload ->> 'amount_minor')::integer;
  v_mode payment_mode := (p_payload ->> 'mode')::payment_mode;
  v_reference text := nullif(trim(p_payload ->> 'reference'), '');
  v_received timestamptz := coalesce(nullif(p_payload ->> 'received_at', '')::timestamptz, now());
  v_receipt_no text;
  v_fy text;
  v_seq bigint;
  v_prefix text;
  v_paid integer;
begin
  perform assert_admin();
  if v_amount is null or v_amount <= 0 then perform app_error('VALIDATION', 'Payment must be a positive amount.'); end if;
  if v_mode <> 'cash' and v_reference is null then
    perform app_error('VALIDATION', 'A transaction or reference ID is required for this payment mode.');
  end if;
  if (v_received at time zone 'Asia/Kolkata')::date > business_today() then
    perform app_error('VALIDATION', 'Payment date cannot be in the future.');
  end if;
  select * into v_membership from memberships where id = (p_payload ->> 'membership_id')::uuid and gym_id = current_gym_id();
  if v_membership.id is null then perform app_error('NOT_FOUND', 'Membership not found.'); end if;
  if v_membership.member_id <> (p_payload ->> 'member_id')::uuid then
    perform app_error('VALIDATION', 'The membership does not belong to this member.');
  end if;
  if v_membership.status = 'cancelled' then perform app_error('CONFLICT', 'A cancelled membership cannot receive payments.'); end if;
  select * into v_invoice from invoices
  where membership_id = v_membership.id and status = 'finalised'
  order by invoice_date desc limit 1 for update;
  if v_invoice.id is null then perform app_error('CONFLICT', 'Issue a membership invoice before recording a payment.'); end if;
  if v_invoice.balance_minor <= 0 then perform app_error('CONFLICT', 'This invoice is already settled.'); end if;
  if v_amount > v_invoice.balance_minor then
    perform app_error('VALIDATION', 'Payment cannot exceed the outstanding balance.');
  end if;
  select * into v_member from members where id = v_membership.member_id;
  select invoice_prefix into v_prefix from gyms where id = v_membership.gym_id;
  v_fy := financial_year_for((v_received at time zone 'Asia/Kolkata')::date);
  v_seq := next_counter(v_membership.gym_id, 'receipt', v_fy);
  v_receipt_no := v_prefix || '/RCP/' || v_fy || '/' || lpad(v_seq::text, 5, '0');

  insert into payments (
    gym_id, member_id, membership_id, invoice_id, receipt_no, amount_minor, mode,
    reference, status, received_at, notes, recorded_by
  ) values (
    v_membership.gym_id, v_member.id, v_membership.id, v_invoice.id, v_receipt_no,
    v_amount, v_mode, v_reference, 'paid', v_received,
    nullif(trim(p_payload ->> 'notes'), ''), auth.uid()
  ) returning * into v_payment;
  insert into payment_allocations (payment_id, invoice_id, amount_minor)
  values (v_payment.id, v_invoice.id, v_amount);
  insert into receipts (gym_id, receipt_no, payment_id, member_id, invoice_id, amount_minor, issued_at)
  values (v_membership.gym_id, v_receipt_no, v_payment.id, v_member.id, v_invoice.id, v_amount, v_received);
  select coalesce(sum(amount_minor), 0)::integer into v_paid
  from payments where invoice_id = v_invoice.id and status = 'paid';
  update invoices
  set amount_paid_minor = least(total_minor, v_paid),
      balance_minor = total_minor - least(total_minor, v_paid)
  where id = v_invoice.id;
  if v_invoice.total_minor - v_paid <= 0 then
    perform cancel_fee_reminders(v_membership.id, 'Payment settled this billing cycle.');
  end if;
  perform queue_notification(v_member.id, v_membership.id, 'payment_receipt', 'whatsapp', now(), v_membership.id::text || ':' || v_payment.id::text);
  perform queue_notification(v_member.id, v_membership.id, 'payment_receipt', 'email', now(), v_membership.id::text || ':' || v_payment.id::text);
  perform write_audit('payment.recorded', 'payment', v_payment.id, null, jsonb_build_object(
    'member_id', v_member.id,
    'invoice_id', v_invoice.id,
    'amount_minor', v_amount,
    'mode', v_mode,
    'receipt_no', v_receipt_no,
    'balance_after', greatest(0, v_invoice.total_minor - v_paid)
  ));
  return v_payment;
end;
$$;

create or replace function payment_reverse(p_payment_id uuid, p_reason text)
returns payments
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_payment payments;
  v_invoice invoices;
  v_paid integer;
  v_member members;
  v_staff profiles;
begin
  perform assert_admin();
  if length(trim(coalesce(p_reason, ''))) < 5 then perform app_error('VALIDATION', 'A reason is required to reverse a payment.'); end if;
  select * into v_payment from payments where id = p_payment_id and gym_id = current_gym_id() for update;
  if v_payment.id is null then perform app_error('NOT_FOUND', 'Payment not found.'); end if;
  if v_payment.status <> 'paid' then perform app_error('CONFLICT', 'Only a completed payment can be reversed.'); end if;
  update payments set status = 'reversed', reversed_at = now(), reversal_reason = trim(p_reason), updated_at = now()
  where id = p_payment_id returning * into v_payment;
  select * into v_invoice from invoices where id = v_payment.invoice_id for update;
  select coalesce(sum(amount_minor), 0)::integer into v_paid
  from payments where invoice_id = v_invoice.id and status = 'paid';
  update invoices
  set amount_paid_minor = least(total_minor, v_paid),
      balance_minor = total_minor - least(total_minor, v_paid)
  where id = v_invoice.id;
  if v_invoice.total_minor - v_paid > 0 then
    select * into v_member from members where id = v_payment.member_id;
    if not exists (
      select 1 from tasks where membership_id = v_invoice.membership_id and task_type = 'payment_follow_up' and status = 'open'
    ) then
      insert into tasks (gym_id, member_id, membership_id, task_type, title, description, due_date, priority, created_by)
      values (
        v_invoice.gym_id, v_payment.member_id, v_invoice.membership_id, 'payment_follow_up',
        'Review reversed payment and outstanding balance',
        'Payment ' || coalesce(v_payment.receipt_no, v_payment.id::text) || ' was reversed. Balance is outstanding again.',
        business_today() + 1, 'high', auth.uid()
      );
    end if;
  end if;
  perform write_audit('payment.reversed', 'payment', p_payment_id, p_reason, jsonb_build_object(
    'amount_minor', v_payment.amount_minor,
    'receipt_no', v_payment.receipt_no,
    'invoice_id', v_payment.invoice_id
  ));
  return v_payment;
end;
$$;

create or replace function invoice_cancel(p_invoice_id uuid, p_reason text)
returns invoices
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_invoice invoices;
begin
  perform assert_admin();
  if length(trim(coalesce(p_reason, ''))) < 5 then perform app_error('VALIDATION', 'A reason is required to cancel an invoice.'); end if;
  select * into v_invoice from invoices where id = p_invoice_id and gym_id = current_gym_id() for update;
  if v_invoice.id is null then perform app_error('NOT_FOUND', 'Invoice not found.'); end if;
  if v_invoice.status <> 'finalised' then perform app_error('CONFLICT', 'Only a finalised invoice can be cancelled.'); end if;
  update invoices set status = 'cancelled', cancelled_at = now(), cancellation_reason = trim(p_reason)
  where id = p_invoice_id returning * into v_invoice;
  perform cancel_fee_reminders(v_invoice.membership_id, 'Invoice cancelled.');
  perform write_audit('invoice.cancelled', 'invoice', p_invoice_id, p_reason, jsonb_build_object(
    'invoice_no', v_invoice.invoice_no,
    'total_minor', v_invoice.total_minor,
    'amount_paid_minor', v_invoice.amount_paid_minor
  ));
  return v_invoice;
end;
$$;

create or replace function payments_list(p_filters jsonb default '{}'::jsonb)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_search text := lower(trim(coalesce(p_filters ->> 'search', '')));
  v_mode text := coalesce(p_filters ->> 'mode', 'all');
  v_status text := coalesce(p_filters ->> 'status', 'all');
  v_from date := nullif(p_filters ->> 'from', '')::date;
  v_to date := nullif(p_filters ->> 'to', '')::date;
  v_page integer := greatest(1, coalesce((p_filters ->> 'page')::integer, 1));
  v_page_size integer := least(100, greatest(1, coalesce((p_filters ->> 'page_size')::integer, 20)));
  v_rows jsonb;
  v_total integer;
begin
  perform assert_admin();
  with base as (
    select p.*, mem.full_name, mem.member_code, ms.plan_name_snapshot, pr.display_name as recorder
    from payments p
    join members mem on mem.id = p.member_id
    join memberships ms on ms.id = p.membership_id
    left join profiles pr on pr.id = p.recorded_by
    where p.gym_id = current_gym_id()
      and (v_mode = 'all' or p.mode::text = v_mode)
      and (v_status = 'all' or p.status::text = v_status)
      and (v_from is null or (p.received_at at time zone 'Asia/Kolkata')::date >= v_from)
      and (v_to is null or (p.received_at at time zone 'Asia/Kolkata')::date <= v_to)
      and (v_search = '' or lower(mem.full_name) like '%' || v_search || '%'
           or lower(mem.member_code) like '%' || v_search || '%'
           or lower(coalesce(p.receipt_no, '')) like '%' || v_search || '%'
           or lower(coalesce(p.reference, '')) like '%' || v_search || '%')
  )
  select count(*)::integer into v_total from base;
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', id, 'gym_id', gym_id, 'member_id', member_id, 'membership_id', membership_id,
    'invoice_id', invoice_id, 'receipt_no', receipt_no, 'amount_minor', amount_minor,
    'mode', mode, 'reference', reference, 'status', status, 'received_at', received_at,
    'notes', notes, 'recorded_by', recorded_by, 'recorded_by_name', recorder,
    'reversed_at', reversed_at, 'reversal_reason', reversal_reason, 'created_at', created_at,
    'member_name', full_name, 'member_code', member_code, 'membership_plan_name', plan_name_snapshot
  ) order by received_at desc), '[]'::jsonb) into v_rows
  from (select * from base order by received_at desc limit v_page_size offset (v_page - 1) * v_page_size) paged;
  return jsonb_build_object('rows', v_rows, 'total', v_total, 'page', v_page, 'page_size', v_page_size);
end;
$$;

create or replace function invoices_list(p_filters jsonb default '{}'::jsonb)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_search text := lower(trim(coalesce(p_filters ->> 'search', '')));
  v_status text := coalesce(p_filters ->> 'status', 'all');
  v_from date := nullif(p_filters ->> 'from', '')::date;
  v_to date := nullif(p_filters ->> 'to', '')::date;
  v_page integer := greatest(1, coalesce((p_filters ->> 'page')::integer, 1));
  v_page_size integer := least(100, greatest(1, coalesce((p_filters ->> 'page_size')::integer, 20)));
  v_rows jsonb;
  v_total integer;
begin
  perform assert_admin();
  with base as (
    select i.*, mem.member_code
    from invoices i join members mem on mem.id = i.member_id
    where i.gym_id = current_gym_id()
      and (v_status = 'all' or i.status::text = v_status)
      and (v_from is null or i.invoice_date >= v_from)
      and (v_to is null or i.invoice_date <= v_to)
      and (v_search = '' or lower(i.invoice_no) like '%' || v_search || '%'
           or lower(i.member_name_snapshot) like '%' || v_search || '%'
           or lower(mem.member_code) like '%' || v_search || '%'
           or lower(i.plan_name_snapshot) like '%' || v_search || '%')
  )
  select count(*)::integer into v_total from base;
  select coalesce(jsonb_agg(to_jsonb(x) order by x.invoice_date desc), '[]'::jsonb) into v_rows
  from (select * from base order by invoice_date desc limit v_page_size offset (v_page - 1) * v_page_size) x;
  return jsonb_build_object('rows', v_rows, 'total', v_total, 'page', v_page, 'page_size', v_page_size);
end;
$$;

-- ---------------------------------------------------------------------------
-- 4.3 Operations: health, staff, attendance, tasks
-- (formerly 20260101000500_ops.sql)
-- ---------------------------------------------------------------------------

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
    'member_code', m.member_code, 'membership_id', t.membership_id,
    'assigned_to', case when v_role = 'member' then null else t.assigned_to end,
    'assignee_name', case when v_role = 'member' then null else p.display_name end, 'task_type', t.task_type, 'title', t.title,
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

-- ---------------------------------------------------------------------------
-- 4.4 Dashboard, member portal, settings
-- (formerly 20260101000600_dashboard_portal.sql)
-- ---------------------------------------------------------------------------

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

-- ---------------------------------------------------------------------------
-- 4.5 Notifications
-- (formerly 20260101000700_notifications.sql)
-- ---------------------------------------------------------------------------

-- Reminder scheduling and the durable notification outbox.
-- Delivery is performed by Edge Functions. The database owns idempotency,
-- opt-outs, retries and status transitions.

create or replace function notifications_list(p_filters jsonb default '{}'::jsonb)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_search text := lower(trim(coalesce(p_filters ->> 'search', '')));
  v_channel text := coalesce(p_filters ->> 'channel', 'all');
  v_status text := coalesce(p_filters ->> 'status', 'all');
  v_category text := coalesce(p_filters ->> 'category', 'all');
  v_from date := nullif(p_filters ->> 'from', '')::date;
  v_to date := nullif(p_filters ->> 'to', '')::date;
  v_page integer := greatest(1, coalesce((p_filters ->> 'page')::integer, 1));
  v_page_size integer := least(100, greatest(1, coalesce((p_filters ->> 'page_size')::integer, 20)));
  v_rows jsonb;
  v_total integer;
begin
  perform assert_admin();
  with base as (
    select o.*, m.full_name, m.member_code
    from notification_outbox o join members m on m.id = o.member_id
    where o.gym_id = current_gym_id()
      and (v_channel = 'all' or o.channel::text = v_channel)
      and (v_status = 'all' or o.status::text = v_status)
      and (v_category = 'all' or o.category::text = v_category)
      and (v_from is null or (o.scheduled_at at time zone 'Asia/Kolkata')::date >= v_from)
      and (v_to is null or (o.scheduled_at at time zone 'Asia/Kolkata')::date <= v_to)
      and (v_search = '' or lower(m.full_name) like '%' || v_search || '%'
           or lower(m.member_code) like '%' || v_search || '%'
           or lower(o.category::text) like '%' || v_search || '%'
           or lower(coalesce(o.last_error, '')) like '%' || v_search || '%')
  )
  select count(*)::integer into v_total from base;
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', id, 'member_id', member_id, 'member_name', full_name, 'member_code', member_code,
    'membership_id', membership_id, 'category', category, 'channel', channel,
    'template_key', template_key, 'scheduled_at', scheduled_at, 'status', status,
    'attempts', attempts, 'max_attempts', max_attempts,
    'provider_message_id', provider_message_id, 'last_error', last_error,
    'sent_at', sent_at, 'delivered_at', delivered_at, 'cancelled_at', cancelled_at,
    'cancel_reason', cancel_reason, 'cycle_key', cycle_key,
    'idempotency_key', idempotency_key, 'created_at', created_at
  ) order by scheduled_at desc), '[]'::jsonb) into v_rows
  from (select * from base order by scheduled_at desc limit v_page_size offset (v_page - 1) * v_page_size) x;
  return jsonb_build_object('rows', v_rows, 'total', v_total, 'page', v_page, 'page_size', v_page_size);
end;
$$;

create or replace function notification_attempts(p_outbox_id uuid)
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
  if not exists (select 1 from notification_outbox where id = p_outbox_id and gym_id = current_gym_id()) then
    perform app_error('NOT_FOUND', 'Notification not found.');
  end if;
  select coalesce(jsonb_agg(to_jsonb(a) order by attempt_number), '[]'::jsonb) into v_rows
  from notification_attempts a where a.outbox_id = p_outbox_id;
  return v_rows;
end;
$$;

create or replace function notification_templates_list()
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
  select coalesce(jsonb_agg(to_jsonb(t) order by template_key, channel), '[]'::jsonb) into v_rows
  from notification_templates t where t.gym_id = current_gym_id();
  return v_rows;
end;
$$;

create or replace function notification_template_save(p_payload jsonb)
returns notification_templates
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_before notification_templates;
  v_template notification_templates;
begin
  perform assert_admin();
  select * into v_before from notification_templates where id = (p_payload ->> 'id')::uuid and gym_id = current_gym_id();
  if v_before.id is null then perform app_error('NOT_FOUND', 'Notification template not found.'); end if;
  if length(trim(coalesce(p_payload ->> 'body', ''))) < 10 then perform app_error('VALIDATION', 'Template body is too short.'); end if;
  if v_before.channel = 'email' and nullif(trim(p_payload ->> 'subject'), '') is null then
    perform app_error('VALIDATION', 'Email templates need a subject line.');
  end if;
  update notification_templates set
    name = coalesce(nullif(trim(p_payload ->> 'name'), ''), name),
    provider_template_name = nullif(trim(p_payload ->> 'provider_template_name'), ''),
    language = coalesce(nullif(trim(p_payload ->> 'language'), ''), language),
    subject = case when channel = 'email' then nullif(trim(p_payload ->> 'subject'), '') else null end,
    body = trim(p_payload ->> 'body'),
    is_active = coalesce((p_payload ->> 'is_active')::boolean, is_active),
    version = version + 1,
    approved_at = case when channel = 'whatsapp' and body is distinct from trim(p_payload ->> 'body') then null else approved_at end,
    updated_at = now()
  where id = v_before.id returning * into v_template;
  perform write_audit('notification.template_updated', 'notification_template', v_template.id, null, jsonb_build_object(
    'before_version', v_before.version,
    'after_version', v_template.version,
    'whatsapp_reapproval_required', v_template.channel = 'whatsapp' and v_template.approved_at is null
  ));
  return v_template;
end;
$$;

create or replace function notification_preferences_get(p_member_id uuid)
returns notification_preferences
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_role user_role;
  v_prefs notification_preferences;
begin
  select role into v_role from user_roles where user_id = auth.uid();
  if v_role not in ('admin', 'staff', 'member') then perform app_error('FORBIDDEN', 'You do not have permission to view these preferences.'); end if;
  if v_role = 'member' and not exists (select 1 from members where id = p_member_id and auth_user_id = auth.uid()) then
    perform app_error('FORBIDDEN', 'You can only view your own notification preferences.');
  end if;
  select * into v_prefs from notification_preferences where member_id = p_member_id and gym_id = current_gym_id();
  if v_prefs.member_id is null then perform app_error('NOT_FOUND', 'Notification preferences not found.'); end if;
  if v_role = 'staff' then
    v_prefs.pause_reason := null;
    v_prefs.rejoining_marketing := false;
  end if;
  return v_prefs;
end;
$$;

create or replace function notification_preferences_save(p_member_id uuid, p_payload jsonb)
returns notification_preferences
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_prefs notification_preferences;
begin
  perform assert_admin();
  if not exists (select 1 from members where id = p_member_id and gym_id = current_gym_id()) then
    perform app_error('NOT_FOUND', 'Member record not found.');
  end if;
  update notification_preferences set
    whatsapp_enabled = coalesce((p_payload ->> 'whatsapp_enabled')::boolean, whatsapp_enabled),
    email_enabled = coalesce((p_payload ->> 'email_enabled')::boolean, email_enabled),
    service_updates = coalesce((p_payload ->> 'service_updates')::boolean, service_updates),
    payment_reminders = coalesce((p_payload ->> 'payment_reminders')::boolean, payment_reminders),
    rejoining_marketing = coalesce((p_payload ->> 'rejoining_marketing')::boolean, rejoining_marketing),
    updated_by = auth.uid(), updated_at = now()
  where member_id = p_member_id returning * into v_prefs;
  perform write_audit('notification.preferences_updated', 'notification_preference', p_member_id, null, p_payload);
  return v_prefs;
end;
$$;

create or replace function notification_pause(p_member_id uuid, p_until date, p_reason text)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  perform assert_admin();
  if p_until < business_today() then perform app_error('VALIDATION', 'The pause end date must be today or later.'); end if;
  if length(trim(coalesce(p_reason, ''))) < 5 then perform app_error('VALIDATION', 'Add a short reason for pausing notifications.'); end if;
  update notification_preferences set paused_until = p_until, pause_reason = trim(p_reason), updated_by = auth.uid()
  where member_id = p_member_id and gym_id = current_gym_id();
  if not found then perform app_error('NOT_FOUND', 'Notification preferences not found.'); end if;
  update notification_outbox set status = 'cancelled', cancelled_at = now(), cancel_reason = 'Notifications paused: ' || trim(p_reason)
  where member_id = p_member_id and status = 'scheduled'
    and category in ('membership_due_4d', 'membership_due_3d', 'membership_due_date', 'membership_overdue', 'membership_expired', 'membership_rejoin_7d', 'membership_rejoin_final');
  perform write_audit('notification.member_paused', 'notification_preference', p_member_id, p_reason, jsonb_build_object('paused_until', p_until));
end;
$$;

create or replace function notification_resume(p_member_id uuid)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  perform assert_admin();
  update notification_preferences set paused_until = null, pause_reason = null, updated_by = auth.uid()
  where member_id = p_member_id and gym_id = current_gym_id();
  if not found then perform app_error('NOT_FOUND', 'Notification preferences not found.'); end if;
  perform write_audit('notification.member_resumed', 'notification_preference', p_member_id, null, null);
end;
$$;

create or replace function reminder_rules_list()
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
  select coalesce(jsonb_agg(to_jsonb(r) order by sort_order), '[]'::jsonb) into v_rows
  from reminder_rules r where r.gym_id = current_gym_id();
  return v_rows;
end;
$$;

create or replace function reminder_rule_save(p_payload jsonb)
returns reminder_rules
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_before reminder_rules;
  v_rule reminder_rules;
begin
  perform assert_admin();
  select * into v_before from reminder_rules where id = (p_payload ->> 'id')::uuid and gym_id = current_gym_id();
  if v_before.id is null then perform app_error('NOT_FOUND', 'Reminder rule not found.'); end if;
  if not coalesce((p_payload ->> 'channel_whatsapp')::boolean, false) and not coalesce((p_payload ->> 'channel_email')::boolean, false) then
    perform app_error('VALIDATION', 'Enable at least one delivery channel for the reminder.');
  end if;
  update reminder_rules set
    label = coalesce(nullif(trim(p_payload ->> 'label'), ''), label),
    offset_days = coalesce((p_payload ->> 'offset_days')::integer, offset_days),
    channel_whatsapp = coalesce((p_payload ->> 'channel_whatsapp')::boolean, channel_whatsapp),
    channel_email = coalesce((p_payload ->> 'channel_email')::boolean, channel_email),
    enabled = coalesce((p_payload ->> 'enabled')::boolean, enabled),
    send_time = coalesce(nullif(p_payload ->> 'send_time', '')::time, send_time),
    is_marketing = coalesce((p_payload ->> 'is_marketing')::boolean, is_marketing),
    sort_order = coalesce((p_payload ->> 'sort_order')::integer, sort_order),
    updated_at = now()
  where id = v_before.id returning * into v_rule;
  perform write_audit('notification.rule_updated', 'reminder_rule', v_rule.id, null, jsonb_build_object('before', to_jsonb(v_before), 'after', to_jsonb(v_rule)));
  return v_rule;
end;
$$;

create or replace function reminder_schedule()
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_today date := business_today();
  v_gym uuid;
  v_membership memberships;
  v_member members;
  v_prefs notification_preferences;
  v_rule reminder_rules;
  v_anchor date;
  v_target date;
  v_outstanding integer;
  v_expiring integer;
  v_queued integer := 0;
  v_cancelled integer := 0;
  v_suppressed integer := 0;
  v_id uuid;
  v_expiry_enabled boolean;
  v_paused boolean;
  v_count integer;
begin
  if not is_service_role() then perform assert_admin(); end if;
  for v_gym in select id from gyms where is_service_role() or id = current_gym_id() loop
    select coalesce((settings ->> 'expiring_soon_days')::integer, 7) into v_expiring from gyms where id = v_gym;

    update notification_outbox o
    set status = 'cancelled', cancelled_at = now(),
        cancel_reason = 'Billing cycle settled, cancelled or no longer active.'
    from memberships m
    where o.membership_id = m.id
      and o.gym_id = v_gym
      and o.status = 'scheduled'
      and o.category in ('membership_due_4d', 'membership_due_3d', 'membership_due_date', 'membership_overdue', 'membership_expired', 'membership_rejoin_7d', 'membership_rejoin_final')
      and (
        m.status in ('cancelled', 'frozen', 'on_hold', 'upcoming')
        or not exists (select 1 from invoices i where i.membership_id = m.id and i.status = 'finalised' and i.balance_minor > 0)
        or not exists (select 1 from members mem where mem.id = m.member_id and mem.status not in ('cancelled', 'enquiry'))
      );
    get diagnostics v_count = row_count;
    v_cancelled := v_cancelled + v_count;

    select exists (select 1 from reminder_rules where gym_id = v_gym and trigger_key = 'membership_expired' and enabled) into v_expiry_enabled;

    for v_membership in
      select m.* from memberships m
      join members mem on mem.id = m.member_id
      where m.gym_id = v_gym
        and m.status not in ('cancelled', 'frozen', 'on_hold', 'upcoming')
        and mem.status not in ('cancelled', 'enquiry')
      order by m.end_date
    loop
      select * into v_member from members where id = v_membership.member_id;
      select * into v_prefs from notification_preferences where member_id = v_membership.member_id;
      if v_prefs.member_id is null then continue; end if;
      v_paused := v_prefs.paused_until is not null and v_prefs.paused_until >= v_today;
      select coalesce(sum(balance_minor), 0)::integer into v_outstanding
      from invoices where membership_id = v_membership.id and status = 'finalised';

      for v_rule in select * from reminder_rules where gym_id = v_gym and enabled order by sort_order loop
        v_anchor := case when v_rule.trigger_key in ('membership_expired', 'membership_rejoin_7d', 'membership_rejoin_final')
          then v_membership.end_date else v_membership.due_date end;
        v_target := v_anchor + v_rule.offset_days;
        if v_target <> v_today then continue; end if;
        if v_rule.trigger_key = 'membership_due_date' and v_expiry_enabled and v_membership.due_date = v_membership.end_date then continue; end if;
        if v_outstanding <= 0 then continue; end if;
        if v_rule.offset_days < 0 and v_today > v_membership.end_date then continue; end if;
        if v_rule.is_marketing and not v_prefs.rejoining_marketing then continue; end if;
        if v_paused then continue; end if;
        if v_rule.trigger_key in ('membership_expired', 'welcome', 'renewal_confirmed') and not v_prefs.service_updates then
          v_suppressed := v_suppressed + 1; continue;
        end if;
        if v_rule.trigger_key not in ('membership_expired', 'welcome', 'renewal_confirmed', 'membership_rejoin_7d', 'membership_rejoin_final')
           and not v_prefs.payment_reminders then
          v_suppressed := v_suppressed + 1; continue;
        end if;
        if v_rule.channel_whatsapp and v_prefs.whatsapp_enabled and v_member.phone is not null then
          v_id := queue_notification(
            v_member.id, v_membership.id, v_rule.trigger_key, 'whatsapp',
            (v_today + v_rule.send_time) at time zone 'Asia/Kolkata',
            v_membership.id::text || ':' || v_membership.end_date::text
          );
          if v_id is not null then v_queued := v_queued + 1; else v_suppressed := v_suppressed + 1; end if;
        end if;
        if v_rule.channel_email and v_prefs.email_enabled and v_member.email is not null then
          v_id := queue_notification(
            v_member.id, v_membership.id, v_rule.trigger_key, 'email',
            (v_today + v_rule.send_time) at time zone 'Asia/Kolkata',
            v_membership.id::text || ':' || v_membership.end_date::text
          );
          if v_id is not null then v_queued := v_queued + 1; else v_suppressed := v_suppressed + 1; end if;
        end if;
      end loop;
    end loop;

    insert into audit_logs (gym_id, actor_id, actor_role, action, entity_type, context)
    values (v_gym, auth.uid(), case when auth.uid() is null then null else current_role_name() end,
      'notification.scheduler_run', 'notification_outbox',
      jsonb_build_object('queued', v_queued, 'cancelled', v_cancelled, 'suppressed', v_suppressed, 'business_date', v_today));
  end loop;
  return jsonb_build_object('queued', v_queued, 'cancelled', v_cancelled, 'suppressed', v_suppressed);
end;
$$;

create or replace function notification_claim_due(p_limit integer default 20)
returns setof notification_outbox
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if not (is_service_role() or is_admin()) then
    perform app_error('FORBIDDEN', 'Only the reminder worker can claim notifications.');
  end if;
  return query
  with due as (
    select id from notification_outbox
    where status = 'scheduled'
      and scheduled_at <= now()
      and (next_attempt_at is null or next_attempt_at <= now())
    order by scheduled_at
    limit greatest(1, least(100, p_limit))
    for update skip locked
  )
  update notification_outbox o
  set status = 'processing', locked_at = now(), locked_by = coalesce(auth.uid()::text, 'service')
  from due
  where o.id = due.id
  returning o.*;
end;
$$;

create or replace function notification_complete(
  p_outbox_id uuid,
  p_result text,
  p_provider text default 'unknown',
  p_provider_message_id text default null,
  p_error_code text default null,
  p_error_message text default null
)
returns notification_outbox
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_outbox notification_outbox;
  v_attempt integer;
  v_backoff integer;
begin
  if not (is_service_role() or is_admin()) then
    perform app_error('FORBIDDEN', 'Only the reminder worker can complete notifications.');
  end if;
  select * into v_outbox from notification_outbox where id = p_outbox_id for update;
  if v_outbox.id is null then perform app_error('NOT_FOUND', 'Notification not found.'); end if;
  if v_outbox.status not in ('processing', 'scheduled') then
    perform app_error('CONFLICT', 'This notification is no longer awaiting delivery.');
  end if;
  v_attempt := v_outbox.attempts + 1;
  insert into notification_attempts (outbox_id, provider, attempt_number, result, error_code, error_message, provider_message_id)
  values (p_outbox_id, p_provider, v_attempt, p_result, p_error_code, p_error_message, p_provider_message_id);

  if p_result in ('sent', 'delivered') then
    update notification_outbox set
      status = case when p_result = 'delivered' then 'delivered'::notification_status else 'sent'::notification_status end,
      attempts = v_attempt, provider_message_id = p_provider_message_id,
      sent_at = now(), delivered_at = case when p_result = 'delivered' then now() else delivered_at end,
      last_error = null, locked_at = null, locked_by = null
    where id = p_outbox_id returning * into v_outbox;
  elsif p_result = 'suppressed' then
    update notification_outbox set
      status = 'suppressed', attempts = v_attempt, last_error = coalesce(p_error_message, 'Suppressed by preference or membership state.'),
      locked_at = null, locked_by = null
    where id = p_outbox_id returning * into v_outbox;
  else
    if p_error_code in ('PERMANENT', 'AMBIGUOUS') then
      update notification_outbox set
        status = 'failed', attempts = v_attempt, last_error = coalesce(p_error_message, 'Provider error'),
        locked_at = null, locked_by = null
      where id = p_outbox_id returning * into v_outbox;
    elsif v_attempt < v_outbox.max_attempts then
      v_backoff := least(3600, 60 * power(2, greatest(0, v_attempt - 1))::integer);
      update notification_outbox set
        status = 'scheduled', attempts = v_attempt, last_error = coalesce(p_error_message, 'Provider error'),
        next_attempt_at = now() + make_interval(secs => v_backoff),
        locked_at = null, locked_by = null
      where id = p_outbox_id returning * into v_outbox;
    else
      update notification_outbox set
        status = 'failed', attempts = v_attempt, last_error = coalesce(p_error_message, 'Provider error'),
        locked_at = null, locked_by = null
      where id = p_outbox_id returning * into v_outbox;
    end if;
  end if;
  return v_outbox;
end;
$$;

create or replace function notification_retry(p_outbox_id uuid)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_outbox notification_outbox;
begin
  perform assert_admin();
  select * into v_outbox from notification_outbox where id = p_outbox_id and gym_id = current_gym_id() for update;
  if v_outbox.id is null then perform app_error('NOT_FOUND', 'Notification not found.'); end if;
  if v_outbox.status <> 'failed' then perform app_error('CONFLICT', 'Only a failed notification can be retried.'); end if;
  if v_outbox.attempts >= v_outbox.max_attempts then
    perform app_error('CONFLICT', 'This notification has reached its maximum retry count.');
  end if;
  update notification_outbox set status = 'scheduled', scheduled_at = now(), next_attempt_at = null, last_error = null, cancel_reason = null
  where id = p_outbox_id;
  perform write_audit('notification.retry_queued', 'notification_outbox', p_outbox_id, null, jsonb_build_object('attempts', v_outbox.attempts, 'max_attempts', v_outbox.max_attempts));
end;
$$;

create or replace function notification_cancel(p_outbox_id uuid, p_reason text)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_outbox notification_outbox;
begin
  perform assert_admin();
  if length(trim(coalesce(p_reason, ''))) < 5 then perform app_error('VALIDATION', 'Add a short reason for cancelling this notification.'); end if;
  select * into v_outbox from notification_outbox where id = p_outbox_id and gym_id = current_gym_id() for update;
  if v_outbox.id is null then perform app_error('NOT_FOUND', 'Notification not found.'); end if;
  if v_outbox.status <> 'scheduled' then perform app_error('CONFLICT', 'Only a scheduled notification can be cancelled.'); end if;
  update notification_outbox set status = 'cancelled', cancelled_at = now(), cancel_reason = trim(p_reason) where id = p_outbox_id;
  perform write_audit('notification.cancelled', 'notification_outbox', p_outbox_id, p_reason, jsonb_build_object('channel', v_outbox.channel, 'category', v_outbox.category, 'member_id', v_outbox.member_id));
end;
$$;

create or replace function notification_webhook_update(
  p_provider text,
  p_event_id text,
  p_event_type text,
  p_payload_hash text,
  p_provider_message_id text,
  p_status text
)
returns boolean
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_inserted integer;
begin
  if not is_service_role() then perform app_error('FORBIDDEN', 'Webhook processing is restricted to the provider worker.'); end if;
  insert into provider_webhook_events (provider, provider_event_id, event_type, payload_hash, processed_at)
  values (p_provider, p_event_id, p_event_type, p_payload_hash, now())
  on conflict (provider, provider_event_id) do nothing;
  get diagnostics v_inserted = row_count;
  if v_inserted > 0 then
    if p_status = 'delivered' then
      update notification_outbox set status = 'delivered', delivered_at = now()
      where provider_message_id = p_provider_message_id and status in ('sent', 'delivered');
    elsif p_status = 'failed' then
      update notification_outbox set status = 'failed', last_error = 'Provider reported delivery failure.'
      where provider_message_id = p_provider_message_id and status in ('sent', 'delivered');
    end if;
  end if;
  return v_inserted > 0;
end;
$$;

-- ---------------------------------------------------------------------------
-- 4.6 Reports
-- (formerly 20260101000800_reports.sql)
-- ---------------------------------------------------------------------------

-- Authorised report generation. Every report is produced server-side so the
-- caller cannot widen the data scope by changing the client.

create or replace function report_run(p_type text, p_filters jsonb default '{}'::jsonb)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_gym uuid;
  v_today date := business_today();
  v_from date := nullif(p_filters ->> 'from', '')::date;
  v_to date := nullif(p_filters ->> 'to', '')::date;
  v_status text := coalesce(p_filters ->> 'status', 'all');
  v_plan uuid := nullif(p_filters ->> 'plan_id', '')::uuid;
  v_mode text := coalesce(p_filters ->> 'mode', 'all');
  v_staff uuid := nullif(p_filters ->> 'staff_id', '')::uuid;
  v_month text := nullif(p_filters ->> 'month', '');
  v_rows jsonb;
  v_columns jsonb;
  v_totals jsonb;
  v_expiring integer;
  v_title text;
begin
  perform assert_admin();
  v_gym := current_gym_id();
  select coalesce((settings ->> 'expiring_soon_days')::integer, 7) into v_expiring from gyms where id = v_gym;

  if p_type = 'member_register' then
    v_title := 'Member register';
    v_columns := jsonb_build_array(
      jsonb_build_object('key','member_code','label','Member code','format','text'),
      jsonb_build_object('key','full_name','label','Member','format','text'),
      jsonb_build_object('key','phone','label','Phone','format','text'),
      jsonb_build_object('key','email','label','Email','format','text'),
      jsonb_build_object('key','joined_on','label','Joined','format','date'),
      jsonb_build_object('key','status','label','Status','format','status'),
      jsonb_build_object('key','plan_name','label','Current plan','format','text'),
      jsonb_build_object('key','membership_end','label','Expires','format','date'),
      jsonb_build_object('key','emergency_contact','label','Emergency contact','format','text')
    );
    select coalesce(jsonb_agg(jsonb_build_object(
      'member_code', m.member_code, 'full_name', m.full_name, 'phone', m.phone, 'email', m.email,
      'joined_on', m.joined_on, 'status', derive_member_status(m.id),
      'plan_name', cur.plan_name_snapshot, 'membership_end', cur.end_date,
      'emergency_contact', m.emergency_contact_name || ' · ' || m.emergency_contact_phone
    ) order by m.joined_on desc), '[]'::jsonb) into v_rows
    from members m
    left join lateral (select * from memberships mm where mm.member_id = m.id and mm.status <> 'cancelled' order by mm.end_date desc limit 1) cur on true
    where m.gym_id = v_gym and m.merged_into_member_id is null
      and (v_from is null or m.joined_on >= v_from) and (v_to is null or m.joined_on <= v_to)
      and (v_status = 'all' or derive_member_status(m.id)::text = v_status);
    v_totals := jsonb_build_array(jsonb_build_object('label','Members','value', jsonb_array_length(v_rows)::text));

  elsif p_type in ('active_members', 'expiring_members', 'expired_members') then
    v_title := case p_type when 'active_members' then 'Active members' when 'expiring_members' then 'Expiring memberships' else 'Expired memberships' end;
    v_columns := jsonb_build_array(
      jsonb_build_object('key','member_code','label','Member code','format','text'),
      jsonb_build_object('key','full_name','label','Member','format','text'),
      jsonb_build_object('key','phone','label','Phone','format','text'),
      jsonb_build_object('key','plan_name','label','Plan','format','text'),
      jsonb_build_object('key','start_date','label','Started','format','date'),
      jsonb_build_object('key','end_date','label','Expires','format','date'),
      jsonb_build_object('key','days_remaining','label','Days left','format','text'),
      jsonb_build_object('key','status','label','Status','format','status'),
      jsonb_build_object('key','outstanding_minor','label','Outstanding','format','money')
    );
    select coalesce(jsonb_agg(jsonb_build_object(
      'member_code', m.member_code, 'full_name', m.full_name, 'phone', m.phone,
      'plan_name', x.plan_name_snapshot, 'start_date', x.start_date, 'end_date', x.end_date,
      'days_remaining', x.end_date - v_today,
      'status', x.eff, 'outstanding_minor', coalesce(inv.balance_minor, 0)
    ) order by x.end_date), '[]'::jsonb) into v_rows
    from members m
    join lateral (
      select mm.*, effective_membership_status(mm.start_date, mm.end_date, mm.grace_days, v_expiring, mm.freeze_start, mm.freeze_end, mm.status = 'on_hold', mm.status = 'cancelled') as eff
      from memberships mm where mm.member_id = m.id and mm.status <> 'cancelled' order by mm.end_date desc limit 1
    ) x on true
    left join lateral (select * from invoices i where i.membership_id = x.id and i.status = 'finalised' order by i.invoice_date desc limit 1) inv on true
    where m.gym_id = v_gym and m.merged_into_member_id is null and m.status <> 'cancelled'
      and (v_plan is null or x.plan_id = v_plan)
      and case p_type
        when 'active_members' then x.eff in ('active', 'expiring_soon', 'frozen')
        when 'expiring_members' then x.eff = 'expiring_soon' or ((x.end_date - v_today) between 0 and v_expiring and x.eff not in ('expired','cancelled'))
        else x.eff = 'expired'
      end
      and (v_from is null or x.end_date >= v_from) and (v_to is null or x.end_date <= v_to);
    v_totals := jsonb_build_array(
      jsonb_build_object('label','Memberships','value', jsonb_array_length(v_rows)::text),
      jsonb_build_object('label','Outstanding','value', to_char(coalesce((select sum((r ->> 'outstanding_minor')::integer) from jsonb_array_elements(v_rows) r), 0) / 100.0, 'FM999999990.00'))
    );

  elsif p_type = 'plans' then
    v_title := 'Membership plans';
    v_columns := jsonb_build_array(
      jsonb_build_object('key','name','label','Plan','format','text'),
      jsonb_build_object('key','plan_type','label','Type','format','text'),
      jsonb_build_object('key','duration_months','label','Months','format','text'),
      jsonb_build_object('key','duration_days','label','Days','format','text'),
      jsonb_build_object('key','price_minor','label','Price','format','money'),
      jsonb_build_object('key','tax_rate_bps','label','Tax rate (bps)','format','text'),
      jsonb_build_object('key','active_members','label','Active members','format','text'),
      jsonb_build_object('key','is_active','label','Status','format','text')
    );
    select coalesce(jsonb_agg(jsonb_build_object(
      'name', p.name, 'plan_type', p.plan_type, 'duration_months', p.duration_months,
      'duration_days', p.duration_days, 'price_minor', p.price_minor, 'tax_rate_bps', p.tax_rate_bps,
      'active_members', (select count(*) from memberships m where m.plan_id = p.id and m.status <> 'cancelled'
        and effective_membership_status(m.start_date, m.end_date, m.grace_days, v_expiring, m.freeze_start, m.freeze_end, m.status = 'on_hold', false) in ('active','expiring_soon','frozen')),
      'is_active', case when p.is_active then 'Active' else 'Inactive' end
    ) order by p.price_minor), '[]'::jsonb) into v_rows
    from membership_plans p where p.gym_id = v_gym;
    v_totals := jsonb_build_array(jsonb_build_object('label','Plans','value', jsonb_array_length(v_rows)::text));

  elsif p_type = 'fee_collection' then
    v_title := 'Fee collection';
    v_columns := jsonb_build_array(
      jsonb_build_object('key','received_on','label','Received','format','datetime'),
      jsonb_build_object('key','receipt_no','label','Receipt','format','text'),
      jsonb_build_object('key','member_code','label','Member code','format','text'),
      jsonb_build_object('key','member_name','label','Member','format','text'),
      jsonb_build_object('key','plan_name','label','Plan','format','text'),
      jsonb_build_object('key','mode','label','Mode','format','text'),
      jsonb_build_object('key','reference','label','Reference','format','text'),
      jsonb_build_object('key','amount_minor','label','Amount','format','money'),
      jsonb_build_object('key','recorded_by','label','Recorded by','format','text')
    );
    select coalesce(jsonb_agg(jsonb_build_object(
      'received_on', p.received_at, 'receipt_no', p.receipt_no, 'member_code', m.member_code,
      'member_name', m.full_name, 'plan_name', ms.plan_name_snapshot, 'mode', p.mode,
      'reference', p.reference, 'amount_minor', p.amount_minor, 'recorded_by', pr.display_name
    ) order by p.received_at desc), '[]'::jsonb) into v_rows
    from payments p
    join members m on m.id = p.member_id
    join memberships ms on ms.id = p.membership_id
    left join profiles pr on pr.id = p.recorded_by
    where p.gym_id = v_gym and p.status = 'paid'
      and (v_from is null or (p.received_at at time zone 'Asia/Kolkata')::date >= v_from)
      and (v_to is null or (p.received_at at time zone 'Asia/Kolkata')::date <= v_to);
    v_totals := jsonb_build_array(
      jsonb_build_object('label','Payments','value', jsonb_array_length(v_rows)::text),
      jsonb_build_object('label','Collected','value', to_char(coalesce((select sum((r ->> 'amount_minor')::integer) from jsonb_array_elements(v_rows) r), 0) / 100.0, 'FM999999990.00'))
    );

  elsif p_type = 'outstanding_fees' then
    v_title := 'Outstanding fees';
    v_columns := jsonb_build_array(
      jsonb_build_object('key','invoice_no','label','Invoice','format','text'),
      jsonb_build_object('key','member_code','label','Member code','format','text'),
      jsonb_build_object('key','member_name','label','Member','format','text'),
      jsonb_build_object('key','phone','label','Phone','format','text'),
      jsonb_build_object('key','plan_name','label','Plan','format','text'),
      jsonb_build_object('key','due_date','label','Due','format','date'),
      jsonb_build_object('key','total_minor','label','Invoiced','format','money'),
      jsonb_build_object('key','paid_minor','label','Paid','format','money'),
      jsonb_build_object('key','balance_minor','label','Balance','format','money'),
      jsonb_build_object('key','days_overdue','label','Days overdue','format','text')
    );
    select coalesce(jsonb_agg(jsonb_build_object(
      'invoice_no', i.invoice_no, 'member_code', m.member_code, 'member_name', i.member_name_snapshot,
      'phone', i.member_phone_snapshot, 'plan_name', i.plan_name_snapshot, 'due_date', i.due_date,
      'total_minor', i.total_minor, 'paid_minor', i.amount_paid_minor, 'balance_minor', i.balance_minor,
      'days_overdue', greatest(0, v_today - i.due_date)
    ) order by i.due_date), '[]'::jsonb) into v_rows
    from invoices i join members m on m.id = i.member_id
    where i.gym_id = v_gym and i.status = 'finalised' and i.balance_minor > 0
      and (v_from is null or i.due_date >= v_from) and (v_to is null or i.due_date <= v_to);
    v_totals := jsonb_build_array(
      jsonb_build_object('label','Unpaid invoices','value', jsonb_array_length(v_rows)::text),
      jsonb_build_object('label','Outstanding','value', to_char(coalesce((select sum((r ->> 'balance_minor')::integer) from jsonb_array_elements(v_rows) r), 0) / 100.0, 'FM999999990.00'))
    );

  elsif p_type = 'payment_history' then
    v_title := 'Payment history';
    v_columns := jsonb_build_array(
      jsonb_build_object('key','received_on','label','Received','format','datetime'),
      jsonb_build_object('key','receipt_no','label','Receipt','format','text'),
      jsonb_build_object('key','member_code','label','Member code','format','text'),
      jsonb_build_object('key','member_name','label','Member','format','text'),
      jsonb_build_object('key','amount_minor','label','Amount','format','money'),
      jsonb_build_object('key','mode','label','Mode','format','text'),
      jsonb_build_object('key','status','label','Status','format','status'),
      jsonb_build_object('key','reference','label','Reference','format','text'),
      jsonb_build_object('key','reversed_at','label','Reversed','format','datetime'),
      jsonb_build_object('key','reversal_reason','label','Reversal reason','format','text')
    );
    select coalesce(jsonb_agg(jsonb_build_object(
      'received_on', p.received_at, 'receipt_no', p.receipt_no, 'member_code', m.member_code,
      'member_name', m.full_name, 'amount_minor', p.amount_minor, 'mode', p.mode, 'status', p.status,
      'reference', p.reference, 'reversed_at', p.reversed_at, 'reversal_reason', p.reversal_reason
    ) order by p.received_at desc), '[]'::jsonb) into v_rows
    from payments p join members m on m.id = p.member_id
    where p.gym_id = v_gym
      and (v_from is null or (p.received_at at time zone 'Asia/Kolkata')::date >= v_from)
      and (v_to is null or (p.received_at at time zone 'Asia/Kolkata')::date <= v_to)
      and (v_mode = 'all' or p.mode::text = v_mode);
    v_totals := jsonb_build_array(
      jsonb_build_object('label','Payments','value', jsonb_array_length(v_rows)::text),
      jsonb_build_object('label','Net collected','value', to_char(coalesce((select sum((r ->> 'amount_minor')::integer) from jsonb_array_elements(v_rows) r where (r ->> 'status') = 'paid'), 0) / 100.0, 'FM999999990.00'))
    );

  elsif p_type = 'invoice_register' then
    v_title := 'Invoice register';
    v_columns := jsonb_build_array(
      jsonb_build_object('key','invoice_no','label','Invoice','format','text'),
      jsonb_build_object('key','invoice_date','label','Date','format','date'),
      jsonb_build_object('key','member_code','label','Member code','format','text'),
      jsonb_build_object('key','member_name','label','Member','format','text'),
      jsonb_build_object('key','plan_name','label','Plan','format','text'),
      jsonb_build_object('key','service_period','label','Service period','format','text'),
      jsonb_build_object('key','status','label','Status','format','status'),
      jsonb_build_object('key','total_minor','label','Total','format','money'),
      jsonb_build_object('key','paid_minor','label','Paid','format','money'),
      jsonb_build_object('key','balance_minor','label','Balance','format','money')
    );
    select coalesce(jsonb_agg(jsonb_build_object(
      'invoice_no', i.invoice_no, 'invoice_date', i.invoice_date, 'member_code', m.member_code,
      'member_name', i.member_name_snapshot, 'plan_name', i.plan_name_snapshot,
      'service_period', to_char(i.service_period_start, 'DD Mon YYYY') || ' – ' || to_char(i.service_period_end, 'DD Mon YYYY'),
      'status', i.status, 'total_minor', i.total_minor, 'paid_minor', i.amount_paid_minor, 'balance_minor', i.balance_minor
    ) order by i.invoice_date desc), '[]'::jsonb) into v_rows
    from invoices i join members m on m.id = i.member_id
    where i.gym_id = v_gym
      and (v_from is null or i.invoice_date >= v_from) and (v_to is null or i.invoice_date <= v_to)
      and (v_status = 'all' or i.status::text = v_status);
    v_totals := jsonb_build_array(
      jsonb_build_object('label','Invoices','value', jsonb_array_length(v_rows)::text),
      jsonb_build_object('label','Finalised value','value', to_char(coalesce((select sum((r ->> 'total_minor')::integer) from jsonb_array_elements(v_rows) r where (r ->> 'status') <> 'cancelled'), 0) / 100.0, 'FM999999990.00'))
    );

  elsif p_type = 'refunds_adjustments' then
    v_title := 'Refunds & adjustments';
    v_columns := jsonb_build_array(
      jsonb_build_object('key','receipt_no','label','Receipt','format','text'),
      jsonb_build_object('key','member_name','label','Member','format','text'),
      jsonb_build_object('key','amount_minor','label','Amount','format','money'),
      jsonb_build_object('key','received_on','label','Originally received','format','datetime'),
      jsonb_build_object('key','reversed_at','label','Reversed','format','datetime'),
      jsonb_build_object('key','reason','label','Reason','format','text'),
      jsonb_build_object('key','recorded_by','label','Recorded by','format','text')
    );
    select coalesce(jsonb_agg(jsonb_build_object(
      'receipt_no', p.receipt_no, 'member_name', m.full_name, 'amount_minor', p.amount_minor,
      'received_on', p.received_at, 'reversed_at', p.reversed_at, 'reason', p.reversal_reason,
      'recorded_by', pr.display_name
    ) order by p.reversed_at desc), '[]'::jsonb) into v_rows
    from payments p join members m on m.id = p.member_id left join profiles pr on pr.id = p.recorded_by
    where p.gym_id = v_gym and p.status = 'reversed'
      and (v_from is null or (p.reversed_at at time zone 'Asia/Kolkata')::date >= v_from)
      and (v_to is null or (p.reversed_at at time zone 'Asia/Kolkata')::date <= v_to);
    v_totals := jsonb_build_array(
      jsonb_build_object('label','Reversals','value', jsonb_array_length(v_rows)::text),
      jsonb_build_object('label','Value reversed','value', to_char(coalesce((select sum((r ->> 'amount_minor')::integer) from jsonb_array_elements(v_rows) r), 0) / 100.0, 'FM999999990.00'))
    );

  elsif p_type = 'staff_attendance' then
    v_title := 'Staff attendance';
    v_columns := jsonb_build_array(
      jsonb_build_object('key','attendance_date','label','Date','format','date'),
      jsonb_build_object('key','staff_code','label','Staff code','format','text'),
      jsonb_build_object('key','staff_name','label','Staff','format','text'),
      jsonb_build_object('key','status','label','Status','format','status'),
      jsonb_build_object('key','check_in_at','label','Check in','format','datetime'),
      jsonb_build_object('key','check_out_at','label','Check out','format','datetime'),
      jsonb_build_object('key','worked_minutes','label','Minutes','format','text'),
      jsonb_build_object('key','corrected','label','Corrected','format','text'),
      jsonb_build_object('key','note','label','Correction note','format','text')
    );
    select coalesce(jsonb_agg(jsonb_build_object(
      'attendance_date', a.attendance_date, 'staff_code', s.staff_code, 'staff_name', s.full_name,
      'status', a.status, 'check_in_at', a.check_in_at, 'check_out_at', a.check_out_at,
      'worked_minutes', a.worked_minutes, 'corrected', case when a.is_corrected then 'Yes' else 'No' end,
      'note', a.correction_note
    ) order by a.attendance_date desc), '[]'::jsonb) into v_rows
    from attendance_records a join staff_profiles s on s.id = a.staff_id
    where a.gym_id = v_gym
      and (v_from is null or a.attendance_date >= v_from) and (v_to is null or a.attendance_date <= v_to)
      and (v_staff is null or a.staff_id = v_staff);
    v_totals := jsonb_build_array(
      jsonb_build_object('label','Records','value', jsonb_array_length(v_rows)::text),
      jsonb_build_object('label','Present records','value', (select count(*) from jsonb_array_elements(v_rows) r where (r ->> 'status') in ('present','late','half_day'))::text)
    );

  elsif p_type = 'notification_history' then
    v_title := 'Notification history';
    v_columns := jsonb_build_array(
      jsonb_build_object('key','scheduled_at','label','Scheduled','format','datetime'),
      jsonb_build_object('key','member_code','label','Member code','format','text'),
      jsonb_build_object('key','member_name','label','Member','format','text'),
      jsonb_build_object('key','channel','label','Channel','format','text'),
      jsonb_build_object('key','category','label','Message','format','text'),
      jsonb_build_object('key','status','label','Status','format','status'),
      jsonb_build_object('key','attempts','label','Attempts','format','text'),
      jsonb_build_object('key','sent_at','label','Sent','format','datetime'),
      jsonb_build_object('key','error','label','Last error','format','text')
    );
    select coalesce(jsonb_agg(jsonb_build_object(
      'scheduled_at', o.scheduled_at, 'member_code', m.member_code, 'member_name', m.full_name,
      'channel', o.channel, 'category', o.category, 'status', o.status, 'attempts', o.attempts,
      'sent_at', o.sent_at, 'error', o.last_error
    ) order by o.scheduled_at desc), '[]'::jsonb) into v_rows
    from notification_outbox o join members m on m.id = o.member_id
    where o.gym_id = v_gym
      and (v_from is null or (o.scheduled_at at time zone 'Asia/Kolkata')::date >= v_from)
      and (v_to is null or (o.scheduled_at at time zone 'Asia/Kolkata')::date <= v_to)
      and (v_status = 'all' or o.status::text = v_status);
    v_totals := jsonb_build_array(
      jsonb_build_object('label','Messages','value', jsonb_array_length(v_rows)::text),
      jsonb_build_object('label','Delivered','value', (select count(*) from jsonb_array_elements(v_rows) r where (r ->> 'status') in ('sent','delivered'))::text),
      jsonb_build_object('label','Failed','value', (select count(*) from jsonb_array_elements(v_rows) r where (r ->> 'status') = 'failed')::text)
    );

  elsif p_type = 'audit_logs' then
    v_title := 'Audit log';
    v_columns := jsonb_build_array(
      jsonb_build_object('key','created_at','label','Timestamp','format','datetime'),
      jsonb_build_object('key','actor','label','Actor','format','text'),
      jsonb_build_object('key','role','label','Role','format','text'),
      jsonb_build_object('key','action','label','Action','format','text'),
      jsonb_build_object('key','entity_type','label','Entity','format','text'),
      jsonb_build_object('key','entity_id','label','Entity ID','format','text'),
      jsonb_build_object('key','reason','label','Reason','format','text'),
      jsonb_build_object('key','context','label','Context','format','text')
    );
    select coalesce(jsonb_agg(jsonb_build_object(
      'created_at', a.created_at, 'actor', coalesce(pr.display_name, a.actor_id::text),
      'role', a.actor_role, 'action', a.action, 'entity_type', a.entity_type,
      'entity_id', a.entity_id, 'reason', a.reason, 'context', a.context
    ) order by a.created_at desc), '[]'::jsonb) into v_rows
    from audit_logs a left join profiles pr on pr.id = a.actor_id
    where a.gym_id = v_gym
      and (v_from is null or (a.created_at at time zone 'Asia/Kolkata')::date >= v_from)
      and (v_to is null or (a.created_at at time zone 'Asia/Kolkata')::date <= v_to)
      and (v_status = 'all' or a.action = v_status);
    v_totals := jsonb_build_array(jsonb_build_object('label','Entries','value', jsonb_array_length(v_rows)::text));

  else
    perform app_error('VALIDATION', 'Unknown report type.');
  end if;

  return jsonb_build_object(
    'title', v_title,
    'columns', v_columns,
    'rows', coalesce(v_rows, '[]'::jsonb),
    'totals', coalesce(v_totals, '[]'::jsonb),
    'generated_at', now()
  );
end;
$$;

create or replace function report_export_log(p_type text, p_filters jsonb, p_rows integer, p_format text)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  perform assert_admin();
  perform write_audit('report.exported', 'report', null, null, jsonb_build_object(
    'report_type', p_type,
    'filters', p_filters,
    'rows', p_rows,
    'format', p_format
  ));
end;
$$;

-- ===========================================================================
-- 5. RLS POLICIES AND GRANTS
-- ===========================================================================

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
  select role into v_role from user_roles where user_id = auth.uid();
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

-- ===========================================================================
-- 6. DOMAIN REVISIONS (dependency order)
-- Later revisions replace earlier function bodies with CREATE OR REPLACE, or
-- wrap them (the original is renamed *_base and revoked from API roles).
-- ===========================================================================


-- ---------------------------------------------------------------------------
-- 6.1 API completeness
-- (formerly 20261121001000_api_completeness.sql)
-- ---------------------------------------------------------------------------

-- Production adapter support and final account / delivery authorization checks.

create or replace function current_gym_id()
returns uuid
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select gym_id from profiles
  where id = auth.uid() and account_status = 'active';
$$;

create or replace function current_role_name()
returns user_role
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select ur.role from user_roles ur
  join profiles p on p.id = ur.user_id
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
    select 1 from user_roles ur join profiles p on p.id = ur.user_id
    where ur.user_id = auth.uid() and ur.role = 'admin' and p.account_status = 'active'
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
    select 1 from user_roles ur join profiles p on p.id = ur.user_id
    where ur.user_id = auth.uid() and ur.role = 'staff' and p.account_status = 'active'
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
    select 1 from user_roles ur join profiles p on p.id = ur.user_id
    where ur.user_id = auth.uid() and ur.role = 'member' and p.account_status = 'active'
  );
$$;

create or replace function assert_admin()
returns uuid
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
begin
  if not is_admin() then perform app_error('FORBIDDEN', 'Only an active gym admin can perform this action.'); end if;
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
begin
  if not (is_admin() or is_staff()) then perform app_error('FORBIDDEN', 'You do not have permission to perform this action.'); end if;
  return auth.uid();
end;
$$;

-- A deactivated member loses their login as well as their member portal access.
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
  select * into v_member from members where id = p_member_id and gym_id = current_gym_id() for update;
  if v_member.id is null then perform app_error('NOT_FOUND', 'Member record not found.'); end if;
  update members set status = 'cancelled', deactivated_at = now(), updated_by = auth.uid()
    where id = p_member_id;
  update notification_outbox set status = 'cancelled', cancelled_at = now(), cancel_reason = 'Member record deactivated.'
    where member_id = p_member_id and status = 'scheduled';
  if v_member.auth_user_id is not null then
    update profiles set account_status = 'deactivated' where id = v_member.auth_user_id;
    delete from user_roles where user_id = v_member.auth_user_id;
  end if;
  perform write_audit('member.deactivated', 'member', p_member_id, p_reason, jsonb_build_object('member_code', v_member.member_code));
end;
$$;

-- Removing the role mapping makes an already-issued access token powerless.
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
  select * into v_staff from staff_profiles where id = p_staff_id and gym_id = current_gym_id() for update;
  if v_staff.id is null then perform app_error('NOT_FOUND', 'Staff profile not found.'); end if;
  update staff_profiles set employment_status = 'deactivated', updated_by = auth.uid() where id = p_staff_id;
  update profiles set account_status = 'deactivated' where id = v_staff.user_id;
  delete from user_roles where user_id = v_staff.user_id;
  perform write_audit('staff.deactivated', 'staff_profile', p_staff_id, p_reason, jsonb_build_object('staff_code', v_staff.staff_code));
end;
$$;

create or replace function membership_get(p_membership_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_membership memberships;
  v_member members;
  v_role user_role;
  v_include_financial boolean;
begin
  select role into v_role from user_roles where user_id = auth.uid();
  select * into v_membership from memberships
    where id = p_membership_id and gym_id = current_gym_id();
  if v_membership.id is null then perform app_error('NOT_FOUND', 'Membership not found.'); end if;
  select * into v_member from members where id = v_membership.member_id;
  if v_role = 'member' and v_member.auth_user_id is distinct from auth.uid() then
    perform app_error('FORBIDDEN', 'You can only view your own membership.');
  end if;
  if v_role not in ('admin', 'staff', 'member') then perform app_error('FORBIDDEN', 'You do not have permission to view this membership.'); end if;
  v_include_financial := v_role = 'admin' or (v_role = 'member' and v_member.auth_user_id = auth.uid());
  return membership_json(v_membership, v_include_financial);
end;
$$;

create or replace function invoice_payments(p_invoice_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_invoice invoices;
  v_member members;
  v_role user_role;
begin
  select role into v_role from user_roles where user_id = auth.uid();
  select * into v_invoice from invoices where id = p_invoice_id and gym_id = current_gym_id();
  if v_invoice.id is null then perform app_error('NOT_FOUND', 'Invoice not found.'); end if;
  select * into v_member from members where id = v_invoice.member_id;
  if v_role = 'staff' or v_role not in ('admin', 'member') then
    perform app_error('FORBIDDEN', 'You do not have permission to view invoice payments.');
  end if;
  if v_role = 'member' and v_member.auth_user_id is distinct from auth.uid() then
    perform app_error('FORBIDDEN', 'You can only view your own invoice payments.');
  end if;
  return coalesce((
    select jsonb_agg(to_jsonb(p) order by p.received_at)
    from payments p where p.invoice_id = p_invoice_id
  ), '[]'::jsonb);
end;
$$;

-- The dispatcher claims through this function immediately before delivery. It
-- rechecks payment, membership, consent, pause state, destination and template.
create or replace function notification_dispatch_context(p_outbox_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_outbox notification_outbox;
  v_member members;
  v_gym gyms;
  v_preferences notification_preferences;
  v_membership memberships;
  v_template notification_templates;
  v_balance integer := 0;
  v_payment payments;
  v_allowed boolean := true;
  v_reason text;
  v_destination text;
begin
  if not is_service_role() then perform app_error('FORBIDDEN', 'Only the notification worker can authorize delivery.'); end if;
  select * into v_outbox from notification_outbox where id = p_outbox_id for update;
  if v_outbox.id is null then perform app_error('NOT_FOUND', 'Notification not found.'); end if;
  if v_outbox.status <> 'processing' then perform app_error('CONFLICT', 'Notification is not claimed for delivery.'); end if;
  select * into v_member from members where id = v_outbox.member_id and gym_id = v_outbox.gym_id;
  select * into v_gym from gyms where id = v_outbox.gym_id;
  select * into v_preferences from notification_preferences where member_id = v_member.id;
  if v_outbox.membership_id is not null then
    select * into v_membership from memberships where id = v_outbox.membership_id;
    select coalesce(sum(balance_minor), 0)::integer into v_balance
      from invoices where membership_id = v_membership.id and status = 'finalised';
  end if;
  select * into v_template from notification_templates
    where gym_id = v_outbox.gym_id and channel::text = v_outbox.channel::text
      and template_key::text = v_outbox.template_key and is_active;

  if v_member.id is null or v_member.status = 'cancelled' then
    v_allowed := false; v_reason := 'Member is no longer active.';
  elsif v_preferences.member_id is null then
    v_allowed := false; v_reason := 'Notification preferences are missing.';
  elsif v_member.preferred_channel = 'none' or v_member.preferred_channel::text <> v_outbox.channel::text then
    v_allowed := false; v_reason := 'Member preference does not allow this channel.';
  elsif v_outbox.channel = 'whatsapp' and (not v_preferences.whatsapp_enabled or v_member.phone is null) then
    v_allowed := false; v_reason := 'WhatsApp is disabled or no mobile number is available.';
  elsif v_outbox.channel = 'email' and (not v_preferences.email_enabled or v_member.email is null) then
    v_allowed := false; v_reason := 'Email is disabled or no email address is available.';
  elsif v_outbox.category::text in ('membership_rejoin_7d', 'membership_rejoin_final')
      and (not v_preferences.rejoining_marketing or not v_preferences.service_updates) then
    v_allowed := false; v_reason := 'Rejoining communication is not permitted.';
  elsif v_outbox.category::text not in ('welcome', 'payment_receipt', 'invoice_ready', 'renewal_confirmed', 'renewal_request', 'membership_rejoin_7d', 'membership_rejoin_final')
      and not v_preferences.payment_reminders then
    v_allowed := false; v_reason := 'Payment reminders are disabled.';
  elsif v_outbox.category::text in ('welcome', 'payment_receipt', 'invoice_ready', 'renewal_confirmed', 'renewal_request')
      and not v_preferences.service_updates then
    v_allowed := false; v_reason := 'Service updates are disabled.';
  elsif v_outbox.category::text not in ('welcome', 'payment_receipt', 'invoice_ready', 'renewal_confirmed', 'renewal_request')
      and v_preferences.paused_until is not null and v_preferences.paused_until >= business_today() then
    v_allowed := false; v_reason := 'Member reminders are paused.';
  elsif v_outbox.category::text not in ('welcome', 'payment_receipt', 'invoice_ready', 'renewal_confirmed', 'renewal_request')
      and (v_membership.id is null or v_membership.status in ('cancelled', 'frozen', 'on_hold', 'upcoming') or v_balance <= 0) then
    v_allowed := false; v_reason := 'Membership or outstanding balance no longer requires a reminder.';
  elsif v_outbox.category::text not in ('welcome', 'payment_receipt', 'invoice_ready', 'renewal_confirmed', 'renewal_request')
      and exists (
        select 1 from memberships newer
        where newer.member_id = v_member.id and newer.id <> v_membership.id
          and newer.status <> 'cancelled' and newer.start_date > v_membership.end_date
      ) then
    v_allowed := false; v_reason := 'A later membership period has replaced this cycle.';
  elsif v_outbox.category = 'payment_receipt' and not exists (
        select 1 from payments p
        where p.member_id = v_member.id and p.status = 'paid'
          and p.id::text = split_part(v_outbox.cycle_key, ':', 2)
      ) then
    v_allowed := false; v_reason := 'The related payment is no longer recorded as paid.';
  elsif v_template.id is null then
    v_allowed := false; v_reason := 'No active template is configured for this message.';
  elsif v_outbox.channel = 'whatsapp' and (v_template.approved_at is null or nullif(v_template.provider_template_name, '') is null) then
    v_allowed := false; v_reason := 'The WhatsApp template has not been approved by the provider.';
  end if;

  v_destination := case when v_outbox.channel = 'whatsapp' then v_member.phone else v_member.email end;
  select * into v_payment from payments
    where id::text = split_part(v_outbox.cycle_key, ':', 2) and member_id = v_member.id;
  return jsonb_build_object(
    'eligible', v_allowed,
    'reason', v_reason,
    'destination', v_destination,
    'category', v_outbox.category,
    'channel', v_outbox.channel,
    'template_key', v_outbox.template_key,
    'member_name', v_member.full_name,
    'member_code', v_member.member_code,
    'plan_name', v_membership.plan_name_snapshot,
    'due_date', v_membership.due_date,
    'expiry_date', v_membership.end_date,
    'outstanding_minor', v_balance,
    'payment_amount_minor', v_payment.amount_minor,
    'payment_mode', v_payment.mode,
    'receipt_no', v_payment.receipt_no,
    'gym_name', v_gym.display_name,
    'support_phone', coalesce(v_gym.settings ->> 'support_phone', v_gym.phone),
    'support_email', coalesce(v_gym.settings ->> 'support_email', v_gym.email),
    'template', case when v_template.id is null then null else to_jsonb(v_template) end
  );
end;
$$;

-- Avoid duplicate locking syntax in the original dispatcher claim query.
create or replace function notification_claim_due(p_limit integer default 20)
returns setof notification_outbox
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if not is_service_role() then perform app_error('FORBIDDEN', 'Only the reminder worker can claim notifications.'); end if;
  -- A worker may have died after a provider accepted a message but before the
  -- result was saved. Mark those jobs failed for human reconciliation; never
  -- resend an outcome that is unknown to avoid duplicate customer messages.
  with stale as (
    select id, attempts + 1 as attempt_number
    from notification_outbox
    where status = 'processing' and locked_at < now() - interval '10 minutes'
    for update skip locked
  ), attempts_logged as (
    insert into notification_attempts (outbox_id, provider, attempt_number, result, error_code, error_message)
    select id, 'worker', attempt_number, 'ambiguous', 'AMBIGUOUS', 'Delivery result was not saved before the worker stopped.'
    from stale
    returning outbox_id
  )
  update notification_outbox o
  set status = 'failed', attempts = least(o.max_attempts, o.attempts + 1),
      last_error = 'Delivery result is unknown. Check the provider before retrying.',
      locked_at = null, locked_by = null
  where o.id in (select outbox_id from attempts_logged);
  return query
  with due as (
    select id from notification_outbox
    where status = 'scheduled' and scheduled_at <= now()
      and (next_attempt_at is null or next_attempt_at <= now())
    order by scheduled_at
    limit greatest(1, least(100, p_limit))
    for update skip locked
  )
  update notification_outbox o
  set status = 'processing', locked_at = now(), locked_by = 'service'
  from due where o.id = due.id
  returning o.*;
end;
$$;

drop policy if exists health_select on health_declarations;
create policy health_select on health_declarations for select to authenticated
  using (
    gym_id = current_gym_id()
    and (has_health_access() or exists (
      select 1 from members m where m.id = health_declarations.member_id and m.auth_user_id = auth.uid()
    ))
  );

revoke execute on function membership_get(uuid) from public, anon;
revoke execute on function invoice_payments(uuid) from public, anon;
revoke execute on function notification_dispatch_context(uuid) from public, anon, authenticated;
grant execute on function membership_get(uuid) to authenticated;
grant execute on function invoice_payments(uuid) to authenticated;
grant execute on function notification_dispatch_context(uuid) to service_role;
grant execute on function notification_claim_due(integer) to service_role;

-- ---------------------------------------------------------------------------
-- 6.2 Admin configuration
-- (formerly 20261121001100_admin_configuration.sql)
-- ---------------------------------------------------------------------------

-- Admin-authored messaging rules/templates and durable member consent history.

create or replace function notification_template_save(p_payload jsonb)
returns notification_templates
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_id uuid := nullif(p_payload ->> 'id', '')::uuid;
  v_channel notification_channel := (p_payload ->> 'channel')::notification_channel;
  v_key notification_category := (p_payload ->> 'template_key')::notification_category;
  v_before notification_templates;
  v_template notification_templates;
  v_name text := trim(coalesce(p_payload ->> 'name', ''));
  v_body text := trim(coalesce(p_payload ->> 'body', ''));
  v_subject text := nullif(trim(p_payload ->> 'subject'), '');
  v_provider_name text := nullif(trim(p_payload ->> 'provider_template_name'), '');
begin
  perform assert_admin();
  if length(v_name) < 2 then perform app_error('VALIDATION', 'Enter a template name.'); end if;
  if length(v_body) < 10 then perform app_error('VALIDATION', 'Template body is too short.'); end if;
  if v_channel = 'email' and v_subject is null then perform app_error('VALIDATION', 'Email templates need a subject line.'); end if;

  if v_id is null then
    if exists (select 1 from notification_templates where gym_id = current_gym_id() and channel = v_channel and template_key = v_key) then
      perform app_error('CONFLICT', 'A template already exists for this channel and message category. Edit the existing template.');
    end if;
    insert into notification_templates (
      gym_id, channel, template_key, name, provider_template_name, language, subject, body,
      version, is_active, approved_at
    ) values (
      current_gym_id(), v_channel, v_key, v_name, v_provider_name,
      coalesce(nullif(trim(p_payload ->> 'language'), ''), 'en_US'), v_subject, v_body,
      1, coalesce((p_payload ->> 'is_active')::boolean, false), null
    ) returning * into v_template;
    perform write_audit('notification.template_created', 'notification_template', v_template.id, null, jsonb_build_object(
      'channel', v_channel, 'template_key', v_key, 'version', v_template.version
    ));
  else
    select * into v_before from notification_templates
      where id = v_id and gym_id = current_gym_id() for update;
    if v_before.id is null then perform app_error('NOT_FOUND', 'Notification template not found.'); end if;
    if v_before.channel <> v_channel or v_before.template_key <> v_key then
      perform app_error('VALIDATION', 'Channel and category are fixed when editing a template.');
    end if;
    update notification_templates set
      name = v_name,
      provider_template_name = v_provider_name,
      language = coalesce(nullif(trim(p_payload ->> 'language'), ''), language),
      subject = case when channel = 'email' then v_subject else null end,
      body = v_body,
      is_active = coalesce((p_payload ->> 'is_active')::boolean, is_active),
      version = version + 1,
      approved_at = case
        when channel = 'whatsapp' and (
          body is distinct from v_body
          or provider_template_name is distinct from v_provider_name
          or language is distinct from coalesce(nullif(trim(p_payload ->> 'language'), ''), language)
        ) then null
        else approved_at
      end,
      updated_at = now()
    where id = v_id returning * into v_template;
    perform write_audit('notification.template_updated', 'notification_template', v_template.id, null, jsonb_build_object(
      'before_version', v_before.version,
      'after_version', v_template.version,
      'whatsapp_reapproval_required', v_template.channel = 'whatsapp' and v_template.approved_at is null
    ));
  end if;
  return v_template;
end;
$$;

create or replace function reminder_rule_save(p_payload jsonb)
returns reminder_rules
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_id uuid := nullif(p_payload ->> 'id', '')::uuid;
  v_trigger notification_category := (p_payload ->> 'trigger_key')::notification_category;
  v_before reminder_rules;
  v_rule reminder_rules;
  v_label text := trim(coalesce(p_payload ->> 'label', ''));
  v_offset integer := (p_payload ->> 'offset_days')::integer;
  v_whatsapp boolean := coalesce((p_payload ->> 'channel_whatsapp')::boolean, false);
  v_email boolean := coalesce((p_payload ->> 'channel_email')::boolean, false);
  v_marketing boolean := coalesce((p_payload ->> 'is_marketing')::boolean, false);
begin
  perform assert_admin();
  if length(v_label) < 2 then perform app_error('VALIDATION', 'Enter a reminder rule name.'); end if;
  if v_offset is null or v_offset < -60 or v_offset > 90 then perform app_error('VALIDATION', 'Reminder offsets must be between 60 days before and 90 days after the anchor date.'); end if;
  if not v_whatsapp and not v_email then perform app_error('VALIDATION', 'Enable at least one delivery channel for this reminder.'); end if;
  if v_trigger in ('membership_rejoin_7d', 'membership_rejoin_final') and not v_marketing then
    perform app_error('VALIDATION', 'Rejoining follow-ups must be marked as marketing communications.');
  end if;

  if v_id is null then
    if exists (select 1 from reminder_rules where gym_id = current_gym_id() and trigger_key = v_trigger) then
      perform app_error('CONFLICT', 'A rule already exists for this message category. Edit the existing rule.');
    end if;
    insert into reminder_rules (
      gym_id, trigger_key, label, offset_days, channel_whatsapp, channel_email,
      enabled, send_time, is_marketing, sort_order
    ) values (
      current_gym_id(), v_trigger, v_label, v_offset, v_whatsapp, v_email,
      coalesce((p_payload ->> 'enabled')::boolean, false),
      coalesce(nullif(p_payload ->> 'send_time', '')::time, '10:00'::time),
      v_marketing,
      coalesce((p_payload ->> 'sort_order')::integer, 1)
    ) returning * into v_rule;
    perform write_audit('notification.rule_created', 'reminder_rule', v_rule.id, null, jsonb_build_object(
      'trigger_key', v_rule.trigger_key, 'enabled', v_rule.enabled, 'offset_days', v_rule.offset_days
    ));
  else
    select * into v_before from reminder_rules where id = v_id and gym_id = current_gym_id() for update;
    if v_before.id is null then perform app_error('NOT_FOUND', 'Reminder rule not found.'); end if;
    if v_before.trigger_key <> v_trigger then perform app_error('VALIDATION', 'The message category cannot be changed for an existing rule.'); end if;
    update reminder_rules set
      label = v_label,
      offset_days = v_offset,
      channel_whatsapp = v_whatsapp,
      channel_email = v_email,
      enabled = coalesce((p_payload ->> 'enabled')::boolean, enabled),
      send_time = coalesce(nullif(p_payload ->> 'send_time', '')::time, send_time),
      is_marketing = v_marketing,
      sort_order = coalesce((p_payload ->> 'sort_order')::integer, sort_order),
      updated_at = now()
    where id = v_id returning * into v_rule;
    perform write_audit('notification.rule_updated', 'reminder_rule', v_rule.id, null, jsonb_build_object(
      'before', to_jsonb(v_before), 'after', to_jsonb(v_rule)
    ));
  end if;
  return v_rule;
end;
$$;

create or replace function notification_template_mark_approved(p_template_id uuid, p_provider_template_name text)
returns notification_templates
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_template notification_templates;
begin
  if not is_service_role() then perform app_error('FORBIDDEN', 'Provider approval can only be recorded by the verification worker.'); end if;
  update notification_templates set approved_at = now(), updated_at = now()
  where id = p_template_id and channel = 'whatsapp'
    and provider_template_name = p_provider_template_name
  returning * into v_template;
  if v_template.id is null then perform app_error('NOT_FOUND', 'The verified WhatsApp template was not found.'); end if;
  perform write_audit('notification.template_provider_approved', 'notification_template', v_template.id, null, jsonb_build_object(
    'provider_template_name', v_template.provider_template_name, 'language', v_template.language
  ));
  return v_template;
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
  if v_prefs.member_id is null then perform app_error('NOT_FOUND', 'Notification preferences not found.'); end if;

  insert into consent_records (gym_id, subject_id, purpose, channel, choice, wording_version, source)
  values
    (v_member.gym_id, v_member.id, 'notification_channel', 'whatsapp', v_prefs.whatsapp_enabled, 'notification-preferences-v1', 'member_portal'),
    (v_member.gym_id, v_member.id, 'notification_channel', 'email', v_prefs.email_enabled, 'notification-preferences-v1', 'member_portal'),
    (v_member.gym_id, v_member.id, 'service_updates', 'all', v_prefs.service_updates, 'notification-preferences-v1', 'member_portal'),
    (v_member.gym_id, v_member.id, 'payment_reminders', 'all', v_prefs.payment_reminders, 'notification-preferences-v1', 'member_portal'),
    (v_member.gym_id, v_member.id, 'rejoining_marketing', 'all', v_prefs.rejoining_marketing, 'notification-preferences-v1', 'member_portal');
  perform write_audit('notification.preferences_updated', 'notification_preference', v_member.id, null, p_payload);
  return v_prefs;
end;
$$;

create or replace function notification_preferences_save(p_member_id uuid, p_payload jsonb)
returns notification_preferences
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_member members;
  v_prefs notification_preferences;
begin
  perform assert_admin();
  select * into v_member from members where id = p_member_id and gym_id = current_gym_id();
  if v_member.id is null then perform app_error('NOT_FOUND', 'Member record not found.'); end if;
  update notification_preferences set
    whatsapp_enabled = coalesce((p_payload ->> 'whatsapp_enabled')::boolean, whatsapp_enabled),
    email_enabled = coalesce((p_payload ->> 'email_enabled')::boolean, email_enabled),
    service_updates = coalesce((p_payload ->> 'service_updates')::boolean, service_updates),
    payment_reminders = coalesce((p_payload ->> 'payment_reminders')::boolean, payment_reminders),
    rejoining_marketing = coalesce((p_payload ->> 'rejoining_marketing')::boolean, rejoining_marketing),
    updated_by = auth.uid(), updated_at = now()
  where member_id = p_member_id returning * into v_prefs;
  if v_prefs.member_id is null then perform app_error('NOT_FOUND', 'Notification preferences not found.'); end if;
  insert into consent_records (gym_id, subject_id, purpose, channel, choice, wording_version, source)
  values
    (v_member.gym_id, v_member.id, 'notification_channel', 'whatsapp', v_prefs.whatsapp_enabled, 'notification-preferences-v1', 'admin_portal'),
    (v_member.gym_id, v_member.id, 'notification_channel', 'email', v_prefs.email_enabled, 'notification-preferences-v1', 'admin_portal'),
    (v_member.gym_id, v_member.id, 'service_updates', 'all', v_prefs.service_updates, 'notification-preferences-v1', 'admin_portal'),
    (v_member.gym_id, v_member.id, 'payment_reminders', 'all', v_prefs.payment_reminders, 'notification-preferences-v1', 'admin_portal'),
    (v_member.gym_id, v_member.id, 'rejoining_marketing', 'all', v_prefs.rejoining_marketing, 'notification-preferences-v1', 'admin_portal');
  perform write_audit('notification.preferences_updated', 'notification_preference', p_member_id, null, p_payload);
  return v_prefs;
end;
$$;

revoke execute on function notification_template_mark_approved(uuid, text) from public, anon, authenticated;
grant execute on function notification_template_mark_approved(uuid, text) to service_role;

-- ---------------------------------------------------------------------------
-- 6.3 Tenant RLS hardening
-- (formerly 20261121001200_tenant_rls_hardening.sql)
-- ---------------------------------------------------------------------------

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

-- ---------------------------------------------------------------------------
-- 6.4 Payment receipts
-- (formerly 20261121001300_payment_receipts.sql)
-- ---------------------------------------------------------------------------

-- Secure data needed to render downloadable payment receipts.

create or replace function receipt_get(p_payment_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_role user_role;
  v_payment payments;
  v_member members;
  v_invoice invoices;
  v_gym gyms;
begin
  select ur.role into v_role from user_roles ur
  join profiles p on p.id = ur.user_id and p.gym_id = ur.gym_id
  where ur.user_id = auth.uid() and ur.gym_id = current_gym_id() and p.account_status = 'active';
  if v_role is null or v_role not in ('admin', 'member') then
    perform app_error('FORBIDDEN', 'You do not have permission to view this receipt.');
  end if;

  select * into v_payment from payments
  where id = p_payment_id and gym_id = current_gym_id();
  if v_payment.id is null then perform app_error('NOT_FOUND', 'Payment record not found.'); end if;
  select * into v_member from members where id = v_payment.member_id and gym_id = current_gym_id();
  if v_role = 'member' and v_member.auth_user_id is distinct from auth.uid() then
    perform app_error('FORBIDDEN', 'You can only view your own receipt.');
  end if;
  select * into v_invoice from invoices where id = v_payment.invoice_id and gym_id = current_gym_id();
  select * into v_gym from gyms where id = current_gym_id();

  return jsonb_build_object(
    'gym', to_jsonb(v_gym),
    'payment', to_jsonb(v_payment),
    'invoice', to_jsonb(v_invoice),
    'member', jsonb_build_object(
      'full_name', v_member.full_name,
      'member_code', v_member.member_code,
      'phone', v_member.phone,
      'email', v_member.email,
      'address', v_member.address
    )
  );
end;
$$;

revoke execute on function receipt_get(uuid) from public, anon;
grant execute on function receipt_get(uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- 6.5 Registration consent and reminder lifecycle
-- (formerly 20261121001400_registration_consent_and_reminder_lifecycle.sql)
-- ---------------------------------------------------------------------------

-- Capture communication consent at registration and keep payment reminders
-- separate from membership lifecycle notices.

alter table notification_preferences alter column whatsapp_enabled set default false;
alter table notification_preferences alter column email_enabled set default false;
alter table notification_preferences alter column service_updates set default false;
alter table notification_preferences alter column payment_reminders set default false;

-- Preferences created by the previous schema defaults did not represent a
-- recorded choice. Reset only those with no recorded consent evidence.
update notification_preferences p set
  whatsapp_enabled = case when exists (
    select 1 from consent_records c where c.subject_id = p.member_id and c.purpose = 'notification_channel' and c.channel = 'whatsapp' and c.choice
  ) then p.whatsapp_enabled else false end,
  email_enabled = case when exists (
    select 1 from consent_records c where c.subject_id = p.member_id and c.purpose = 'notification_channel' and c.channel = 'email' and c.choice
  ) then p.email_enabled else false end,
  service_updates = case when exists (
    select 1 from consent_records c where c.subject_id = p.member_id and c.purpose = 'service_updates' and c.choice
  ) then p.service_updates else false end,
  payment_reminders = case when exists (
    select 1 from consent_records c where c.subject_id = p.member_id and c.purpose = 'payment_reminders' and c.choice
  ) then p.payment_reminders else false end,
  rejoining_marketing = case when exists (
    select 1 from consent_records c where c.subject_id = p.member_id and c.purpose = 'rejoining_marketing' and c.choice
  ) then p.rejoining_marketing else false end;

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
  v_invited_profile profiles;
  v_whatsapp boolean := coalesce((p_payload ->> 'whatsapp_enabled')::boolean, false);
  v_email boolean := coalesce((p_payload ->> 'email_enabled')::boolean, false);
  v_email_address text := nullif(lower(trim(p_payload ->> 'email')), '');
  v_service boolean := coalesce((p_payload ->> 'service_updates')::boolean, false);
  v_payments boolean := coalesce((p_payload ->> 'payment_reminders')::boolean, false);
  v_marketing boolean := coalesce((p_payload ->> 'rejoining_marketing')::boolean, false);
begin
  select * into v_profile from profiles where id = auth.uid();
  if v_profile.id is null then perform app_error('UNAUTHENTICATED', 'Please sign in to continue.'); end if;
  if v_profile.account_status <> 'active' then perform app_error('FORBIDDEN', 'This account is not active. Contact the gym owner.'); end if;
  v_role := current_role_name();
  if v_role is null or v_role not in ('admin', 'staff') then perform app_error('FORBIDDEN', 'You do not have permission to add members.'); end if;
  if length(trim(coalesce(p_payload ->> 'full_name', ''))) < 2 then
    perform app_error('VALIDATION', 'Enter the member’s full name.');
  end if;
  if length(trim(coalesce(p_payload ->> 'emergency_contact_name', ''))) < 2 then
    perform app_error('VALIDATION', 'Enter an emergency contact name.');
  end if;
  if v_email_address is not null and v_email_address !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]{2,}$' then
    perform app_error('VALIDATION', 'Enter a valid email address.');
  end if;
  v_phone := normalise_phone(p_payload ->> 'phone');
  v_emergency := normalise_phone(p_payload ->> 'emergency_contact_phone');
  if v_role = 'staff' and coalesce((p_payload ->> 'create_login')::boolean, false) then
    perform app_error('FORBIDDEN', 'Only the gym owner can create a member login.');
  end if;
  if coalesce((p_payload ->> 'create_login')::boolean, false)
     and (nullif(trim(p_payload ->> 'email'), '') is null or nullif(p_payload ->> 'auth_user_id', '') is null) then
    perform app_error('VALIDATION', 'A member login needs a verified email invitation.');
  end if;
  if nullif(p_payload ->> 'auth_user_id', '') is not null then
    if not coalesce((p_payload ->> 'create_login')::boolean, false) or v_role <> 'admin' then
      perform app_error('FORBIDDEN', 'Only an admin can link a newly invited member login.');
    end if;
    select * into v_invited_profile from profiles
    where id = (p_payload ->> 'auth_user_id')::uuid and gym_id = v_profile.gym_id
      and account_status = 'invited' and lower(email) = lower(trim(p_payload ->> 'email'));
    if v_invited_profile.id is null then
      perform app_error('CONFLICT', 'The invited member login does not match this gym and email address.');
    end if;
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
    v_email_address,
    nullif(p_payload ->> 'date_of_birth', '')::date,
    nullif(trim(p_payload ->> 'address'), ''),
    trim(p_payload ->> 'emergency_contact_name'),
    v_emergency,
    v_joined,
    coalesce((p_payload ->> 'preferred_channel')::preferred_channel, 'whatsapp'),
    'enquiry',
    nullif(trim(p_payload ->> 'notes'), ''),
    auth.uid(), auth.uid()
  ) returning * into v_member;

  insert into notification_preferences (
    member_id, gym_id, whatsapp_enabled, email_enabled, service_updates,
    payment_reminders, rejoining_marketing, updated_by
  ) values (
    v_member.id, v_member.gym_id,
    v_whatsapp and v_member.phone is not null,
    v_email and v_member.email is not null,
    v_service, v_payments, v_marketing, auth.uid()
  );

  insert into consent_records (gym_id, subject_id, purpose, channel, choice, wording_version, source)
  values
    (v_member.gym_id, v_member.id, 'notification_channel', 'whatsapp', v_whatsapp, 'registration-consent-v1', 'member_registration'),
    (v_member.gym_id, v_member.id, 'notification_channel', 'email', v_email and v_member.email is not null, 'registration-consent-v1', 'member_registration'),
    (v_member.gym_id, v_member.id, 'service_updates', 'all', v_service, 'registration-consent-v1', 'member_registration'),
    (v_member.gym_id, v_member.id, 'payment_reminders', 'all', v_payments, 'registration-consent-v1', 'member_registration'),
    (v_member.gym_id, v_member.id, 'rejoining_marketing', 'all', v_marketing, 'registration-consent-v1', 'member_registration');

  perform write_audit('member.created', 'member', v_member.id, null, jsonb_build_object(
    'member_code', v_member.member_code,
    'created_login', v_member.auth_user_id is not null,
    'communication_consent', jsonb_build_object(
      'whatsapp', v_whatsapp, 'email', v_email and v_member.email is not null,
      'service_updates', v_service, 'payment_reminders', v_payments, 'rejoining_marketing', v_marketing
    )
  ));
  if v_service then
    if v_whatsapp then perform queue_notification(v_member.id, null, 'welcome', 'whatsapp', now(), v_member.id::text || ':welcome'); end if;
    if v_email then perform queue_notification(v_member.id, null, 'welcome', 'email', now(), v_member.id::text || ':welcome'); end if;
  end if;
  return jsonb_build_object('member', to_jsonb(v_member), 'duplicates', v_duplicates);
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
  v_category text := p_category::text;
begin
  select * into v_member from members where id = p_member_id;
  if v_member.id is null then return null; end if;
  select * into v_prefs from notification_preferences where member_id = p_member_id;
  if v_prefs.member_id is null then return null; end if;
  if p_channel = 'whatsapp' and (not v_prefs.whatsapp_enabled or v_member.phone is null) then return null; end if;
  if p_channel = 'email' and (not v_prefs.email_enabled or v_member.email is null) then return null; end if;
  if v_category in ('membership_rejoin_7d', 'membership_rejoin_final') and not v_prefs.rejoining_marketing then return null; end if;
  if v_category in ('welcome', 'payment_receipt', 'invoice_ready', 'renewal_confirmed', 'renewal_request', 'membership_expired')
     and not v_prefs.service_updates then return null; end if;
  if v_category in ('membership_due_4d', 'membership_due_3d', 'membership_due_date', 'membership_overdue')
     and not v_prefs.payment_reminders then return null; end if;
  select * into v_template
  from notification_templates
  where gym_id = v_member.gym_id and channel = p_channel and template_key = p_category and is_active;
  if v_template.id is null then return null; end if;
  v_key := concat_ws(':', v_member.gym_id::text, p_member_id::text,
    coalesce(p_membership_id::text, 'none'), p_cycle_key, v_category, p_channel::text, v_template.version::text);
  insert into notification_outbox (
    gym_id, member_id, membership_id, category, channel, template_key,
    scheduled_at, status, cycle_key, idempotency_key
  ) values (
    v_member.gym_id, p_member_id, p_membership_id, p_category, p_channel,
    p_channel::text || '_' || v_category, p_scheduled_at, 'scheduled', p_cycle_key, v_key
  ) on conflict (idempotency_key) do nothing
  returning id into v_id;
  return v_id;
end;
$$;

create or replace function cancel_payment_reminders(p_membership_id uuid, p_reason text)
returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare v_count integer;
begin
  update notification_outbox
  set status = 'cancelled', cancelled_at = now(), cancel_reason = p_reason
  where membership_id = p_membership_id and status = 'scheduled'
    and category in ('membership_due_4d', 'membership_due_3d', 'membership_due_date', 'membership_overdue');
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

create or replace function payment_record(p_payload jsonb)
returns payments
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_membership memberships;
  v_member members;
  v_invoice invoices;
  v_payment payments;
  v_amount integer := (p_payload ->> 'amount_minor')::integer;
  v_mode payment_mode := (p_payload ->> 'mode')::payment_mode;
  v_reference text := nullif(trim(p_payload ->> 'reference'), '');
  v_received timestamptz := coalesce(nullif(p_payload ->> 'received_at', '')::timestamptz, now());
  v_receipt_no text;
  v_fy text;
  v_seq bigint;
  v_prefix text;
  v_paid integer;
begin
  perform assert_admin();
  if v_amount is null or v_amount <= 0 then perform app_error('VALIDATION', 'Payment must be a positive amount.'); end if;
  if v_mode <> 'cash' and v_reference is null then perform app_error('VALIDATION', 'A transaction or reference ID is required for this payment mode.'); end if;
  if (v_received at time zone 'Asia/Kolkata')::date > business_today() then perform app_error('VALIDATION', 'Payment date cannot be in the future.'); end if;
  select * into v_membership from memberships where id = (p_payload ->> 'membership_id')::uuid and gym_id = current_gym_id();
  if v_membership.id is null then perform app_error('NOT_FOUND', 'Membership not found.'); end if;
  if v_membership.member_id <> (p_payload ->> 'member_id')::uuid then perform app_error('VALIDATION', 'The membership does not belong to this member.'); end if;
  if v_membership.status = 'cancelled' then perform app_error('CONFLICT', 'A cancelled membership cannot receive payments.'); end if;
  select * into v_invoice from invoices where membership_id = v_membership.id and status = 'finalised' order by invoice_date desc limit 1 for update;
  if v_invoice.id is null then perform app_error('CONFLICT', 'Issue a membership invoice before recording a payment.'); end if;
  if v_invoice.balance_minor <= 0 then perform app_error('CONFLICT', 'This invoice is already settled.'); end if;
  if v_amount > v_invoice.balance_minor then perform app_error('VALIDATION', 'Payment cannot exceed the outstanding balance.'); end if;
  select * into v_member from members where id = v_membership.member_id;
  select invoice_prefix into v_prefix from gyms where id = v_membership.gym_id;
  v_fy := financial_year_for((v_received at time zone 'Asia/Kolkata')::date);
  v_seq := next_counter(v_membership.gym_id, 'receipt', v_fy);
  v_receipt_no := v_prefix || '/RCP/' || v_fy || '/' || lpad(v_seq::text, 5, '0');
  insert into payments (gym_id, member_id, membership_id, invoice_id, receipt_no, amount_minor, mode, reference, status, received_at, notes, recorded_by)
  values (v_membership.gym_id, v_member.id, v_membership.id, v_invoice.id, v_receipt_no, v_amount, v_mode, v_reference, 'paid', v_received, nullif(trim(p_payload ->> 'notes'), ''), auth.uid())
  returning * into v_payment;
  insert into payment_allocations (payment_id, invoice_id, amount_minor) values (v_payment.id, v_invoice.id, v_amount);
  insert into receipts (gym_id, receipt_no, payment_id, member_id, invoice_id, amount_minor, issued_at)
  values (v_membership.gym_id, v_receipt_no, v_payment.id, v_member.id, v_invoice.id, v_amount, v_received);
  select coalesce(sum(amount_minor), 0)::integer into v_paid from payments where invoice_id = v_invoice.id and status = 'paid';
  update invoices set amount_paid_minor = least(total_minor, v_paid), balance_minor = total_minor - least(total_minor, v_paid) where id = v_invoice.id;
  if v_invoice.total_minor - v_paid <= 0 then perform cancel_payment_reminders(v_membership.id, 'Payment settled this billing cycle.'); end if;
  perform queue_notification(v_member.id, v_membership.id, 'payment_receipt', 'whatsapp', now(), v_membership.id::text || ':' || v_payment.id::text);
  perform queue_notification(v_member.id, v_membership.id, 'payment_receipt', 'email', now(), v_membership.id::text || ':' || v_payment.id::text);
  perform write_audit('payment.recorded', 'payment', v_payment.id, null, jsonb_build_object(
    'member_id', v_member.id, 'invoice_id', v_invoice.id, 'amount_minor', v_amount,
    'mode', v_mode, 'receipt_no', v_receipt_no, 'balance_after', greatest(0, v_invoice.total_minor - v_paid)
  ));
  return v_payment;
end;
$$;

create or replace function reminder_schedule()
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_today date := business_today();
  v_gym uuid;
  v_membership memberships;
  v_member members;
  v_prefs notification_preferences;
  v_rule reminder_rules;
  v_anchor date;
  v_target date;
  v_outstanding integer;
  v_queued integer := 0;
  v_cancelled integer := 0;
  v_suppressed integer := 0;
  v_id uuid;
  v_expiry_enabled boolean;
  v_paused boolean;
  v_payment_category boolean;
  v_service_category boolean;
  v_marketing_category boolean;
  v_count integer;
begin
  if not is_service_role() then perform assert_admin(); end if;
  for v_gym in select id from gyms where is_service_role() or id = current_gym_id() loop
    update notification_outbox o set status = 'cancelled', cancelled_at = now(),
      cancel_reason = 'Membership cycle is cancelled, paused, replaced or no longer active.'
    from memberships m
    where o.membership_id = m.id and o.gym_id = v_gym and o.status = 'scheduled'
      and o.category in ('membership_due_4d', 'membership_due_3d', 'membership_due_date', 'membership_overdue', 'membership_expired', 'membership_rejoin_7d', 'membership_rejoin_final')
      and (m.status in ('cancelled', 'frozen', 'on_hold', 'upcoming')
        or not exists (select 1 from members mem where mem.id = m.member_id and mem.status not in ('cancelled', 'enquiry'))
        or exists (select 1 from memberships newer where newer.member_id = m.member_id and newer.id <> m.id and newer.status <> 'cancelled' and newer.start_date > m.end_date)
        or (o.category in ('membership_due_4d', 'membership_due_3d', 'membership_due_date', 'membership_overdue')
          and not exists (select 1 from invoices i where i.membership_id = m.id and i.status = 'finalised' and i.balance_minor > 0)));
    get diagnostics v_count = row_count;
    v_cancelled := v_cancelled + v_count;

    select exists (select 1 from reminder_rules where gym_id = v_gym and trigger_key = 'membership_expired' and enabled) into v_expiry_enabled;
    for v_membership in
      select m.* from memberships m join members mem on mem.id = m.member_id
      where m.gym_id = v_gym and m.status not in ('cancelled', 'frozen', 'on_hold', 'upcoming')
        and mem.status not in ('cancelled', 'enquiry')
        and not exists (select 1 from memberships newer where newer.member_id = m.member_id and newer.id <> m.id and newer.status <> 'cancelled' and newer.start_date > m.end_date)
      order by m.end_date
    loop
      select * into v_member from members where id = v_membership.member_id;
      select * into v_prefs from notification_preferences where member_id = v_membership.member_id;
      if v_prefs.member_id is null then continue; end if;
      v_paused := v_prefs.paused_until is not null and v_prefs.paused_until >= v_today;
      select coalesce(sum(balance_minor), 0)::integer into v_outstanding from invoices where membership_id = v_membership.id and status = 'finalised';
      for v_rule in select * from reminder_rules where gym_id = v_gym and enabled order by sort_order loop
        v_payment_category := v_rule.trigger_key in ('membership_due_4d', 'membership_due_3d', 'membership_due_date', 'membership_overdue');
        v_service_category := v_rule.trigger_key = 'membership_expired';
        v_marketing_category := v_rule.trigger_key in ('membership_rejoin_7d', 'membership_rejoin_final');
        if not (v_payment_category or v_service_category or v_marketing_category) then continue; end if;
        v_anchor := case when v_service_category or v_marketing_category then v_membership.end_date else v_membership.due_date end;
        v_target := v_anchor + v_rule.offset_days;
        if v_target <> v_today then continue; end if;
        if v_rule.trigger_key = 'membership_due_date' and v_expiry_enabled and v_membership.due_date = v_membership.end_date then continue; end if;
        if v_payment_category and v_outstanding <= 0 then continue; end if;
        if v_rule.offset_days < 0 and v_today > v_membership.end_date then continue; end if;
        if v_payment_category and not v_prefs.payment_reminders then v_suppressed := v_suppressed + 1; continue; end if;
        if v_service_category and not v_prefs.service_updates then v_suppressed := v_suppressed + 1; continue; end if;
        if v_marketing_category and not v_prefs.rejoining_marketing then v_suppressed := v_suppressed + 1; continue; end if;
        if v_paused then continue; end if;
        if v_rule.channel_whatsapp and v_prefs.whatsapp_enabled and v_member.phone is not null then
          v_id := queue_notification(v_member.id, v_membership.id, v_rule.trigger_key, 'whatsapp',
            (v_today + v_rule.send_time) at time zone 'Asia/Kolkata', v_membership.id::text || ':' || v_membership.end_date::text);
          if v_id is not null then v_queued := v_queued + 1; else v_suppressed := v_suppressed + 1; end if;
        end if;
        if v_rule.channel_email and v_prefs.email_enabled and v_member.email is not null then
          v_id := queue_notification(v_member.id, v_membership.id, v_rule.trigger_key, 'email',
            (v_today + v_rule.send_time) at time zone 'Asia/Kolkata', v_membership.id::text || ':' || v_membership.end_date::text);
          if v_id is not null then v_queued := v_queued + 1; else v_suppressed := v_suppressed + 1; end if;
        end if;
      end loop;
    end loop;
    insert into audit_logs (gym_id, actor_id, actor_role, action, entity_type, context)
    values (v_gym, auth.uid(), case when auth.uid() is null then null else current_role_name() end,
      'notification.scheduler_run', 'notification_outbox', jsonb_build_object('queued', v_queued, 'cancelled', v_cancelled, 'suppressed', v_suppressed, 'business_date', v_today));
  end loop;
  return jsonb_build_object('queued', v_queued, 'cancelled', v_cancelled, 'suppressed', v_suppressed);
end;
$$;

create or replace function notification_dispatch_context(p_outbox_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_outbox notification_outbox;
  v_member members;
  v_gym gyms;
  v_preferences notification_preferences;
  v_membership memberships;
  v_template notification_templates;
  v_balance integer := 0;
  v_payment payments;
  v_allowed boolean := true;
  v_reason text;
  v_destination text;
  v_payment_category boolean;
  v_service_category boolean;
  v_marketing_category boolean;
  v_membership_notice boolean;
begin
  if not is_service_role() then perform app_error('FORBIDDEN', 'Only the notification worker can authorize delivery.'); end if;
  select * into v_outbox from notification_outbox where id = p_outbox_id for update;
  if v_outbox.id is null then perform app_error('NOT_FOUND', 'Notification not found.'); end if;
  if v_outbox.status <> 'processing' then perform app_error('CONFLICT', 'Notification is not claimed for delivery.'); end if;
  select * into v_member from members where id = v_outbox.member_id and gym_id = v_outbox.gym_id;
  select * into v_gym from gyms where id = v_outbox.gym_id;
  select * into v_preferences from notification_preferences where member_id = v_member.id;
  if v_outbox.membership_id is not null then
    select * into v_membership from memberships where id = v_outbox.membership_id and gym_id = v_outbox.gym_id;
    select coalesce(sum(balance_minor), 0)::integer into v_balance from invoices where membership_id = v_membership.id and status = 'finalised';
  end if;
  select * into v_template from notification_templates where gym_id = v_outbox.gym_id
    and channel::text = v_outbox.channel::text and template_key::text = v_outbox.template_key and is_active;
  v_payment_category := v_outbox.category::text in ('membership_due_4d', 'membership_due_3d', 'membership_due_date', 'membership_overdue');
  v_service_category := v_outbox.category::text in ('welcome', 'payment_receipt', 'invoice_ready', 'renewal_confirmed', 'renewal_request', 'membership_expired');
  v_marketing_category := v_outbox.category::text in ('membership_rejoin_7d', 'membership_rejoin_final');
  v_membership_notice := v_payment_category or v_outbox.category::text in ('membership_expired', 'membership_rejoin_7d', 'membership_rejoin_final');

  if v_member.id is null or v_member.status in ('cancelled', 'enquiry') then
    v_allowed := false; v_reason := 'Member record is no longer active.';
  elsif v_preferences.member_id is null then
    v_allowed := false; v_reason := 'Notification preferences are missing.';
  elsif v_outbox.channel = 'whatsapp' and (not v_preferences.whatsapp_enabled or v_member.phone is null) then
    v_allowed := false; v_reason := 'WhatsApp is disabled or no mobile number is available.';
  elsif v_outbox.channel = 'email' and (not v_preferences.email_enabled or v_member.email is null) then
    v_allowed := false; v_reason := 'Email is disabled or no email address is available.';
  elsif v_service_category and not v_preferences.service_updates then
    v_allowed := false; v_reason := 'Service updates are disabled.';
  elsif v_marketing_category and not v_preferences.rejoining_marketing then
    v_allowed := false; v_reason := 'Rejoining communication is not permitted.';
  elsif v_payment_category and not v_preferences.payment_reminders then
    v_allowed := false; v_reason := 'Payment reminders are disabled.';
  elsif v_membership_notice and (v_membership.id is null or v_membership.status in ('cancelled', 'frozen', 'on_hold', 'upcoming')) then
    v_allowed := false; v_reason := 'Membership is no longer eligible for this notice.';
  elsif v_membership_notice and v_preferences.paused_until is not null and v_preferences.paused_until >= business_today() then
    v_allowed := false; v_reason := 'Member reminders are paused.';
  elsif v_payment_category and v_balance <= 0 then
    v_allowed := false; v_reason := 'The membership balance has been settled.';
  elsif v_membership_notice and exists (
    select 1 from memberships newer where newer.member_id = v_member.id and newer.id <> v_membership.id
      and newer.status <> 'cancelled' and newer.start_date > v_membership.end_date
  ) then
    v_allowed := false; v_reason := 'A later membership period has replaced this cycle.';
  elsif v_outbox.category::text = 'payment_receipt' and not exists (
    select 1 from payments p where p.member_id = v_member.id and p.status = 'paid'
      and p.id::text = split_part(v_outbox.cycle_key, ':', 2)
  ) then
    v_allowed := false; v_reason := 'The related payment is no longer recorded as paid.';
  elsif v_template.id is null then
    v_allowed := false; v_reason := 'No active template is configured for this message.';
  elsif v_outbox.channel = 'whatsapp' and (v_template.approved_at is null or nullif(v_template.provider_template_name, '') is null) then
    v_allowed := false; v_reason := 'The WhatsApp template has not been approved by the provider.';
  end if;

  v_destination := case when v_outbox.channel = 'whatsapp' then v_member.phone else v_member.email end;
  select * into v_payment from payments where id::text = split_part(v_outbox.cycle_key, ':', 2) and member_id = v_member.id;
  return jsonb_build_object(
    'eligible', v_allowed, 'reason', v_reason, 'destination', v_destination,
    'category', v_outbox.category, 'channel', v_outbox.channel, 'template_key', v_outbox.template_key,
    'member_name', v_member.full_name, 'member_code', v_member.member_code,
    'plan_name', v_membership.plan_name_snapshot, 'due_date', v_membership.due_date,
    'expiry_date', v_membership.end_date, 'outstanding_minor', v_balance,
    'payment_amount_minor', v_payment.amount_minor, 'payment_mode', v_payment.mode,
    'receipt_no', v_payment.receipt_no, 'gym_name', v_gym.display_name,
    'support_phone', coalesce(v_gym.settings ->> 'support_phone', v_gym.phone),
    'support_email', coalesce(v_gym.settings ->> 'support_email', v_gym.email),
    'template', case when v_template.id is null then null else to_jsonb(v_template) end
  );
end;
$$;

revoke execute on function cancel_payment_reminders(uuid, text) from public, anon, authenticated;
grant execute on function cancel_payment_reminders(uuid, text) to service_role;

-- ---------------------------------------------------------------------------
-- 6.6 Reminder pipeline (anchors, idempotency, retries, webhooks)
-- (formerly 20261203000100_reminder_pipeline_fixes.sql)
-- ---------------------------------------------------------------------------

-- Reminder pipeline corrections (TSD 8.3, 9.1-9.4, 10.3, 11.4).
--
-- Bugs fixed here:
-- 1. notification_dispatch_context looked up the template with
--    template_key = outbox.template_key, but the outbox stores
--    '<channel>_<category>' while templates store the bare category. Every
--    claimed reminder was therefore suppressed with "No active template".
-- 2. Fee reminders were anchored only to memberships.due_date, which defaults
--    to the membership start date, and were skipped when the current invoice
--    was settled. A paid-up member therefore never received the 4-day / 3-day
--    renewal reminder before expiry (SOP 3.3, 9.3; acceptance test "member due
--    in 4 days receives the configured reminder").
-- 3. Memberships keep status = 'frozen' after membership_freeze; the
--    scheduler/dispatcher treated the raw status as authoritative, so a member
--    who was ever frozen never received another reminder. Status is now derived
--    from effective dates and a daily refresh keeps the stored status current.
-- 4. Retries had no jitter and permanent provider failures could be manually
--    re-queued without any data/configuration change (TSD 9.3).
-- 5. Resend bounces/complaints were not suppressing the address (TSD 11.4).
-- 6. No 7-day rejoining follow-up task was created for expired members (SOP 4,
--    9.4; TSD 8.3).

alter table notification_outbox add column if not exists anchor_kind text
  check (anchor_kind is null or anchor_kind in ('due', 'expiry', 'event'));
alter table notification_outbox add column if not exists anchor_date date;
alter table notification_outbox add column if not exists last_error_code text;
alter table notification_outbox add column if not exists failure_kind text
  check (failure_kind is null or failure_kind in ('transient', 'permanent', 'ambiguous', 'suppressed'));
create index if not exists outbox_provider_message_idx on notification_outbox (provider_message_id)
  where provider_message_id is not null;
create index if not exists outbox_cycle_lookup_idx on notification_outbox (member_id, membership_id, category, channel, anchor_date);

create or replace function notification_is_payment_category(p_category notification_category)
returns boolean
language sql
immutable
as $$
  select p_category::text in ('membership_due_4d', 'membership_due_3d', 'membership_due_date', 'membership_overdue');
$$;

create or replace function notification_is_marketing_category(p_category notification_category)
returns boolean
language sql
immutable
as $$
  select p_category::text in ('membership_rejoin_7d', 'membership_rejoin_final');
$$;

-- Error codes reported by the dispatcher that must never be retried
-- automatically. AMBIGUOUS means the provider may have accepted the message.
create or replace function notification_is_permanent_error(p_code text)
returns boolean
language sql
immutable
as $$
  select coalesce(upper(p_code), '') in (
    'PERMANENT', 'INVALID_RECIPIENT', 'OPTED_OUT', 'TEMPLATE_REJECTED',
    'BOUNCED', 'COMPLAINED', 'AMBIGUOUS', 'SUPPRESSED', 'NOT_CONFIGURED'
  );
$$;

-- TSD 9.2 idempotency key:
--   gym_id:member_id:membership_id:cycle_start:trigger:channel:template_version
-- The trigger segment carries the anchor date (trigger@YYYY-MM-DD) so that an
-- extension/freeze that moves the expiry produces a new, distinct reminder
-- while a repeated scheduler run for the same anchor collides.
create or replace function notification_idempotency_key(
  p_gym_id uuid,
  p_member_id uuid,
  p_membership_id uuid,
  p_cycle_start date,
  p_category notification_category,
  p_anchor_date date,
  p_channel notification_channel,
  p_template_version integer
)
returns text
language sql
immutable
as $$
  select concat_ws(':',
    p_gym_id::text,
    p_member_id::text,
    coalesce(p_membership_id::text, 'none'),
    coalesce(p_cycle_start::text, 'none'),
    p_category::text || case when p_anchor_date is null then '' else '@' || p_anchor_date::text end,
    p_channel::text,
    'v' || coalesce(p_template_version, 1)::text
  );
$$;

create or replace function queue_membership_notice(
  p_member_id uuid,
  p_membership_id uuid,
  p_category notification_category,
  p_channel notification_channel,
  p_scheduled_at timestamptz,
  p_anchor_kind text,
  p_anchor_date date
)
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_member members;
  v_membership memberships;
  v_prefs notification_preferences;
  v_template notification_templates;
  v_key text;
  v_id uuid;
begin
  select * into v_member from members where id = p_member_id;
  if v_member.id is null then return null; end if;
  select * into v_membership from memberships where id = p_membership_id and member_id = p_member_id;
  if v_membership.id is null then return null; end if;
  select * into v_prefs from notification_preferences where member_id = p_member_id;
  if v_prefs.member_id is null then return null; end if;
  if p_channel = 'whatsapp' and (not v_prefs.whatsapp_enabled or v_member.phone is null) then return null; end if;
  if p_channel = 'email' and (not v_prefs.email_enabled or v_member.email is null) then return null; end if;
  if notification_is_marketing_category(p_category) and not v_prefs.rejoining_marketing then return null; end if;
  if p_category = 'membership_expired' and not v_prefs.service_updates then return null; end if;
  if notification_is_payment_category(p_category) and not v_prefs.payment_reminders then return null; end if;
  select * into v_template from notification_templates
  where gym_id = v_member.gym_id and channel = p_channel and template_key = p_category and is_active;
  if v_template.id is null then return null; end if;

  -- Secondary guard: one message per member + cycle + trigger + anchor +
  -- channel regardless of template version, so a template edit between two
  -- scheduler runs on the same day cannot cause a duplicate delivery.
  if exists (
    select 1 from notification_outbox o
    where o.member_id = p_member_id and o.membership_id = p_membership_id
      and o.category = p_category and o.channel = p_channel
      and o.anchor_date is not distinct from p_anchor_date
  ) then
    return null;
  end if;

  v_key := notification_idempotency_key(v_member.gym_id, p_member_id, p_membership_id,
    v_membership.start_date, p_category, p_anchor_date, p_channel, v_template.version);
  insert into notification_outbox (
    gym_id, member_id, membership_id, category, channel, template_key,
    scheduled_at, status, cycle_key, idempotency_key, anchor_kind, anchor_date
  ) values (
    v_member.gym_id, p_member_id, p_membership_id, p_category, p_channel,
    p_channel::text || '_' || p_category::text, p_scheduled_at, 'scheduled',
    p_membership_id::text || ':' || v_membership.start_date::text, v_key, p_anchor_kind, p_anchor_date
  ) on conflict (idempotency_key) do nothing
  returning id into v_id;
  return v_id;
end;
$$;

-- Keeps memberships.status / members.status aligned with the effective,
-- date-derived state. Run daily by cron (see section 8) and on demand by
-- an admin. Cancelled and on-hold rows are only changed by explicit workflows.
create or replace function membership_status_refresh(p_today date default null)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_today date;
  v_gym uuid;
  v_expiring integer;
  v_memberships integer := 0;
  v_members integer := 0;
  v_count integer;
begin
  if not is_service_role() then perform assert_admin(); end if;
  v_today := case when p_today is not null and is_service_role() then p_today else business_today() end;
  for v_gym in select id from gyms where is_service_role() or id = current_gym_id() loop
    select coalesce((settings ->> 'expiring_soon_days')::integer, 7) into v_expiring from gyms where id = v_gym;
    update memberships m
    set status = x.eff
    from (
      select mm.id, effective_membership_status(mm.start_date, mm.end_date, mm.grace_days, v_expiring,
        mm.freeze_start, mm.freeze_end, false, false, v_today) as eff
      from memberships mm
      where mm.gym_id = v_gym and mm.status not in ('cancelled', 'on_hold')
    ) x
    where m.id = x.id and m.status is distinct from x.eff;
    get diagnostics v_count = row_count;
    v_memberships := v_memberships + v_count;

    update members mem
    set status = x.derived
    from (
      select m.id, derive_member_status(m.id) as derived
      from members m
      where m.gym_id = v_gym and m.merged_into_member_id is null
        and m.status not in ('cancelled', 'enquiry')
    ) x
    where mem.id = x.id and mem.status is distinct from x.derived;
    get diagnostics v_count = row_count;
    v_members := v_members + v_count;

    insert into audit_logs (gym_id, actor_id, actor_role, action, entity_type, context)
    values (v_gym, auth.uid(), case when auth.uid() is null then null else current_role_name() end,
      'membership.status_refresh', 'membership',
      jsonb_build_object('memberships_updated', v_memberships, 'members_updated', v_members, 'business_date', v_today));
  end loop;
  return jsonb_build_object('memberships_updated', v_memberships, 'members_updated', v_members, 'business_date', v_today);
end;
$$;

drop function if exists reminder_schedule();

-- Daily reminder sweep (TSD 9.1). Idempotent: running it any number of times
-- on the same business date creates at most one outbox row per
-- member + cycle + trigger + anchor + channel.
create or replace function reminder_schedule(p_today date default null)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_today date;
  v_gym uuid;
  v_expiring integer;
  v_membership memberships;
  v_member members;
  v_prefs notification_preferences;
  v_rule reminder_rules;
  v_eff membership_status;
  v_outstanding integer;
  v_queued integer := 0;
  v_cancelled integer := 0;
  v_suppressed integer := 0;
  v_tasks integer := 0;
  v_id uuid;
  v_expiry_enabled boolean;
  v_paused boolean;
  v_kind text;
  v_anchor date;
  v_anchors jsonb;
  v_anchor_item jsonb;
  v_rejoin_offset integer;
  v_count integer;
  v_scheduled_at timestamptz;
begin
  if not is_service_role() then perform assert_admin(); end if;
  v_today := case when p_today is not null and is_service_role() then p_today else business_today() end;

  for v_gym in select id from gyms where is_service_role() or id = current_gym_id() loop
    select coalesce((settings ->> 'expiring_soon_days')::integer, 7) into v_expiring from gyms where id = v_gym;

    -- Payment / eligibility re-check for rows that have not been sent yet.
    update notification_outbox o
    set status = 'cancelled', cancelled_at = now(), failure_kind = 'suppressed',
        cancel_reason = 'Membership cycle is settled, cancelled, paused, replaced or no longer active.'
    from memberships m
    where o.membership_id = m.id and o.gym_id = v_gym and o.status = 'scheduled'
      and o.category in ('membership_due_4d', 'membership_due_3d', 'membership_due_date', 'membership_overdue',
                         'membership_expired', 'membership_rejoin_7d', 'membership_rejoin_final')
      and (
        m.status in ('cancelled', 'on_hold')
        or effective_membership_status(m.start_date, m.end_date, m.grace_days, v_expiring,
             m.freeze_start, m.freeze_end, false, false, v_today) in ('frozen', 'upcoming')
        or not exists (select 1 from members mem where mem.id = m.member_id and mem.status not in ('cancelled', 'enquiry'))
        or exists (select 1 from memberships newer where newer.member_id = m.member_id and newer.id <> m.id
                     and newer.status <> 'cancelled' and newer.start_date > m.end_date)
        or (notification_is_payment_category(o.category) and coalesce(o.anchor_kind, 'due') = 'due'
            and not exists (select 1 from invoices i where i.membership_id = m.id and i.status = 'finalised' and i.balance_minor > 0))
      );
    get diagnostics v_count = row_count;
    v_cancelled := v_cancelled + v_count;

    select exists (select 1 from reminder_rules where gym_id = v_gym and trigger_key = 'membership_expired' and enabled)
      into v_expiry_enabled;
    select coalesce((select offset_days from reminder_rules where gym_id = v_gym and trigger_key = 'membership_rejoin_7d'), 7)
      into v_rejoin_offset;

    for v_membership in
      select m.* from memberships m join members mem on mem.id = m.member_id
      where m.gym_id = v_gym and m.status not in ('cancelled', 'on_hold')
        and mem.status not in ('cancelled', 'enquiry') and mem.merged_into_member_id is null
        and not exists (select 1 from memberships newer where newer.member_id = m.member_id and newer.id <> m.id
                          and newer.status <> 'cancelled' and newer.start_date > m.end_date)
      order by m.end_date
    loop
      v_eff := effective_membership_status(v_membership.start_date, v_membership.end_date, v_membership.grace_days,
        v_expiring, v_membership.freeze_start, v_membership.freeze_end, false, false, v_today);
      if v_eff in ('frozen', 'upcoming') then continue; end if;
      select * into v_member from members where id = v_membership.member_id;
      select * into v_prefs from notification_preferences where member_id = v_membership.member_id;
      if v_prefs.member_id is null then continue; end if;
      v_paused := v_prefs.paused_until is not null and v_prefs.paused_until >= v_today;
      select coalesce(sum(balance_minor), 0)::integer into v_outstanding
      from invoices where membership_id = v_membership.id and status = 'finalised';

      for v_rule in select * from reminder_rules where gym_id = v_gym and enabled order by sort_order loop
        -- Candidate anchors for this rule.
        v_anchors := '[]'::jsonb;
        if v_rule.trigger_key in ('membership_due_4d', 'membership_due_3d', 'membership_due_date') then
          if v_outstanding > 0 then
            v_anchors := v_anchors || jsonb_build_array(jsonb_build_object('kind', 'due', 'date', v_membership.due_date));
          end if;
          -- The renewal fee falls due at expiry. A newer membership (already
          -- excluded above) means the next cycle has been arranged.
          if not (v_outstanding > 0 and v_membership.due_date = v_membership.end_date) then
            v_anchors := v_anchors || jsonb_build_array(jsonb_build_object('kind', 'expiry', 'date', v_membership.end_date));
          end if;
        elsif v_rule.trigger_key = 'membership_overdue' then
          if v_outstanding > 0 then
            v_anchors := jsonb_build_array(jsonb_build_object('kind', 'due', 'date', v_membership.due_date));
          end if;
        elsif v_rule.trigger_key in ('membership_expired', 'membership_rejoin_7d', 'membership_rejoin_final') then
          v_anchors := jsonb_build_array(jsonb_build_object('kind', 'expiry', 'date', v_membership.end_date));
        end if;

        for v_anchor_item in select value from jsonb_array_elements(v_anchors) loop
          v_kind := v_anchor_item ->> 'kind';
          v_anchor := (v_anchor_item ->> 'date')::date;
          if v_anchor + v_rule.offset_days <> v_today then continue; end if;
          -- The expiry notice replaces a generic due-date notice on expiry day.
          if v_rule.trigger_key = 'membership_due_date' and v_kind = 'expiry' and v_expiry_enabled then continue; end if;
          -- Advance reminders are irrelevant after the membership has ended.
          if v_rule.offset_days < 0 and v_today > v_membership.end_date then continue; end if;
          -- Lifecycle notices after expiry only apply once the membership is actually expired.
          if v_rule.trigger_key in ('membership_rejoin_7d', 'membership_rejoin_final') and v_eff <> 'expired' then continue; end if;
          if notification_is_payment_category(v_rule.trigger_key) and not v_prefs.payment_reminders then
            v_suppressed := v_suppressed + 1; continue;
          end if;
          if v_rule.trigger_key = 'membership_expired' and not v_prefs.service_updates then
            v_suppressed := v_suppressed + 1; continue;
          end if;
          -- Rejoining is marketing: it needs its own permission (TSD 10.3).
          if notification_is_marketing_category(v_rule.trigger_key) and not v_prefs.rejoining_marketing then
            v_suppressed := v_suppressed + 1; continue;
          end if;
          if v_paused then v_suppressed := v_suppressed + 1; continue; end if;
          v_scheduled_at := (v_today + v_rule.send_time) at time zone 'Asia/Kolkata';
          if v_rule.channel_whatsapp and v_prefs.whatsapp_enabled and v_member.phone is not null then
            v_id := queue_membership_notice(v_member.id, v_membership.id, v_rule.trigger_key, 'whatsapp', v_scheduled_at, v_kind, v_anchor);
            if v_id is not null then v_queued := v_queued + 1; end if;
          end if;
          if v_rule.channel_email and v_prefs.email_enabled and v_member.email is not null then
            v_id := queue_membership_notice(v_member.id, v_membership.id, v_rule.trigger_key, 'email', v_scheduled_at, v_kind, v_anchor);
            if v_id is not null then v_queued := v_queued + 1; end if;
          end if;
        end loop;
      end loop;

      -- SOP 4 / TSD 8.3: an internal follow-up task is created for expired
      -- members regardless of marketing permission (it is not a message).
      if v_eff = 'expired'
         and v_today >= v_membership.end_date + v_rejoin_offset
         and v_today <= v_membership.end_date + 30
         and not exists (
           select 1 from tasks t where t.membership_id = v_membership.id and t.task_type = 'renewal_follow_up'
         ) then
        insert into tasks (gym_id, member_id, membership_id, task_type, title, description, due_date, priority)
        values (v_gym, v_member.id, v_membership.id, 'renewal_follow_up',
          'Rejoining follow-up: ' || v_member.full_name,
          'Membership ended on ' || to_char(v_membership.end_date, 'DD Mon YYYY')
            || '. Contact only through permitted channels'
            || case when v_prefs.rejoining_marketing then '.' else ' (member has not opted in to rejoining messages).' end,
          v_today, 'normal');
        v_tasks := v_tasks + 1;
      end if;
    end loop;

    insert into audit_logs (gym_id, actor_id, actor_role, action, entity_type, context)
    values (v_gym, auth.uid(), case when auth.uid() is null then null else current_role_name() end,
      'notification.scheduler_run', 'notification_outbox',
      jsonb_build_object('queued', v_queued, 'cancelled', v_cancelled, 'suppressed', v_suppressed,
        'tasks_created', v_tasks, 'business_date', v_today));
  end loop;
  return jsonb_build_object('queued', v_queued, 'cancelled', v_cancelled, 'suppressed', v_suppressed,
    'tasks_created', v_tasks, 'business_date', v_today);
end;
$$;

-- Final eligibility check made by the dispatcher immediately before a send
-- (PRD 5.2 step 10, PRD 7.4).
create or replace function notification_dispatch_context(p_outbox_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_outbox notification_outbox;
  v_member members;
  v_gym gyms;
  v_preferences notification_preferences;
  v_membership memberships;
  v_template notification_templates;
  v_balance integer := 0;
  v_payment payments;
  v_invoice invoices;
  v_allowed boolean := true;
  v_reason text;
  v_destination text;
  v_payment_category boolean;
  v_service_category boolean;
  v_marketing_category boolean;
  v_membership_notice boolean;
  v_eff membership_status;
  v_expiring integer;
begin
  if not is_service_role() then perform app_error('FORBIDDEN', 'Only the notification worker can authorize delivery.'); end if;
  select * into v_outbox from notification_outbox where id = p_outbox_id for update;
  if v_outbox.id is null then perform app_error('NOT_FOUND', 'Notification not found.'); end if;
  if v_outbox.status <> 'processing' then perform app_error('CONFLICT', 'Notification is not claimed for delivery.'); end if;
  select * into v_member from members where id = v_outbox.member_id and gym_id = v_outbox.gym_id;
  select * into v_gym from gyms where id = v_outbox.gym_id;
  v_expiring := coalesce((v_gym.settings ->> 'expiring_soon_days')::integer, 7);
  select * into v_preferences from notification_preferences where member_id = v_member.id;
  if v_outbox.membership_id is not null then
    select * into v_membership from memberships where id = v_outbox.membership_id and gym_id = v_outbox.gym_id;
    select coalesce(sum(balance_minor), 0)::integer into v_balance
      from invoices where membership_id = v_membership.id and status = 'finalised';
    select * into v_invoice from invoices where membership_id = v_membership.id and status <> 'cancelled'
      order by invoice_date desc limit 1;
    if v_membership.id is not null then
      v_eff := effective_membership_status(v_membership.start_date, v_membership.end_date, v_membership.grace_days,
        v_expiring, v_membership.freeze_start, v_membership.freeze_end,
        v_membership.status = 'on_hold', v_membership.status = 'cancelled');
    end if;
  end if;
  -- Bug fix: templates are keyed by category, not by '<channel>_<category>'.
  select * into v_template from notification_templates
    where gym_id = v_outbox.gym_id and channel = v_outbox.channel and template_key = v_outbox.category and is_active;
  v_payment_category := notification_is_payment_category(v_outbox.category);
  v_service_category := v_outbox.category::text in ('welcome', 'payment_receipt', 'invoice_ready', 'renewal_confirmed', 'renewal_request', 'membership_expired');
  v_marketing_category := notification_is_marketing_category(v_outbox.category);
  v_membership_notice := v_payment_category or v_outbox.category::text in ('membership_expired', 'membership_rejoin_7d', 'membership_rejoin_final');

  if v_member.id is null or v_member.status in ('cancelled', 'enquiry') or v_member.merged_into_member_id is not null then
    v_allowed := false; v_reason := 'Member record is no longer active.';
  elsif v_preferences.member_id is null then
    v_allowed := false; v_reason := 'Notification preferences are missing.';
  elsif v_outbox.channel = 'whatsapp' and (not v_preferences.whatsapp_enabled or v_member.phone is null) then
    v_allowed := false; v_reason := 'WhatsApp is disabled or no mobile number is available.';
  elsif v_outbox.channel = 'email' and (not v_preferences.email_enabled or v_member.email is null) then
    v_allowed := false; v_reason := 'Email is disabled or no email address is available.';
  elsif v_service_category and not v_preferences.service_updates then
    v_allowed := false; v_reason := 'Service updates are disabled.';
  elsif v_marketing_category and not v_preferences.rejoining_marketing then
    v_allowed := false; v_reason := 'Rejoining communication is not permitted.';
  elsif v_payment_category and not v_preferences.payment_reminders then
    v_allowed := false; v_reason := 'Payment reminders are disabled.';
  elsif v_membership_notice and (v_membership.id is null or v_eff in ('cancelled', 'frozen', 'on_hold', 'upcoming')) then
    v_allowed := false; v_reason := 'Membership is no longer eligible for this notice.';
  elsif v_membership_notice and v_preferences.paused_until is not null and v_preferences.paused_until >= business_today() then
    v_allowed := false; v_reason := 'Member reminders are paused.';
  elsif v_payment_category and coalesce(v_outbox.anchor_kind, 'due') = 'due' and v_balance <= 0 then
    v_allowed := false; v_reason := 'The membership balance has been settled.';
  elsif v_membership_notice and exists (
    select 1 from memberships newer where newer.member_id = v_member.id and newer.id <> v_membership.id
      and newer.status <> 'cancelled' and newer.start_date > v_membership.end_date
  ) then
    v_allowed := false; v_reason := 'A later membership period has replaced this cycle.';
  elsif v_marketing_category and v_eff <> 'expired' then
    v_allowed := false; v_reason := 'The member is no longer expired.';
  elsif v_outbox.category::text = 'payment_receipt' and not exists (
    select 1 from payments p where p.member_id = v_member.id and p.status = 'paid'
      and p.id::text = split_part(v_outbox.cycle_key, ':', 2)
  ) then
    v_allowed := false; v_reason := 'The related payment is no longer recorded as paid.';
  elsif v_template.id is null then
    v_allowed := false; v_reason := 'No active template is configured for this message.';
  elsif v_outbox.channel = 'whatsapp' and (v_template.approved_at is null or nullif(v_template.provider_template_name, '') is null) then
    v_allowed := false; v_reason := 'The WhatsApp template has not been approved by the provider.';
  end if;

  v_destination := case when v_outbox.channel = 'whatsapp' then v_member.phone else v_member.email end;
  select * into v_payment from payments where id::text = split_part(v_outbox.cycle_key, ':', 2) and member_id = v_member.id;
  return jsonb_build_object(
    'outbox_id', v_outbox.id,
    'idempotency_key', v_outbox.idempotency_key,
    'eligible', v_allowed, 'reason', v_reason, 'destination', v_destination,
    'category', v_outbox.category, 'channel', v_outbox.channel, 'template_key', v_outbox.template_key,
    'member_name', v_member.full_name, 'member_code', v_member.member_code,
    'plan_name', v_membership.plan_name_snapshot, 'due_date', coalesce(v_outbox.anchor_date, v_membership.due_date),
    'expiry_date', v_membership.end_date, 'outstanding_minor', v_balance,
    'payment_amount_minor', v_payment.amount_minor, 'payment_mode', v_payment.mode,
    'receipt_no', v_payment.receipt_no, 'invoice_no', v_invoice.invoice_no,
    'gym_name', v_gym.display_name,
    'support_phone', coalesce(v_gym.settings ->> 'support_phone', v_gym.phone),
    'support_email', coalesce(v_gym.settings ->> 'support_email', v_gym.email),
    'template', case when v_template.id is null then null else jsonb_build_object(
      'channel', v_template.channel, 'provider_template_name', v_template.provider_template_name,
      'language', v_template.language, 'subject', v_template.subject, 'body', v_template.body,
      'version', v_template.version) end
  );
end;
$$;

-- Bounded retries with exponential backoff and jitter; permanent failures are
-- never re-queued automatically (TSD 9.3).
create or replace function notification_complete(
  p_outbox_id uuid,
  p_result text,
  p_provider text default 'unknown',
  p_provider_message_id text default null,
  p_error_code text default null,
  p_error_message text default null
)
returns notification_outbox
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_outbox notification_outbox;
  v_attempt integer;
  v_backoff integer;
  v_jitter integer;
  v_message text := left(coalesce(p_error_message, 'Provider error'), 500);
begin
  if not (is_service_role() or is_admin()) then
    perform app_error('FORBIDDEN', 'Only the reminder worker can complete notifications.');
  end if;
  select * into v_outbox from notification_outbox where id = p_outbox_id for update;
  if v_outbox.id is null then perform app_error('NOT_FOUND', 'Notification not found.'); end if;
  if v_outbox.status not in ('processing', 'scheduled') then
    perform app_error('CONFLICT', 'This notification is no longer awaiting delivery.');
  end if;
  v_attempt := v_outbox.attempts + 1;
  insert into notification_attempts (outbox_id, provider, attempt_number, result, error_code, error_message, provider_message_id)
  values (p_outbox_id, coalesce(p_provider, 'unknown'), v_attempt, p_result, p_error_code,
    case when p_error_message is null then null else left(p_error_message, 500) end, p_provider_message_id);

  if p_result in ('sent', 'delivered', 'accepted') then
    update notification_outbox set
      status = case when p_result = 'delivered' then 'delivered'::notification_status else 'sent'::notification_status end,
      attempts = v_attempt, provider_message_id = p_provider_message_id,
      sent_at = now(), delivered_at = case when p_result = 'delivered' then now() else delivered_at end,
      last_error = null, last_error_code = null, failure_kind = null, locked_at = null, locked_by = null
    where id = p_outbox_id returning * into v_outbox;
  elsif p_result = 'suppressed' then
    update notification_outbox set
      status = 'suppressed', attempts = v_attempt, failure_kind = 'suppressed',
      last_error = coalesce(p_error_message, 'Suppressed by preference or membership state.'),
      last_error_code = coalesce(p_error_code, 'SUPPRESSED'), locked_at = null, locked_by = null
    where id = p_outbox_id returning * into v_outbox;
  elsif notification_is_permanent_error(p_error_code) then
    update notification_outbox set
      status = 'failed', attempts = v_attempt, last_error = v_message, last_error_code = upper(p_error_code),
      failure_kind = case when upper(p_error_code) = 'AMBIGUOUS' then 'ambiguous' else 'permanent' end,
      locked_at = null, locked_by = null
    where id = p_outbox_id returning * into v_outbox;
  elsif v_attempt < v_outbox.max_attempts then
    v_backoff := least(3600, 60 * power(2, greatest(0, v_attempt - 1))::integer);
    v_jitter := floor(random() * greatest(1, v_backoff / 5))::integer;
    update notification_outbox set
      status = 'scheduled', attempts = v_attempt, last_error = v_message,
      last_error_code = coalesce(p_error_code, 'TRANSIENT'), failure_kind = 'transient',
      next_attempt_at = now() + make_interval(secs => v_backoff + v_jitter),
      locked_at = null, locked_by = null
    where id = p_outbox_id returning * into v_outbox;
  else
    update notification_outbox set
      status = 'failed', attempts = v_attempt, last_error = v_message,
      last_error_code = coalesce(p_error_code, 'TRANSIENT'), failure_kind = 'transient',
      locked_at = null, locked_by = null
    where id = p_outbox_id returning * into v_outbox;
  end if;
  return v_outbox;
end;
$$;

create or replace function notification_retry(p_outbox_id uuid)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_outbox notification_outbox;
  v_last notification_attempts;
  v_changed boolean;
begin
  perform assert_admin();
  select * into v_outbox from notification_outbox where id = p_outbox_id and gym_id = current_gym_id() for update;
  if v_outbox.id is null then perform app_error('NOT_FOUND', 'Notification not found.'); end if;
  if v_outbox.status <> 'failed' then perform app_error('CONFLICT', 'Only a failed notification can be retried.'); end if;
  if v_outbox.attempts >= v_outbox.max_attempts then
    perform app_error('CONFLICT', 'This notification has reached its maximum retry count.');
  end if;
  select * into v_last from notification_attempts where outbox_id = p_outbox_id order by attempt_number desc limit 1;
  if coalesce(v_outbox.failure_kind, '') = 'permanent' then
    select exists (select 1 from members m where m.id = v_outbox.member_id and m.updated_at > coalesce(v_last.attempted_at, v_outbox.updated_at))
        or exists (select 1 from notification_preferences np where np.member_id = v_outbox.member_id and np.updated_at > coalesce(v_last.attempted_at, v_outbox.updated_at))
        or exists (select 1 from notification_templates t where t.gym_id = v_outbox.gym_id and t.channel = v_outbox.channel
                     and t.template_key = v_outbox.category and t.updated_at > coalesce(v_last.attempted_at, v_outbox.updated_at))
      into v_changed;
    if not v_changed then
      perform app_error('CONFLICT', 'This message failed permanently. Correct the contact details, preferences or template before retrying.');
    end if;
  end if;
  update notification_outbox set status = 'scheduled', scheduled_at = now(), next_attempt_at = null,
    last_error = null, last_error_code = null, failure_kind = null, cancel_reason = null
  where id = p_outbox_id;
  perform write_audit('notification.retry_queued', 'notification_outbox', p_outbox_id, null, jsonb_build_object(
    'attempts', v_outbox.attempts, 'max_attempts', v_outbox.max_attempts, 'previous_failure', v_outbox.failure_kind));
end;
$$;

-- Verified provider events (signature checked in the Edge Function) are
-- de-duplicated by provider event id and mapped to outbox states. Hard bounces
-- and complaints suppress the address (TSD 11.4).
create or replace function notification_webhook_update(
  p_provider text,
  p_event_id text,
  p_event_type text,
  p_payload_hash text,
  p_provider_message_id text,
  p_status text
)
returns boolean
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_inserted integer;
  v_outbox notification_outbox;
begin
  if not is_service_role() then perform app_error('FORBIDDEN', 'Webhook processing is restricted to the provider worker.'); end if;
  if coalesce(p_event_id, '') = '' then perform app_error('VALIDATION', 'Provider event id is required.'); end if;
  insert into provider_webhook_events (provider, provider_event_id, event_type, payload_hash, processed_at)
  values (p_provider, p_event_id, left(coalesce(p_event_type, 'unknown'), 100), p_payload_hash, now())
  on conflict (provider, provider_event_id) do nothing;
  get diagnostics v_inserted = row_count;
  if v_inserted = 0 then return false; end if;

  select * into v_outbox from notification_outbox where provider_message_id = p_provider_message_id
  order by created_at desc limit 1 for update;
  if v_outbox.id is null then return true; end if;

  if p_status = 'delivered' then
    update notification_outbox set status = 'delivered', delivered_at = coalesce(delivered_at, now())
    where id = v_outbox.id and status in ('sent', 'delivered');
  elsif p_status in ('failed', 'bounced', 'complained') then
    update notification_outbox set status = 'failed',
      failure_kind = 'permanent',
      last_error_code = upper(p_status),
      last_error = case p_status
        when 'bounced' then 'Provider reported a hard bounce. The address has been suppressed.'
        when 'complained' then 'Recipient marked the message as spam. Email has been suppressed.'
        else 'Provider reported delivery failure.' end
    where id = v_outbox.id and status in ('sent', 'delivered', 'processing');
    insert into notification_attempts (outbox_id, provider, attempt_number, result, error_code, error_message, provider_message_id)
    values (v_outbox.id, p_provider, v_outbox.attempts + 1, 'webhook_' || p_status, upper(p_status),
      'Provider event ' || left(coalesce(p_event_type, ''), 100), p_provider_message_id);
    if p_status in ('bounced', 'complained') and v_outbox.channel = 'email' then
      update notification_preferences set email_enabled = false, updated_at = now()
      where member_id = v_outbox.member_id and email_enabled;
      insert into consent_records (gym_id, subject_id, purpose, channel, choice, wording_version, source)
      values (v_outbox.gym_id, v_outbox.member_id, 'notification_channel', 'email', false,
        'provider-suppression-v1', p_provider || '_' || p_status);
      update notification_outbox set status = 'cancelled', cancelled_at = now(), failure_kind = 'suppressed',
        cancel_reason = 'Email address suppressed after a provider ' || p_status || ' event.'
      where member_id = v_outbox.member_id and channel = 'email' and status = 'scheduled';
      insert into audit_logs (gym_id, actor_id, actor_role, action, entity_type, entity_id, reason, context)
      values (v_outbox.gym_id, null, null, 'notification.email_suppressed', 'member', v_outbox.member_id,
        'Provider ' || p_status || ' event', jsonb_build_object('provider', p_provider, 'outbox_id', v_outbox.id));
    end if;
  end if;
  return true;
end;
$$;

-- Notification list now also returns anchor/failure details.
create or replace function notifications_list(p_filters jsonb default '{}'::jsonb)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_search text := lower(trim(coalesce(p_filters ->> 'search', '')));
  v_channel text := coalesce(p_filters ->> 'channel', 'all');
  v_status text := coalesce(p_filters ->> 'status', 'all');
  v_category text := coalesce(p_filters ->> 'category', 'all');
  v_member uuid := nullif(p_filters ->> 'member_id', '')::uuid;
  v_from date := nullif(p_filters ->> 'from', '')::date;
  v_to date := nullif(p_filters ->> 'to', '')::date;
  v_page integer := greatest(1, coalesce((p_filters ->> 'page')::integer, 1));
  v_page_size integer := least(100, greatest(1, coalesce((p_filters ->> 'page_size')::integer, 20)));
  v_rows jsonb;
  v_total integer;
begin
  perform assert_admin();
  with base as (
    select o.*, m.full_name, m.member_code
    from notification_outbox o join members m on m.id = o.member_id
    where o.gym_id = current_gym_id()
      and (v_channel = 'all' or o.channel::text = v_channel)
      and (v_status = 'all' or o.status::text = v_status)
      and (v_category = 'all' or o.category::text = v_category)
      and (v_member is null or o.member_id = v_member)
      and (v_from is null or (o.scheduled_at at time zone 'Asia/Kolkata')::date >= v_from)
      and (v_to is null or (o.scheduled_at at time zone 'Asia/Kolkata')::date <= v_to)
      and (v_search = '' or lower(m.full_name) like '%' || v_search || '%'
           or lower(m.member_code) like '%' || v_search || '%'
           or lower(o.category::text) like '%' || v_search || '%'
           or lower(coalesce(o.last_error, '')) like '%' || v_search || '%')
  )
  select count(*)::integer into v_total from base;
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', id, 'member_id', member_id, 'member_name', full_name, 'member_code', member_code,
    'membership_id', membership_id, 'category', category, 'channel', channel,
    'template_key', template_key, 'scheduled_at', scheduled_at, 'status', status,
    'attempts', attempts, 'max_attempts', max_attempts, 'next_attempt_at', next_attempt_at,
    'provider_message_id', provider_message_id, 'last_error', last_error,
    'last_error_code', last_error_code, 'failure_kind', failure_kind,
    'anchor_kind', anchor_kind, 'anchor_date', anchor_date,
    'sent_at', sent_at, 'delivered_at', delivered_at, 'cancelled_at', cancelled_at,
    'cancel_reason', cancel_reason, 'cycle_key', cycle_key,
    'idempotency_key', idempotency_key, 'created_at', created_at
  ) order by scheduled_at desc), '[]'::jsonb) into v_rows
  from (select * from base order by scheduled_at desc limit v_page_size offset (v_page - 1) * v_page_size) x;
  return jsonb_build_object('rows', v_rows, 'total', v_total, 'page', v_page, 'page_size', v_page_size);
end;
$$;

revoke all on function notification_is_payment_category(notification_category) from public, anon, authenticated;
revoke all on function notification_is_marketing_category(notification_category) from public, anon, authenticated;
revoke all on function notification_is_permanent_error(text) from public, anon, authenticated;
revoke all on function notification_idempotency_key(uuid, uuid, uuid, date, notification_category, date, notification_channel, integer) from public, anon, authenticated;
revoke all on function queue_membership_notice(uuid, uuid, notification_category, notification_channel, timestamptz, text, date) from public, anon, authenticated;
revoke all on function membership_status_refresh(date) from public, anon;
revoke all on function reminder_schedule(date) from public, anon;
revoke all on function notification_dispatch_context(uuid) from public, anon, authenticated;
revoke all on function notification_complete(uuid, text, text, text, text, text) from public, anon, authenticated;
revoke all on function notification_retry(uuid) from public, anon;
revoke all on function notification_webhook_update(text, text, text, text, text, text) from public, anon, authenticated;
revoke all on function notifications_list(jsonb) from public, anon;

grant execute on function notification_is_payment_category(notification_category) to service_role;
grant execute on function notification_is_marketing_category(notification_category) to service_role;
grant execute on function notification_is_permanent_error(text) to service_role;
grant execute on function notification_idempotency_key(uuid, uuid, uuid, date, notification_category, date, notification_channel, integer) to service_role;
grant execute on function membership_status_refresh(date) to authenticated, service_role;
grant execute on function reminder_schedule(date) to authenticated, service_role;
grant execute on function notification_dispatch_context(uuid) to service_role;
grant execute on function notification_complete(uuid, text, text, text, text, text) to service_role;
grant execute on function notification_retry(uuid) to authenticated;
grant execute on function notification_webhook_update(text, text, text, text, text, text) to service_role;
grant execute on function notifications_list(jsonb) to authenticated;

-- ---------------------------------------------------------------------------
-- 6.7 Finance: credit/debit notes, cancellations, payment disputes
-- (formerly 20261203000200_finance_adjustments_disputes.sql)
-- ---------------------------------------------------------------------------

-- Invoice adjustments (credit/debit notes, cancellation) and payment dispute
-- review (TSD 6.x, 7.3; SOP 6; PRD 6.4). Original invoices remain immutable:
-- adjustments are separate numbered documents and invoice balances are always
-- re-derived from payments and adjustments.

alter table invoices add column if not exists credit_minor integer not null default 0 check (credit_minor >= 0);
alter table invoices add column if not exists debit_minor integer not null default 0 check (debit_minor >= 0);
alter table invoices add column if not exists refund_due_minor integer not null default 0 check (refund_due_minor >= 0);

-- The original constraints assumed balance = total - paid. Balance now also
-- reflects credit and debit notes, so the derivation moves to a trigger.
do $$
declare r record;
begin
  for r in
    select conname from pg_constraint
    where conrelid = 'public.invoices'::regclass and contype = 'c'
      and (pg_get_constraintdef(oid) ilike '%balance_minor = %' or pg_get_constraintdef(oid) ilike '%amount_paid_minor <= total_minor%')
  loop
    execute format('alter table invoices drop constraint %I', r.conname);
  end loop;
end;
$$;

alter table document_counters drop constraint if exists document_counters_counter_type_check;
alter table document_counters add constraint document_counters_counter_type_check
  check (counter_type in ('member', 'invoice', 'receipt', 'staff', 'credit_note', 'debit_note'));

alter table invoice_adjustments add column if not exists adjustment_no text;
alter table invoice_adjustments add column if not exists member_id uuid references members (id) on delete restrict;
alter table invoice_adjustments add column if not exists created_by uuid references profiles (id) on delete set null;
alter table invoice_adjustments add column if not exists balance_before_minor integer;
alter table invoice_adjustments add column if not exists balance_after_minor integer;
create unique index if not exists invoice_adjustments_no_idx on invoice_adjustments (gym_id, adjustment_no) where adjustment_no is not null;
create index if not exists invoice_adjustments_invoice_idx on invoice_adjustments (invoice_id, created_at);

-- Adjustments are append-only.
create or replace function protect_invoice_adjustment()
returns trigger
language plpgsql
as $$
begin
  raise exception 'Invoice adjustments are append-only.' using errcode = 'check_violation';
end;
$$;
drop trigger if exists invoice_adjustments_append_only on invoice_adjustments;
create trigger invoice_adjustments_append_only before update or delete on invoice_adjustments
for each row execute function protect_invoice_adjustment();

-- Every invoice update re-derives paid, credit, debit, balance and refund due
-- from the ledger rows, so no RPC can leave the invoice out of balance.
create or replace function invoice_recompute_balance()
returns trigger
language plpgsql
as $$
declare
  v_paid integer;
  v_credit integer;
  v_debit integer;
  v_net integer;
begin
  select coalesce(sum(amount_minor), 0)::integer into v_paid from payments where invoice_id = new.id and status = 'paid';
  select coalesce(sum(amount_minor) filter (where adjustment_type = 'credit_note'), 0)::integer,
         coalesce(sum(amount_minor) filter (where adjustment_type = 'debit_note'), 0)::integer
    into v_credit, v_debit
  from invoice_adjustments where invoice_id = new.id;
  v_net := new.total_minor + v_debit - v_credit;
  new.amount_paid_minor := v_paid;
  new.credit_minor := v_credit;
  new.debit_minor := v_debit;
  if new.status = 'cancelled' then
    new.balance_minor := 0;
    new.refund_due_minor := v_paid;
  else
    new.balance_minor := greatest(0, v_net - v_paid);
    new.refund_due_minor := greatest(0, v_paid - v_net);
  end if;
  return new;
end;
$$;
drop trigger if exists invoices_recompute_balance on invoices;
create trigger invoices_recompute_balance before update on invoices
for each row execute function invoice_recompute_balance();

create or replace function invoice_adjustment_json(p_adjustment invoice_adjustments)
returns jsonb
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select to_jsonb(p_adjustment) || jsonb_build_object(
    'invoice_no', i.invoice_no,
    'member_name', m.full_name,
    'member_code', m.member_code,
    'created_by_name', pr.display_name
  )
  from invoices i
  join members m on m.id = i.member_id
  left join profiles pr on pr.id = coalesce(p_adjustment.created_by, p_adjustment.approved_by)
  where i.id = p_adjustment.invoice_id;
$$;

create or replace function invoice_cancel(p_invoice_id uuid, p_reason text)
returns invoices
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_invoice invoices;
  v_before integer;
begin
  perform assert_admin();
  if length(trim(coalesce(p_reason, ''))) < 5 then perform app_error('VALIDATION', 'A reason is required to cancel an invoice.'); end if;
  select * into v_invoice from invoices where id = p_invoice_id and gym_id = current_gym_id() for update;
  if v_invoice.id is null then perform app_error('NOT_FOUND', 'Invoice not found.'); end if;
  if v_invoice.status <> 'finalised' then perform app_error('CONFLICT', 'Only a finalised invoice can be cancelled.'); end if;
  if exists (select 1 from payments where invoice_id = p_invoice_id and status = 'paid') then
    perform app_error('CONFLICT', 'Reverse the recorded payments or issue a credit note before cancelling this invoice.');
  end if;
  v_before := v_invoice.balance_minor;
  insert into invoice_adjustments (gym_id, invoice_id, member_id, adjustment_type, amount_minor, reason, approved_by, created_by,
    balance_before_minor, balance_after_minor)
  values (v_invoice.gym_id, v_invoice.id, v_invoice.member_id, 'cancellation', greatest(1, v_invoice.total_minor + v_invoice.debit_minor - v_invoice.credit_minor),
    trim(p_reason), auth.uid(), auth.uid(), v_before, 0);
  update invoices set status = 'cancelled', cancelled_at = now(), cancellation_reason = trim(p_reason), updated_at = now()
  where id = p_invoice_id returning * into v_invoice;
  perform cancel_fee_reminders(v_invoice.membership_id, 'Invoice cancelled.');
  perform write_audit('invoice.cancelled', 'invoice', p_invoice_id, p_reason, jsonb_build_object(
    'invoice_no', v_invoice.invoice_no, 'total_minor', v_invoice.total_minor, 'balance_before_minor', v_before));
  return v_invoice;
end;
$$;

create or replace function invoice_adjustment_create(
  p_invoice_id uuid,
  p_type invoice_adjustment_type,
  p_amount_minor integer,
  p_reason text
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_invoice invoices;
  v_adjustment invoice_adjustments;
  v_prefix text;
  v_fy text;
  v_seq bigint;
  v_no text;
  v_net integer;
begin
  perform assert_admin();
  if length(trim(coalesce(p_reason, ''))) < 5 then perform app_error('VALIDATION', 'Give a reason of at least 5 characters for the adjustment.'); end if;
  select * into v_invoice from invoices where id = p_invoice_id and gym_id = current_gym_id() for update;
  if v_invoice.id is null then perform app_error('NOT_FOUND', 'Invoice not found.'); end if;
  if v_invoice.status <> 'finalised' then perform app_error('CONFLICT', 'Only a finalised invoice can be adjusted.'); end if;

  if p_type = 'cancellation' then
    perform invoice_cancel(p_invoice_id, p_reason);
    select * into v_adjustment from invoice_adjustments where invoice_id = p_invoice_id and adjustment_type = 'cancellation'
      order by created_at desc limit 1;
    return invoice_adjustment_json(v_adjustment);
  end if;

  if p_amount_minor is null or p_amount_minor <= 0 then perform app_error('VALIDATION', 'Adjustment amount must be greater than zero.'); end if;
  v_net := v_invoice.total_minor + v_invoice.debit_minor - v_invoice.credit_minor;
  if p_type = 'credit_note' and p_amount_minor > v_net then
    perform app_error('VALIDATION', 'A credit note cannot exceed the invoice value after earlier adjustments.');
  end if;
  if p_type = 'debit_note' and p_amount_minor > v_invoice.total_minor * 10 then
    perform app_error('VALIDATION', 'The debit note amount is not plausible for this invoice.');
  end if;

  select invoice_prefix into v_prefix from gyms where id = v_invoice.gym_id;
  v_fy := financial_year_for(business_today());
  v_seq := next_counter(v_invoice.gym_id, p_type::text, v_fy);
  v_no := v_prefix || case when p_type = 'credit_note' then '/CN/' else '/DN/' end || v_fy || '/' || lpad(v_seq::text, 5, '0');

  insert into invoice_adjustments (gym_id, invoice_id, member_id, adjustment_type, amount_minor, reason, approved_by, created_by,
    adjustment_no, balance_before_minor)
  values (v_invoice.gym_id, v_invoice.id, v_invoice.member_id, p_type, p_amount_minor, trim(p_reason), auth.uid(), auth.uid(),
    v_no, v_invoice.balance_minor)
  returning * into v_adjustment;
  -- Touch the invoice so the trigger re-derives balance; core fields are untouched.
  update invoices set updated_at = now() where id = v_invoice.id returning * into v_invoice;
  -- balance_after is recorded on a fresh row: adjustments are append-only, so
  -- compute it before insert instead.
  if v_invoice.balance_minor = 0 then
    perform cancel_payment_reminders(v_invoice.membership_id, 'Invoice balance settled by credit note.');
  end if;
  perform write_audit('invoice.adjusted', 'invoice', v_invoice.id, p_reason, jsonb_build_object(
    'adjustment_id', v_adjustment.id, 'adjustment_no', v_no, 'type', p_type, 'amount_minor', p_amount_minor,
    'balance_before_minor', v_adjustment.balance_before_minor, 'balance_after_minor', v_invoice.balance_minor,
    'refund_due_minor', v_invoice.refund_due_minor));
  return invoice_adjustment_json(v_adjustment) || jsonb_build_object(
    'balance_after_minor', v_invoice.balance_minor, 'refund_due_minor', v_invoice.refund_due_minor);
end;
$$;

-- balance_after_minor must be known at insert time; fill it in a BEFORE INSERT
-- trigger from the ledger so the append-only rule still holds.
create or replace function invoice_adjustment_fill_balance()
returns trigger
language plpgsql
as $$
declare
  v_invoice invoices;
  v_paid integer;
  v_credit integer;
  v_debit integer;
begin
  if new.adjustment_type = 'cancellation' then
    new.balance_after_minor := 0;
    return new;
  end if;
  select * into v_invoice from invoices where id = new.invoice_id;
  select coalesce(sum(amount_minor), 0)::integer into v_paid from payments where invoice_id = new.invoice_id and status = 'paid';
  select coalesce(sum(amount_minor) filter (where adjustment_type = 'credit_note'), 0)::integer,
         coalesce(sum(amount_minor) filter (where adjustment_type = 'debit_note'), 0)::integer
    into v_credit, v_debit from invoice_adjustments where invoice_id = new.invoice_id;
  if new.adjustment_type = 'credit_note' then v_credit := v_credit + new.amount_minor; end if;
  if new.adjustment_type = 'debit_note' then v_debit := v_debit + new.amount_minor; end if;
  new.balance_after_minor := greatest(0, v_invoice.total_minor + v_debit - v_credit - v_paid);
  return new;
end;
$$;
drop trigger if exists invoice_adjustments_fill_balance on invoice_adjustments;
create trigger invoice_adjustments_fill_balance before insert on invoice_adjustments
for each row execute function invoice_adjustment_fill_balance();

create or replace function invoice_adjustments_list(p_filters jsonb default '{}'::jsonb)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_invoice uuid := nullif(p_filters ->> 'invoice_id', '')::uuid;
  v_member uuid := nullif(p_filters ->> 'member_id', '')::uuid;
  v_type text := coalesce(p_filters ->> 'type', 'all');
  v_from date := nullif(p_filters ->> 'from', '')::date;
  v_to date := nullif(p_filters ->> 'to', '')::date;
  v_rows jsonb;
begin
  perform assert_admin();
  select coalesce(jsonb_agg(invoice_adjustment_json(a) order by a.created_at desc), '[]'::jsonb) into v_rows
  from invoice_adjustments a
  where a.gym_id = current_gym_id()
    and (v_invoice is null or a.invoice_id = v_invoice)
    and (v_member is null or a.member_id = v_member)
    and (v_type = 'all' or a.adjustment_type::text = v_type)
    and (v_from is null or (a.created_at at time zone 'Asia/Kolkata')::date >= v_from)
    and (v_to is null or (a.created_at at time zone 'Asia/Kolkata')::date <= v_to);
  return v_rows;
end;
$$;

-- ---------------------------------------------------------------------------
-- Payment disputes. A dispute is a review flag; the payment remains 'paid'
-- (and the membership untouched) until an admin resolves it.
-- ---------------------------------------------------------------------------
alter table payments add column if not exists dispute_status text
  check (dispute_status is null or dispute_status in ('open', 'resolved_upheld', 'resolved_reversed'));
alter table payments add column if not exists dispute_reason text;
alter table payments add column if not exists dispute_flagged_at timestamptz;
alter table payments add column if not exists dispute_flagged_by uuid references profiles (id) on delete set null;
alter table payments add column if not exists dispute_resolved_at timestamptz;
alter table payments add column if not exists dispute_resolved_by uuid references profiles (id) on delete set null;
alter table payments add column if not exists dispute_resolution_note text;
create index if not exists payments_dispute_open_idx on payments (gym_id) where dispute_status = 'open';

create or replace function payment_json(p_payment payments)
returns jsonb
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select to_jsonb(p_payment) || jsonb_build_object(
    'member_name', m.full_name, 'member_code', m.member_code,
    'membership_plan_name', ms.plan_name_snapshot, 'invoice_no', i.invoice_no,
    'recorded_by_name', pr.display_name
  )
  from members m
  join memberships ms on ms.id = p_payment.membership_id
  join invoices i on i.id = p_payment.invoice_id
  left join profiles pr on pr.id = p_payment.recorded_by
  where m.id = p_payment.member_id;
$$;

create or replace function payment_flag_dispute(p_payment_id uuid, p_reason text)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_payment payments;
begin
  perform assert_admin();
  if length(trim(coalesce(p_reason, ''))) < 5 then perform app_error('VALIDATION', 'Describe the dispute in at least 5 characters.'); end if;
  select * into v_payment from payments where id = p_payment_id and gym_id = current_gym_id() for update;
  if v_payment.id is null then perform app_error('NOT_FOUND', 'Payment not found.'); end if;
  if v_payment.status <> 'paid' then perform app_error('CONFLICT', 'Only a completed payment can be flagged for review.'); end if;
  if v_payment.dispute_status = 'open' then perform app_error('CONFLICT', 'This payment is already under review.'); end if;
  update payments set dispute_status = 'open', dispute_reason = trim(p_reason), dispute_flagged_at = now(),
    dispute_flagged_by = auth.uid(), dispute_resolved_at = null, dispute_resolved_by = null,
    dispute_resolution_note = null, updated_at = now()
  where id = p_payment_id returning * into v_payment;
  insert into tasks (gym_id, member_id, membership_id, task_type, title, description, due_date, priority, created_by)
  values (v_payment.gym_id, v_payment.member_id, v_payment.membership_id, 'payment_follow_up',
    'Review disputed payment ' || coalesce(v_payment.receipt_no, ''),
    'Payment flagged for review: ' || trim(p_reason) || '. Membership status is unchanged until an admin resolves the dispute.',
    business_today() + 1, 'high', auth.uid());
  perform write_audit('payment.dispute_flagged', 'payment', p_payment_id, p_reason, jsonb_build_object(
    'amount_minor', v_payment.amount_minor, 'receipt_no', v_payment.receipt_no));
  return payment_json(v_payment);
end;
$$;

create or replace function payment_dispute_resolve(p_payment_id uuid, p_resolution text, p_note text)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_payment payments;
begin
  perform assert_admin();
  if p_resolution not in ('upheld', 'reversed') then perform app_error('VALIDATION', 'Resolution must be upheld or reversed.'); end if;
  if length(trim(coalesce(p_note, ''))) < 5 then perform app_error('VALIDATION', 'A resolution note of at least 5 characters is required.'); end if;
  select * into v_payment from payments where id = p_payment_id and gym_id = current_gym_id() for update;
  if v_payment.id is null then perform app_error('NOT_FOUND', 'Payment not found.'); end if;
  if coalesce(v_payment.dispute_status, '') <> 'open' and v_payment.status <> 'disputed' then
    perform app_error('CONFLICT', 'This payment has no open dispute.');
  end if;
  if p_resolution = 'reversed' then
    if v_payment.status = 'disputed' then
      update payments set status = 'paid' where id = p_payment_id;
    end if;
    perform payment_reverse(p_payment_id, 'Dispute resolved: ' || trim(p_note));
  elsif v_payment.status = 'disputed' then
    update payments set status = 'paid' where id = p_payment_id;
    update invoices set updated_at = now() where id = v_payment.invoice_id;
  end if;
  update payments set
    dispute_status = case when p_resolution = 'reversed' then 'resolved_reversed' else 'resolved_upheld' end,
    dispute_resolved_at = now(), dispute_resolved_by = auth.uid(), dispute_resolution_note = trim(p_note),
    dispute_reason = coalesce(dispute_reason, 'Legacy disputed status'), updated_at = now()
  where id = p_payment_id returning * into v_payment;
  perform write_audit('payment.dispute_resolved', 'payment', p_payment_id, p_note, jsonb_build_object(
    'resolution', p_resolution, 'amount_minor', v_payment.amount_minor, 'receipt_no', v_payment.receipt_no));
  return payment_json(v_payment);
end;
$$;

create or replace function payments_review_queue()
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare v_rows jsonb;
begin
  perform assert_admin();
  select coalesce(jsonb_agg(payment_json(p) || jsonb_build_object(
      'review_kind', case when p.status = 'reversed' then 'reversed' else 'disputed' end,
      'invoice_balance_minor', i.balance_minor)
    order by coalesce(p.dispute_flagged_at, p.reversed_at, p.received_at) desc), '[]'::jsonb) into v_rows
  from payments p join invoices i on i.id = p.invoice_id
  where p.gym_id = current_gym_id()
    and (p.dispute_status = 'open' or p.status = 'disputed'
         or (p.status = 'reversed' and p.reversed_at > now() - interval '30 days' and i.balance_minor > 0));
  return v_rows;
end;
$$;

create or replace function payments_list(p_filters jsonb default '{}'::jsonb)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_search text := lower(trim(coalesce(p_filters ->> 'search', '')));
  v_mode text := coalesce(p_filters ->> 'mode', 'all');
  v_status text := coalesce(p_filters ->> 'status', 'all');
  v_from date := nullif(p_filters ->> 'from', '')::date;
  v_to date := nullif(p_filters ->> 'to', '')::date;
  v_member uuid := nullif(p_filters ->> 'member_id', '')::uuid;
  v_page integer := greatest(1, coalesce((p_filters ->> 'page')::integer, 1));
  v_page_size integer := least(100, greatest(1, coalesce((p_filters ->> 'page_size')::integer, 20)));
  v_rows jsonb;
  v_total integer;
begin
  perform assert_admin();
  with base as (
    select p.*, mem.full_name, mem.member_code, ms.plan_name_snapshot, pr.display_name as recorder, i.invoice_no
    from payments p
    join members mem on mem.id = p.member_id
    join memberships ms on ms.id = p.membership_id
    join invoices i on i.id = p.invoice_id
    left join profiles pr on pr.id = p.recorded_by
    where p.gym_id = current_gym_id()
      and (v_mode = 'all' or p.mode::text = v_mode)
      and (v_status = 'all' or p.status::text = v_status or (v_status = 'disputed' and p.dispute_status = 'open'))
      and (v_member is null or p.member_id = v_member)
      and (v_from is null or (p.received_at at time zone 'Asia/Kolkata')::date >= v_from)
      and (v_to is null or (p.received_at at time zone 'Asia/Kolkata')::date <= v_to)
      and (v_search = '' or lower(mem.full_name) like '%' || v_search || '%'
           or lower(mem.member_code) like '%' || v_search || '%'
           or lower(coalesce(p.receipt_no, '')) like '%' || v_search || '%'
           or lower(coalesce(p.reference, '')) like '%' || v_search || '%')
  )
  select count(*)::integer into v_total from base;
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', id, 'gym_id', gym_id, 'member_id', member_id, 'membership_id', membership_id,
    'invoice_id', invoice_id, 'invoice_no', invoice_no, 'receipt_no', receipt_no, 'amount_minor', amount_minor,
    'mode', mode, 'reference', reference, 'status', status, 'received_at', received_at,
    'notes', notes, 'recorded_by', recorded_by, 'recorded_by_name', recorder,
    'reversed_at', reversed_at, 'reversal_reason', reversal_reason, 'created_at', created_at,
    'dispute_status', dispute_status, 'dispute_reason', dispute_reason, 'dispute_flagged_at', dispute_flagged_at,
    'dispute_resolved_at', dispute_resolved_at, 'dispute_resolution_note', dispute_resolution_note,
    'member_name', full_name, 'member_code', member_code, 'membership_plan_name', plan_name_snapshot
  ) order by received_at desc), '[]'::jsonb) into v_rows
  from (select * from base order by received_at desc limit v_page_size offset (v_page - 1) * v_page_size) paged;
  return jsonb_build_object('rows', v_rows, 'total', v_total, 'page', v_page, 'page_size', v_page_size);
end;
$$;

-- ---------------------------------------------------------------------------
-- Reports: refunds_adjustments now covers credit/debit notes, cancellations
-- and reversals; payment_disputes lists the review queue history.
-- ---------------------------------------------------------------------------
do $$
begin
  if not exists (select 1 from pg_proc where proname = 'report_run_base' and pronamespace = 'public'::regnamespace) then
    alter function report_run(text, jsonb) rename to report_run_base;
  end if;
end;
$$;
revoke all on function report_run_base(text, jsonb) from public, anon, authenticated;

create or replace function report_run(p_type text, p_filters jsonb default '{}'::jsonb)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_gym uuid;
  v_from date := nullif(p_filters ->> 'from', '')::date;
  v_to date := nullif(p_filters ->> 'to', '')::date;
  v_rows jsonb;
  v_columns jsonb;
  v_totals jsonb;
  v_title text;
begin
  perform assert_admin();
  v_gym := current_gym_id();
  if p_type = 'refunds_adjustments' then
    v_title := 'Refunds & adjustments';
    v_columns := jsonb_build_array(
      jsonb_build_object('key','document_no','label','Document','format','text'),
      jsonb_build_object('key','kind','label','Type','format','text'),
      jsonb_build_object('key','invoice_no','label','Invoice','format','text'),
      jsonb_build_object('key','member_name','label','Member','format','text'),
      jsonb_build_object('key','amount_minor','label','Amount','format','money'),
      jsonb_build_object('key','occurred_at','label','Date','format','datetime'),
      jsonb_build_object('key','reason','label','Reason','format','text'),
      jsonb_build_object('key','actor','label','By','format','text')
    );
    with combined as (
      select coalesce(a.adjustment_no, i.invoice_no || ' (cancelled)') as document_no,
        case a.adjustment_type when 'credit_note' then 'Credit note' when 'debit_note' then 'Debit note' else 'Cancellation' end as kind,
        i.invoice_no, m.full_name as member_name, a.amount_minor, a.created_at as occurred_at, a.reason,
        pr.display_name as actor,
        case a.adjustment_type when 'debit_note' then 0 else a.amount_minor end as reduces_minor
      from invoice_adjustments a join invoices i on i.id = a.invoice_id join members m on m.id = i.member_id
      left join profiles pr on pr.id = coalesce(a.created_by, a.approved_by)
      where a.gym_id = v_gym
      union all
      select p.receipt_no, 'Payment reversal', i.invoice_no, m.full_name, p.amount_minor, p.reversed_at, p.reversal_reason,
        pr.display_name, p.amount_minor
      from payments p join invoices i on i.id = p.invoice_id join members m on m.id = p.member_id
      left join audit_logs al on al.entity_id = p.id and al.action = 'payment.reversed'
      left join profiles pr on pr.id = al.actor_id
      where p.gym_id = v_gym and p.status = 'reversed'
    )
    select coalesce(jsonb_agg(to_jsonb(c) - 'reduces_minor' order by c.occurred_at desc), '[]'::jsonb),
           jsonb_build_array(
             jsonb_build_object('label','Entries','value', count(*)::text),
             jsonb_build_object('label','Value credited / reversed','value', to_char(coalesce(sum(c.reduces_minor), 0) / 100.0, 'FM999999990.00'))
           )
      into v_rows, v_totals
    from combined c
    where (v_from is null or (c.occurred_at at time zone 'Asia/Kolkata')::date >= v_from)
      and (v_to is null or (c.occurred_at at time zone 'Asia/Kolkata')::date <= v_to);
  elsif p_type = 'payment_disputes' then
    v_title := 'Payment disputes';
    v_columns := jsonb_build_array(
      jsonb_build_object('key','receipt_no','label','Receipt','format','text'),
      jsonb_build_object('key','member_name','label','Member','format','text'),
      jsonb_build_object('key','amount_minor','label','Amount','format','money'),
      jsonb_build_object('key','flagged_at','label','Flagged','format','datetime'),
      jsonb_build_object('key','reason','label','Reason','format','text'),
      jsonb_build_object('key','dispute_status','label','Status','format','status'),
      jsonb_build_object('key','resolved_at','label','Resolved','format','datetime'),
      jsonb_build_object('key','resolution_note','label','Resolution','format','text')
    );
    select coalesce(jsonb_agg(jsonb_build_object(
      'receipt_no', p.receipt_no, 'member_name', m.full_name, 'amount_minor', p.amount_minor,
      'flagged_at', p.dispute_flagged_at, 'reason', p.dispute_reason,
      'dispute_status', coalesce(p.dispute_status, 'open'), 'resolved_at', p.dispute_resolved_at,
      'resolution_note', p.dispute_resolution_note
    ) order by coalesce(p.dispute_flagged_at, p.received_at) desc), '[]'::jsonb) into v_rows
    from payments p join members m on m.id = p.member_id
    where p.gym_id = v_gym and (p.dispute_status is not null or p.status = 'disputed')
      and (v_from is null or (coalesce(p.dispute_flagged_at, p.received_at) at time zone 'Asia/Kolkata')::date >= v_from)
      and (v_to is null or (coalesce(p.dispute_flagged_at, p.received_at) at time zone 'Asia/Kolkata')::date <= v_to);
    v_totals := jsonb_build_array(
      jsonb_build_object('label','Disputes','value', jsonb_array_length(v_rows)::text),
      jsonb_build_object('label','Open','value', (select count(*) from jsonb_array_elements(v_rows) r where r ->> 'dispute_status' = 'open')::text)
    );
  else
    return report_run_base(p_type, p_filters);
  end if;
  return jsonb_build_object('title', v_title, 'columns', v_columns, 'rows', coalesce(v_rows, '[]'::jsonb),
    'totals', coalesce(v_totals, '[]'::jsonb), 'generated_at', now());
end;
$$;

revoke all on function protect_invoice_adjustment() from public, anon, authenticated;
revoke all on function invoice_recompute_balance() from public, anon, authenticated;
revoke all on function invoice_adjustment_fill_balance() from public, anon, authenticated;
revoke all on function invoice_adjustment_json(invoice_adjustments) from public, anon, authenticated;
revoke all on function payment_json(payments) from public, anon, authenticated;
revoke all on function invoice_cancel(uuid, text) from public, anon;
revoke all on function invoice_adjustment_create(uuid, invoice_adjustment_type, integer, text) from public, anon;
revoke all on function invoice_adjustments_list(jsonb) from public, anon;
revoke all on function payment_flag_dispute(uuid, text) from public, anon;
revoke all on function payment_dispute_resolve(uuid, text, text) from public, anon;
revoke all on function payments_review_queue() from public, anon;
revoke all on function payments_list(jsonb) from public, anon;
revoke all on function report_run(text, jsonb) from public, anon;

grant execute on function invoice_cancel(uuid, text) to authenticated;
grant execute on function invoice_adjustment_create(uuid, invoice_adjustment_type, integer, text) to authenticated;
grant execute on function invoice_adjustments_list(jsonb) to authenticated;
grant execute on function payment_flag_dispute(uuid, text) to authenticated;
grant execute on function payment_dispute_resolve(uuid, text, text) to authenticated;
grant execute on function payments_review_queue() to authenticated;
grant execute on function payments_list(jsonb) to authenticated;
grant execute on function report_run(text, jsonb) to authenticated;

-- ---------------------------------------------------------------------------
-- 6.8 Security and privacy: login audit, sessions, health access, notes, privacy requests
-- (formerly 20261203000300_security_privacy_notes.sql)
-- ---------------------------------------------------------------------------

-- Security and privacy controls (TSD 5.4, 10.x, 12; PRD 7; DSD 9-11):
--   * login-failure audit (pre-auth RPC with rate-limit-safe design + optional
--     Supabase password-verification hook)
--   * role / permission / account-status audit and session revocation
--   * health-data access restricted to health_access holders and logged
--   * operational member notes and a staff-safe member summary
--   * DPDP privacy requests

-- ---------------------------------------------------------------------------
-- Authentication security events
-- ---------------------------------------------------------------------------
create table if not exists auth_security_events (
  id uuid primary key default gen_random_uuid(),
  gym_id uuid references gyms (id) on delete restrict,
  user_id uuid references profiles (id) on delete set null,
  event_type text not null check (event_type in ('login_failed', 'login_rate_limited', 'sessions_revoked', 'account_status_changed', 'password_changed')),
  email_hash text,
  reason text,
  context jsonb,
  created_at timestamptz not null default now()
);
create index if not exists auth_security_events_hash_idx on auth_security_events (email_hash, created_at desc);
create index if not exists auth_security_events_gym_idx on auth_security_events (gym_id, created_at desc);
alter table auth_security_events enable row level security;
drop policy if exists auth_security_events_admin on auth_security_events;
create policy auth_security_events_admin on auth_security_events for select to authenticated
  using (is_admin() and gym_id = current_gym_id());
revoke all on auth_security_events from anon, authenticated;

create or replace function security_email_hash(p_email text)
returns text
language sql
immutable
as $$
  select encode(sha256(convert_to(lower(trim(coalesce(p_email, ''))), 'UTF8')), 'hex');
$$;

-- Called by the sign-in screen after a failed password attempt. It never
-- reveals whether the address exists, stores only a hash of the address and
-- stops writing once per-address or global ceilings are reached so it cannot
-- be used to flood the table.
create or replace function auth_login_failure_record(p_email text, p_reason text default null)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_hash text;
  v_profile profiles;
  v_recent integer;
  v_global integer;
begin
  if p_email is null or length(p_email) > 320 or position('@' in p_email) = 0 then return; end if;
  v_hash := security_email_hash(p_email);
  select count(*) into v_global from auth_security_events
    where event_type = 'login_failed' and created_at > now() - interval '5 minutes';
  if v_global >= 300 then return; end if;
  select count(*) into v_recent from auth_security_events
    where email_hash = v_hash and created_at > now() - interval '15 minutes';
  if v_recent >= 20 then return; end if;
  select * into v_profile from profiles where lower(email) = lower(trim(p_email)) limit 1;
  insert into auth_security_events (gym_id, user_id, event_type, email_hash, reason)
  values (v_profile.gym_id, v_profile.id,
    case when v_recent = 19 then 'login_rate_limited' else 'login_failed' end,
    v_hash, left(coalesce(p_reason, 'invalid_credentials'), 80));
  if v_profile.id is not null then
    insert into audit_logs (gym_id, actor_id, actor_role, action, entity_type, entity_id, reason, context)
    values (v_profile.gym_id, null, null, 'auth.login_failed', 'profile', v_profile.id,
      left(coalesce(p_reason, 'invalid_credentials'), 80), jsonb_build_object('attempts_15m', v_recent + 1));
  end if;
end;
$$;

-- Optional Supabase Auth "password verification attempt" hook. Enable it in
-- Dashboard > Authentication > Hooks to record failures server-side as well.
create or replace function hook_password_verification_attempt(event jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_profile profiles;
begin
  if coalesce((event ->> 'valid')::boolean, true) = false then
    select * into v_profile from profiles where id = (event ->> 'user_id')::uuid;
    insert into auth_security_events (gym_id, user_id, event_type, email_hash, reason)
    values (v_profile.gym_id, v_profile.id, 'login_failed', security_email_hash(v_profile.email), 'auth_hook');
  end if;
  return jsonb_build_object('decision', 'continue');
exception when others then
  return jsonb_build_object('decision', 'continue');
end;
$$;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'supabase_auth_admin') then
    execute 'grant execute on function public.hook_password_verification_attempt(jsonb) to supabase_auth_admin';
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- Role and account-status audit
-- ---------------------------------------------------------------------------
create or replace function audit_user_role_change()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_actor uuid := auth.uid();
begin
  if tg_op = 'INSERT' then
    insert into audit_logs (gym_id, actor_id, actor_role, action, entity_type, entity_id, context)
    values (new.gym_id, v_actor, null, 'role.assigned', 'user_role', new.user_id,
      jsonb_build_object('role', new.role, 'permissions', new.permissions));
    return new;
  elsif tg_op = 'UPDATE' then
    if new.role is distinct from old.role or new.permissions is distinct from old.permissions then
      insert into audit_logs (gym_id, actor_id, actor_role, action, entity_type, entity_id, context)
      values (new.gym_id, v_actor, null, 'role.changed', 'user_role', new.user_id,
        jsonb_build_object('old_role', old.role, 'new_role', new.role,
          'old_permissions', old.permissions, 'new_permissions', new.permissions));
    end if;
    return new;
  else
    insert into audit_logs (gym_id, actor_id, actor_role, action, entity_type, entity_id, context)
    values (old.gym_id, v_actor, null, 'role.removed', 'user_role', old.user_id, jsonb_build_object('role', old.role));
    return old;
  end if;
end;
$$;
drop trigger if exists user_roles_audit on user_roles;
create trigger user_roles_audit after insert or update or delete on user_roles
for each row execute function audit_user_role_change();

create or replace function audit_profile_status_change()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if new.account_status is distinct from old.account_status then
    insert into audit_logs (gym_id, actor_id, actor_role, action, entity_type, entity_id, context)
    values (new.gym_id, auth.uid(), null, 'account.status_changed', 'profile', new.id,
      jsonb_build_object('old_status', old.account_status, 'new_status', new.account_status));
    insert into auth_security_events (gym_id, user_id, event_type, context)
    values (new.gym_id, new.id, 'account_status_changed',
      jsonb_build_object('old_status', old.account_status, 'new_status', new.account_status));
  end if;
  return new;
end;
$$;
drop trigger if exists profiles_status_audit on profiles;
create trigger profiles_status_audit after update of account_status on profiles
for each row execute function audit_profile_status_change();

-- Deletes live sessions and refresh tokens. Called by the admin-user Edge
-- Function (service role) on suspend/deactivate. Guarded so it is a no-op on
-- plain Postgres and degrades safely if the auth tables are not writable.
create or replace function auth_revoke_sessions(p_user_id uuid)
returns boolean
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_profile profiles;
begin
  if not is_service_role() then perform app_error('FORBIDDEN', 'Only the account service can revoke sessions.'); end if;
  select * into v_profile from profiles where id = p_user_id;
  begin
    if to_regclass('auth.sessions') is not null then
      execute 'delete from auth.sessions where user_id = $1' using p_user_id;
    end if;
    if to_regclass('auth.refresh_tokens') is not null then
      execute 'update auth.refresh_tokens set revoked = true where user_id = $1::text and not revoked' using p_user_id;
    end if;
  exception when insufficient_privilege or undefined_column or undefined_table then
    return false;
  end;
  if v_profile.id is not null then
    insert into auth_security_events (gym_id, user_id, event_type) values (v_profile.gym_id, v_profile.id, 'sessions_revoked');
  end if;
  return true;
end;
$$;

-- Suspends, deactivates or reactivates a staff/admin/member login. Admins call
-- it directly; the admin-user Edge Function calls it with the service role and
-- passes the verified admin as p_actor so the audit trail names the person.
create or replace function account_set_status(
  p_user_id uuid,
  p_status account_status,
  p_reason text,
  p_actor uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_actor uuid;
  v_gym uuid;
  v_target profiles;
  v_role user_role;
  v_active_admins integer;
begin
  if is_service_role() then
    v_actor := p_actor;
    select ur.gym_id into v_gym from user_roles ur join profiles p on p.id = ur.user_id
      where ur.user_id = p_actor and ur.role = 'admin' and p.account_status = 'active';
    if v_gym is null then perform app_error('FORBIDDEN', 'The acting administrator could not be verified.'); end if;
  else
    perform assert_admin();
    v_actor := auth.uid();
    v_gym := current_gym_id();
  end if;
  if length(trim(coalesce(p_reason, ''))) < 5 then perform app_error('VALIDATION', 'Give a reason of at least 5 characters.'); end if;
  select * into v_target from profiles where id = p_user_id and gym_id = v_gym for update;
  if v_target.id is null then perform app_error('NOT_FOUND', 'Account not found.'); end if;
  if p_status = 'invited' then perform app_error('VALIDATION', 'Use the invitation flow to invite an account.'); end if;
  select role into v_role from user_roles where user_id = p_user_id;
  if p_status in ('suspended', 'deactivated') then
    if p_user_id = v_actor then perform app_error('CONFLICT', 'You cannot suspend or deactivate your own account.'); end if;
    if v_role = 'admin' then
      select count(*) into v_active_admins from user_roles ur join profiles p on p.id = ur.user_id
        where ur.gym_id = v_gym and ur.role = 'admin' and p.account_status = 'active' and ur.user_id <> p_user_id;
      if v_active_admins = 0 then perform app_error('CONFLICT', 'At least one active administrator must remain.'); end if;
    end if;
  end if;
  update profiles set account_status = p_status, updated_at = now() where id = p_user_id returning * into v_target;
  if v_role = 'staff' then
    update staff_profiles set employment_status = p_status::text::employment_status, updated_at = now()
    where user_id = p_user_id;
  end if;
  insert into audit_logs (gym_id, actor_id, actor_role, action, entity_type, entity_id, reason, context)
  values (v_gym, v_actor, 'admin', 'account.' || p_status::text, 'profile', p_user_id, trim(p_reason),
    jsonb_build_object('role', v_role, 'via', case when is_service_role() then 'admin-user-function' else 'rpc' end));
  return jsonb_build_object('user_id', p_user_id, 'account_status', v_target.account_status, 'role', v_role,
    'revoke_sessions', p_status in ('suspended', 'deactivated'));
end;
$$;

create or replace function user_role_update_permissions(p_user_id uuid, p_permissions jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_row user_roles;
  v_key text;
  v_clean jsonb := '{}'::jsonb;
  v_allowed text[] := array['health_access', 'export_reports', 'manage_payments', 'reverse_payments',
                            'manage_staff', 'manage_settings', 'manage_roles'];
  v_other_admins integer;
begin
  perform assert_admin();
  if jsonb_typeof(p_permissions) <> 'object' then perform app_error('VALIDATION', 'Permissions must be an object.'); end if;
  select * into v_row from user_roles where user_id = p_user_id and gym_id = current_gym_id() for update;
  if v_row.user_id is null then perform app_error('NOT_FOUND', 'Account not found.'); end if;
  if v_row.role = 'member' then perform app_error('VALIDATION', 'Member accounts do not have staff permissions.'); end if;
  for v_key in select jsonb_object_keys(p_permissions) loop
    if not (v_key = any (v_allowed)) then perform app_error('VALIDATION', 'Unknown permission: ' || v_key); end if;
    if jsonb_typeof(p_permissions -> v_key) <> 'boolean' then perform app_error('VALIDATION', 'Permission values must be true or false.'); end if;
    v_clean := v_clean || jsonb_build_object(v_key, p_permissions -> v_key);
  end loop;
  if v_row.role = 'staff' and (coalesce((v_clean ->> 'manage_roles')::boolean, false) or coalesce((v_clean ->> 'manage_settings')::boolean, false)) then
    perform app_error('VALIDATION', 'Staff accounts cannot manage roles or settings.');
  end if;
  if p_user_id = auth.uid() and (v_clean ->> 'manage_roles') = 'false' then
    select count(*) into v_other_admins from user_roles ur join profiles p on p.id = ur.user_id
      where ur.gym_id = current_gym_id() and ur.role = 'admin' and p.account_status = 'active' and ur.user_id <> p_user_id
        and coalesce((ur.permissions ->> 'manage_roles')::boolean, true);
    if v_other_admins = 0 then perform app_error('CONFLICT', 'Another administrator must be able to manage roles first.'); end if;
  end if;
  update user_roles set permissions = permissions || v_clean, assigned_by = auth.uid(), assigned_at = now()
  where user_id = p_user_id returning * into v_row;
  return jsonb_build_object('user_id', v_row.user_id, 'role', v_row.role, 'permissions', v_row.permissions);
end;
$$;

create or replace function security_events_list(p_filters jsonb default '{}'::jsonb)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_type text := coalesce(p_filters ->> 'event_type', 'all');
  v_limit integer := least(500, greatest(1, coalesce((p_filters ->> 'limit')::integer, 100)));
  v_rows jsonb;
begin
  perform assert_admin();
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', e.id, 'event_type', e.event_type, 'user_id', e.user_id, 'display_name', p.display_name,
    'email', p.email, 'reason', e.reason, 'context', e.context, 'created_at', e.created_at
  ) order by e.created_at desc), '[]'::jsonb) into v_rows
  from (select * from auth_security_events
        where gym_id = current_gym_id() and (v_type = 'all' or event_type = v_type)
        order by created_at desc limit v_limit) e
  left join profiles p on p.id = e.user_id;
  return v_rows;
end;
$$;

-- ---------------------------------------------------------------------------
-- Health access log. Every read of a declaration by an admin or authorised
-- staff member is recorded; members reading their own record are not logged.
-- ---------------------------------------------------------------------------
create table if not exists health_access_log (
  id uuid primary key default gen_random_uuid(),
  gym_id uuid not null references gyms (id) on delete restrict,
  member_id uuid not null references members (id) on delete cascade,
  accessed_by uuid references profiles (id) on delete set null,
  actor_role user_role,
  access_kind text not null check (access_kind in ('profile_view', 'history_view', 'export')),
  accessed_at timestamptz not null default now()
);
create index if not exists health_access_log_member_idx on health_access_log (member_id, accessed_at desc);
alter table health_access_log enable row level security;
drop policy if exists health_access_log_admin on health_access_log;
create policy health_access_log_admin on health_access_log for select to authenticated
  using (is_admin() and has_health_access() and gym_id = current_gym_id());
revoke all on health_access_log from anon, authenticated;

create or replace function protect_append_only()
returns trigger
language plpgsql
as $$
begin
  raise exception '% is append-only.', tg_table_name using errcode = 'check_violation';
end;
$$;
drop trigger if exists health_access_log_append_only on health_access_log;
create trigger health_access_log_append_only before update or delete on health_access_log
for each row execute function protect_append_only();

create or replace function log_health_access(p_member_id uuid, p_kind text)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare v_gym uuid;
begin
  select gym_id into v_gym from members where id = p_member_id;
  insert into health_access_log (gym_id, member_id, accessed_by, actor_role, access_kind)
  values (v_gym, p_member_id, auth.uid(), current_role_name(), p_kind);
end;
$$;

-- Health policies: restricted admins (health_access = false) lose access.
drop policy if exists health_admin on health_declarations;
create policy health_admin on health_declarations for all to authenticated
  using (is_admin() and has_health_access() and gym_id = current_gym_id())
  with check (is_admin() and gym_id = current_gym_id());

create or replace function health_list(p_member_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_role user_role;
  v_member members;
  v_rows jsonb;
  v_own boolean;
begin
  v_role := current_role_name();
  select * into v_member from members where id = p_member_id and gym_id = current_gym_id();
  if v_member.id is null then perform app_error('NOT_FOUND', 'Member record not found.'); end if;
  v_own := v_role = 'member' and v_member.auth_user_id = auth.uid();
  if not (v_own or (v_role in ('admin', 'staff') and has_health_access())) then
    perform app_error('FORBIDDEN', 'You do not have permission to view this health information.');
  end if;
  select coalesce(jsonb_agg(to_jsonb(h) order by h.version desc), '[]'::jsonb) into v_rows
  from health_declarations h where h.member_id = p_member_id;
  if not v_own then
    perform log_health_access(p_member_id, 'history_view');
    perform write_audit('health_declaration.viewed', 'health_declaration', null, null, jsonb_build_object('member_id', p_member_id));
  end if;
  return v_rows;
end;
$$;

do $$
begin
  if not exists (select 1 from pg_proc where proname = 'member_get_base' and pronamespace = 'public'::regnamespace) then
    alter function member_get(uuid) rename to member_get_base;
  end if;
end;
$$;
revoke all on function member_get_base(uuid) from public, anon, authenticated;

create or replace function member_get(p_member_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_result jsonb;
  v_role user_role;
begin
  v_result := member_get_base(p_member_id);
  v_role := current_role_name();
  if v_role in ('admin', 'staff') then
    if not has_health_access() then
      v_result := v_result || jsonb_build_object('health_declaration', null, 'health_restricted', true);
    elsif v_result -> 'health_declaration' is not null and jsonb_typeof(v_result -> 'health_declaration') = 'object' then
      perform log_health_access(p_member_id, 'profile_view');
    end if;
  end if;
  return v_result;
end;
$$;

create or replace function health_access_log_list(p_member_id uuid default null)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare v_rows jsonb;
begin
  perform assert_admin();
  if not has_health_access() then perform app_error('FORBIDDEN', 'Health access is required to view the health access log.'); end if;
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', l.id, 'member_id', l.member_id, 'member_name', m.full_name, 'member_code', m.member_code,
    'accessed_by', l.accessed_by, 'accessed_by_name', p.display_name, 'actor_role', l.actor_role,
    'access_kind', l.access_kind, 'accessed_at', l.accessed_at
  ) order by l.accessed_at desc), '[]'::jsonb) into v_rows
  from (select * from health_access_log where gym_id = current_gym_id()
          and (p_member_id is null or member_id = p_member_id)
        order by accessed_at desc limit 500) l
  join members m on m.id = l.member_id
  left join profiles p on p.id = l.accessed_by;
  return v_rows;
end;
$$;

-- ---------------------------------------------------------------------------
-- Member notes (operational only; never health or finance) and the staff
-- member summary.
-- ---------------------------------------------------------------------------
create table if not exists member_notes (
  id uuid primary key default gen_random_uuid(),
  gym_id uuid not null references gyms (id) on delete restrict,
  member_id uuid not null references members (id) on delete cascade,
  category text not null default 'general' check (category in ('general', 'front_desk', 'follow_up', 'locker', 'other')),
  body text not null check (length(trim(body)) between 2 and 1000),
  created_by uuid references profiles (id) on delete set null,
  created_at timestamptz not null default now(),
  archived_at timestamptz,
  archived_by uuid references profiles (id) on delete set null,
  archive_reason text
);
create index if not exists member_notes_member_idx on member_notes (member_id, created_at desc);
alter table member_notes enable row level security;
drop policy if exists member_notes_team on member_notes;
create policy member_notes_team on member_notes for select to authenticated
  using ((is_admin() or is_staff()) and gym_id = current_gym_id());
revoke all on member_notes from anon, authenticated;

create or replace function member_note_json(p_note member_notes)
returns jsonb
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select to_jsonb(p_note) || jsonb_build_object('created_by_name', (select display_name from profiles where id = p_note.created_by));
$$;

create or replace function member_notes_list(p_member_id uuid, p_include_archived boolean default false)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare v_rows jsonb;
begin
  perform assert_staff_or_admin();
  if not exists (select 1 from members where id = p_member_id and gym_id = current_gym_id()) then
    perform app_error('NOT_FOUND', 'Member record not found.');
  end if;
  select coalesce(jsonb_agg(member_note_json(n) order by n.created_at desc), '[]'::jsonb) into v_rows
  from member_notes n where n.member_id = p_member_id and (p_include_archived or n.archived_at is null);
  return v_rows;
end;
$$;

create or replace function member_note_add(p_member_id uuid, p_body text, p_category text default 'general')
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_note member_notes;
  v_gym uuid;
begin
  perform assert_staff_or_admin();
  select gym_id into v_gym from members where id = p_member_id and gym_id = current_gym_id();
  if v_gym is null then perform app_error('NOT_FOUND', 'Member record not found.'); end if;
  if length(trim(coalesce(p_body, ''))) < 2 or length(trim(p_body)) > 1000 then
    perform app_error('VALIDATION', 'Notes must be between 2 and 1000 characters.');
  end if;
  insert into member_notes (gym_id, member_id, category, body, created_by)
  values (v_gym, p_member_id, coalesce(nullif(p_category, ''), 'general'), trim(p_body), auth.uid())
  returning * into v_note;
  perform write_audit('member.note_added', 'member', p_member_id, null, jsonb_build_object('note_id', v_note.id, 'category', v_note.category));
  return member_note_json(v_note);
exception when check_violation then
  perform app_error('VALIDATION', 'Choose a valid note category.');
end;
$$;

create or replace function member_note_archive(p_note_id uuid, p_reason text default null)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare v_note member_notes;
begin
  perform assert_staff_or_admin();
  select * into v_note from member_notes where id = p_note_id and gym_id = current_gym_id() for update;
  if v_note.id is null then perform app_error('NOT_FOUND', 'Note not found.'); end if;
  if not is_admin() and v_note.created_by is distinct from auth.uid() then
    perform app_error('FORBIDDEN', 'Only the author or an administrator can archive this note.');
  end if;
  if v_note.archived_at is not null then perform app_error('CONFLICT', 'This note is already archived.'); end if;
  update member_notes set archived_at = now(), archived_by = auth.uid(), archive_reason = nullif(trim(p_reason), '')
  where id = p_note_id returning * into v_note;
  perform write_audit('member.note_archived', 'member', v_note.member_id, p_reason, jsonb_build_object('note_id', v_note.id));
  return member_note_json(v_note);
end;
$$;

-- Front-desk view: identity, contact, membership validity and operational
-- notes. It never returns health, payment, invoice or balance data.
create or replace function staff_member_summary(p_member_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_member members;
  v_membership memberships;
  v_expiring integer;
  v_status membership_status;
begin
  perform assert_staff_or_admin();
  select * into v_member from members where id = p_member_id and gym_id = current_gym_id() and merged_into_member_id is null;
  if v_member.id is null then perform app_error('NOT_FOUND', 'Member record not found.'); end if;
  select coalesce((settings ->> 'expiring_soon_days')::integer, 7) into v_expiring from gyms where id = v_member.gym_id;
  select * into v_membership from memberships where member_id = p_member_id and status <> 'cancelled'
    order by end_date desc limit 1;
  if v_membership.id is not null then
    v_status := effective_membership_status(v_membership.start_date, v_membership.end_date, v_membership.grace_days,
      v_expiring, v_membership.freeze_start, v_membership.freeze_end, v_membership.status = 'on_hold', false);
  end if;
  return jsonb_build_object(
    'id', v_member.id, 'member_code', v_member.member_code, 'full_name', v_member.full_name,
    'phone', v_member.phone, 'email', v_member.email, 'photo_url', v_member.photo_url,
    'status', derive_member_status(v_member.id), 'joined_on', v_member.joined_on,
    'emergency_contact_name', v_member.emergency_contact_name,
    'emergency_contact_phone', v_member.emergency_contact_phone,
    'preferred_channel', v_member.preferred_channel,
    'current_membership', case when v_membership.id is null then null else jsonb_build_object(
      'id', v_membership.id, 'plan_name', v_membership.plan_name_snapshot,
      'start_date', v_membership.start_date, 'end_date', v_membership.end_date,
      'status', v_status, 'freeze_start', v_membership.freeze_start, 'freeze_end', v_membership.freeze_end) end,
    'open_tasks', (select count(*) from tasks t where t.member_id = p_member_id and t.status in ('open', 'in_progress', 'escalated')),
    'notes', (select coalesce(jsonb_agg(member_note_json(n) order by n.created_at desc), '[]'::jsonb)
              from (select * from member_notes where member_id = p_member_id and archived_at is null
                    order by created_at desc limit 20) n)
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- Privacy requests (DPDP: access, correction, deletion, consent withdrawal,
-- grievance). Resolution never deletes data automatically; the admin acts and
-- records the outcome.
-- ---------------------------------------------------------------------------
create table if not exists privacy_requests (
  id uuid primary key default gen_random_uuid(),
  gym_id uuid not null references gyms (id) on delete restrict,
  member_id uuid not null references members (id) on delete cascade,
  request_type text not null check (request_type in ('access', 'correction', 'deletion', 'consent_withdrawal', 'grievance', 'other')),
  details text not null check (length(trim(details)) between 5 and 2000),
  status text not null default 'open' check (status in ('open', 'in_progress', 'completed', 'rejected')),
  source text not null default 'member_portal' check (source in ('member_portal', 'admin', 'front_desk')),
  submitted_by uuid references profiles (id) on delete set null,
  submitted_at timestamptz not null default now(),
  due_by date not null,
  resolved_at timestamptz,
  resolved_by uuid references profiles (id) on delete set null,
  resolution_note text,
  updated_at timestamptz not null default now()
);
create index if not exists privacy_requests_gym_idx on privacy_requests (gym_id, status, submitted_at desc);
alter table privacy_requests enable row level security;
drop policy if exists privacy_requests_admin on privacy_requests;
create policy privacy_requests_admin on privacy_requests for select to authenticated
  using (is_admin() and gym_id = current_gym_id());
drop policy if exists privacy_requests_own on privacy_requests;
create policy privacy_requests_own on privacy_requests for select to authenticated
  using (exists (select 1 from members m where m.id = privacy_requests.member_id and m.auth_user_id = auth.uid()));
revoke all on privacy_requests from anon, authenticated;

create or replace function privacy_request_json(p_request privacy_requests)
returns jsonb
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select to_jsonb(p_request) || jsonb_build_object(
    'member_name', m.full_name, 'member_code', m.member_code,
    'resolved_by_name', (select display_name from profiles where id = p_request.resolved_by))
  from members m where m.id = p_request.member_id;
$$;

create or replace function privacy_request_insert(p_member members, p_type text, p_details text, p_source text)
returns privacy_requests
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare v_request privacy_requests;
begin
  if p_type not in ('access', 'correction', 'deletion', 'consent_withdrawal', 'grievance', 'other') then
    perform app_error('VALIDATION', 'Choose a request type.');
  end if;
  if length(trim(coalesce(p_details, ''))) < 5 or length(trim(p_details)) > 2000 then
    perform app_error('VALIDATION', 'Describe the request in 5 to 2000 characters.');
  end if;
  if exists (select 1 from privacy_requests where member_id = p_member.id and request_type = p_type and status in ('open', 'in_progress')) then
    perform app_error('CONFLICT', 'A request of this type is already open.');
  end if;
  insert into privacy_requests (gym_id, member_id, request_type, details, source, submitted_by, due_by)
  values (p_member.gym_id, p_member.id, p_type, trim(p_details), p_source, auth.uid(), business_today() + 30)
  returning * into v_request;
  insert into tasks (gym_id, member_id, task_type, title, description, due_date, priority, created_by)
  values (p_member.gym_id, p_member.id, 'general', 'Privacy request: ' || replace(p_type, '_', ' '),
    'Respond by ' || to_char(v_request.due_by, 'DD Mon YYYY') || '. Review in Settings > Privacy requests.',
    v_request.due_by, 'high', auth.uid());
  perform write_audit('privacy.request_submitted', 'privacy_request', v_request.id, null,
    jsonb_build_object('member_id', p_member.id, 'type', p_type, 'source', p_source));
  return v_request;
end;
$$;

create or replace function member_portal_privacy_submit(p_type text, p_details text)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_member members;
begin
  v_member := require_current_member();
  return privacy_request_json(privacy_request_insert(v_member, p_type, p_details, 'member_portal'));
end;
$$;

create or replace function member_portal_privacy_requests()
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_member members;
  v_rows jsonb;
begin
  v_member := require_current_member();
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', r.id, 'request_type', r.request_type, 'details', r.details, 'status', r.status,
    'submitted_at', r.submitted_at, 'due_by', r.due_by, 'resolved_at', r.resolved_at,
    'resolution_note', r.resolution_note
  ) order by r.submitted_at desc), '[]'::jsonb) into v_rows
  from privacy_requests r where r.member_id = v_member.id;
  return v_rows;
end;
$$;

create or replace function privacy_request_create(p_member_id uuid, p_type text, p_details text)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare v_member members;
begin
  perform assert_admin();
  select * into v_member from members where id = p_member_id and gym_id = current_gym_id();
  if v_member.id is null then perform app_error('NOT_FOUND', 'Member record not found.'); end if;
  return privacy_request_json(privacy_request_insert(v_member, p_type, p_details, 'admin'));
end;
$$;

create or replace function privacy_requests_list(p_filters jsonb default '{}'::jsonb)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_status text := coalesce(p_filters ->> 'status', 'all');
  v_member uuid := nullif(p_filters ->> 'member_id', '')::uuid;
  v_rows jsonb;
begin
  perform assert_admin();
  select coalesce(jsonb_agg(privacy_request_json(r) order by r.submitted_at desc), '[]'::jsonb) into v_rows
  from privacy_requests r
  where r.gym_id = current_gym_id()
    and (v_status = 'all' or r.status = v_status or (v_status = 'pending' and r.status in ('open', 'in_progress')))
    and (v_member is null or r.member_id = v_member);
  return v_rows;
end;
$$;

create or replace function privacy_request_resolve(p_request_id uuid, p_status text, p_note text)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare v_request privacy_requests;
begin
  perform assert_admin();
  if p_status not in ('in_progress', 'completed', 'rejected') then perform app_error('VALIDATION', 'Choose in progress, completed or rejected.'); end if;
  if p_status in ('completed', 'rejected') and length(trim(coalesce(p_note, ''))) < 5 then
    perform app_error('VALIDATION', 'Record what was done in at least 5 characters.');
  end if;
  select * into v_request from privacy_requests where id = p_request_id and gym_id = current_gym_id() for update;
  if v_request.id is null then perform app_error('NOT_FOUND', 'Privacy request not found.'); end if;
  if v_request.status in ('completed', 'rejected') then perform app_error('CONFLICT', 'This request is already closed.'); end if;
  update privacy_requests set status = p_status, resolution_note = coalesce(nullif(trim(p_note), ''), resolution_note),
    resolved_at = case when p_status in ('completed', 'rejected') then now() else null end,
    resolved_by = case when p_status in ('completed', 'rejected') then auth.uid() else null end,
    updated_at = now()
  where id = p_request_id returning * into v_request;
  perform write_audit('privacy.request_' || p_status, 'privacy_request', p_request_id, p_note,
    jsonb_build_object('member_id', v_request.member_id, 'type', v_request.request_type));
  return privacy_request_json(v_request);
end;
$$;

-- Dashboard: add review-queue and privacy counters to the totals.
do $$
begin
  if not exists (select 1 from pg_proc where proname = 'dashboard_data_base' and pronamespace = 'public'::regnamespace) then
    alter function dashboard_data() rename to dashboard_data_base;
  end if;
end;
$$;
revoke all on function dashboard_data_base() from public, anon, authenticated;

create or replace function dashboard_data()
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_result jsonb;
  v_gym uuid;
begin
  v_result := dashboard_data_base();
  v_gym := current_gym_id();
  return jsonb_set(v_result, '{totals}', coalesce(v_result -> 'totals', '{}'::jsonb) || jsonb_build_object(
    'payments_under_review', (
      select count(*) from payments p join invoices i on i.id = p.invoice_id
      where p.gym_id = v_gym and (p.dispute_status = 'open' or p.status = 'disputed'
        or (p.status = 'reversed' and p.reversed_at > now() - interval '30 days' and i.balance_minor > 0))),
    'open_privacy_requests', (select count(*) from privacy_requests where gym_id = v_gym and status in ('open', 'in_progress')),
    'failed_notifications', (select count(*) from notification_outbox where gym_id = v_gym and status = 'failed')
  ));
end;
$$;

-- Grants
revoke all on function security_email_hash(text) from public, anon, authenticated;
revoke all on function auth_login_failure_record(text, text) from public;
revoke all on function hook_password_verification_attempt(jsonb) from public, anon, authenticated;
revoke all on function audit_user_role_change() from public, anon, authenticated;
revoke all on function audit_profile_status_change() from public, anon, authenticated;
revoke all on function auth_revoke_sessions(uuid) from public, anon, authenticated;
revoke all on function account_set_status(uuid, account_status, text, uuid) from public, anon;
revoke all on function user_role_update_permissions(uuid, jsonb) from public, anon;
revoke all on function security_events_list(jsonb) from public, anon;
revoke all on function protect_append_only() from public, anon, authenticated;
revoke all on function log_health_access(uuid, text) from public, anon, authenticated;
revoke all on function health_list(uuid) from public, anon;
revoke all on function member_get(uuid) from public, anon;
revoke all on function health_access_log_list(uuid) from public, anon;
revoke all on function member_note_json(member_notes) from public, anon, authenticated;
revoke all on function member_notes_list(uuid, boolean) from public, anon;
revoke all on function member_note_add(uuid, text, text) from public, anon;
revoke all on function member_note_archive(uuid, text) from public, anon;
revoke all on function staff_member_summary(uuid) from public, anon;
revoke all on function privacy_request_json(privacy_requests) from public, anon, authenticated;
revoke all on function privacy_request_insert(members, text, text, text) from public, anon, authenticated;
revoke all on function member_portal_privacy_submit(text, text) from public, anon;
revoke all on function member_portal_privacy_requests() from public, anon;
revoke all on function privacy_request_create(uuid, text, text) from public, anon;
revoke all on function privacy_requests_list(jsonb) from public, anon;
revoke all on function privacy_request_resolve(uuid, text, text) from public, anon;
revoke all on function dashboard_data() from public, anon;

grant execute on function auth_login_failure_record(text, text) to anon, authenticated;
grant execute on function auth_revoke_sessions(uuid) to service_role;
grant execute on function account_set_status(uuid, account_status, text, uuid) to authenticated, service_role;
grant execute on function user_role_update_permissions(uuid, jsonb) to authenticated;
grant execute on function security_events_list(jsonb) to authenticated;
grant execute on function health_list(uuid) to authenticated;
grant execute on function member_get(uuid) to authenticated;
grant execute on function health_access_log_list(uuid) to authenticated;
grant execute on function member_notes_list(uuid, boolean) to authenticated;
grant execute on function member_note_add(uuid, text, text) to authenticated;
grant execute on function member_note_archive(uuid, text) to authenticated;
grant execute on function staff_member_summary(uuid) to authenticated;
grant execute on function member_portal_privacy_submit(text, text) to authenticated;
grant execute on function member_portal_privacy_requests() to authenticated;
grant execute on function privacy_request_create(uuid, text, text) to authenticated;
grant execute on function privacy_requests_list(jsonb) to authenticated;
grant execute on function privacy_request_resolve(uuid, text, text) to authenticated;
grant execute on function dashboard_data() to authenticated;

grant all on auth_security_events, health_access_log, member_notes, privacy_requests to service_role;

-- ---------------------------------------------------------------------------
-- 6.9 Attendance: split shifts, settings, monthly summary
-- (formerly 20261203000400_attendance_shifts.sql)
-- ---------------------------------------------------------------------------

-- Staff attendance: split shifts, configurable late threshold, half-day
-- recalculation across shifts, manual entries and a complete monthly summary
-- (TSD 6.x attendance, SOP 7, PRD 6.6).

alter table attendance_records add column if not exists shift_no integer not null default 1 check (shift_no between 1 and 4);
alter table attendance_records add column if not exists late_minutes integer not null default 0 check (late_minutes >= 0);

do $$
declare r record;
begin
  for r in
    select conname from pg_constraint
    where conrelid = 'public.attendance_records'::regclass and contype = 'u'
      and pg_get_constraintdef(oid) = 'UNIQUE (staff_id, attendance_date)'
  loop
    execute format('alter table attendance_records drop constraint %I', r.conname);
  end loop;
end;
$$;
create unique index if not exists attendance_staff_date_shift_idx on attendance_records (staff_id, attendance_date, shift_no);
-- Only one open shift per staff member per day: a second check-in while
-- checked in is rejected by the database even under concurrent requests.
create unique index if not exists attendance_one_open_shift_idx on attendance_records (staff_id, attendance_date)
  where check_in_at is not null and check_out_at is null;

alter table attendance_corrections add column if not exists approved_by uuid references profiles (id) on delete set null;
create or replace function attendance_correction_defaults()
returns trigger
language plpgsql
as $$
begin
  new.approved_by := coalesce(new.approved_by, new.corrected_by);
  return new;
end;
$$;
drop trigger if exists attendance_corrections_defaults on attendance_corrections;
create trigger attendance_corrections_defaults before insert on attendance_corrections
for each row execute function attendance_correction_defaults();

create or replace function attendance_settings_for(p_gym_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select jsonb_build_object(
    'shift_start', coalesce(settings ->> 'attendance_shift_start', '06:00'),
    'late_after', coalesce(settings ->> 'attendance_late_after', '09:15'),
    'split_shifts_enabled', coalesce((settings ->> 'split_shifts_enabled')::boolean, false),
    'second_shift_start', settings ->> 'attendance_second_shift_start',
    'second_shift_late_after', settings ->> 'attendance_second_shift_late_after',
    'half_day_hours', coalesce((settings ->> 'attendance_half_day_hours')::numeric, 4),
    'weekly_off_day', coalesce((settings ->> 'weekly_off_day')::integer, 0)
  )
  from gyms where id = p_gym_id;
$$;

create or replace function attendance_settings_get()
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
begin
  perform assert_staff_or_admin();
  return attendance_settings_for(current_gym_id());
end;
$$;

create or replace function attendance_settings_save(p_settings jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_current jsonb;
  v_patch jsonb := '{}'::jsonb;
  v_time_re text := '^([01][0-9]|2[0-3]):[0-5][0-9]$';
  v_half numeric;
  v_weekly integer;
begin
  perform assert_admin();
  v_current := attendance_settings_for(current_gym_id());
  if p_settings ? 'shift_start' then
    if coalesce(p_settings ->> 'shift_start', '') !~ v_time_re then perform app_error('VALIDATION', 'Shift start must be a time such as 06:00.'); end if;
    v_patch := v_patch || jsonb_build_object('attendance_shift_start', p_settings ->> 'shift_start');
  end if;
  if p_settings ? 'late_after' then
    if coalesce(p_settings ->> 'late_after', '') !~ v_time_re then perform app_error('VALIDATION', 'Late threshold must be a time such as 09:15.'); end if;
    v_patch := v_patch || jsonb_build_object('attendance_late_after', p_settings ->> 'late_after');
  end if;
  if p_settings ? 'split_shifts_enabled' then
    v_patch := v_patch || jsonb_build_object('split_shifts_enabled', coalesce((p_settings ->> 'split_shifts_enabled')::boolean, false));
  end if;
  if p_settings ? 'second_shift_start' then
    if nullif(p_settings ->> 'second_shift_start', '') is not null and p_settings ->> 'second_shift_start' !~ v_time_re then
      perform app_error('VALIDATION', 'Second shift start must be a time such as 16:00.');
    end if;
    v_patch := v_patch || jsonb_build_object('attendance_second_shift_start', nullif(p_settings ->> 'second_shift_start', ''));
  end if;
  if p_settings ? 'second_shift_late_after' then
    if nullif(p_settings ->> 'second_shift_late_after', '') is not null and p_settings ->> 'second_shift_late_after' !~ v_time_re then
      perform app_error('VALIDATION', 'Second shift late threshold must be a time such as 16:15.');
    end if;
    v_patch := v_patch || jsonb_build_object('attendance_second_shift_late_after', nullif(p_settings ->> 'second_shift_late_after', ''));
  end if;
  if p_settings ? 'half_day_hours' then
    v_half := (p_settings ->> 'half_day_hours')::numeric;
    if v_half is null or v_half < 1 or v_half > 12 then perform app_error('VALIDATION', 'Half-day hours must be between 1 and 12.'); end if;
    v_patch := v_patch || jsonb_build_object('attendance_half_day_hours', v_half);
  end if;
  if p_settings ? 'weekly_off_day' then
    v_weekly := (p_settings ->> 'weekly_off_day')::integer;
    if v_weekly is null or v_weekly < -1 or v_weekly > 6 then perform app_error('VALIDATION', 'Weekly off must be a weekday (0 = Sunday) or -1 for none.'); end if;
    v_patch := v_patch || jsonb_build_object('weekly_off_day', v_weekly);
  end if;
  update gyms set settings = coalesce(settings, '{}'::jsonb) || v_patch, updated_at = now() where id = current_gym_id();
  perform write_audit('settings.attendance_updated', 'gym', current_gym_id(), null,
    jsonb_build_object('before', v_current, 'changes', v_patch));
  return attendance_settings_for(current_gym_id());
exception when invalid_text_representation then
  perform app_error('VALIDATION', 'Attendance settings contain an invalid value.');
end;
$$;

-- Re-derives present/late/half-day for completed shifts of one staff day.
create or replace function attendance_recompute_day(p_staff_id uuid, p_date date)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_total integer;
  v_half numeric;
  v_open boolean;
begin
  select (attendance_settings_for(gym_id) ->> 'half_day_hours')::numeric into v_half from staff_profiles where id = p_staff_id;
  select coalesce(sum(worked_minutes), 0)::integer, bool_or(check_in_at is not null and check_out_at is null)
    into v_total, v_open
  from attendance_records where staff_id = p_staff_id and attendance_date = p_date;
  if coalesce(v_open, false) then return; end if;
  update attendance_records set
    status = case when v_total < v_half * 60 then 'half_day'::attendance_status
                  when late_minutes > 0 then 'late'::attendance_status
                  else 'present'::attendance_status end,
    updated_at = now()
  where staff_id = p_staff_id and attendance_date = p_date
    and check_out_at is not null and status in ('present', 'late', 'half_day') and not is_corrected;
end;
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
  v_shifts jsonb;
  v_settings jsonb;
  v_completed integer;
begin
  if not is_staff() then return jsonb_build_object('record', null, 'staff', null, 'shifts', '[]'::jsonb); end if;
  select * into v_staff from current_staff_profile();
  if v_staff.id is null then return jsonb_build_object('record', null, 'staff', null, 'shifts', '[]'::jsonb); end if;
  v_settings := attendance_settings_for(v_staff.gym_id);
  select * into v_record from attendance_records where staff_id = v_staff.id and attendance_date = business_today()
    order by (check_out_at is null and check_in_at is not null) desc, shift_no desc limit 1;
  select coalesce(jsonb_agg(to_jsonb(a) order by a.shift_no), '[]'::jsonb),
         count(*) filter (where a.check_out_at is not null)
    into v_shifts, v_completed
  from attendance_records a where a.staff_id = v_staff.id and a.attendance_date = business_today();
  return jsonb_build_object(
    'record', case when v_record.id is null then null else to_jsonb(v_record) end,
    'staff', to_jsonb(v_staff),
    'shifts', v_shifts,
    'can_check_in', not exists (select 1 from attendance_records where staff_id = v_staff.id and attendance_date = business_today()
                                  and (check_out_at is null and check_in_at is not null or status in ('leave', 'absent', 'weekly_off')))
                    and v_completed < case when (v_settings ->> 'split_shifts_enabled')::boolean then 2 else 1 end,
    'settings', v_settings
  );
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
  v_settings jsonb;
  v_today date := business_today();
  v_completed integer;
  v_max integer;
  v_shift integer;
  v_threshold text;
  v_now_local timestamp := now() at time zone 'Asia/Kolkata';
  v_late integer := 0;
begin
  if not is_staff() then perform app_error('FORBIDDEN', 'Only staff can check in.'); end if;
  select * into v_staff from current_staff_profile();
  if v_staff.id is null then perform app_error('FORBIDDEN', 'No active staff profile is linked to this account.'); end if;
  perform 1 from staff_profiles where id = v_staff.id for update;
  v_settings := attendance_settings_for(v_staff.gym_id);
  if exists (select 1 from attendance_records where staff_id = v_staff.id and attendance_date = v_today
             and check_in_at is not null and check_out_at is null) then
    perform app_error('CONFLICT', 'You are already checked in for today.');
  end if;
  if exists (select 1 from attendance_records where staff_id = v_staff.id and attendance_date = v_today
             and status in ('leave', 'absent', 'weekly_off')) then
    perform app_error('CONFLICT', 'Today is marked as leave or an off day. Contact the admin.');
  end if;
  select count(*) into v_completed from attendance_records where staff_id = v_staff.id and attendance_date = v_today;
  v_max := case when (v_settings ->> 'split_shifts_enabled')::boolean then 2 else 1 end;
  if v_completed >= v_max then
    perform app_error('CONFLICT', 'Today’s shift is already complete.');
  end if;
  v_shift := v_completed + 1;
  v_threshold := case when v_shift = 1 then v_settings ->> 'late_after' else v_settings ->> 'second_shift_late_after' end;
  if v_threshold is not null then
    v_late := greatest(0, floor(extract(epoch from (v_now_local - (v_today + v_threshold::time))) / 60)::integer);
  end if;
  insert into attendance_records (gym_id, staff_id, attendance_date, shift_no, check_in_at, status, late_minutes)
  values (v_staff.gym_id, v_staff.id, v_today, v_shift, now(),
    case when v_late > 0 then 'late'::attendance_status else 'present'::attendance_status end, v_late)
  returning * into v_record;
  perform write_audit('attendance.checked_in', 'attendance_record', v_record.id, null,
    jsonb_build_object('check_in_at', v_record.check_in_at, 'status', v_record.status, 'shift_no', v_shift, 'late_minutes', v_late));
  return v_record;
exception when unique_violation then
  perform app_error('CONFLICT', 'You are already checked in for today.');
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
begin
  if not is_staff() then perform app_error('FORBIDDEN', 'Only staff can check out.'); end if;
  select * into v_staff from current_staff_profile();
  if v_staff.id is null then perform app_error('FORBIDDEN', 'No active staff profile is linked to this account.'); end if;
  select * into v_record from attendance_records
  where staff_id = v_staff.id and attendance_date = business_today()
    and check_in_at is not null and check_out_at is null for update;
  if v_record.id is null then perform app_error('CONFLICT', 'No active check-in was found for today.'); end if;
  v_minutes := greatest(0, floor(extract(epoch from (now() - v_record.check_in_at)) / 60)::integer);
  update attendance_records set check_out_at = now(), worked_minutes = v_minutes, updated_at = now()
  where id = v_record.id;
  perform attendance_recompute_day(v_staff.id, v_record.attendance_date);
  select * into v_record from attendance_records where id = v_record.id;
  perform write_audit('attendance.checked_out', 'attendance_record', v_record.id, null,
    jsonb_build_object('check_out_at', v_record.check_out_at, 'worked_minutes', v_minutes, 'status', v_record.status, 'shift_no', v_record.shift_no));
  return v_record;
end;
$$;

-- Admin entry for a day with no self check-in (leave, absence, weekly off, or
-- a forgotten check-in). Always requires a reason and is logged as a correction.
create or replace function attendance_record_create_manual(
  p_staff_id uuid,
  p_date date,
  p_status attendance_status,
  p_check_in text,
  p_check_out text,
  p_reason text
)
returns attendance_records
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_staff staff_profiles;
  v_record attendance_records;
  v_in timestamptz;
  v_out timestamptz;
  v_shift integer;
begin
  perform assert_admin();
  if length(trim(coalesce(p_reason, ''))) < 5 then perform app_error('VALIDATION', 'A reason is required for a manual attendance entry.'); end if;
  select * into v_staff from staff_profiles where id = p_staff_id and gym_id = current_gym_id();
  if v_staff.id is null then perform app_error('NOT_FOUND', 'Staff profile not found.'); end if;
  if p_date is null or p_date > business_today() then perform app_error('VALIDATION', 'Manual entries cannot be made for future dates.'); end if;
  if p_date < v_staff.joining_date then perform app_error('VALIDATION', 'The date is before the staff joining date.'); end if;
  if p_status in ('leave', 'absent', 'weekly_off') then
    if exists (select 1 from attendance_records where staff_id = p_staff_id and attendance_date = p_date) then
      perform app_error('CONFLICT', 'Attendance already exists for this date. Correct the existing record instead.');
    end if;
  else
    if nullif(p_check_in, '') is null then perform app_error('VALIDATION', 'Check-in time is required.'); end if;
    v_in := (p_date::text || ' ' || p_check_in || ' Asia/Kolkata')::timestamptz;
    if nullif(p_check_out, '') is not null then
      v_out := (p_date::text || ' ' || p_check_out || ' Asia/Kolkata')::timestamptz;
      if v_out < v_in then perform app_error('VALIDATION', 'Check-out must be after check-in.'); end if;
    end if;
    if exists (select 1 from attendance_records where staff_id = p_staff_id and attendance_date = p_date and status in ('leave', 'absent', 'weekly_off')) then
      perform app_error('CONFLICT', 'This date is marked as leave or off. Correct that record instead.');
    end if;
  end if;
  select coalesce(max(shift_no), 0) + 1 into v_shift from attendance_records where staff_id = p_staff_id and attendance_date = p_date;
  if v_shift > 2 then perform app_error('CONFLICT', 'This date already has two shifts recorded.'); end if;
  insert into attendance_records (gym_id, staff_id, attendance_date, shift_no, check_in_at, check_out_at, status, worked_minutes,
    is_corrected, correction_note)
  values (v_staff.gym_id, p_staff_id, p_date, v_shift, v_in, v_out, p_status,
    case when v_in is not null and v_out is not null then floor(extract(epoch from (v_out - v_in)) / 60)::integer end,
    true, trim(p_reason))
  returning * into v_record;
  insert into attendance_corrections (gym_id, attendance_id, old_values, new_values, reason, corrected_by)
  values (v_record.gym_id, v_record.id, '{}'::jsonb, to_jsonb(v_record), trim(p_reason), auth.uid());
  perform write_audit('attendance.manual_entry', 'attendance_record', v_record.id, p_reason, to_jsonb(v_record));
  return v_record;
exception when invalid_datetime_format or datetime_field_overflow then
  perform app_error('VALIDATION', 'Enter times as HH:MM.');
end;
$$;

-- Monthly summary per staff member. A past working day (not the weekly off,
-- on/after joining) with no record counts as absent.
create or replace function attendance_month_summary(p_gym_id uuid, p_month text, p_staff_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_start date;
  v_end date;
  v_today date := business_today();
  v_weekly integer;
  v_rows jsonb;
begin
  if p_month is null or p_month !~ '^\d{4}-(0[1-9]|1[0-2])$' then perform app_error('VALIDATION', 'Month must be in YYYY-MM format.'); end if;
  v_start := (p_month || '-01')::date;
  v_end := (v_start + interval '1 month - 1 day')::date;
  v_weekly := (attendance_settings_for(p_gym_id) ->> 'weekly_off_day')::integer;
  with days as (
    select d::date as day, extract(dow from d)::integer = v_weekly as is_weekly_off
    from generate_series(v_start, v_end, interval '1 day') d
  ),
  staff as (
    select s.* from staff_profiles s
    where s.gym_id = p_gym_id and s.employment_status <> 'deactivated'
      and (p_staff_id is null or s.id = p_staff_id)
  ),
  per_day as (
    select s.id as staff_id, dd.day, dd.is_weekly_off, s.joining_date,
      (select array_agg(a.status) from attendance_records a where a.staff_id = s.id and a.attendance_date = dd.day) as statuses,
      (select coalesce(sum(a.worked_minutes), 0) from attendance_records a where a.staff_id = s.id and a.attendance_date = dd.day) as minutes,
      (select count(*) from attendance_records a where a.staff_id = s.id and a.attendance_date = dd.day and a.check_in_at is not null and a.check_out_at is null) as open_shifts,
      (select count(*) from attendance_records a where a.staff_id = s.id and a.attendance_date = dd.day and a.is_corrected) as corrected
    from staff s cross join days dd
  ),
  classified as (
    select *,
      case
        when day < joining_date then 'not_joined'
        when statuses is null then
          case when is_weekly_off then 'weekly_off' when day < v_today then 'absent' else 'pending' end
        when 'leave' = any (statuses) then 'leave'
        when 'weekly_off' = any (statuses) then 'weekly_off'
        when 'absent' = any (statuses) then 'absent'
        when 'half_day' = any (statuses) then 'half_day'
        when 'late' = any (statuses) then 'late'
        else 'present'
      end as day_status
    from per_day
  )
  select coalesce(jsonb_agg(row_json order by staff_name), '[]'::jsonb) into v_rows
  from (
    select s.full_name as staff_name, jsonb_build_object(
      'staff_id', s.id, 'staff_name', s.full_name, 'staff_code', s.staff_code, 'month', p_month,
      'working_days', count(*) filter (where not c.is_weekly_off and c.day_status <> 'not_joined'),
      'present_days', count(*) filter (where c.day_status in ('present', 'late', 'half_day')),
      'late_marks', count(*) filter (where c.day_status = 'late'),
      'half_days', count(*) filter (where c.day_status = 'half_day'),
      'absent_days', count(*) filter (where c.day_status = 'absent'),
      'leave_days', count(*) filter (where c.day_status = 'leave'),
      'weekly_offs', count(*) filter (where c.day_status = 'weekly_off'),
      'recorded_minutes', coalesce(sum(c.minutes), 0),
      'recorded_hours', round(coalesce(sum(c.minutes), 0)::numeric / 60, 1),
      'open_shifts', coalesce(sum(c.open_shifts), 0),
      'corrected_records', coalesce(sum(c.corrected), 0)
    ) as row_json
    from staff s join classified c on c.staff_id = s.id
    group by s.id, s.full_name, s.staff_code
  ) x;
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
begin
  perform assert_admin();
  return attendance_month_summary(current_gym_id(), p_month, p_staff_id);
end;
$$;

-- Staff member's own monthly summary (attendance_monthly is admin-only).
create or replace function attendance_my_summary(p_month text)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_staff staff_profiles;
begin
  if not is_staff() then perform app_error('FORBIDDEN', 'Only staff can view their own attendance summary.'); end if;
  select * into v_staff from current_staff_profile();
  if v_staff.id is null then perform app_error('FORBIDDEN', 'No active staff profile is linked to this account.'); end if;
  return coalesce(attendance_month_summary(v_staff.gym_id, p_month, v_staff.id) -> 0, 'null'::jsonb);
end;
$$;

revoke all on function attendance_correction_defaults() from public, anon, authenticated;
revoke all on function attendance_settings_for(uuid) from public, anon, authenticated;
revoke all on function attendance_recompute_day(uuid, date) from public, anon, authenticated;
revoke all on function attendance_settings_get() from public, anon;
revoke all on function attendance_settings_save(jsonb) from public, anon;
revoke all on function attendance_today() from public, anon;
revoke all on function attendance_check_in() from public, anon;
revoke all on function attendance_check_out() from public, anon;
revoke all on function attendance_record_create_manual(uuid, date, attendance_status, text, text, text) from public, anon;
revoke all on function attendance_monthly(text, uuid) from public, anon;
revoke all on function attendance_month_summary(uuid, text, uuid) from public, anon, authenticated;
revoke all on function attendance_my_summary(text) from public, anon;

grant execute on function attendance_settings_get() to authenticated;
grant execute on function attendance_settings_save(jsonb) to authenticated;
grant execute on function attendance_today() to authenticated;
grant execute on function attendance_check_in() to authenticated;
grant execute on function attendance_check_out() to authenticated;
grant execute on function attendance_record_create_manual(uuid, date, attendance_status, text, text, text) to authenticated;
grant execute on function attendance_monthly(text, uuid) to authenticated;
grant execute on function attendance_my_summary(text) to authenticated;

-- ---------------------------------------------------------------------------
-- 6.10 Staff tasks: reschedule and escalate
-- (formerly 20261203000600_staff_tasks.sql)
-- ---------------------------------------------------------------------------

-- Staff follow-up workflow (SOP 4, 9.4): reschedule and escalate tasks with a
-- reason. Staff may act on tasks assigned to them or unassigned tasks, the
-- same rule as task_update_status.

create or replace function task_for_actor(p_task_id uuid)
returns tasks
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_role user_role;
  v_task tasks;
begin
  v_role := current_role_name();
  if v_role is null or v_role = 'member' then perform app_error('FORBIDDEN', 'Only gym staff can update follow-up tasks.'); end if;
  select * into v_task from tasks where id = p_task_id and gym_id = current_gym_id() for update;
  if v_task.id is null then perform app_error('NOT_FOUND', 'Task not found.'); end if;
  if v_role = 'staff' and v_task.assigned_to is not null and v_task.assigned_to <> auth.uid() then
    perform app_error('FORBIDDEN', 'This task is not assigned to you.');
  end if;
  if v_task.status in ('completed', 'cancelled') then perform app_error('CONFLICT', 'This task is already closed.'); end if;
  return v_task;
end;
$$;

create or replace function task_reschedule(p_task_id uuid, p_due_date date, p_reason text)
returns tasks
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_task tasks;
  v_old date;
begin
  if length(trim(coalesce(p_reason, ''))) < 5 then perform app_error('VALIDATION', 'Give a reason of at least 5 characters.'); end if;
  if p_due_date is null or p_due_date < business_today() then perform app_error('VALIDATION', 'Choose today or a future date.'); end if;
  if p_due_date > business_today() + 90 then perform app_error('VALIDATION', 'Follow-ups can be rescheduled up to 90 days ahead.'); end if;
  v_task := task_for_actor(p_task_id);
  v_old := v_task.due_date;
  update tasks set due_date = p_due_date,
    description = coalesce(description, '') || case when coalesce(description, '') = '' then '' else E'\n' end
      || 'Rescheduled to ' || to_char(p_due_date, 'DD Mon YYYY') || ': ' || trim(p_reason),
    updated_at = now()
  where id = p_task_id returning * into v_task;
  perform write_audit('task.rescheduled', 'task', p_task_id, p_reason,
    jsonb_build_object('old_due_date', v_old, 'new_due_date', p_due_date));
  return v_task;
end;
$$;

create or replace function task_escalate(p_task_id uuid, p_reason text)
returns tasks
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_task tasks;
  v_owner uuid;
begin
  if length(trim(coalesce(p_reason, ''))) < 5 then perform app_error('VALIDATION', 'Give a reason of at least 5 characters.'); end if;
  v_task := task_for_actor(p_task_id);
  if v_task.status = 'escalated' then perform app_error('CONFLICT', 'This task is already escalated.'); end if;
  -- Hand the task to an active administrator.
  select ur.user_id into v_owner from user_roles ur join profiles p on p.id = ur.user_id
  where ur.gym_id = v_task.gym_id and ur.role = 'admin' and p.account_status = 'active'
  order by p.created_at limit 1;
  update tasks set status = 'escalated', priority = 'high', assigned_to = coalesce(v_owner, assigned_to),
    description = coalesce(description, '') || case when coalesce(description, '') = '' then '' else E'\n' end
      || 'Escalated: ' || trim(p_reason),
    updated_at = now()
  where id = p_task_id returning * into v_task;
  perform write_audit('task.escalated', 'task', p_task_id, p_reason, jsonb_build_object('assigned_to', v_task.assigned_to));
  return v_task;
end;
$$;

revoke all on function task_for_actor(uuid) from public, anon, authenticated;
revoke all on function task_reschedule(uuid, date, text) from public, anon;
revoke all on function task_escalate(uuid, text) from public, anon;
grant execute on function task_reschedule(uuid, date, text) to authenticated;
grant execute on function task_escalate(uuid, text) to authenticated;

-- ---------------------------------------------------------------------------
-- 6.11 Lists, settings enforcement, portal/health/staff extras
-- (formerly 20261203000700_lists_settings_portal_extras.sql)
-- ---------------------------------------------------------------------------

-- ===========================================================================
-- Paginated list fixes, settings enforcement, portal/health/staff extras.
--
-- BUG FIX: members_list, membership_list, payments_list, invoices_list,
-- notifications_list and settings_audit referenced a CTE from a second SQL
-- statement ("relation base does not exist"), so every paginated register
-- failed in Supabase mode. Each is rewritten as one statement and gains the
-- filters / filter-wide totals requested by the page owners.
-- ===========================================================================

-- ---------------------------------------------------------------------------
-- Columns and tables
-- ---------------------------------------------------------------------------
alter table consent_records add column if not exists privacy_notice_version text;
alter table members add column if not exists duplicate_override_reason text;
alter table members add column if not exists privacy_notice_version text;
alter table members add column if not exists consent_wording_version text;

create table if not exists health_declaration_reviews (
  declaration_id uuid primary key references health_declarations (id) on delete cascade,
  gym_id uuid not null references gyms (id) on delete restrict,
  member_id uuid not null references members (id) on delete cascade,
  requires_owner_review boolean not null default false,
  flag_reason text,
  flagged_by uuid references profiles (id) on delete set null,
  flagged_at timestamptz,
  reviewed_by uuid references profiles (id) on delete set null,
  reviewed_at timestamptz,
  review_note text,
  updated_at timestamptz not null default now()
);
alter table health_declaration_reviews enable row level security;
alter table health_access_log drop constraint if exists health_access_log_access_kind_check;
alter table health_access_log add constraint health_access_log_access_kind_check
  check (access_kind in ('profile_view', 'history_view', 'export', 'flag', 'review'));
-- No API-role policies: access is through health_list / health_declaration_* RPCs only.
grant all on health_declaration_reviews to service_role;

-- Consent capture records the gym's current privacy notice version (TSD 7.4).
-- A registration can pass explicit versions through transaction-local settings.
create or replace function consent_record_fill_versions()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_wording text := nullif(current_setting('rangade.consent_wording_version', true), '');
  v_notice text := nullif(current_setting('rangade.privacy_notice_version', true), '');
begin
  if v_wording is not null then new.wording_version := v_wording; end if;
  if new.privacy_notice_version is null then
    new.privacy_notice_version := coalesce(v_notice,
      (select nullif(settings ->> 'privacy_notice_version', '') from gyms where id = new.gym_id));
  end if;
  return new;
end;
$$;
drop trigger if exists consent_records_fill_versions on consent_records;
create trigger consent_records_fill_versions before insert on consent_records
  for each row execute function consent_record_fill_versions();

create or replace function health_declaration_auto_review()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  insert into health_declaration_reviews (declaration_id, gym_id, member_id, requires_owner_review, flag_reason, flagged_at)
  values (new.id, new.gym_id, new.member_id,
    coalesce(nullif(trim(new.injuries), ''), nullif(trim(new.physical_limitations), ''),
             nullif(trim(new.ongoing_conditions), '')) is not null,
    case when coalesce(nullif(trim(new.injuries), ''), nullif(trim(new.physical_limitations), ''),
             nullif(trim(new.ongoing_conditions), '')) is not null
      then 'Declaration mentions an injury, limitation or ongoing condition.' end,
    case when coalesce(nullif(trim(new.injuries), ''), nullif(trim(new.physical_limitations), ''),
             nullif(trim(new.ongoing_conditions), '')) is not null then now() end)
  on conflict (declaration_id) do nothing;
  return new;
end;
$$;
drop trigger if exists health_declarations_auto_review on health_declarations;
create trigger health_declarations_auto_review after insert on health_declarations
  for each row execute function health_declaration_auto_review();

insert into health_declaration_reviews (declaration_id, gym_id, member_id, requires_owner_review)
select h.id, h.gym_id, h.member_id,
  coalesce(nullif(trim(h.injuries), ''), nullif(trim(h.physical_limitations), ''), nullif(trim(h.ongoing_conditions), '')) is not null
from health_declarations h
on conflict (declaration_id) do nothing;

-- ---------------------------------------------------------------------------
-- members_list: one statement; plan filter by plan_id; has_outstanding filter.
-- ---------------------------------------------------------------------------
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
  v_status text := coalesce(nullif(p_filters ->> 'status', ''), 'all');
  v_plan uuid := nullif(p_filters ->> 'plan_id', '')::uuid;
  v_membership_state text := coalesce(p_filters ->> 'membership_state', '');
  v_joined_from date := nullif(p_filters ->> 'joined_from', '')::date;
  v_joined_to date := nullif(p_filters ->> 'joined_to', '')::date;
  v_expiry_from date := nullif(p_filters ->> 'expiry_from', '')::date;
  v_expiry_to date := nullif(p_filters ->> 'expiry_to', '')::date;
  v_has_outstanding boolean := nullif(p_filters ->> 'has_outstanding', '')::boolean;
  v_sort text := coalesce(p_filters ->> 'sort', 'newest');
  v_page integer := greatest(1, coalesce((p_filters ->> 'page')::integer, 1));
  v_page_size integer := least(100, greatest(1, coalesce((p_filters ->> 'page_size')::integer, 20)));
  v_expiring integer;
  v_rows jsonb;
  v_total integer;
begin
  select * into v_profile from profiles where id = auth.uid();
  if v_profile.id is null then perform app_error('UNAUTHENTICATED', 'Please sign in to continue.'); end if;
  v_role := current_role_name();
  if v_role is null or v_role not in ('admin', 'staff') then
    perform app_error('FORBIDDEN', 'You do not have permission to view the member register.');
  end if;
  select coalesce((settings ->> 'expiring_soon_days')::integer, 7) into v_expiring from gyms where id = v_profile.gym_id;

  with base as (
    select
      m.*,
      derive_member_status(m.id) as display_status,
      cur.plan_id as current_plan_id,
      cur.plan_name_snapshot as plan_name,
      cur.start_date,
      cur.end_date as membership_end_date,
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
      and (v_plan is null or current_plan_id = v_plan)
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
      and (v_has_outstanding is null or (outstanding_minor > 0) = v_has_outstanding)
  ),
  paged as (
    select *, row_number() over (order by
      case when v_sort = 'name' then full_name end asc,
      case when v_sort = 'expiry' then membership_end_date end asc nulls last,
      case when v_sort = 'outstanding' then outstanding_minor end desc,
      case when v_sort = 'newest' then joined_on end desc,
      full_name asc) as rn
    from filtered
  )
  select
    (select count(*)::integer from filtered),
    coalesce((select jsonb_agg(jsonb_build_object(
      'id', id,
      'member_code', member_code,
      'full_name', full_name,
      'phone', phone,
      'email', email,
      'status', display_status,
      'joined_on', joined_on,
      'plan_name', plan_name,
      'membership_status', case when membership_end_date is null then null else
        effective_membership_status(start_date, membership_end_date, grace_days, v_expiring,
          freeze_start, freeze_end, false, false) end,
      'membership_end_date', membership_end_date,
      'outstanding_minor', outstanding_minor,
      'days_remaining', days_remaining,
      'auth_linked', auth_user_id is not null
    ) order by rn) from paged
      where rn > (v_page - 1) * v_page_size and rn <= v_page * v_page_size), '[]'::jsonb)
  into v_total, v_rows;
  return jsonb_build_object('rows', v_rows, 'total', v_total, 'page', v_page, 'page_size', v_page_size);
end;
$$;

-- ---------------------------------------------------------------------------
-- membership_list: plan_id and end_date_from/to filters.
-- ---------------------------------------------------------------------------
create or replace function membership_list(p_filters jsonb default '{}'::jsonb)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_search text := lower(trim(coalesce(p_filters ->> 'search', '')));
  v_status text := coalesce(nullif(p_filters ->> 'status', ''), 'all');
  v_member uuid := nullif(p_filters ->> 'member_id', '')::uuid;
  v_plan uuid := nullif(p_filters ->> 'plan_id', '')::uuid;
  v_end_from date := nullif(p_filters ->> 'end_date_from', '')::date;
  v_end_to date := nullif(p_filters ->> 'end_date_to', '')::date;
  v_page integer := greatest(1, coalesce((p_filters ->> 'page')::integer, 1));
  v_page_size integer := least(100, greatest(1, coalesce((p_filters ->> 'page_size')::integer, 20)));
  v_rows jsonb;
  v_total integer;
begin
  perform assert_admin();
  with base as (
    select m.start_date, m.id, membership_json(m, true) as payload
    from memberships m
    join members mem on mem.id = m.member_id
    where m.gym_id = current_gym_id()
      and (v_member is null or m.member_id = v_member)
      and (v_plan is null or m.plan_id = v_plan)
      and (v_end_from is null or m.end_date >= v_end_from)
      and (v_end_to is null or m.end_date <= v_end_to)
      and (v_search = '' or lower(mem.full_name) like '%' || v_search || '%'
           or lower(mem.member_code) like '%' || v_search || '%'
           or lower(m.plan_name_snapshot) like '%' || v_search || '%')
  ),
  filtered as (
    select *, row_number() over (order by start_date desc, id) as rn from base
    where v_status = 'all' or (payload ->> 'effective_status') = v_status
  )
  select (select count(*)::integer from filtered),
    coalesce((select jsonb_agg(payload order by rn) from filtered
      where rn > (v_page - 1) * v_page_size and rn <= v_page * v_page_size), '[]'::jsonb)
  into v_total, v_rows;
  return jsonb_build_object('rows', v_rows, 'total', v_total, 'page', v_page, 'page_size', v_page_size);
end;
$$;

-- ---------------------------------------------------------------------------
-- payments_list: review_status filter and filter-wide totals.
-- ---------------------------------------------------------------------------
create or replace function payments_list(p_filters jsonb default '{}'::jsonb)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_search text := lower(trim(coalesce(p_filters ->> 'search', '')));
  v_mode text := coalesce(nullif(p_filters ->> 'mode', ''), 'all');
  v_status text := coalesce(nullif(p_filters ->> 'status', ''), 'all');
  v_review text := coalesce(nullif(p_filters ->> 'review_status', ''), 'all');
  v_from date := nullif(p_filters ->> 'from', '')::date;
  v_to date := nullif(p_filters ->> 'to', '')::date;
  v_member uuid := nullif(p_filters ->> 'member_id', '')::uuid;
  v_page integer := greatest(1, coalesce((p_filters ->> 'page')::integer, 1));
  v_page_size integer := least(100, greatest(1, coalesce((p_filters ->> 'page_size')::integer, 20)));
  v_rows jsonb;
  v_total integer;
  v_totals jsonb;
begin
  perform assert_admin();
  with base as (
    select p.*, mem.full_name, mem.member_code, ms.plan_name_snapshot, pr.display_name as recorder, i.invoice_no,
      row_number() over (order by p.received_at desc, p.id) as rn
    from payments p
    join members mem on mem.id = p.member_id
    join memberships ms on ms.id = p.membership_id
    join invoices i on i.id = p.invoice_id
    left join profiles pr on pr.id = p.recorded_by
    where p.gym_id = current_gym_id()
      and (v_mode = 'all' or p.mode::text = v_mode)
      and (v_status = 'all' or p.status::text = v_status or (v_status = 'disputed' and p.dispute_status = 'open'))
      and (v_review = 'all'
           or (v_review = 'under_review' and (p.dispute_status = 'open' or p.status = 'disputed'))
           or (v_review = 'clear' and coalesce(p.dispute_status, '') <> 'open' and p.status <> 'disputed'))
      and (v_member is null or p.member_id = v_member)
      and (v_from is null or (p.received_at at time zone 'Asia/Kolkata')::date >= v_from)
      and (v_to is null or (p.received_at at time zone 'Asia/Kolkata')::date <= v_to)
      and (v_search = '' or lower(mem.full_name) like '%' || v_search || '%'
           or lower(mem.member_code) like '%' || v_search || '%'
           or lower(coalesce(p.receipt_no, '')) like '%' || v_search || '%'
           or lower(coalesce(p.reference, '')) like '%' || v_search || '%')
  )
  select
    (select count(*)::integer from base),
    (select jsonb_build_object(
      'count', count(*)::integer,
      'sum_minor', coalesce(sum(amount_minor), 0)::bigint,
      'paid_minor', coalesce(sum(amount_minor) filter (where status = 'paid'), 0)::bigint,
      'reversed_minor', coalesce(sum(amount_minor) filter (where status = 'reversed'), 0)::bigint,
      'under_review_count', (count(*) filter (where dispute_status = 'open' or status = 'disputed'))::integer,
      'by_mode', coalesce((select jsonb_object_agg(mode, s) from (
        select mode::text as mode, sum(amount_minor)::bigint as s from base b2 where b2.status = 'paid' group by mode) bm), '{}'::jsonb)
    ) from base),
    coalesce((select jsonb_agg(jsonb_build_object(
      'id', id, 'gym_id', gym_id, 'member_id', member_id, 'membership_id', membership_id,
      'invoice_id', invoice_id, 'invoice_no', invoice_no, 'receipt_no', receipt_no, 'amount_minor', amount_minor,
      'mode', mode, 'reference', reference, 'status', status, 'received_at', received_at,
      'notes', notes, 'recorded_by', recorded_by, 'recorded_by_name', recorder,
      'reversed_at', reversed_at, 'reversal_reason', reversal_reason, 'created_at', created_at,
      'dispute_status', dispute_status, 'dispute_reason', dispute_reason, 'dispute_flagged_at', dispute_flagged_at,
      'dispute_resolved_at', dispute_resolved_at, 'dispute_resolution_note', dispute_resolution_note,
      'member_name', full_name, 'member_code', member_code, 'membership_plan_name', plan_name_snapshot
    ) order by rn) from base
      where rn > (v_page - 1) * v_page_size and rn <= v_page * v_page_size), '[]'::jsonb)
  into v_total, v_totals, v_rows;
  return jsonb_build_object('rows', v_rows, 'total', v_total, 'page', v_page, 'page_size', v_page_size, 'totals', v_totals);
end;
$$;

-- ---------------------------------------------------------------------------
-- invoices_list: member filter and filter-wide totals.
-- ---------------------------------------------------------------------------
create or replace function invoices_list(p_filters jsonb default '{}'::jsonb)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_search text := lower(trim(coalesce(p_filters ->> 'search', '')));
  v_status text := coalesce(nullif(p_filters ->> 'status', ''), 'all');
  v_from date := nullif(p_filters ->> 'from', '')::date;
  v_to date := nullif(p_filters ->> 'to', '')::date;
  v_member uuid := nullif(p_filters ->> 'member_id', '')::uuid;
  v_page integer := greatest(1, coalesce((p_filters ->> 'page')::integer, 1));
  v_page_size integer := least(100, greatest(1, coalesce((p_filters ->> 'page_size')::integer, 20)));
  v_rows jsonb;
  v_total integer;
  v_totals jsonb;
begin
  perform assert_admin();
  with base as (
    select i.*, mem.member_code, row_number() over (order by i.invoice_date desc, i.invoice_no desc) as rn
    from invoices i join members mem on mem.id = i.member_id
    where i.gym_id = current_gym_id()
      and (v_status = 'all' or i.status::text = v_status)
      and (v_member is null or i.member_id = v_member)
      and (v_from is null or i.invoice_date >= v_from)
      and (v_to is null or i.invoice_date <= v_to)
      and (v_search = '' or lower(i.invoice_no) like '%' || v_search || '%'
           or lower(i.member_name_snapshot) like '%' || v_search || '%'
           or lower(mem.member_code) like '%' || v_search || '%'
           or lower(i.plan_name_snapshot) like '%' || v_search || '%')
  )
  select
    (select count(*)::integer from base),
    (select jsonb_build_object(
      'count', count(*)::integer,
      'total_minor', coalesce(sum(total_minor) filter (where status <> 'cancelled'), 0)::bigint,
      'tax_minor', coalesce(sum(tax_minor) filter (where status <> 'cancelled'), 0)::bigint,
      'paid_minor', coalesce(sum(amount_paid_minor) filter (where status <> 'cancelled'), 0)::bigint,
      'balance_minor', coalesce(sum(balance_minor) filter (where status <> 'cancelled'), 0)::bigint,
      'credit_minor', coalesce(sum(credit_minor) filter (where status <> 'cancelled'), 0)::bigint,
      'cancelled_count', (count(*) filter (where status = 'cancelled'))::integer
    ) from base),
    coalesce((select jsonb_agg(to_jsonb(b) - 'rn' order by rn) from base b
      where rn > (v_page - 1) * v_page_size and rn <= v_page * v_page_size), '[]'::jsonb)
  into v_total, v_totals, v_rows;
  return jsonb_build_object('rows', v_rows, 'total', v_total, 'page', v_page, 'page_size', v_page_size, 'totals', v_totals);
end;
$$;

-- ---------------------------------------------------------------------------
-- notifications_list (member_id filter already supported).
-- ---------------------------------------------------------------------------
create or replace function notifications_list(p_filters jsonb default '{}'::jsonb)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_search text := lower(trim(coalesce(p_filters ->> 'search', '')));
  v_channel text := coalesce(nullif(p_filters ->> 'channel', ''), 'all');
  v_status text := coalesce(nullif(p_filters ->> 'status', ''), 'all');
  v_category text := coalesce(nullif(p_filters ->> 'category', ''), 'all');
  v_failure text := coalesce(nullif(p_filters ->> 'failure_kind', ''), 'all');
  v_member uuid := nullif(p_filters ->> 'member_id', '')::uuid;
  v_from date := nullif(p_filters ->> 'from', '')::date;
  v_to date := nullif(p_filters ->> 'to', '')::date;
  v_page integer := greatest(1, coalesce((p_filters ->> 'page')::integer, 1));
  v_page_size integer := least(100, greatest(1, coalesce((p_filters ->> 'page_size')::integer, 20)));
  v_rows jsonb;
  v_total integer;
begin
  perform assert_admin();
  with base as (
    select o.*, m.full_name, m.member_code, row_number() over (order by o.scheduled_at desc, o.id) as rn
    from notification_outbox o join members m on m.id = o.member_id
    where o.gym_id = current_gym_id()
      and (v_channel = 'all' or o.channel::text = v_channel)
      and (v_status = 'all' or o.status::text = v_status)
      and (v_category = 'all' or o.category::text = v_category)
      and (v_failure = 'all' or o.failure_kind = v_failure)
      and (v_member is null or o.member_id = v_member)
      and (v_from is null or (o.scheduled_at at time zone 'Asia/Kolkata')::date >= v_from)
      and (v_to is null or (o.scheduled_at at time zone 'Asia/Kolkata')::date <= v_to)
      and (v_search = '' or lower(m.full_name) like '%' || v_search || '%'
           or lower(m.member_code) like '%' || v_search || '%'
           or lower(o.category::text) like '%' || v_search || '%'
           or lower(coalesce(o.last_error, '')) like '%' || v_search || '%')
  )
  select (select count(*)::integer from base),
    coalesce((select jsonb_agg(jsonb_build_object(
      'id', id, 'member_id', member_id, 'member_name', full_name, 'member_code', member_code,
      'membership_id', membership_id, 'category', category, 'channel', channel,
      'template_key', template_key, 'scheduled_at', scheduled_at, 'status', status,
      'attempts', attempts, 'max_attempts', max_attempts, 'next_attempt_at', next_attempt_at,
      'provider_message_id', provider_message_id, 'last_error', last_error,
      'last_error_code', last_error_code, 'failure_kind', failure_kind,
      'anchor_kind', anchor_kind, 'anchor_date', anchor_date,
      'sent_at', sent_at, 'delivered_at', delivered_at, 'cancelled_at', cancelled_at,
      'cancel_reason', cancel_reason, 'cycle_key', cycle_key,
      'idempotency_key', idempotency_key, 'created_at', created_at
    ) order by rn) from base
      where rn > (v_page - 1) * v_page_size and rn <= v_page * v_page_size), '[]'::jsonb)
  into v_total, v_rows;
  return jsonb_build_object('rows', v_rows, 'total', v_total, 'page', v_page, 'page_size', v_page_size);
end;
$$;

-- ---------------------------------------------------------------------------
-- settings_audit: entity_type / entity_id filters.
-- ---------------------------------------------------------------------------
create or replace function settings_audit(p_filters jsonb default '{}'::jsonb)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_search text := lower(trim(coalesce(p_filters ->> 'search', '')));
  v_action text := coalesce(nullif(p_filters ->> 'action', ''), 'all');
  v_entity_type text := coalesce(nullif(p_filters ->> 'entity_type', ''), 'all');
  v_entity_id uuid := nullif(p_filters ->> 'entity_id', '')::uuid;
  v_actor uuid := nullif(p_filters ->> 'actor_id', '')::uuid;
  v_from date := nullif(p_filters ->> 'from', '')::date;
  v_to date := nullif(p_filters ->> 'to', '')::date;
  v_page integer := greatest(1, coalesce((p_filters ->> 'page')::integer, 1));
  v_page_size integer := least(100, greatest(1, coalesce((p_filters ->> 'page_size')::integer, 25)));
  v_rows jsonb;
  v_total integer;
begin
  perform assert_admin();
  with base as (
    select a.*, p.display_name as actor_name, row_number() over (order by a.created_at desc, a.id) as rn
    from audit_logs a left join profiles p on p.id = a.actor_id
    where a.gym_id = current_gym_id()
      and (v_action = 'all' or a.action = v_action or a.action like v_action || '.%')
      and (v_entity_type = 'all' or a.entity_type = v_entity_type)
      and (v_entity_id is null or a.entity_id = v_entity_id)
      and (v_actor is null or a.actor_id = v_actor)
      and (v_from is null or (a.created_at at time zone 'Asia/Kolkata')::date >= v_from)
      and (v_to is null or (a.created_at at time zone 'Asia/Kolkata')::date <= v_to)
      and (v_search = '' or lower(a.action) like '%' || v_search || '%'
           or lower(a.entity_type) like '%' || v_search || '%'
           or lower(coalesce(p.display_name, '')) like '%' || v_search || '%'
           or lower(coalesce(a.reason, '')) like '%' || v_search || '%')
  )
  select (select count(*)::integer from base),
    coalesce((select jsonb_agg(to_jsonb(b) - 'rn' order by rn) from base b
      where rn > (v_page - 1) * v_page_size and rn <= v_page * v_page_size), '[]'::jsonb)
  into v_total, v_rows;
  return jsonb_build_object('rows', v_rows, 'total', v_total, 'page', v_page, 'page_size', v_page_size);
end;
$$;

-- ---------------------------------------------------------------------------
-- Settings enforcement (wrappers keep the original validation in *_base).
-- ---------------------------------------------------------------------------
do $$
begin
  if not exists (select 1 from pg_proc where proname = 'settings_update_base' and pronamespace = 'public'::regnamespace) then
    alter function settings_update(jsonb) rename to settings_update_base;
  end if;
  if not exists (select 1 from pg_proc where proname = 'payment_record_base' and pronamespace = 'public'::regnamespace) then
    alter function payment_record(jsonb) rename to payment_record_base;
  end if;
  if not exists (select 1 from pg_proc where proname = 'member_create_base' and pronamespace = 'public'::regnamespace) then
    alter function member_create(jsonb) rename to member_create_base;
  end if;
  if not exists (select 1 from pg_proc where proname = 'member_portal_summary_base' and pronamespace = 'public'::regnamespace) then
    alter function member_portal_summary() rename to member_portal_summary_base;
  end if;
  if not exists (select 1 from pg_proc where proname = 'notification_dispatch_context_base' and pronamespace = 'public'::regnamespace) then
    alter function notification_dispatch_context(uuid) rename to notification_dispatch_context_base;
  end if;
end;
$$;
revoke all on function settings_update_base(jsonb) from public, anon, authenticated;
revoke all on function payment_record_base(jsonb) from public, anon, authenticated;
revoke all on function member_create_base(jsonb) from public, anon, authenticated;
revoke all on function member_portal_summary_base() from public, anon, authenticated;
revoke all on function notification_dispatch_context_base(uuid) from public, anon, authenticated;

create or replace function gstin_is_valid(p_gstin text)
returns boolean
language sql
immutable
as $$
  select coalesce(upper(trim(p_gstin)) ~ '^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$', false);
$$;

create or replace function settings_update(p_payload jsonb)
returns gyms
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_gym gyms;
  v_settings jsonb;
  v_enable boolean := coalesce((p_payload ->> 'gst_enabled')::boolean, false);
  v_modes jsonb;
  v_mode jsonb;
begin
  perform assert_admin();
  select * into v_gym from gyms where id = current_gym_id();
  v_settings := coalesce(v_gym.settings, '{}'::jsonb) || coalesce(p_payload -> 'settings', '{}'::jsonb);
  if v_enable then
    if not gstin_is_valid(p_payload ->> 'gstin') then
      perform app_error('VALIDATION', 'Enter a valid 15-character GSTIN before enabling GST.');
    end if;
    if not coalesce(v_gym.gst_enabled, false) and not coalesce((v_settings ->> 'gst_ca_confirmed')::boolean, false) then
      perform app_error('VALIDATION', 'Confirm with your CA that GST registration applies before enabling GST invoices.');
    end if;
  end if;
  v_modes := v_settings -> 'payment_modes';
  if v_modes is not null then
    if jsonb_typeof(v_modes) <> 'array' or jsonb_array_length(v_modes) = 0 then
      perform app_error('VALIDATION', 'Keep at least one payment mode enabled.');
    end if;
    for v_mode in select * from jsonb_array_elements(v_modes) loop
      if jsonb_typeof(v_mode) <> 'string' or (v_mode #>> '{}') not in ('cash', 'upi', 'card', 'bank_transfer', 'other') then
        perform app_error('VALIDATION', 'Unknown payment mode in settings.');
      end if;
    end loop;
  end if;
  return settings_update_base(p_payload);
end;
$$;

create or replace function payment_record(p_payload jsonb)
returns payments
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_modes jsonb;
begin
  select settings -> 'payment_modes' into v_modes from gyms where id = current_gym_id();
  if v_modes is not null and jsonb_typeof(v_modes) = 'array' and jsonb_array_length(v_modes) > 0
     and not (v_modes ? coalesce(p_payload ->> 'mode', '')) then
    perform app_error('VALIDATION', 'This payment mode is not enabled for the gym. Choose an allowed mode.');
  end if;
  return payment_record_base(p_payload);
end;
$$;

create or replace function member_create(p_payload jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_result jsonb;
  v_member_id uuid;
  v_override text := nullif(trim(coalesce(p_payload ->> 'duplicate_override_reason', '')), '');
  v_notice text := nullif(trim(coalesce(p_payload ->> 'privacy_notice_version', '')), '');
  v_wording text := nullif(trim(coalesce(p_payload ->> 'consent_wording_version', '')), '');
begin
  if v_override is not null and length(v_override) < 5 then
    perform app_error('VALIDATION', 'Give a reason of at least 5 characters for keeping a duplicate.');
  end if;
  perform set_config('rangade.consent_wording_version', coalesce(v_wording, ''), true);
  perform set_config('rangade.privacy_notice_version', coalesce(v_notice, ''), true);
  v_result := member_create_base(p_payload);
  perform set_config('rangade.consent_wording_version', '', true);
  perform set_config('rangade.privacy_notice_version', '', true);
  v_member_id := (v_result -> 'member' ->> 'id')::uuid;
  update members set
    privacy_notice_version = coalesce(v_notice, (select nullif(settings ->> 'privacy_notice_version', '') from gyms where id = members.gym_id)),
    consent_wording_version = coalesce(v_wording, 'registration-consent-v1'),
    duplicate_override_reason = case when jsonb_array_length(coalesce(v_result -> 'duplicates', '[]'::jsonb)) > 0 then v_override end
  where id = v_member_id;
  if jsonb_array_length(coalesce(v_result -> 'duplicates', '[]'::jsonb)) > 0 then
    perform write_audit('member.duplicate_override', 'member', v_member_id, v_override,
      jsonb_build_object('duplicates', v_result -> 'duplicates'));
  end if;
  return v_result || jsonb_build_object('member', (select to_jsonb(m) from members m where m.id = v_member_id));
end;
$$;

-- Health declarations are visible only to health-permitted users; the portal
-- summary no longer carries the current declaration (member reads it via health_list).
create or replace function member_portal_summary()
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
begin
  return member_portal_summary_base() - 'current_declaration';
end;
$$;

-- ---------------------------------------------------------------------------
-- Dispatch context: every TSD 10.4 template variable is filled server-side.
-- ---------------------------------------------------------------------------
create or replace function format_inr(p_minor bigint)
returns text
language sql
immutable
as $$
  select case when p_minor is null then '' else
    '₹' || to_char(p_minor / 100.0, 'FM999999999990.00') end;
$$;

create or replace function notification_dispatch_context(p_outbox_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_ctx jsonb;
  v_gym gyms;
  v_outbox notification_outbox;
  v_invoice invoices;
  v_portal text;
begin
  v_ctx := notification_dispatch_context_base(p_outbox_id);
  select * into v_outbox from notification_outbox where id = p_outbox_id;
  select * into v_gym from gyms where id = v_outbox.gym_id;
  select * into v_invoice from invoices where invoice_no = v_ctx ->> 'invoice_no' and gym_id = v_outbox.gym_id;
  v_portal := nullif(rtrim(coalesce(v_gym.settings ->> 'portal_url', ''), '/'), '');
  return v_ctx || jsonb_build_object('variables', jsonb_build_object(
    'member_name', coalesce(v_ctx ->> 'member_name', ''),
    'member_code', coalesce(v_ctx ->> 'member_code', ''),
    'gym_name', coalesce(v_ctx ->> 'gym_name', ''),
    'gym_phone', coalesce(v_ctx ->> 'support_phone', v_gym.phone, ''),
    'gym_email', coalesce(v_ctx ->> 'support_email', v_gym.email, ''),
    'gym_address', concat_ws(', ', v_gym.address_line1, v_gym.address_line2, v_gym.city),
    'plan_name', coalesce(v_ctx ->> 'plan_name', ''),
    'due_date', coalesce(to_char((v_ctx ->> 'due_date')::date, 'DD Mon YYYY'), ''),
    'expiry_date', coalesce(to_char((v_ctx ->> 'expiry_date')::date, 'DD Mon YYYY'), ''),
    'balance', format_inr((v_ctx ->> 'outstanding_minor')::bigint),
    'amount_paid', format_inr((v_ctx ->> 'payment_amount_minor')::bigint),
    'payment_mode', coalesce(v_ctx ->> 'payment_mode', ''),
    'invoice_no', coalesce(v_ctx ->> 'invoice_no', ''),
    'receipt_no', coalesce(v_ctx ->> 'receipt_no', ''),
    'invoice_total', format_inr(v_invoice.total_minor),
    'invoice_link', case when v_portal is null then '' else v_portal || '/member/payments' end,
    'renewal_contact', coalesce(nullif(v_gym.settings ->> 'renewal_contact', ''), v_ctx ->> 'support_phone', v_gym.phone, ''),
    -- Legacy aliases kept for templates written before TSD 10.4 naming.
    'outstanding_amount', format_inr((v_ctx ->> 'outstanding_minor')::bigint),
    'payment_amount', format_inr((v_ctx ->> 'payment_amount_minor')::bigint),
    'support_phone', coalesce(v_ctx ->> 'support_phone', ''),
    'support_email', coalesce(v_ctx ->> 'support_email', '')
  ));
end;
$$;

-- Seeded template bodies use the TSD 10.4 variable names.
update notification_templates set body = replace(replace(replace(replace(body,
  '{{outstanding_amount}}', '{{balance}}'),
  '{{payment_amount}}', '{{amount_paid}}'),
  '{{support_phone}}', '{{gym_phone}}'),
  '{{support_email}}', '{{gym_email}}')
where body ~ '\{\{(outstanding_amount|payment_amount|support_phone|support_email)\}\}';

-- ---------------------------------------------------------------------------
-- Staff: permissions in the list, audited permission changes with a reason.
-- ---------------------------------------------------------------------------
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
    'role', ur.role,
    'permissions', coalesce(ur.permissions, '{}'::jsonb),
    'health_access', case when ur.role = 'admin' then coalesce((ur.permissions ->> 'health_access')::boolean, true)
                          else coalesce((ur.permissions ->> 'health_access')::boolean, false) end,
    'today_attendance', (
      select to_jsonb(a) from attendance_records a
      where a.staff_id = s.id and a.attendance_date = business_today()
      order by a.shift_no desc limit 1
    )
  ) order by s.full_name), '[]'::jsonb) into v_rows
  from staff_profiles s
  left join profiles p on p.id = s.user_id
  left join user_roles ur on ur.user_id = s.user_id and ur.gym_id = s.gym_id
  where s.gym_id = current_gym_id();
  return v_rows;
end;
$$;

create or replace function user_role_update_permissions(p_user_id uuid, p_permissions jsonb, p_reason text)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_before jsonb;
  v_result jsonb;
begin
  perform assert_admin();
  if length(trim(coalesce(p_reason, ''))) < 5 then
    perform app_error('VALIDATION', 'Give a reason of at least 5 characters for this permission change.');
  end if;
  select permissions into v_before from user_roles where user_id = p_user_id and gym_id = current_gym_id();
  v_result := user_role_update_permissions(p_user_id, p_permissions);
  perform write_audit('account.permissions_updated', 'profile', p_user_id, trim(p_reason),
    jsonb_build_object('before', v_before, 'after', v_result -> 'permissions'));
  return v_result;
end;
$$;

-- Links an invited Auth user to an existing member (admin-user function only).
create or replace function member_link_login(p_member_id uuid, p_user_id uuid, p_actor uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_member members;
  v_profile profiles;
begin
  if not is_service_role() then perform app_error('FORBIDDEN', 'Only the account service can link member logins.'); end if;
  select * into v_member from members where id = p_member_id for update;
  if v_member.id is null then perform app_error('NOT_FOUND', 'Member record not found.'); end if;
  if v_member.auth_user_id is not null then perform app_error('CONFLICT', 'This member already has a login.'); end if;
  if not exists (select 1 from user_roles where user_id = p_actor and gym_id = v_member.gym_id and role = 'admin') then
    perform app_error('FORBIDDEN', 'Only the gym owner can invite a member login.');
  end if;
  select * into v_profile from profiles where id = p_user_id;
  if v_profile.id is null or v_profile.gym_id <> v_member.gym_id or lower(v_profile.email) <> lower(coalesce(v_member.email, '')) then
    perform app_error('CONFLICT', 'The invited login does not match this member’s gym and email address.');
  end if;
  update members set auth_user_id = p_user_id, updated_at = now() where id = p_member_id;
  insert into user_roles (user_id, gym_id, role, permissions, assigned_by)
  values (p_user_id, v_member.gym_id, 'member', '{}'::jsonb, p_actor)
  on conflict (user_id) do nothing;
  insert into audit_logs (gym_id, actor_id, actor_role, action, entity_type, entity_id, context)
  values (v_member.gym_id, p_actor, 'admin', 'member.login_invited', 'member', p_member_id,
    jsonb_build_object('user_id', p_user_id));
  return jsonb_build_object('member_id', p_member_id, 'user_id', p_user_id);
end;
$$;

-- ---------------------------------------------------------------------------
-- Attendance correction history (original vs corrected, reason, actor, time).
-- ---------------------------------------------------------------------------
create or replace function attendance_corrections_list(p_attendance_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_record attendance_records;
  v_role user_role;
begin
  v_role := current_role_name();
  select * into v_record from attendance_records where id = p_attendance_id and gym_id = current_gym_id();
  if v_record.id is null then perform app_error('NOT_FOUND', 'Attendance record not found.'); end if;
  if v_role = 'staff' then
    if not exists (select 1 from staff_profiles s where s.id = v_record.staff_id and s.user_id = auth.uid()) then
      perform app_error('FORBIDDEN', 'You can only view corrections to your own attendance.');
    end if;
  elsif v_role is distinct from 'admin' then
    perform app_error('FORBIDDEN', 'You do not have permission to view attendance corrections.');
  end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', c.id, 'attendance_id', c.attendance_id, 'old_values', c.old_values, 'new_values', c.new_values,
      'reason', c.reason, 'corrected_by', c.corrected_by, 'corrected_by_name', p.display_name,
      'approved_by', c.approved_by, 'created_at', c.created_at
    ) order by c.created_at desc)
    from attendance_corrections c left join profiles p on p.id = c.corrected_by
    where c.attendance_id = p_attendance_id
  ), '[]'::jsonb);
end;
$$;

-- ---------------------------------------------------------------------------
-- Reminder pause register.
-- ---------------------------------------------------------------------------
create or replace function notification_paused_members()
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
begin
  perform assert_admin();
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'member_id', m.id, 'member_name', m.full_name, 'member_code', m.member_code,
      'paused_until', np.paused_until, 'pause_reason', np.pause_reason,
      'paused_by', np.updated_by, 'paused_by_name', p.display_name, 'paused_at', np.updated_at
    ) order by np.paused_until, m.full_name)
    from notification_preferences np
    join members m on m.id = np.member_id
    left join profiles p on p.id = np.updated_by
    where np.gym_id = current_gym_id() and np.paused_until is not null and np.paused_until >= business_today()
  ), '[]'::jsonb);
end;
$$;

-- ---------------------------------------------------------------------------
-- Health: owner-review flags, visible only to health-permitted users.
-- ---------------------------------------------------------------------------
create or replace function health_list(p_member_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_role user_role;
  v_member members;
  v_rows jsonb;
  v_own boolean;
begin
  v_role := current_role_name();
  select * into v_member from members where id = p_member_id and gym_id = current_gym_id();
  if v_member.id is null then perform app_error('NOT_FOUND', 'Member record not found.'); end if;
  v_own := v_role = 'member' and v_member.auth_user_id = auth.uid();
  if not (v_own or (v_role in ('admin', 'staff') and has_health_access())) then
    perform app_error('FORBIDDEN', 'You do not have permission to view this health information.');
  end if;
  select coalesce(jsonb_agg(
    case when v_own then to_jsonb(h) else to_jsonb(h) || jsonb_build_object(
      'requires_owner_review', coalesce(r.requires_owner_review, false),
      'flag_reason', r.flag_reason, 'flagged_at', r.flagged_at,
      'reviewed_by', r.reviewed_by, 'reviewed_by_name', rp.display_name,
      'reviewed_at', r.reviewed_at, 'review_note', r.review_note) end
    order by h.version desc), '[]'::jsonb) into v_rows
  from health_declarations h
  left join health_declaration_reviews r on r.declaration_id = h.id
  left join profiles rp on rp.id = r.reviewed_by
  where h.member_id = p_member_id;
  if not v_own then
    perform log_health_access(p_member_id, 'history_view');
    perform write_audit('health_declaration.viewed', 'health_declaration', null, null, jsonb_build_object('member_id', p_member_id));
  end if;
  return v_rows;
end;
$$;

create or replace function health_declaration_flag(p_declaration_id uuid, p_reason text)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_decl health_declarations;
  v_row health_declaration_reviews;
begin
  perform assert_staff_or_admin();
  if not has_health_access() then perform app_error('FORBIDDEN', 'You do not have permission to review health information.'); end if;
  if length(trim(coalesce(p_reason, ''))) < 5 then perform app_error('VALIDATION', 'Give a reason of at least 5 characters.'); end if;
  select * into v_decl from health_declarations where id = p_declaration_id and gym_id = current_gym_id();
  if v_decl.id is null then perform app_error('NOT_FOUND', 'Health declaration not found.'); end if;
  insert into health_declaration_reviews (declaration_id, gym_id, member_id, requires_owner_review, flag_reason, flagged_by, flagged_at)
  values (v_decl.id, v_decl.gym_id, v_decl.member_id, true, trim(p_reason), auth.uid(), now())
  on conflict (declaration_id) do update set requires_owner_review = true, flag_reason = excluded.flag_reason,
    flagged_by = excluded.flagged_by, flagged_at = excluded.flagged_at, reviewed_by = null, reviewed_at = null,
    review_note = null, updated_at = now()
  returning * into v_row;
  perform log_health_access(v_decl.member_id, 'flag');
  perform write_audit('health_declaration.flagged', 'health_declaration', v_decl.id, trim(p_reason), null);
  return to_jsonb(v_row);
end;
$$;

create or replace function health_declaration_mark_reviewed(p_declaration_id uuid, p_note text default null)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_decl health_declarations;
  v_row health_declaration_reviews;
begin
  perform assert_admin();
  if not has_health_access() then perform app_error('FORBIDDEN', 'You do not have permission to review health information.'); end if;
  select * into v_decl from health_declarations where id = p_declaration_id and gym_id = current_gym_id();
  if v_decl.id is null then perform app_error('NOT_FOUND', 'Health declaration not found.'); end if;
  insert into health_declaration_reviews (declaration_id, gym_id, member_id)
  values (v_decl.id, v_decl.gym_id, v_decl.member_id) on conflict (declaration_id) do nothing;
  update health_declaration_reviews set requires_owner_review = false, reviewed_by = auth.uid(), reviewed_at = now(),
    review_note = nullif(trim(coalesce(p_note, '')), ''), updated_at = now()
  where declaration_id = v_decl.id returning * into v_row;
  perform log_health_access(v_decl.member_id, 'review');
  perform write_audit('health_declaration.reviewed', 'health_declaration', v_decl.id, nullif(trim(coalesce(p_note, '')), ''), null);
  return to_jsonb(v_row);
end;
$$;

-- ---------------------------------------------------------------------------
-- Grants
-- ---------------------------------------------------------------------------
revoke all on function consent_record_fill_versions() from public, anon, authenticated;
revoke all on function health_declaration_auto_review() from public, anon, authenticated;
revoke all on function member_link_login(uuid, uuid, uuid) from public, anon, authenticated;
revoke all on function notification_dispatch_context(uuid) from public, anon, authenticated;
revoke all on function members_list(jsonb) from public, anon;
revoke all on function membership_list(jsonb) from public, anon;
revoke all on function payments_list(jsonb) from public, anon;
revoke all on function invoices_list(jsonb) from public, anon;
revoke all on function notifications_list(jsonb) from public, anon;
revoke all on function settings_audit(jsonb) from public, anon;
revoke all on function settings_update(jsonb) from public, anon;
revoke all on function payment_record(jsonb) from public, anon;
revoke all on function member_create(jsonb) from public, anon;
revoke all on function member_portal_summary() from public, anon;
revoke all on function staff_list() from public, anon;
revoke all on function user_role_update_permissions(uuid, jsonb, text) from public, anon;
revoke all on function attendance_corrections_list(uuid) from public, anon;
revoke all on function notification_paused_members() from public, anon;
revoke all on function health_list(uuid) from public, anon;
revoke all on function health_declaration_flag(uuid, text) from public, anon;
revoke all on function health_declaration_mark_reviewed(uuid, text) from public, anon;

grant execute on function members_list(jsonb) to authenticated;
grant execute on function membership_list(jsonb) to authenticated;
grant execute on function payments_list(jsonb) to authenticated;
grant execute on function invoices_list(jsonb) to authenticated;
grant execute on function notifications_list(jsonb) to authenticated;
grant execute on function settings_audit(jsonb) to authenticated;
grant execute on function settings_update(jsonb) to authenticated;
grant execute on function payment_record(jsonb) to authenticated;
grant execute on function member_create(jsonb) to authenticated;
grant execute on function member_portal_summary() to authenticated;
grant execute on function staff_list() to authenticated;
grant execute on function user_role_update_permissions(uuid, jsonb, text) to authenticated;
grant execute on function attendance_corrections_list(uuid) to authenticated;
grant execute on function notification_paused_members() to authenticated;
grant execute on function health_list(uuid) to authenticated;
grant execute on function health_declaration_flag(uuid, text) to authenticated;
grant execute on function health_declaration_mark_reviewed(uuid, text) to authenticated;
grant execute on function notification_dispatch_context(uuid) to service_role;
grant execute on function member_link_login(uuid, uuid, uuid) to service_role;
grant execute on function gstin_is_valid(text) to authenticated, service_role;
grant execute on function format_inr(bigint) to service_role;

-- ===========================================================================
-- 7. STORAGE (guarded: skipped when the storage schema is absent)
-- ===========================================================================

-- ---------------------------------------------------------------------------
-- Storage: private buckets. Object paths are {gym_id}/{member_id}/{file}.
-- ---------------------------------------------------------------------------
do $$
begin
  if to_regclass('storage.buckets') is null or to_regclass('storage.objects') is null then
    raise notice 'storage schema not present; skipping bucket setup';
    return;
  end if;
  insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
  values
    ('member-photos', 'member-photos', false, 2097152, array['image/jpeg', 'image/png', 'image/webp']),
    ('documents', 'documents', false, 5242880, array['application/pdf', 'text/csv'])
  on conflict (id) do update set public = false,
    file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;

  execute 'drop policy if exists rangade_member_photos_read on storage.objects';
  execute $p$create policy rangade_member_photos_read on storage.objects for select to authenticated
    using (bucket_id = 'member-photos' and (storage.foldername(name))[1] = public.current_gym_id()::text
      and (public.is_admin() or public.is_staff()
           or exists (select 1 from public.members m where m.auth_user_id = auth.uid()
                        and m.id::text = (storage.foldername(name))[2])))$p$;
  execute 'drop policy if exists rangade_member_photos_write on storage.objects';
  execute $p$create policy rangade_member_photos_write on storage.objects for insert to authenticated
    with check (bucket_id = 'member-photos' and public.is_admin()
      and (storage.foldername(name))[1] = public.current_gym_id()::text)$p$;
  execute 'drop policy if exists rangade_member_photos_update on storage.objects';
  execute $p$create policy rangade_member_photos_update on storage.objects for update to authenticated
    using (bucket_id = 'member-photos' and public.is_admin() and (storage.foldername(name))[1] = public.current_gym_id()::text)$p$;
  execute 'drop policy if exists rangade_member_photos_delete on storage.objects';
  execute $p$create policy rangade_member_photos_delete on storage.objects for delete to authenticated
    using (bucket_id = 'member-photos' and public.is_admin() and (storage.foldername(name))[1] = public.current_gym_id()::text)$p$;

  -- Invoices, receipts and exports: admin, or the member for their own folder.
  -- Staff never read finance documents.
  execute 'drop policy if exists rangade_documents_read on storage.objects';
  execute $p$create policy rangade_documents_read on storage.objects for select to authenticated
    using (bucket_id = 'documents' and (storage.foldername(name))[1] = public.current_gym_id()::text
      and (public.is_admin()
           or exists (select 1 from public.members m where m.auth_user_id = auth.uid()
                        and m.id::text = (storage.foldername(name))[2])))$p$;
  execute 'drop policy if exists rangade_documents_write on storage.objects';
  execute $p$create policy rangade_documents_write on storage.objects for insert to authenticated
    with check (bucket_id = 'documents' and public.is_admin() and (storage.foldername(name))[1] = public.current_gym_id()::text)$p$;
end;
$$;


-- ===========================================================================
-- 8. SCHEDULED JOBS (guarded: pg_cron / pg_net / Vault)
-- ===========================================================================

-- ---------------------------------------------------------------------------
-- Scheduled jobs. Cron sessions have no request JWT, so these wrappers run the
-- service-only RPCs with a transaction-local service_role claim. They are not
-- executable by API roles.
-- ---------------------------------------------------------------------------
create or replace function cron_as_service()
returns void
language plpgsql
as $$
begin
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
  perform set_config('request.jwt.claim.role', 'service_role', true);
end;
$$;

create or replace function cron_membership_status_refresh()
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  perform cron_as_service();
  return membership_status_refresh(null);
end;
$$;

create or replace function cron_reminder_schedule()
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  perform cron_as_service();
  return reminder_schedule(null);
end;
$$;

-- Calls the dispatch-notifications Edge Function through pg_net. The URL and
-- the service key live in Vault (see docs/deployment.md):
--   rangade_dispatch_url  https://<project>.supabase.co/functions/v1/dispatch-notifications
--   rangade_service_key   the project's secret (service role) key
create or replace function cron_dispatch_notifications()
returns bigint
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_url text;
  v_key text;
  v_request_id bigint;
begin
  if to_regnamespace('net') is null or to_regclass('vault.decrypted_secrets') is null then
    return null;
  end if;
  execute $q$select decrypted_secret from vault.decrypted_secrets where name = 'rangade_dispatch_url'$q$ into v_url;
  execute $q$select decrypted_secret from vault.decrypted_secrets where name = 'rangade_service_key'$q$ into v_key;
  if v_url is null or v_key is null then return null; end if;
  if not exists (select 1 from notification_outbox where status = 'scheduled' and scheduled_at <= now()
                   and (next_attempt_at is null or next_attempt_at <= now())) then
    return null;
  end if;
  execute $q$select net.http_post(url := $1, body := '{}'::jsonb,
      headers := jsonb_build_object('Content-Type', 'application/json', 'Authorization', 'Bearer ' || $2, 'apikey', $2),
      timeout_milliseconds := 55000)$q$
    into v_request_id using v_url, v_key;
  return v_request_id;
end;
$$;

revoke all on function cron_as_service() from public, anon, authenticated;
revoke all on function cron_membership_status_refresh() from public, anon, authenticated;
revoke all on function cron_reminder_schedule() from public, anon, authenticated;
revoke all on function cron_dispatch_notifications() from public, anon, authenticated;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    execute 'revoke all on function public.cron_as_service() from service_role';
    execute 'revoke all on function public.cron_membership_status_refresh() from service_role';
    execute 'revoke all on function public.cron_reminder_schedule() from service_role';
    execute 'revoke all on function public.cron_dispatch_notifications() from service_role';
  end if;
end;
$$;

-- Times are UTC: 18:35 UTC = 00:05 IST, 04:00 UTC = 09:30 IST.
do $$
declare v_job text;
begin
  if not exists (select 1 from pg_extension where extname = 'pg_cron') then
    raise notice 'pg_cron not installed; enable it in Dashboard > Database > Extensions and re-run this section';
    return;
  end if;
  foreach v_job in array array['rangade-status-refresh', 'rangade-reminder-schedule', 'rangade-dispatch-notifications'] loop
    if exists (select 1 from cron.job where jobname = v_job) then
      perform cron.unschedule(v_job);
    end if;
  end loop;
  perform cron.schedule('rangade-status-refresh', '35 18 * * *', 'select public.cron_membership_status_refresh()');
  perform cron.schedule('rangade-reminder-schedule', '0 4 * * *', 'select public.cron_reminder_schedule()');
  perform cron.schedule('rangade-dispatch-notifications', '*/15 * * * *', 'select public.cron_dispatch_notifications()');
end;
$$;

-- ===========================================================================
-- 9. SEED: per-gym defaults and first-owner bootstrap
-- ===========================================================================

-- ---------------------------------------------------------------------------
-- Defaults seeded for every new gym: reminder rules (TSD 9.1) and message
-- templates. Templates start inactive and unapproved, so nothing is sent until
-- an admin reviews the copy and the provider approves WhatsApp templates.
-- ---------------------------------------------------------------------------
create or replace function seed_gym_defaults(p_gym_id uuid)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  insert into reminder_rules (gym_id, trigger_key, label, offset_days, channel_whatsapp, channel_email, enabled, send_time, is_marketing, sort_order)
  values
    (p_gym_id, 'membership_due_4d', '4 days before expiry', -4, true, true, true, '10:00', false, 1),
    (p_gym_id, 'membership_due_3d', '3 days before expiry', -3, true, true, true, '10:00', false, 2),
    (p_gym_id, 'membership_due_date', 'Fee due date', 0, true, true, true, '10:00', false, 3),
    (p_gym_id, 'membership_overdue', 'Overdue balance reminder', 3, true, true, true, '11:00', false, 4),
    (p_gym_id, 'membership_expired', 'Membership expiry notice', 0, true, true, true, '10:00', false, 5),
    (p_gym_id, 'membership_rejoin_7d', 'Rejoining follow-up (7 days)', 7, true, true, true, '11:00', true, 6),
    (p_gym_id, 'membership_rejoin_final', 'Final rejoining follow-up (21 days)', 21, false, true, false, '11:00', true, 7)
  on conflict (gym_id, trigger_key) do nothing;

  insert into notification_templates (gym_id, channel, template_key, name, language, subject, body, version, is_active)
  select p_gym_id, c.channel::notification_channel, t.key::notification_category, t.name,
    case when c.channel = 'whatsapp' then 'en_US' else 'en' end,
    case when c.channel = 'email' then t.subject end, t.body, 1, false
  from (values
    ('welcome', 'Welcome', 'Welcome to {{gym_name}}',
      'Hello {{member_name}}, welcome to {{gym_name}}. Your member code is {{member_code}}. For help call {{gym_phone}}.'),
    ('membership_due_4d', 'Renewal due in 4 days', 'Your {{gym_name}} membership renews soon',
      'Hello {{member_name}}, your {{plan_name}} membership at {{gym_name}} ends on {{expiry_date}}. Please renew at the front desk. Questions: {{gym_phone}}.'),
    ('membership_due_3d', 'Renewal due in 3 days', 'Your {{gym_name}} membership renews soon',
      'Hello {{member_name}}, a reminder that your {{plan_name}} membership ends on {{expiry_date}}. Renew at the front desk to continue without a break.'),
    ('membership_due_date', 'Fee due today', 'Your {{gym_name}} fee is due today',
      'Hello {{member_name}}, your membership fee for {{plan_name}} is due today ({{due_date}}). Outstanding: {{balance}}.'),
    ('membership_overdue', 'Overdue balance', 'Pending balance at {{gym_name}}',
      'Hello {{member_name}}, a balance of {{balance}} is pending for {{plan_name}} (due {{due_date}}). Please clear it at the front desk or call {{gym_phone}}.'),
    ('membership_expired', 'Membership ended', 'Your {{gym_name}} membership has ended',
      'Hello {{member_name}}, your {{plan_name}} membership ended on {{expiry_date}}. Visit the front desk to renew.'),
    ('membership_rejoin_7d', 'Rejoining invitation', 'We would love to see you back at {{gym_name}}',
      'Hello {{member_name}}, it has been a week since your membership ended. Rejoin any time at the front desk. Reply STOP to opt out.'),
    ('membership_rejoin_final', 'Final rejoining invitation', 'Rejoin {{gym_name}}',
      'Hello {{member_name}}, this is our last reminder about rejoining {{gym_name}}. Reply STOP to opt out.'),
    ('payment_receipt', 'Payment receipt', 'Payment received: {{receipt_no}}',
      'Hello {{member_name}}, we received {{amount_paid}} by {{payment_mode}}. Receipt {{receipt_no}}. Thank you.'),
    ('invoice_ready', 'Invoice ready', 'Your {{gym_name}} invoice',
      'Hello {{member_name}}, your invoice for {{plan_name}} is ready in the member app.'),
    ('renewal_confirmed', 'Renewal confirmed', 'Membership renewed',
      'Hello {{member_name}}, your {{plan_name}} membership is confirmed until {{expiry_date}}.'),
    ('renewal_request', 'Renewal request received', 'Renewal request received',
      'Hello {{member_name}}, we received your renewal request. The front desk will contact you shortly.')
  ) as t(key, name, subject, body)
  cross join (values ('whatsapp'), ('email')) as c(channel)
  on conflict (gym_id, channel, template_key) do nothing;
end;
$$;

create or replace function gyms_after_insert_seed()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  perform seed_gym_defaults(new.id);
  return new;
end;
$$;
drop trigger if exists gyms_seed_defaults on gyms;
create trigger gyms_seed_defaults after insert on gyms for each row execute function gyms_after_insert_seed();

-- One-time bootstrap for a fresh project, run from the SQL Editor (as the
-- postgres role) after creating the owner in Authentication > Users. It is not
-- callable through the API.
create or replace function bootstrap_first_owner(p_owner_email text, p_gym jsonb)
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_user_id uuid;
  v_gym_id uuid;
begin
  if exists (select 1 from user_roles where role = 'admin') then
    raise exception 'An administrator already exists. Invite further admins from the app.';
  end if;
  select id into v_user_id from auth.users where lower(email) = lower(trim(p_owner_email));
  if v_user_id is null then
    raise exception 'Create the owner in Authentication > Users first (%).', p_owner_email;
  end if;
  insert into gyms (legal_name, display_name, address_line1, address_line2, city, state, postal_code, phone, email,
    gst_enabled, gstin, gst_rate_bps, invoice_prefix, settings)
  values (
    p_gym ->> 'legal_name', coalesce(p_gym ->> 'display_name', 'Rangade Gymnasium'),
    p_gym ->> 'address_line1', p_gym ->> 'address_line2', p_gym ->> 'city', p_gym ->> 'state', p_gym ->> 'postal_code',
    p_gym ->> 'phone', p_gym ->> 'email',
    false, null, 0, coalesce(p_gym ->> 'invoice_prefix', 'RG'),
    jsonb_build_object('expiring_soon_days', 7, 'attendance_late_after', '09:15', 'attendance_half_day_hours', 4,
      'weekly_off_day', 0, 'split_shifts_enabled', false)
  ) returning id into v_gym_id;
  insert into profiles (id, gym_id, email, display_name, account_status)
  values (v_user_id, v_gym_id, lower(trim(p_owner_email)), coalesce(p_gym ->> 'owner_name', 'Gym Owner'), 'active');
  insert into user_roles (user_id, gym_id, role, permissions, assigned_by)
  values (v_user_id, v_gym_id, 'admin',
    '{"health_access":true,"export_reports":true,"manage_payments":true,"reverse_payments":true,"manage_staff":true,"manage_settings":true,"manage_roles":true}',
    v_user_id);
  return v_gym_id;
end;
$$;

revoke all on function seed_gym_defaults(uuid) from public, anon, authenticated;
revoke all on function gyms_after_insert_seed() from public, anon, authenticated;
revoke all on function bootstrap_first_owner(text, jsonb) from public, anon, authenticated;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    execute 'revoke all on function public.bootstrap_first_owner(text, jsonb) from service_role';
  end if;
end;
$$;

-- Existing gyms (upgrades) receive any missing defaults.
do $$
declare v_gym uuid;
begin
  for v_gym in select id from gyms loop
    perform seed_gym_defaults(v_gym);
  end loop;
end;
$$;


-- ===========================================================================
-- 10. V2 FEATURES (each subsection is idempotent so it can also be applied as a
--     delta to an existing database). Order matters:
--     10.1 coupons -> 10.2 UPI orders -> 10.3 own-WhatsApp queue + invoice links
--     -> 10.4 legacy imports -> 10.5 performance/security (privilege sweep)
--     -> 10.6 public site profile (uses 10.5 rate limiter)
-- ===========================================================================

-- ---------------------------------------------------------------------------
-- 10.1 Coupons
-- ---------------------------------------------------------------------------

-- ---------------------------------------------------------------------------
-- 10.1 Discount coupons (owner decision 5)
-- ---------------------------------------------------------------------------
-- Coupons are issued by an admin with the manage_coupons permission. The
-- server is the only authority on whether a coupon applies: clients call
-- coupon_quote() to display a quote; redemption happens inside the money
-- transaction (membership_create / membership_renew / UPI verification) via
-- coupon_redeem_internal(), which locks the coupon row so concurrent
-- redemptions can never exceed max_redemptions or per_member_limit.
--
-- Money is integer paise. The coupon discount is applied to the plan price
-- before tax (it lands in memberships.discount_minor and invoices.discount_minor
-- through calc_invoice_totals). Percent discounts are floored to the paisa and
-- capped by max_discount_minor. Because memberships/invoices require a total
-- above zero, a coupon never reduces the payable (pre-tax) amount below
-- Rs 1 (100 paise).
--
-- New permissions (owner decision 6): manage_coupons, verify_upi_payments,
-- import_data. All three are whitelisted here (one place) and default to true
-- for admins; staff default to false and may be granted them.
--
-- Idempotent: safe to apply to a database that already has the master.

-- ---------------------------------------------------------------------------
-- Permission helper (admins default true, staff default false, members never)
-- ---------------------------------------------------------------------------
create or replace function has_app_permission(p_key text)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select coalesce((
    select case
      when ur.role = 'admin' then coalesce((ur.permissions ->> p_key)::boolean, true)
      when ur.role = 'staff' then coalesce((ur.permissions ->> p_key)::boolean, false)
      else false
    end
    from user_roles ur
    join profiles p on p.id = ur.user_id and p.gym_id = ur.gym_id
    where ur.user_id = auth.uid() and p.account_status = 'active'
  ), false);
$$;
revoke all on function has_app_permission(text) from public, anon;
grant execute on function has_app_permission(text) to authenticated, service_role;

-- Existing admins (the live owner) receive the new permissions explicitly.
update user_roles
set permissions = permissions
  || case when permissions ? 'manage_coupons' then '{}'::jsonb else '{"manage_coupons":true}'::jsonb end
  || case when permissions ? 'verify_upi_payments' then '{}'::jsonb else '{"verify_upi_payments":true}'::jsonb end
  || case when permissions ? 'import_data' then '{}'::jsonb else '{"import_data":true}'::jsonb end
where role = 'admin'
  and not (permissions ? 'manage_coupons' and permissions ? 'verify_upi_payments' and permissions ? 'import_data');

-- Whitelist the new permission keys (body copied from section 6.8, keys added).
create or replace function user_role_update_permissions(p_user_id uuid, p_permissions jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_row user_roles;
  v_key text;
  v_clean jsonb := '{}'::jsonb;
  v_allowed text[] := array['health_access', 'export_reports', 'manage_payments', 'reverse_payments',
                            'manage_staff', 'manage_settings', 'manage_roles',
                            'manage_coupons', 'verify_upi_payments', 'import_data'];
  v_other_admins integer;
begin
  perform assert_admin();
  if jsonb_typeof(p_permissions) <> 'object' then perform app_error('VALIDATION', 'Permissions must be an object.'); end if;
  select * into v_row from user_roles where user_id = p_user_id and gym_id = current_gym_id() for update;
  if v_row.user_id is null then perform app_error('NOT_FOUND', 'Account not found.'); end if;
  if v_row.role = 'member' then perform app_error('VALIDATION', 'Member accounts do not have staff permissions.'); end if;
  for v_key in select jsonb_object_keys(p_permissions) loop
    if not (v_key = any (v_allowed)) then perform app_error('VALIDATION', 'Unknown permission: ' || v_key); end if;
    if jsonb_typeof(p_permissions -> v_key) <> 'boolean' then perform app_error('VALIDATION', 'Permission values must be true or false.'); end if;
    v_clean := v_clean || jsonb_build_object(v_key, p_permissions -> v_key);
  end loop;
  if v_row.role = 'staff' and (coalesce((v_clean ->> 'manage_roles')::boolean, false) or coalesce((v_clean ->> 'manage_settings')::boolean, false)) then
    perform app_error('VALIDATION', 'Staff accounts cannot manage roles or settings.');
  end if;
  if p_user_id = auth.uid() and (v_clean ->> 'manage_roles') = 'false' then
    select count(*) into v_other_admins from user_roles ur join profiles p on p.id = ur.user_id
      where ur.gym_id = current_gym_id() and ur.role = 'admin' and p.account_status = 'active' and ur.user_id <> p_user_id
        and coalesce((ur.permissions ->> 'manage_roles')::boolean, true);
    if v_other_admins = 0 then perform app_error('CONFLICT', 'Another administrator must be able to manage roles first.'); end if;
  end if;
  update user_roles set permissions = permissions || v_clean, assigned_by = auth.uid(), assigned_at = now()
  where user_id = p_user_id returning * into v_row;
  return jsonb_build_object('user_id', v_row.user_id, 'role', v_row.role, 'permissions', v_row.permissions);
end;
$$;

-- First-owner bootstrap: same as section 9, with the new permissions on by default.
create or replace function bootstrap_first_owner(p_owner_email text, p_gym jsonb)
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_user_id uuid;
  v_gym_id uuid;
begin
  if exists (select 1 from user_roles where role = 'admin') then
    raise exception 'An administrator already exists. Invite further admins from the app.';
  end if;
  select id into v_user_id from auth.users where lower(email) = lower(trim(p_owner_email));
  if v_user_id is null then
    raise exception 'Create the owner in Authentication > Users first (%).', p_owner_email;
  end if;
  insert into gyms (legal_name, display_name, address_line1, address_line2, city, state, postal_code, phone, email,
    gst_enabled, gstin, gst_rate_bps, invoice_prefix, settings)
  values (
    p_gym ->> 'legal_name', coalesce(p_gym ->> 'display_name', 'Rangade Gymnasium'),
    p_gym ->> 'address_line1', p_gym ->> 'address_line2', p_gym ->> 'city', p_gym ->> 'state', p_gym ->> 'postal_code',
    p_gym ->> 'phone', p_gym ->> 'email',
    false, null, 0, coalesce(p_gym ->> 'invoice_prefix', 'RG'),
    jsonb_build_object('expiring_soon_days', 7, 'attendance_late_after', '09:15', 'attendance_half_day_hours', 4,
      'weekly_off_day', 0, 'split_shifts_enabled', false)
  ) returning id into v_gym_id;
  insert into profiles (id, gym_id, email, display_name, account_status)
  values (v_user_id, v_gym_id, lower(trim(p_owner_email)), coalesce(p_gym ->> 'owner_name', 'Gym Owner'), 'active');
  insert into user_roles (user_id, gym_id, role, permissions, assigned_by)
  values (v_user_id, v_gym_id, 'admin',
    '{"health_access":true,"export_reports":true,"manage_payments":true,"reverse_payments":true,"manage_staff":true,"manage_settings":true,"manage_roles":true,"manage_coupons":true,"verify_upi_payments":true,"import_data":true}',
    v_user_id);
  return v_gym_id;
end;
$$;
revoke all on function bootstrap_first_owner(text, jsonb) from public, anon, authenticated;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    execute 'revoke all on function public.bootstrap_first_owner(text, jsonb) from service_role';
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------
create table if not exists coupons (
  id uuid primary key default gen_random_uuid(),
  gym_id uuid not null references gyms (id) on delete restrict,
  code text not null check (code ~ '^[A-Z0-9][A-Z0-9_-]{2,31}$'),
  description text,
  kind text not null check (kind in ('percent', 'flat')),
  percent_bps integer check (percent_bps is null or percent_bps between 1 and 10000),
  amount_minor integer check (amount_minor is null or amount_minor > 0),
  max_discount_minor integer check (max_discount_minor is null or max_discount_minor > 0),
  min_amount_minor integer not null default 0 check (min_amount_minor >= 0),
  valid_from date,
  valid_to date,
  max_redemptions integer check (max_redemptions is null or max_redemptions > 0),
  per_member_limit integer check (per_member_limit is null or per_member_limit > 0),
  plan_ids uuid[],
  applies_to text not null default 'both' check (applies_to in ('new', 'renewal', 'both')),
  active boolean not null default true,
  created_by uuid references profiles (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_by uuid references profiles (id) on delete set null,
  updated_at timestamptz not null default now(),
  check (valid_from is null or valid_to is null or valid_to >= valid_from),
  check ((kind = 'percent' and percent_bps is not null and amount_minor is null)
      or (kind = 'flat' and amount_minor is not null and percent_bps is null))
);
create unique index if not exists coupons_gym_code_uidx on coupons (gym_id, upper(code));
create index if not exists coupons_gym_created_idx on coupons (gym_id, created_at desc);

create table if not exists coupon_redemptions (
  id uuid primary key default gen_random_uuid(),
  gym_id uuid not null references gyms (id) on delete restrict,
  coupon_id uuid not null references coupons (id) on delete restrict,
  member_id uuid not null references members (id) on delete restrict,
  plan_id uuid references membership_plans (id) on delete set null,
  kind text not null check (kind in ('new', 'renewal')),
  reference text not null check (length(trim(reference)) between 1 and 200),
  base_minor integer not null check (base_minor >= 0),
  discount_minor integer not null check (discount_minor >= 0),
  redeemed_by uuid references profiles (id) on delete set null,
  redeemed_at timestamptz not null default now(),
  reversed_at timestamptz,
  reversed_by uuid references profiles (id) on delete set null,
  reversal_reason text
);
create unique index if not exists coupon_redemptions_active_ref_uidx
  on coupon_redemptions (coupon_id, reference) where reversed_at is null;
create index if not exists coupon_redemptions_coupon_idx on coupon_redemptions (coupon_id, redeemed_at desc);
create index if not exists coupon_redemptions_member_idx on coupon_redemptions (coupon_id, member_id) where reversed_at is null;
create index if not exists coupon_redemptions_reference_idx on coupon_redemptions (gym_id, reference);

drop trigger if exists coupons_updated_at on coupons;
create trigger coupons_updated_at before update on coupons for each row execute function set_updated_at();

alter table coupons enable row level security;
alter table coupon_redemptions enable row level security;
drop policy if exists coupons_admin_read on coupons;
create policy coupons_admin_read on coupons for select to authenticated
  using (gym_id = current_gym_id() and has_app_permission('manage_coupons'));
drop policy if exists coupon_redemptions_admin_read on coupon_redemptions;
create policy coupon_redemptions_admin_read on coupon_redemptions for select to authenticated
  using (gym_id = current_gym_id() and has_app_permission('manage_coupons'));
-- Clients use the RPCs below; no direct table access.
revoke all on coupons, coupon_redemptions from anon, authenticated;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    execute 'grant all on public.coupons, public.coupon_redemptions to service_role';
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- Internal helpers
-- ---------------------------------------------------------------------------
create or replace function coupon_audit(p_gym_id uuid, p_action text, p_coupon_id uuid, p_reason text, p_context jsonb)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if auth.uid() is not null and exists (select 1 from profiles where id = auth.uid() and gym_id = p_gym_id) then
    perform write_audit(p_action, 'coupon', p_coupon_id, p_reason, p_context);
  else
    insert into audit_logs (gym_id, actor_id, actor_role, action, entity_type, entity_id, reason, context)
    values (p_gym_id, null, null, p_action, 'coupon', p_coupon_id, p_reason, p_context);
  end if;
end;
$$;

create or replace function coupon_json(p_coupon coupons)
returns jsonb
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select to_jsonb(p_coupon) || jsonb_build_object(
    'redemption_count', r.cnt,
    'discount_given_minor', r.total,
    'status', case
      when not p_coupon.active then 'inactive'
      when p_coupon.valid_to is not null and p_coupon.valid_to < business_today() then 'expired'
      when p_coupon.valid_from is not null and p_coupon.valid_from > business_today() then 'scheduled'
      when p_coupon.max_redemptions is not null and r.cnt >= p_coupon.max_redemptions then 'exhausted'
      else 'active'
    end
  )
  from (
    select count(*)::integer as cnt, coalesce(sum(discount_minor), 0)::integer as total
    from coupon_redemptions where coupon_id = p_coupon.id and reversed_at is null
  ) r;
$$;

-- Pure evaluation of a coupon for (plan, member, kind). No auth checks, no
-- writes. Returns the contract shape plus reason_code, tax_minor, total_minor.
create or replace function coupon_evaluate(p_coupon coupons, p_code text, p_plan membership_plans, p_member_id uuid, p_kind text)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_base integer := coalesce(p_plan.price_minor, 0);
  v_discount integer := 0;
  v_used integer;
  v_code text := upper(trim(coalesce(p_code, '')));
  v_reason text;
  v_reason_code text;
  v_totals record;
begin
  if p_coupon.id is null then
    v_reason_code := 'not_found'; v_reason := 'This coupon code is not valid.';
  elsif not p_coupon.active then
    v_reason_code := 'inactive'; v_reason := 'This coupon is no longer active.';
  elsif p_coupon.valid_from is not null and p_coupon.valid_from > business_today() then
    v_reason_code := 'not_started'; v_reason := 'This coupon is valid from ' || to_char(p_coupon.valid_from, 'DD Mon YYYY') || '.';
  elsif p_coupon.valid_to is not null and p_coupon.valid_to < business_today() then
    v_reason_code := 'expired'; v_reason := 'This coupon has expired.';
  elsif not (p_coupon.applies_to = 'both' or p_coupon.applies_to = p_kind) then
    v_reason_code := 'kind_not_allowed';
    v_reason := case when p_coupon.applies_to = 'new' then 'This coupon is only for new memberships.'
                     else 'This coupon is only for renewals.' end;
  elsif p_coupon.plan_ids is not null and cardinality(p_coupon.plan_ids) > 0 and not (p_plan.id = any (p_coupon.plan_ids)) then
    v_reason_code := 'plan_not_allowed'; v_reason := 'This coupon does not apply to the selected plan.';
  elsif v_base < p_coupon.min_amount_minor then
    v_reason_code := 'min_amount_not_met';
    v_reason := 'This coupon needs a plan of at least Rs ' || to_char(p_coupon.min_amount_minor / 100.0, 'FM999999990.00') || '.';
  else
    if p_coupon.max_redemptions is not null then
      select count(*) into v_used from coupon_redemptions where coupon_id = p_coupon.id and reversed_at is null;
      if v_used >= p_coupon.max_redemptions then
        v_reason_code := 'max_redemptions_reached'; v_reason := 'This coupon has been fully used.';
      end if;
    end if;
    if v_reason_code is null and p_coupon.per_member_limit is not null and p_member_id is not null then
      select count(*) into v_used from coupon_redemptions
      where coupon_id = p_coupon.id and member_id = p_member_id and reversed_at is null;
      if v_used >= p_coupon.per_member_limit then
        v_reason_code := 'per_member_limit_reached'; v_reason := 'This coupon has already been used the maximum number of times for this member.';
      end if;
    end if;
  end if;

  if v_reason_code is null then
    if p_coupon.kind = 'percent' then
      v_discount := floor((v_base::numeric * p_coupon.percent_bps) / 10000)::integer;
    else
      v_discount := p_coupon.amount_minor;
    end if;
    if p_coupon.max_discount_minor is not null then v_discount := least(v_discount, p_coupon.max_discount_minor); end if;
    v_discount := greatest(0, least(v_discount, v_base - 100));
    if v_discount <= 0 then
      v_reason_code := 'no_discount'; v_reason := 'This coupon gives no discount on the selected plan.';
      v_discount := 0;
    end if;
  end if;

  select * into v_totals from calc_invoice_totals(v_base, v_discount, coalesce(p_plan.tax_rate_bps, 0), coalesce(p_plan.tax_inclusive, false));
  return jsonb_build_object(
    'valid', v_reason_code is null,
    'reason', v_reason,
    'reason_code', v_reason_code,
    'coupon_id', p_coupon.id,
    'code', coalesce(p_coupon.code, v_code),
    'base_minor', v_base,
    'discount_minor', v_discount,
    'amount_minor', v_base - v_discount,
    'tax_minor', v_totals.tax_minor,
    'total_minor', v_totals.total_minor,
    'description', p_coupon.description
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- coupon_quote: read-only quote for display (contract).
-- ---------------------------------------------------------------------------
create or replace function coupon_quote(p_code text, p_plan_id uuid, p_member_id uuid, p_kind text)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_gym uuid := current_gym_id();
  v_member_id uuid := p_member_id;
  v_plan membership_plans;
  v_coupon coupons;
  v_code text := upper(trim(coalesce(p_code, '')));
begin
  if v_gym is null or auth.uid() is null then perform app_error('FORBIDDEN', 'Sign in to check a coupon.'); end if;
  if p_kind is null or p_kind not in ('new', 'renewal') then
    perform app_error('VALIDATION', 'Coupon kind must be new or renewal.');
  end if;
  if is_member() then
    if v_member_id is null then v_member_id := current_member_id(); end if;
    if v_member_id is null or v_member_id is distinct from current_member_id() then
      perform app_error('FORBIDDEN', 'You can only check coupons for your own membership.');
    end if;
  elsif not (is_admin() or is_staff()) then
    perform app_error('FORBIDDEN', 'You do not have permission to perform this action.');
  end if;
  if v_member_id is not null and not exists (select 1 from members where id = v_member_id and gym_id = v_gym) then
    perform app_error('NOT_FOUND', 'Member record not found.');
  end if;
  select * into v_plan from membership_plans where id = p_plan_id and gym_id = v_gym;
  if v_plan.id is null then perform app_error('NOT_FOUND', 'Membership plan not found.'); end if;
  if length(v_code) = 0 then perform app_error('VALIDATION', 'Enter a coupon code.'); end if;
  select * into v_coupon from coupons where gym_id = v_gym and upper(code) = v_code;
  return coupon_evaluate(v_coupon, v_code, v_plan, v_member_id, p_kind);
end;
$$;

-- ---------------------------------------------------------------------------
-- coupon_redeem_internal: lock, revalidate, record (contract). Not granted to
-- API roles. Returns the quote shape; when valid = false nothing is written
-- and the caller decides whether to raise. Re-applying with the same
-- (coupon, reference) returns the existing redemption (idempotent).
-- ---------------------------------------------------------------------------
create or replace function coupon_redeem_internal(p_code text, p_plan_id uuid, p_member_id uuid, p_kind text, p_reference text)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_member members;
  v_plan membership_plans;
  v_coupon coupons;
  v_existing coupon_redemptions;
  v_result jsonb;
  v_code text := upper(trim(coalesce(p_code, '')));
  v_ref text := trim(coalesce(p_reference, ''));
begin
  if p_kind is null or p_kind not in ('new', 'renewal') then
    perform app_error('VALIDATION', 'Coupon kind must be new or renewal.');
  end if;
  if length(v_ref) = 0 then perform app_error('VALIDATION', 'A redemption reference is required.'); end if;
  select * into v_member from members where id = p_member_id;
  if v_member.id is null or (current_gym_id() is not null and v_member.gym_id <> current_gym_id()) then
    perform app_error('NOT_FOUND', 'Member record not found.');
  end if;
  select * into v_plan from membership_plans where id = p_plan_id and gym_id = v_member.gym_id;
  if v_plan.id is null then perform app_error('NOT_FOUND', 'Membership plan not found.'); end if;

  select * into v_coupon from coupons where gym_id = v_member.gym_id and upper(code) = v_code for update;
  if v_coupon.id is null then
    return coupon_evaluate(v_coupon, v_code, v_plan, v_member.id, p_kind);
  end if;

  select * into v_existing from coupon_redemptions
  where coupon_id = v_coupon.id and reference = v_ref and reversed_at is null;
  if v_existing.id is not null then
    if v_existing.member_id <> v_member.id then
      perform app_error('CONFLICT', 'This reference already used the coupon for another member.');
    end if;
    return coupon_evaluate(v_coupon, v_code, v_plan, null, p_kind)
      || jsonb_build_object('valid', true, 'reason', null, 'reason_code', null,
           'discount_minor', v_existing.discount_minor,
           'amount_minor', v_existing.base_minor - v_existing.discount_minor,
           'redemption_id', v_existing.id, 'already_redeemed', true);
  end if;

  v_result := coupon_evaluate(v_coupon, v_code, v_plan, v_member.id, p_kind);
  if not (v_result ->> 'valid')::boolean then return v_result; end if;

  insert into coupon_redemptions (gym_id, coupon_id, member_id, plan_id, kind, reference, base_minor, discount_minor, redeemed_by)
  values (v_member.gym_id, v_coupon.id, v_member.id, v_plan.id, p_kind, v_ref,
          (v_result ->> 'base_minor')::integer, (v_result ->> 'discount_minor')::integer,
          (select id from profiles where id = auth.uid()))
  returning * into v_existing;
  perform coupon_audit(v_member.gym_id, 'coupon.redeemed', v_coupon.id, null, jsonb_build_object(
    'code', v_coupon.code, 'member_id', v_member.id, 'plan_id', v_plan.id, 'kind', p_kind,
    'reference', v_ref, 'discount_minor', v_existing.discount_minor, 'redemption_id', v_existing.id));
  return v_result || jsonb_build_object('redemption_id', v_existing.id, 'already_redeemed', false);
end;
$$;

-- Reverses every active redemption recorded under p_reference in the caller's
-- gym (or any gym when called by the service role). Returns the count.
create or replace function coupon_redemption_reverse_internal(p_reference text, p_reason text)
returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_row coupon_redemptions;
  v_count integer := 0;
  v_gym uuid := current_gym_id();
begin
  if length(trim(coalesce(p_reason, ''))) < 3 then perform app_error('VALIDATION', 'Add a reason for reversing the coupon.'); end if;
  for v_row in
    update coupon_redemptions
    set reversed_at = now(), reversed_by = (select id from profiles where id = auth.uid()), reversal_reason = trim(p_reason)
    where reference = trim(coalesce(p_reference, '')) and reversed_at is null
      and (v_gym is null or gym_id = v_gym)
    returning *
  loop
    v_count := v_count + 1;
    perform coupon_audit(v_row.gym_id, 'coupon.redemption_reversed', v_row.coupon_id, trim(p_reason),
      jsonb_build_object('reference', v_row.reference, 'member_id', v_row.member_id,
        'discount_minor', v_row.discount_minor, 'redemption_id', v_row.id));
  end loop;
  return v_count;
end;
$$;

-- ---------------------------------------------------------------------------
-- Admin RPCs (manage_coupons)
-- ---------------------------------------------------------------------------
create or replace function assert_manage_coupons()
returns uuid
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
begin
  if not has_app_permission('manage_coupons') then
    perform app_error('FORBIDDEN', 'You do not have permission to manage coupons.');
  end if;
  return auth.uid();
end;
$$;

create or replace function coupons_list(p_filters jsonb default '{}'::jsonb)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_gym uuid := current_gym_id();
  v_search text := nullif(trim(coalesce(p_filters ->> 'search', '')), '');
  v_status text := coalesce(nullif(p_filters ->> 'status', ''), 'all');
  v_page integer := greatest(1, coalesce(nullif(p_filters ->> 'page', '')::integer, 1));
  v_page_size integer := least(100, greatest(1, coalesce(nullif(p_filters ->> 'page_size', '')::integer, 25)));
  v_rows jsonb;
  v_total integer;
begin
  perform assert_manage_coupons();
  if v_status not in ('all', 'active', 'inactive', 'expired', 'scheduled', 'exhausted') then
    perform app_error('VALIDATION', 'Unknown coupon status filter.');
  end if;
  with base as (
    select coupon_json(c) as j, c.created_at
    from coupons c
    where c.gym_id = v_gym
      and (v_search is null or c.code ilike '%' || v_search || '%' or coalesce(c.description, '') ilike '%' || v_search || '%')
  ), filtered as (
    select * from base where v_status = 'all' or j ->> 'status' = v_status
  )
  select (select count(*) from filtered),
         coalesce((select jsonb_agg(j order by created_at desc) from (
           select j, created_at from filtered order by created_at desc
           limit v_page_size offset (v_page - 1) * v_page_size) p), '[]'::jsonb)
  into v_total, v_rows;
  return jsonb_build_object('rows', v_rows, 'total', v_total, 'page', v_page, 'page_size', v_page_size);
end;
$$;

create or replace function coupon_save(p_payload jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_gym uuid := current_gym_id();
  v_id uuid := nullif(p_payload ->> 'id', '')::uuid;
  v_before coupons;
  v_coupon coupons;
  v_code text := upper(trim(coalesce(p_payload ->> 'code', '')));
  v_kind text := coalesce(p_payload ->> 'kind', '');
  v_percent integer := nullif(p_payload ->> 'percent_bps', '')::integer;
  v_amount integer := nullif(p_payload ->> 'amount_minor', '')::integer;
  v_max_discount integer := nullif(p_payload ->> 'max_discount_minor', '')::integer;
  v_min_amount integer := coalesce(nullif(p_payload ->> 'min_amount_minor', '')::integer, 0);
  v_from date := nullif(p_payload ->> 'valid_from', '')::date;
  v_to date := nullif(p_payload ->> 'valid_to', '')::date;
  v_max_red integer := nullif(p_payload ->> 'max_redemptions', '')::integer;
  v_per_member integer := nullif(p_payload ->> 'per_member_limit', '')::integer;
  v_applies text := coalesce(nullif(p_payload ->> 'applies_to', ''), 'both');
  v_active boolean := coalesce((p_payload ->> 'active')::boolean, true);
  v_plan_ids uuid[];
  v_desc text := nullif(trim(coalesce(p_payload ->> 'description', '')), '');
begin
  perform assert_manage_coupons();
  if v_code !~ '^[A-Z0-9][A-Z0-9_-]{2,31}$' then
    perform app_error('VALIDATION', 'Coupon code must be 3-32 letters, digits, - or _.');
  end if;
  if v_kind not in ('percent', 'flat') then perform app_error('VALIDATION', 'Choose percent or flat discount.'); end if;
  if v_kind = 'percent' then
    if v_percent is null or v_percent < 1 or v_percent > 10000 then
      perform app_error('VALIDATION', 'Percent discount must be between 0.01% and 100%.');
    end if;
    v_amount := null;
  else
    if v_amount is null or v_amount <= 0 then perform app_error('VALIDATION', 'Flat discount must be greater than zero.'); end if;
    v_percent := null;
  end if;
  if v_max_discount is not null and v_max_discount <= 0 then perform app_error('VALIDATION', 'Maximum discount must be greater than zero.'); end if;
  if v_min_amount < 0 then perform app_error('VALIDATION', 'Minimum amount cannot be negative.'); end if;
  if v_from is not null and v_to is not null and v_to < v_from then
    perform app_error('VALIDATION', 'The end date must be on or after the start date.');
  end if;
  if v_max_red is not null and v_max_red < 1 then perform app_error('VALIDATION', 'Maximum redemptions must be at least 1.'); end if;
  if v_per_member is not null and v_per_member < 1 then perform app_error('VALIDATION', 'Per-member limit must be at least 1.'); end if;
  if v_applies not in ('new', 'renewal', 'both') then perform app_error('VALIDATION', 'Choose new, renewal or both.'); end if;
  if v_desc is not null and length(v_desc) > 300 then perform app_error('VALIDATION', 'Description is too long.'); end if;
  if jsonb_typeof(p_payload -> 'plan_ids') = 'array' and jsonb_array_length(p_payload -> 'plan_ids') > 0 then
    select array_agg(distinct value::uuid) into v_plan_ids from jsonb_array_elements_text(p_payload -> 'plan_ids');
    if exists (select 1 from unnest(v_plan_ids) pid where not exists (
      select 1 from membership_plans mp where mp.id = pid and mp.gym_id = v_gym)) then
      perform app_error('VALIDATION', 'One or more selected plans were not found.');
    end if;
  end if;
  if exists (select 1 from coupons where gym_id = v_gym and upper(code) = v_code and (v_id is null or id <> v_id)) then
    perform app_error('CONFLICT', 'A coupon with this code already exists.');
  end if;

  if v_id is null then
    insert into coupons (gym_id, code, description, kind, percent_bps, amount_minor, max_discount_minor, min_amount_minor,
      valid_from, valid_to, max_redemptions, per_member_limit, plan_ids, applies_to, active, created_by, updated_by)
    values (v_gym, v_code, v_desc, v_kind, v_percent, v_amount, v_max_discount, v_min_amount,
      v_from, v_to, v_max_red, v_per_member, v_plan_ids, v_applies, v_active, auth.uid(), auth.uid())
    returning * into v_coupon;
    perform write_audit('coupon.created', 'coupon', v_coupon.id, null, jsonb_build_object('after', to_jsonb(v_coupon)));
  else
    select * into v_before from coupons where id = v_id and gym_id = v_gym for update;
    if v_before.id is null then perform app_error('NOT_FOUND', 'Coupon not found.'); end if;
    update coupons set code = v_code, description = v_desc, kind = v_kind, percent_bps = v_percent, amount_minor = v_amount,
      max_discount_minor = v_max_discount, min_amount_minor = v_min_amount, valid_from = v_from, valid_to = v_to,
      max_redemptions = v_max_red, per_member_limit = v_per_member, plan_ids = v_plan_ids, applies_to = v_applies,
      active = v_active, updated_by = auth.uid()
    where id = v_id returning * into v_coupon;
    perform write_audit('coupon.updated', 'coupon', v_coupon.id, null,
      jsonb_build_object('before', to_jsonb(v_before), 'after', to_jsonb(v_coupon)));
  end if;
  return coupon_json(v_coupon);
end;
$$;

create or replace function coupon_set_active(p_coupon_id uuid, p_active boolean, p_reason text)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_coupon coupons;
begin
  perform assert_manage_coupons();
  if p_active is null then perform app_error('VALIDATION', 'Choose active or inactive.'); end if;
  if length(trim(coalesce(p_reason, ''))) < 3 then perform app_error('VALIDATION', 'Add a short reason.'); end if;
  select * into v_coupon from coupons where id = p_coupon_id and gym_id = current_gym_id() for update;
  if v_coupon.id is null then perform app_error('NOT_FOUND', 'Coupon not found.'); end if;
  if v_coupon.active is distinct from p_active then
    update coupons set active = p_active, updated_by = auth.uid() where id = p_coupon_id returning * into v_coupon;
    perform write_audit(case when p_active then 'coupon.activated' else 'coupon.deactivated' end,
      'coupon', v_coupon.id, trim(p_reason), jsonb_build_object('code', v_coupon.code));
  end if;
  return coupon_json(v_coupon);
end;
$$;

create or replace function coupon_redemptions_list(p_coupon_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
begin
  perform assert_manage_coupons();
  if not exists (select 1 from coupons where id = p_coupon_id and gym_id = current_gym_id()) then
    perform app_error('NOT_FOUND', 'Coupon not found.');
  end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', r.id, 'coupon_id', r.coupon_id, 'member_id', r.member_id,
      'member_name', m.full_name, 'member_code', m.member_code,
      'plan_id', r.plan_id, 'plan_name', mp.name, 'kind', r.kind, 'reference', r.reference,
      'base_minor', r.base_minor, 'discount_minor', r.discount_minor,
      'redeemed_at', r.redeemed_at, 'redeemed_by_name', pr.display_name,
      'reversed_at', r.reversed_at, 'reversal_reason', r.reversal_reason
    ) order by r.redeemed_at desc)
    from coupon_redemptions r
    join members m on m.id = r.member_id
    left join membership_plans mp on mp.id = r.plan_id
    left join profiles pr on pr.id = r.redeemed_by
    where r.coupon_id = p_coupon_id
  ), '[]'::jsonb);
end;
$$;

-- ---------------------------------------------------------------------------
-- Bug fix (pre-existing in section 3): date + interval yields a timestamp, and
-- "timestamp - integer" has no operator, so every month-based plan failed in
-- membership_create with "operator does not exist". Cast back to date.
-- ---------------------------------------------------------------------------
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
  return (p_start + make_interval(months => greatest(1, p_months)))::date - 1;
end;
$$;

-- ---------------------------------------------------------------------------
-- membership_create / membership_renew with optional coupon_code.
-- Bodies copied from section 4.2; added: coupon step (pre-generated
-- membership id used as the default redemption reference
-- 'membership:<id>', overridable with payload coupon_reference so a UPI
-- verification can pass its own order reference idempotently).
-- A coupon and a manual discount_minor cannot be combined.
-- ---------------------------------------------------------------------------
create or replace function membership_create(p_payload jsonb)
returns memberships
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_member members;
  v_plan membership_plans;
  v_start date := coalesce(nullif(p_payload ->> 'start_date', '')::date, business_today());
  v_due date;
  v_end date;
  v_discount integer := coalesce((p_payload ->> 'discount_minor')::integer, 0);
  v_totals record;
  v_membership memberships;
  v_id uuid := gen_random_uuid();
  v_coupon_code text := nullif(upper(trim(coalesce(p_payload ->> 'coupon_code', ''))), '');
  v_coupon_kind text;
  v_coupon jsonb;
begin
  perform assert_admin();
  select * into v_member from members where id = (p_payload ->> 'member_id')::uuid and gym_id = current_gym_id();
  if v_member.id is null then perform app_error('NOT_FOUND', 'Member record not found.'); end if;
  if v_member.status = 'cancelled' then perform app_error('CONFLICT', 'A cancelled member cannot be assigned a membership.'); end if;
  select * into v_plan from membership_plans where id = (p_payload ->> 'plan_id')::uuid and gym_id = current_gym_id();
  if v_plan.id is null then perform app_error('NOT_FOUND', 'Membership plan not found.'); end if;
  if not v_plan.is_active then perform app_error('CONFLICT', 'This membership plan is inactive.'); end if;
  v_end := membership_end_date(v_start, v_plan.duration_months, v_plan.duration_days);
  v_due := coalesce(nullif(p_payload ->> 'due_date', '')::date, v_start);
  if v_due < v_start or v_due > v_end then
    perform app_error('VALIDATION', 'The due date must fall within the membership period.');
  end if;
  if v_discount < 0 or v_discount > v_plan.price_minor then
    perform app_error('VALIDATION', 'Discount cannot exceed the plan price.');
  end if;
  perform assert_no_membership_overlap(v_member.id, v_start, v_end, null);
  if v_coupon_code is not null then
    if v_discount > 0 then
      perform app_error('VALIDATION', 'Use either a manual discount or a coupon, not both.');
    end if;
    v_coupon_kind := coalesce(nullif(p_payload ->> 'coupon_kind', ''),
      case when nullif(p_payload ->> 'renewed_from_id', '') is not null then 'renewal' else 'new' end);
    v_coupon := coupon_redeem_internal(v_coupon_code, v_plan.id, v_member.id, v_coupon_kind,
      coalesce(nullif(trim(p_payload ->> 'coupon_reference'), ''), 'membership:' || v_id::text));
    if not coalesce((v_coupon ->> 'valid')::boolean, false) then
      perform app_error('VALIDATION', coalesce(v_coupon ->> 'reason', 'This coupon cannot be applied.'),
        jsonb_build_object('reason_code', v_coupon ->> 'reason_code'));
    end if;
    v_discount := (v_coupon ->> 'discount_minor')::integer;
  end if;
  select * into v_totals from calc_invoice_totals(v_plan.price_minor, v_discount, v_plan.tax_rate_bps, v_plan.tax_inclusive);
  insert into memberships (
    id, gym_id, member_id, plan_id, plan_name_snapshot, start_date, end_date, due_date,
    price_minor, discount_minor, tax_minor, tax_rate_bps, tax_inclusive, total_minor,
    status, grace_days, renewed_from_id, notes, created_by, updated_by
  ) values (
    v_id, v_member.gym_id, v_member.id, v_plan.id, v_plan.name, v_start, v_end, v_due,
    v_plan.price_minor, v_totals.discount_minor, v_totals.tax_minor, v_plan.tax_rate_bps,
    v_plan.tax_inclusive, v_totals.total_minor,
    case when v_start > business_today() then 'upcoming'::membership_status else 'active'::membership_status end,
    v_plan.grace_days, nullif(p_payload ->> 'renewed_from_id', '')::uuid,
    nullif(trim(p_payload ->> 'notes'), ''), auth.uid(), auth.uid()
  ) returning * into v_membership;
  update members set status = case when status = 'enquiry' then 'active' else status end, updated_by = auth.uid() where id = v_member.id;
  perform write_audit('membership.created', 'membership', v_membership.id, null, jsonb_build_object(
    'member_id', v_member.id,
    'plan_id', v_plan.id,
    'start_date', v_start,
    'end_date', v_end,
    'total_minor', v_totals.total_minor,
    'renewed_from_id', v_membership.renewed_from_id,
    'coupon_code', v_coupon ->> 'code',
    'coupon_discount_minor', (v_coupon ->> 'discount_minor')::integer
  ));
  if coalesce((p_payload ->> 'create_invoice')::boolean, true) then
    perform invoice_finalize(v_membership.id, business_today());
  end if;
  select * into v_membership from memberships where id = v_membership.id;
  return v_membership;
end;
$$;

create or replace function membership_renew(p_membership_id uuid, p_payload jsonb)
returns memberships
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_previous memberships;
  v_start date;
begin
  perform assert_admin();
  select * into v_previous from memberships where id = p_membership_id and gym_id = current_gym_id();
  if v_previous.id is null then perform app_error('NOT_FOUND', 'Membership not found.'); end if;
  if v_previous.status = 'cancelled' then perform app_error('CONFLICT', 'A cancelled membership cannot be renewed.'); end if;
  v_start := coalesce(nullif(p_payload ->> 'start_date', '')::date, greatest(v_previous.end_date + 1, business_today()));
  -- coupon_code (if any) passes through; membership_create treats it as a renewal.
  return membership_create(
    (p_payload - 'start_date' - 'coupon_kind') || jsonb_build_object(
      'member_id', v_previous.member_id,
      'start_date', v_start,
      'renewed_from_id', v_previous.id,
      'coupon_kind', 'renewal'
    )
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- Grants
-- ---------------------------------------------------------------------------
revoke all on function coupon_audit(uuid, text, uuid, text, jsonb) from public, anon, authenticated;
revoke all on function coupon_json(coupons) from public, anon, authenticated;
revoke all on function coupon_evaluate(coupons, text, membership_plans, uuid, text) from public, anon, authenticated;
revoke all on function coupon_redeem_internal(text, uuid, uuid, text, text) from public, anon, authenticated;
revoke all on function coupon_redemption_reverse_internal(text, text) from public, anon, authenticated;
revoke all on function assert_manage_coupons() from public, anon;
revoke all on function coupon_quote(text, uuid, uuid, text) from public, anon;
revoke all on function coupons_list(jsonb) from public, anon;
revoke all on function coupon_save(jsonb) from public, anon;
revoke all on function coupon_set_active(uuid, boolean, text) from public, anon;
revoke all on function coupon_redemptions_list(uuid) from public, anon;
grant execute on function assert_manage_coupons() to authenticated;
grant execute on function coupon_quote(text, uuid, uuid, text) to authenticated;
grant execute on function coupons_list(jsonb) to authenticated;
grant execute on function coupon_save(jsonb) to authenticated;
grant execute on function coupon_set_active(uuid, boolean, text) to authenticated;
grant execute on function coupon_redemptions_list(uuid) to authenticated;
grant execute on function membership_create(jsonb) to authenticated;
grant execute on function membership_renew(uuid, jsonb) to authenticated;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    execute 'grant execute on function public.coupon_quote(text, uuid, uuid, text) to service_role';
    execute 'grant execute on function public.coupon_redeem_internal(text, uuid, uuid, text, text) to service_role';
    execute 'grant execute on function public.coupon_redemption_reverse_internal(text, text) to service_role';
  end if;
end;
$$;


-- ---------------------------------------------------------------------------
-- 10.2 UPI dynamic-QR orders
-- ---------------------------------------------------------------------------

-- ---------------------------------------------------------------------------
-- 10.2 UPI payments with manual verification (owner decision 4)
-- ---------------------------------------------------------------------------
-- No payment gateway: a member (or the front desk) creates a payment order, the
-- app shows a dynamic UPI QR for the exact amount, the payer enters the 12-digit
-- UTR and an admin with verify_upi_payments checks it against the gym's UPI app
-- or bank statement. Verify reuses the existing finance paths in one
-- transaction: membership_create / membership_renew (which finalises the
-- invoice with the normal FY numbering), payment_record (mode upi, reference =
-- UTR, receipt, payment-reminder cancellation, payment_receipt message) and
-- coupon_redeem_internal (section 10.1). Nothing is "paid" before that.
--
-- Coupons are redeemed only at verify, so pending, rejected, cancelled and
-- expired orders never consume a coupon (rejecting/cancelling frees it).
-- Idempotent: safe to re-run on a database that already has it.
-- ---------------------------------------------------------------------------

create table if not exists payment_orders (
  id uuid primary key default gen_random_uuid(),
  gym_id uuid not null references gyms (id) on delete restrict,
  order_ref text not null check (order_ref ~ '^RGP-[2-9A-HJKMNP-TV-Z]{6}$'),
  member_id uuid not null references members (id) on delete restrict,
  plan_id uuid not null references membership_plans (id) on delete restrict,
  plan_name_snapshot text not null,
  kind text not null check (kind in ('new', 'renewal')),
  renew_from_membership_id uuid references memberships (id) on delete set null,
  start_date date not null,
  start_date_locked boolean not null default false,
  base_minor integer not null check (base_minor > 0),
  coupon_id uuid,
  coupon_code text,
  discount_minor integer not null default 0 check (discount_minor >= 0),
  taxable_minor integer not null check (taxable_minor >= 0),
  tax_rate_bps integer not null default 0 check (tax_rate_bps between 0 and 5000),
  tax_inclusive boolean not null default false,
  tax_minor integer not null default 0 check (tax_minor >= 0),
  amount_minor integer not null check (amount_minor > 0),
  vpa_snapshot text not null,
  payee_name_snapshot text not null,
  status text not null default 'pending'
    check (status in ('pending', 'submitted', 'verified', 'rejected', 'expired', 'cancelled')),
  utr text check (utr is null or utr ~ '^[0-9]{12}$'),
  submitted_at timestamptz,
  submitted_by uuid references profiles (id) on delete set null,
  verified_at timestamptz,
  verified_by uuid references profiles (id) on delete set null,
  verify_note text,
  rejected_at timestamptz,
  rejected_by uuid references profiles (id) on delete set null,
  rejected_reason text,
  cancelled_at timestamptz,
  cancelled_by uuid references profiles (id) on delete set null,
  expired_at timestamptz,
  payment_id uuid references payments (id) on delete set null,
  membership_id uuid references memberships (id) on delete set null,
  invoice_id uuid references invoices (id) on delete set null,
  task_id uuid references tasks (id) on delete set null,
  expires_at timestamptz not null,
  created_by uuid references profiles (id) on delete set null,
  created_via text not null check (created_via in ('member', 'desk')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (gym_id, order_ref),
  check (discount_minor <= base_minor),
  check (status not in ('submitted', 'verified') or (utr is not null and submitted_at is not null)),
  check (status <> 'verified' or (payment_id is not null and verified_at is not null)),
  check (status <> 'rejected' or rejected_reason is not null)
);

create unique index if not exists payment_orders_utr_open_idx on payment_orders (gym_id, utr)
  where utr is not null and status in ('submitted', 'verified');
create index if not exists payment_orders_gym_status_idx on payment_orders (gym_id, status, created_at desc);
create index if not exists payment_orders_member_idx on payment_orders (member_id, created_at desc);
create index if not exists payment_orders_pending_expiry_idx on payment_orders (expires_at) where status = 'pending';
create index if not exists payments_upi_reference_idx on payments (gym_id, reference) where mode = 'upi';

drop trigger if exists payment_orders_set_updated_at on payment_orders;
create trigger payment_orders_set_updated_at before update on payment_orders
  for each row execute function set_updated_at();

alter table payment_orders enable row level security;
revoke all on payment_orders from anon, authenticated;
grant all on payment_orders to service_role;
drop policy if exists payment_orders_admin on payment_orders;
create policy payment_orders_admin on payment_orders for select to authenticated
  using (gym_id = current_gym_id() and is_admin());

-- ---------------------------------------------------------------------------
-- Helpers (internal: not granted to API roles)
-- ---------------------------------------------------------------------------

-- Admin with verify_upi_payments (has_app_permission from 10.1: defaults to
-- true for admins, i.e. the owner). Staff cannot verify even when granted the
-- flag: verification records the payment through payment_record and
-- membership_create, which are admin-only finance paths.
create or replace function upi_can_verify()
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select is_admin() and has_app_permission('verify_upi_payments');
$$;

-- RGP-XXXXXX with an unambiguous base32 alphabet (no 0/1/I/L/O/U).
create or replace function upi_new_order_ref(p_gym_id uuid)
returns text
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  v_alphabet constant text := '23456789ABCDEFGHJKMNPQRSTVWXYZ';
  v_bytes bytea;
  v_ref text;
  i integer;
  v_try integer := 0;
begin
  loop
    -- Core gen_random_uuid(), not pgcrypto's gen_random_bytes: on Supabase
    -- pgcrypto lives in the extensions schema, outside this search_path.
    -- Bytes 0-5 of a v4 UUID are fully random.
    v_bytes := uuid_send(gen_random_uuid());
    v_ref := 'RGP-';
    for i in 0..5 loop
      v_ref := v_ref || substr(v_alphabet, (get_byte(v_bytes, i) % 30) + 1, 1);
    end loop;
    exit when not exists (select 1 from payment_orders where gym_id = p_gym_id and order_ref = v_ref);
    v_try := v_try + 1;
    if v_try > 20 then perform app_error('CONFLICT', 'Could not allocate an order reference. Try again.'); end if;
  end loop;
  return v_ref;
end;
$$;

-- Lazy + scheduled expiry of unpaid orders. p_gym_id null = every gym
-- (scheduled job). Audit rows are written directly because cron has no actor.
create or replace function upi_orders_expire_due(p_gym_id uuid default null)
returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_count integer;
begin
  with expired as (
    update payment_orders
    set status = 'expired', expired_at = now()
    where status = 'pending' and expires_at <= now()
      and (p_gym_id is null or gym_id = p_gym_id)
    returning id, gym_id, order_ref, member_id
  ), audited as (
    insert into audit_logs (gym_id, actor_id, actor_role, action, entity_type, entity_id, context)
    select e.gym_id, null, null, 'upi_order.expired', 'payment_order', e.id,
      jsonb_build_object('order_ref', e.order_ref, 'member_id', e.member_id)
    from expired e
    returning 1
  )
  select count(*)::integer into v_count from audited;
  return v_count;
end;
$$;

-- UTR must not already be used by an open/verified order (other than p_exclude)
-- or by a non-reversed UPI payment in the gym.
create or replace function upi_assert_utr_unused(p_gym_id uuid, p_utr text, p_exclude uuid)
returns void
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
begin
  if exists (
    select 1 from payment_orders
    where gym_id = p_gym_id and utr = p_utr and status in ('submitted', 'verified')
      and id is distinct from p_exclude
  ) or exists (
    select 1 from payments
    where gym_id = p_gym_id and mode = 'upi' and reference = p_utr and status <> 'reversed'
  ) then
    perform app_error('CONFLICT', 'This UTR has already been used for another payment. Check the 12-digit UTR in your UPI app.');
  end if;
end;
$$;

create or replace function upi_order_json(p_order payment_orders)
returns jsonb
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select jsonb_build_object(
    'id', o.id,
    'order_ref', o.order_ref,
    'member_id', o.member_id,
    'member_name', m.full_name,
    'member_code', m.member_code,
    'member_phone', case when is_member() then null else m.phone end,
    'plan_id', o.plan_id,
    'plan_name', o.plan_name_snapshot,
    'kind', o.kind,
    'renew_from_membership_id', o.renew_from_membership_id,
    'start_date', o.start_date,
    'end_date', membership_end_date(o.start_date, pl.duration_months, pl.duration_days),
    'base_minor', o.base_minor,
    'coupon_code', o.coupon_code,
    'discount_minor', o.discount_minor,
    'taxable_minor', o.taxable_minor,
    'tax_rate_bps', o.tax_rate_bps,
    'tax_inclusive', o.tax_inclusive,
    'tax_minor', o.tax_minor,
    'amount_minor', o.amount_minor,
    'currency', 'INR',
    'vpa', o.vpa_snapshot,
    'payee_name', o.payee_name_snapshot,
    'status', o.status,
    'utr', o.utr,
    'expires_at', o.expires_at,
    'submitted_at', o.submitted_at,
    'submitted_by_name', sp.display_name,
    'verified_at', o.verified_at,
    'verified_by_name', vp.display_name,
    'verify_note', case when is_member() then null else o.verify_note end,
    'rejected_at', o.rejected_at,
    'rejected_reason', o.rejected_reason,
    'cancelled_at', o.cancelled_at,
    'expired_at', o.expired_at,
    'payment_id', o.payment_id,
    'membership_id', o.membership_id,
    'invoice_id', o.invoice_id,
    'invoice_no', i.invoice_no,
    'receipt_no', pay.receipt_no,
    'created_via', o.created_via,
    'created_by_name', cp.display_name,
    'created_at', o.created_at,
    'updated_at', o.updated_at
  )
  from (select (p_order).*) o
  join members m on m.id = o.member_id
  left join membership_plans pl on pl.id = o.plan_id
  left join profiles sp on sp.id = o.submitted_by
  left join profiles vp on vp.id = o.verified_by
  left join profiles cp on cp.id = o.created_by
  left join invoices i on i.id = o.invoice_id
  left join payments pay on pay.id = o.payment_id;
$$;

-- Loads an order the caller may act on. Members: own orders; staff: orders
-- they created; admins: any order in the gym.
create or replace function upi_order_for_actor(p_order_id uuid, p_lock boolean)
returns payment_orders
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_role user_role;
  v_order payment_orders;
begin
  select ur.role into v_role from user_roles ur join profiles p on p.id = ur.user_id
  where ur.user_id = auth.uid() and p.account_status = 'active';
  if v_role is null then perform app_error('FORBIDDEN', 'You do not have permission to view this order.'); end if;
  perform upi_orders_expire_due(current_gym_id());
  if p_lock then
    select * into v_order from payment_orders where id = p_order_id and gym_id = current_gym_id() for update;
  else
    select * into v_order from payment_orders where id = p_order_id and gym_id = current_gym_id();
  end if;
  if v_order.id is null then perform app_error('NOT_FOUND', 'Payment order not found.'); end if;
  if v_role = 'member' and v_order.member_id is distinct from current_member_id() then
    perform app_error('FORBIDDEN', 'You can only view your own payment orders.');
  end if;
  if v_role = 'staff' and v_order.created_by is distinct from auth.uid() then
    perform app_error('FORBIDDEN', 'You can only open desk orders you created.');
  end if;
  return v_order;
end;
$$;

-- Closes the "UPI payment awaiting verification" task of an order.
create or replace function upi_order_close_task(p_order payment_orders, p_status task_status)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if p_order.task_id is not null then
    update tasks set status = p_status, completed_at = case when p_status = 'completed' then now() else null end
    where id = p_order.task_id and status in ('open', 'in_progress', 'escalated');
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- API
-- ---------------------------------------------------------------------------

create or replace function upi_order_create(p_payload jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_role user_role;
  v_gym gyms;
  v_member members;
  v_plan membership_plans;
  v_prev memberships;
  v_kind text := coalesce(nullif(trim(p_payload ->> 'kind'), ''), 'new');
  v_code text := nullif(upper(trim(coalesce(p_payload ->> 'coupon_code', ''))), '');
  v_start date;
  v_start_locked boolean := false;
  v_end date;
  v_quote jsonb;
  v_discount integer := 0;
  v_coupon_id uuid;
  v_totals record;
  v_expiry integer;
  v_vpa text;
  v_payee text;
  v_open integer;
  v_order payment_orders;
begin
  select ur.role into v_role from user_roles ur join profiles p on p.id = ur.user_id
  where ur.user_id = auth.uid() and p.account_status = 'active';
  if v_role is null then perform app_error('FORBIDDEN', 'You do not have permission to create payment orders.'); end if;
  select * into v_gym from gyms where id = current_gym_id();
  v_vpa := nullif(trim(v_gym.settings ->> 'upi_vpa'), '');
  v_payee := nullif(trim(v_gym.settings ->> 'upi_payee_name'), '');
  if not coalesce((v_gym.settings ->> 'upi_enabled')::boolean, false) or v_vpa is null or v_payee is null then
    perform app_error('CONFLICT', 'UPI payments are not enabled for this gym yet.');
  end if;
  if v_kind not in ('new', 'renewal') then perform app_error('VALIDATION', 'Order kind must be new or renewal.'); end if;

  if v_role = 'member' then
    if current_member_id() is null then perform app_error('FORBIDDEN', 'Your login is not linked to a member record.'); end if;
    if nullif(p_payload ->> 'member_id', '') is not null and (p_payload ->> 'member_id')::uuid <> current_member_id() then
      perform app_error('FORBIDDEN', 'You can only buy a membership for yourself.');
    end if;
    select * into v_member from members where id = current_member_id();
  else
    if nullif(p_payload ->> 'member_id', '') is null then perform app_error('VALIDATION', 'Choose a member.'); end if;
    select * into v_member from members where id = (p_payload ->> 'member_id')::uuid and gym_id = v_gym.id;
  end if;
  if v_member.id is null then perform app_error('NOT_FOUND', 'Member record not found.'); end if;
  if v_member.status = 'cancelled' or v_member.merged_into_member_id is not null then
    perform app_error('CONFLICT', 'This member record is closed.');
  end if;

  select * into v_plan from membership_plans where id = nullif(p_payload ->> 'plan_id', '')::uuid and gym_id = v_gym.id;
  if v_plan.id is null then perform app_error('NOT_FOUND', 'Membership plan not found.'); end if;
  if not v_plan.is_active then perform app_error('CONFLICT', 'This membership plan is no longer offered.'); end if;

  perform upi_orders_expire_due(v_gym.id);
  select count(*) into v_open from payment_orders where member_id = v_member.id and status = 'pending';
  if v_open >= 3 then
    perform app_error('CONFLICT', 'There are already 3 unpaid orders for this member. Pay or cancel one first.');
  end if;

  v_prev := current_membership_for(v_member.id);
  if v_kind = 'renewal' then
    if v_prev.id is null then perform app_error('VALIDATION', 'There is no membership to renew. Choose a new membership instead.'); end if;
    v_start := greatest(v_prev.end_date + 1, business_today());
  else
    v_prev := null;
    v_start := business_today();
  end if;
  if nullif(p_payload ->> 'start_date', '') is not null then
    v_start := (p_payload ->> 'start_date')::date;
    v_start_locked := true;
    if v_start < business_today() - (case v_role when 'member' then 0 else 30 end)
       or v_start > business_today() + 90 then
      perform app_error('VALIDATION', 'Choose a start date between today and 90 days from now.');
    end if;
    if v_kind = 'renewal' and v_start <= v_prev.end_date then
      perform app_error('VALIDATION', 'A renewal must start after the current membership ends.');
    end if;
  end if;
  v_end := membership_end_date(v_start, v_plan.duration_months, v_plan.duration_days);
  perform assert_no_membership_overlap(v_member.id, v_start, v_end, null);

  if v_code is not null then
    v_quote := coupon_quote(v_code, v_plan.id, v_member.id, v_kind);
    if not coalesce((v_quote ->> 'valid')::boolean, false) then
      perform app_error('VALIDATION', coalesce(v_quote ->> 'reason', 'This coupon cannot be applied.'));
    end if;
    v_discount := least(v_plan.price_minor, greatest(0, coalesce((v_quote ->> 'discount_minor')::integer, 0)));
    v_coupon_id := nullif(v_quote ->> 'coupon_id', '')::uuid;
    v_code := coalesce(nullif(v_quote ->> 'code', ''), v_code);
  end if;
  select * into v_totals from calc_invoice_totals(v_plan.price_minor, v_discount, v_plan.tax_rate_bps, v_plan.tax_inclusive);
  if v_totals.total_minor <= 0 then
    perform app_error('VALIDATION', 'This order has nothing to pay. Ask the front desk to record it instead.');
  end if;

  v_expiry := coalesce(nullif(v_gym.settings ->> 'upi_order_expiry_minutes', '')::integer, 30);
  v_expiry := least(1440, greatest(5, v_expiry));

  insert into payment_orders (
    gym_id, order_ref, member_id, plan_id, plan_name_snapshot, kind, renew_from_membership_id,
    start_date, start_date_locked, base_minor, coupon_id, coupon_code, discount_minor,
    taxable_minor, tax_rate_bps, tax_inclusive, tax_minor, amount_minor,
    vpa_snapshot, payee_name_snapshot, status, expires_at, created_by, created_via
  ) values (
    v_gym.id, upi_new_order_ref(v_gym.id), v_member.id, v_plan.id, v_plan.name, v_kind, v_prev.id,
    v_start, v_start_locked, v_plan.price_minor, v_coupon_id, v_code, v_totals.discount_minor,
    v_totals.taxable_minor, v_plan.tax_rate_bps, v_plan.tax_inclusive, v_totals.tax_minor, v_totals.total_minor,
    v_vpa, v_payee, 'pending', now() + make_interval(mins => v_expiry), auth.uid(),
    case when v_role = 'member' then 'member' else 'desk' end
  ) returning * into v_order;

  perform write_audit('upi_order.created', 'payment_order', v_order.id, null, jsonb_build_object(
    'order_ref', v_order.order_ref, 'member_id', v_member.id, 'plan_id', v_plan.id, 'kind', v_kind,
    'amount_minor', v_order.amount_minor, 'coupon_code', v_code, 'created_via', v_order.created_via));
  return upi_order_json(v_order);
end;
$$;

create or replace function upi_order_submit_utr(p_order_id uuid, p_utr text)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_order payment_orders;
  v_utr text := regexp_replace(coalesce(p_utr, ''), '\s', '', 'g');
  v_task tasks;
begin
  if v_utr !~ '^[0-9]{12}$' then
    perform app_error('VALIDATION', 'Enter the 12-digit UTR (UPI reference number) from your UPI app.');
  end if;
  v_order := upi_order_for_actor(p_order_id, true);
  if v_order.status = 'submitted' and v_order.utr = v_utr then
    return upi_order_json(v_order);
  end if;
  if v_order.status = 'expired' then
    perform app_error('CONFLICT', 'This order expired before a UTR was entered. If you already paid, show the UTR at the front desk.');
  end if;
  if v_order.status <> 'pending' then
    perform app_error('CONFLICT', 'A UTR can only be entered for an unpaid order.');
  end if;
  perform upi_assert_utr_unused(v_order.gym_id, v_utr, v_order.id);

  insert into tasks (gym_id, member_id, membership_id, assigned_to, task_type, title, description, due_date, priority, created_by)
  values (
    v_order.gym_id, v_order.member_id, v_order.renew_from_membership_id, null, 'payment_follow_up',
    'UPI payment awaiting verification: ' || v_order.order_ref,
    format('%s for %s. UTR %s. Check it in the gym UPI app, then verify or reject it under Payments > UPI verification.',
      format_inr(v_order.amount_minor), v_order.plan_name_snapshot, v_utr),
    business_today(), 'high', auth.uid()
  ) returning * into v_task;

  update payment_orders
  set status = 'submitted', utr = v_utr, submitted_at = now(), submitted_by = auth.uid(), task_id = v_task.id
  where id = v_order.id
  returning * into v_order;
  perform write_audit('upi_order.utr_submitted', 'payment_order', v_order.id, null, jsonb_build_object(
    'order_ref', v_order.order_ref, 'utr', v_utr, 'amount_minor', v_order.amount_minor));
  return upi_order_json(v_order);
end;
$$;

create or replace function upi_order_verify(p_order_id uuid, p_note text)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_order payment_orders;
  v_plan membership_plans;
  v_start date;
  v_payload jsonb;
  v_membership memberships;
  v_invoice invoices;
  v_payment payments;
  v_redeem jsonb;
  v_note text := nullif(trim(coalesce(p_note, '')), '');
begin
  if not upi_can_verify() then
    perform app_error('FORBIDDEN', 'You do not have permission to verify UPI payments.');
  end if;
  perform upi_orders_expire_due(current_gym_id());
  select * into v_order from payment_orders where id = p_order_id and gym_id = current_gym_id() for update;
  if v_order.id is null then perform app_error('NOT_FOUND', 'Payment order not found.'); end if;
  if v_order.status = 'verified' then
    perform app_error('CONFLICT', 'This UPI payment is already verified.');
  end if;
  if v_order.status <> 'submitted' then
    perform app_error('CONFLICT', 'Only orders with a submitted UTR can be verified.');
  end if;
  perform upi_assert_utr_unused(v_order.gym_id, v_order.utr, v_order.id);

  select * into v_plan from membership_plans where id = v_order.plan_id;
  if v_plan.price_minor <> v_order.base_minor or v_plan.tax_rate_bps <> v_order.tax_rate_bps
     or v_plan.tax_inclusive <> v_order.tax_inclusive then
    perform app_error('CONFLICT', 'The plan price or tax changed after this order was created. Reject it, or record the payment manually.');
  end if;

  -- The member paid when they submitted the UTR: an unlocked start date never
  -- falls before that business date.
  v_start := v_order.start_date;
  if not v_order.start_date_locked then
    v_start := greatest(v_start, (v_order.submitted_at at time zone 'Asia/Kolkata')::date);
  end if;

  -- Coupon first: locks the coupon row, revalidates and records the redemption.
  if v_order.coupon_code is not null then
    v_redeem := coupon_redeem_internal(v_order.coupon_code, v_order.plan_id, v_order.member_id, v_order.kind, v_order.order_ref);
    if not coalesce((v_redeem ->> 'valid')::boolean, false) then
      perform app_error('CONFLICT', 'Coupon ' || v_order.coupon_code || ' can no longer be redeemed ('
        || coalesce(v_redeem ->> 'reason', 'not valid') || '). Reject this order or record the payment manually.');
    end if;
    if coalesce((v_redeem ->> 'discount_minor')::integer, -1) <> v_order.discount_minor then
      perform app_error('CONFLICT', 'The coupon discount changed after this order was created. Reject it, or record the payment manually.');
    end if;
  end if;

  -- The coupon (already redeemed above under the order reference) passes through
  -- membership_create's own coupon step, which finds that redemption
  -- (idempotent per reference) and applies the same discount.
  v_payload := jsonb_build_object(
    'plan_id', v_order.plan_id,
    'start_date', v_start,
    'create_invoice', true,
    'notes', 'UPI order ' || v_order.order_ref || coalesce(' (coupon ' || v_order.coupon_code || ')', '')
  ) || case when v_order.coupon_code is null then '{}'::jsonb else jsonb_build_object(
    'coupon_code', v_order.coupon_code,
    'coupon_reference', v_order.order_ref,
    'coupon_kind', v_order.kind) end;
  if v_order.kind = 'renewal' and v_order.renew_from_membership_id is not null then
    v_membership := membership_renew(v_order.renew_from_membership_id, v_payload);
  else
    v_membership := membership_create(v_payload || jsonb_build_object('member_id', v_order.member_id));
  end if;
  if v_membership.total_minor <> v_order.amount_minor then
    perform app_error('CONFLICT', 'The membership total no longer matches the amount paid. Reject this order or record the payment manually.');
  end if;
  select * into v_invoice from invoices
  where membership_id = v_membership.id and status = 'finalised' order by invoice_date desc limit 1;
  if v_invoice.id is null then perform app_error('CONFLICT', 'The membership invoice could not be issued.'); end if;

  v_payment := payment_record(jsonb_build_object(
    'member_id', v_order.member_id,
    'membership_id', v_membership.id,
    'amount_minor', v_order.amount_minor,
    'mode', 'upi',
    'reference', v_order.utr,
    'received_at', least(v_order.submitted_at, now()),
    'notes', 'UPI order ' || v_order.order_ref || ' verified' || coalesce(': ' || v_note, '')
  ));

  if v_order.kind = 'renewal' and v_order.renew_from_membership_id is not null then
    perform cancel_fee_reminders(v_order.renew_from_membership_id, 'Renewed and paid by UPI (' || v_order.order_ref || ').');
  end if;
  perform cancel_fee_reminders(v_membership.id, 'Paid by UPI (' || v_order.order_ref || ').');

  update payment_orders
  set status = 'verified', verified_at = now(), verified_by = auth.uid(), verify_note = v_note,
      payment_id = v_payment.id, membership_id = v_membership.id, invoice_id = v_invoice.id
  where id = v_order.id
  returning * into v_order;
  perform upi_order_close_task(v_order, 'completed');
  perform write_audit('upi_order.verified', 'payment_order', v_order.id, v_note, jsonb_build_object(
    'order_ref', v_order.order_ref, 'utr', v_order.utr, 'amount_minor', v_order.amount_minor,
    'payment_id', v_payment.id, 'membership_id', v_membership.id, 'invoice_id', v_invoice.id,
    'coupon_code', v_order.coupon_code));
  return upi_order_json(v_order);
end;
$$;

create or replace function upi_order_reject(p_order_id uuid, p_reason text)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_order payment_orders;
  v_reason text := trim(coalesce(p_reason, ''));
begin
  if not upi_can_verify() then
    perform app_error('FORBIDDEN', 'You do not have permission to reject UPI payments.');
  end if;
  if length(v_reason) < 5 then perform app_error('VALIDATION', 'Give a reason of at least 5 characters. The member will see it.'); end if;
  perform upi_orders_expire_due(current_gym_id());
  select * into v_order from payment_orders where id = p_order_id and gym_id = current_gym_id() for update;
  if v_order.id is null then perform app_error('NOT_FOUND', 'Payment order not found.'); end if;
  if v_order.status not in ('pending', 'submitted') then
    perform app_error('CONFLICT', 'Only unpaid or submitted orders can be rejected.');
  end if;
  update payment_orders
  set status = 'rejected', rejected_at = now(), rejected_by = auth.uid(), rejected_reason = left(v_reason, 500)
  where id = v_order.id
  returning * into v_order;
  perform upi_order_close_task(v_order, 'cancelled');
  -- Coupons are redeemed only at verify, so normally nothing is held; this frees
  -- any redemption recorded under the order reference all the same.
  if v_order.coupon_code is not null then
    perform coupon_redemption_reverse_internal(v_order.order_ref, 'UPI order rejected: ' || left(v_reason, 180));
  end if;
  perform write_audit('upi_order.rejected', 'payment_order', v_order.id, v_reason, jsonb_build_object(
    'order_ref', v_order.order_ref, 'utr', v_order.utr, 'amount_minor', v_order.amount_minor));
  return upi_order_json(v_order);
end;
$$;

create or replace function upi_order_cancel(p_order_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_order payment_orders;
begin
  v_order := upi_order_for_actor(p_order_id, true);
  if v_order.status <> 'pending' then
    perform app_error('CONFLICT', 'Only unpaid orders can be cancelled. Submitted payments are verified or rejected by the gym.');
  end if;
  update payment_orders set status = 'cancelled', cancelled_at = now(), cancelled_by = auth.uid()
  where id = v_order.id
  returning * into v_order;
  perform upi_order_close_task(v_order, 'cancelled');
  if v_order.coupon_code is not null then
    perform coupon_redemption_reverse_internal(v_order.order_ref, 'UPI order cancelled');
  end if;
  perform write_audit('upi_order.cancelled', 'payment_order', v_order.id, null, jsonb_build_object(
    'order_ref', v_order.order_ref));
  return upi_order_json(v_order);
end;
$$;

create or replace function upi_order_get(p_order_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  return upi_order_json(upi_order_for_actor(p_order_id, false));
end;
$$;

-- Filters: status ('all' | one status | 'open' = pending+submitted), search
-- (order ref, UTR, member name/code), member_id, created_via, from/to
-- (created date, IST), page, page_size (max 100).
create or replace function upi_orders_list(p_filters jsonb default '{}'::jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_role user_role;
  v_gym uuid := current_gym_id();
  v_filters jsonb := coalesce(p_filters, '{}'::jsonb);
  v_status text := coalesce(nullif(v_filters ->> 'status', ''), 'all');
  v_search text := lower(nullif(trim(v_filters ->> 'search'), ''));
  v_member uuid := nullif(v_filters ->> 'member_id', '')::uuid;
  v_via text := nullif(v_filters ->> 'created_via', '');
  v_from date := nullif(v_filters ->> 'from', '')::date;
  v_to date := nullif(v_filters ->> 'to', '')::date;
  v_page integer := greatest(1, coalesce(nullif(v_filters ->> 'page', '')::integer, 1));
  v_page_size integer := least(100, greatest(1, coalesce(nullif(v_filters ->> 'page_size', '')::integer, 25)));
  v_total integer;
  v_rows jsonb;
  v_counts jsonb;
begin
  select ur.role into v_role from user_roles ur join profiles p on p.id = ur.user_id
  where ur.user_id = auth.uid() and p.account_status = 'active';
  if v_role is null then perform app_error('FORBIDDEN', 'You do not have permission to view payment orders.'); end if;
  if v_status not in ('all', 'open', 'pending', 'submitted', 'verified', 'rejected', 'expired', 'cancelled') then
    perform app_error('VALIDATION', 'Unknown order status filter.');
  end if;
  perform upi_orders_expire_due(v_gym);

  with scope as (
    select o.*
    from payment_orders o
    join members m on m.id = o.member_id
    where o.gym_id = v_gym
      and (v_role <> 'member' or o.member_id = current_member_id())
      and (v_role <> 'staff' or o.created_by = auth.uid())
      and (v_member is null or o.member_id = v_member)
      and (v_via is null or o.created_via = v_via)
      and (v_from is null or (o.created_at at time zone 'Asia/Kolkata')::date >= v_from)
      and (v_to is null or (o.created_at at time zone 'Asia/Kolkata')::date <= v_to)
      and (v_search is null
           or lower(o.order_ref) like '%' || v_search || '%'
           or coalesce(o.utr, '') like '%' || v_search || '%'
           or lower(m.full_name) like '%' || v_search || '%'
           or lower(m.member_code) like '%' || v_search || '%')
  ), filtered as (
    select s.*,
      row_number() over (order by
        case when s.status = 'submitted' then 0 when s.status = 'pending' then 1 else 2 end,
        case when s.status = 'submitted' then s.submitted_at end asc,
        s.created_at desc) as rn
    from scope s
    where v_status = 'all' or s.status = v_status or (v_status = 'open' and s.status in ('pending', 'submitted'))
  )
  select
    (select count(*)::integer from filtered),
    (select jsonb_build_object(
      'pending', count(*) filter (where status = 'pending'),
      'submitted', count(*) filter (where status = 'submitted'),
      'verified', count(*) filter (where status = 'verified'),
      'rejected', count(*) filter (where status = 'rejected'),
      'expired', count(*) filter (where status = 'expired'),
      'cancelled', count(*) filter (where status = 'cancelled')) from scope),
    (select coalesce(jsonb_agg(upi_order_json(po) order by f.rn), '[]'::jsonb)
     from filtered f join payment_orders po on po.id = f.id
     where f.rn > (v_page - 1) * v_page_size and f.rn <= v_page * v_page_size)
  into v_total, v_counts, v_rows;

  return jsonb_build_object('rows', v_rows, 'total', v_total, 'page', v_page, 'page_size', v_page_size, 'counts', v_counts);
end;
$$;

-- Dashboard tile / nav badge: "UPI payments awaiting verification".
create or replace function upi_pending_count()
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_gym uuid := current_gym_id();
begin
  perform assert_staff_or_admin();
  perform upi_orders_expire_due(v_gym);
  return jsonb_build_object(
    'submitted', (select count(*) from payment_orders where gym_id = v_gym and status = 'submitted'
                    and (is_admin() or created_by = auth.uid())),
    'pending', (select count(*) from payment_orders where gym_id = v_gym and status = 'pending'
                    and (is_admin() or created_by = auth.uid())),
    'can_verify', upi_can_verify()
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- Reversing a payment that came from a verified UPI order frees its coupon
-- redemption (any reversal path: payment_reverse, dispute resolution, ...).
-- A trigger keeps payment_reverse itself untouched.
-- ---------------------------------------------------------------------------
create or replace function upi_payment_reversed_free_coupon()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_order payment_orders;
  v_freed integer;
begin
  select * into v_order from payment_orders where payment_id = new.id and coupon_code is not null;
  if v_order.id is not null then
    v_freed := coupon_redemption_reverse_internal(v_order.order_ref,
      'UPI payment reversed: ' || left(coalesce(new.reversal_reason, 'no reason given'), 180));
    if v_freed > 0 then
      insert into audit_logs (gym_id, actor_id, actor_role, action, entity_type, entity_id, reason, context)
      values (v_order.gym_id, auth.uid(), case when auth.uid() is null then null else current_role_name() end,
        'upi_order.coupon_freed', 'payment_order', v_order.id, new.reversal_reason,
        jsonb_build_object('order_ref', v_order.order_ref, 'payment_id', new.id, 'redemptions_reversed', v_freed));
    end if;
  end if;
  return new;
end;
$$;

drop trigger if exists payments_upi_reversal_coupon on payments;
create trigger payments_upi_reversal_coupon after update of status on payments
  for each row when (new.status = 'reversed' and old.status is distinct from 'reversed')
  execute function upi_payment_reversed_free_coupon();

-- ---------------------------------------------------------------------------
-- Settings validation for v2 keys (UPI, WhatsApp mode/number, invoice links).
-- Replaces the 6.11 wrapper; keeps its GST and payment-mode checks and still
-- delegates the update and audit to settings_update_base.
-- ---------------------------------------------------------------------------
create or replace function settings_update(p_payload jsonb)
returns gyms
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_gym gyms;
  v_settings jsonb;
  v_incoming jsonb := coalesce(p_payload -> 'settings', '{}'::jsonb);
  v_enable boolean := coalesce((p_payload ->> 'gst_enabled')::boolean, false);
  v_modes jsonb;
  v_mode jsonb;
  v_text text;
  v_int integer;
begin
  perform assert_admin();
  if jsonb_typeof(v_incoming) <> 'object' then perform app_error('VALIDATION', 'Settings must be an object.'); end if;
  select * into v_gym from gyms where id = current_gym_id();

  -- Normalise v2 keys before merging.
  if v_incoming ? 'upi_enabled' and jsonb_typeof(v_incoming -> 'upi_enabled') <> 'boolean' then
    perform app_error('VALIDATION', 'upi_enabled must be true or false.');
  end if;
  if v_incoming ? 'upi_vpa' then
    if jsonb_typeof(v_incoming -> 'upi_vpa') not in ('string', 'null') then perform app_error('VALIDATION', 'Enter the UPI ID as text.'); end if;
    v_text := nullif(trim(v_incoming ->> 'upi_vpa'), '');
    -- Equivalent to ^[a-zA-Z0-9.\-_]{2,256}@[a-zA-Z]{2,64}$ (PostgreSQL caps a
    -- regex repetition count at 255, so the local-part length is checked apart).
    if v_text is not null and (v_text !~ '^[a-zA-Z0-9._-]+@[a-zA-Z]{2,64}$'
       or length(split_part(v_text, '@', 1)) not between 2 and 256) then
      perform app_error('VALIDATION', 'Enter a valid UPI ID, for example rangadegym@okicici.');
    end if;
    v_incoming := jsonb_set(v_incoming, '{upi_vpa}', coalesce(to_jsonb(lower(v_text)), 'null'::jsonb));
  end if;
  if v_incoming ? 'upi_payee_name' then
    if jsonb_typeof(v_incoming -> 'upi_payee_name') not in ('string', 'null') then perform app_error('VALIDATION', 'Enter the payee name as text.'); end if;
    v_text := nullif(regexp_replace(trim(v_incoming ->> 'upi_payee_name'), '\s+', ' ', 'g'), '');
    if v_text is not null and v_text !~ '^[A-Za-z0-9 .&''()/-]{2,50}$' then
      perform app_error('VALIDATION', 'Payee name must be 2-50 letters, digits, spaces or . & '' ( ) / -');
    end if;
    v_incoming := jsonb_set(v_incoming, '{upi_payee_name}', coalesce(to_jsonb(v_text), 'null'::jsonb));
  end if;
  if v_incoming ? 'upi_order_expiry_minutes' then
    if jsonb_typeof(v_incoming -> 'upi_order_expiry_minutes') <> 'number' then
      perform app_error('VALIDATION', 'Order expiry must be a number of minutes.');
    end if;
    v_int := (v_incoming ->> 'upi_order_expiry_minutes')::numeric::integer;
    if (v_incoming ->> 'upi_order_expiry_minutes')::numeric <> v_int or v_int < 5 or v_int > 1440 then
      perform app_error('VALIDATION', 'Order expiry must be a whole number of minutes between 5 and 1440.');
    end if;
  end if;
  if v_incoming ? 'whatsapp_mode' then
    if coalesce(v_incoming ->> 'whatsapp_mode', '') not in ('own_click', 'cloud_api', 'disabled') then
      perform app_error('VALIDATION', 'WhatsApp mode must be own_click, cloud_api or disabled.');
    end if;
  end if;
  if v_incoming ? 'whatsapp_own_number' then
    if jsonb_typeof(v_incoming -> 'whatsapp_own_number') not in ('string', 'null') then perform app_error('VALIDATION', 'Enter the WhatsApp number as text.'); end if;
    v_text := nullif(regexp_replace(coalesce(v_incoming ->> 'whatsapp_own_number', ''), '[\s()-]', '', 'g'), '');
    if v_text is not null and v_text !~ '^\+[1-9][0-9]{7,14}$' then
      perform app_error('VALIDATION', 'Enter the gym WhatsApp number in international format, for example +919876543210.');
    end if;
    v_incoming := jsonb_set(v_incoming, '{whatsapp_own_number}', coalesce(to_jsonb(v_text), 'null'::jsonb));
  end if;
  if v_incoming ? 'invoice_link_days' then
    if jsonb_typeof(v_incoming -> 'invoice_link_days') <> 'number' then
      perform app_error('VALIDATION', 'Invoice link validity must be a number of days.');
    end if;
    v_int := (v_incoming ->> 'invoice_link_days')::numeric::integer;
    if (v_incoming ->> 'invoice_link_days')::numeric <> v_int or v_int < 1 or v_int > 365 then
      perform app_error('VALIDATION', 'Invoice link validity must be between 1 and 365 days.');
    end if;
  end if;

  v_settings := coalesce(v_gym.settings, '{}'::jsonb) || v_incoming;

  -- Cross-key rules on the merged settings.
  if coalesce((v_settings ->> 'upi_enabled')::boolean, false) then
    if nullif(trim(v_settings ->> 'upi_vpa'), '') is null or nullif(trim(v_settings ->> 'upi_payee_name'), '') is null then
      perform app_error('VALIDATION', 'Enter the UPI ID and payee name before enabling UPI payments.');
    end if;
    if jsonb_typeof(v_settings -> 'payment_modes') = 'array' and jsonb_array_length(v_settings -> 'payment_modes') > 0
       and not ((v_settings -> 'payment_modes') ? 'upi') then
      perform app_error('VALIDATION', 'Allow UPI as a payment mode before enabling UPI payments.');
    end if;
  end if;
  if coalesce(v_settings ->> 'whatsapp_mode', 'own_click') = 'own_click'
     and v_incoming ? 'whatsapp_mode'
     and nullif(v_settings ->> 'whatsapp_own_number', '') is null then
    perform app_error('VALIDATION', 'Enter the gym WhatsApp number to use the own-number WhatsApp queue.');
  end if;

  -- 6.11 checks (GST, payment modes).
  if v_enable then
    if not gstin_is_valid(p_payload ->> 'gstin') then
      perform app_error('VALIDATION', 'Enter a valid 15-character GSTIN before enabling GST.');
    end if;
    if not coalesce(v_gym.gst_enabled, false) and not coalesce((v_settings ->> 'gst_ca_confirmed')::boolean, false) then
      perform app_error('VALIDATION', 'Confirm with your CA that GST registration applies before enabling GST invoices.');
    end if;
  end if;
  v_modes := v_settings -> 'payment_modes';
  if v_modes is not null then
    if jsonb_typeof(v_modes) <> 'array' or jsonb_array_length(v_modes) = 0 then
      perform app_error('VALIDATION', 'Keep at least one payment mode enabled.');
    end if;
    for v_mode in select * from jsonb_array_elements(v_modes) loop
      if jsonb_typeof(v_mode) <> 'string' or (v_mode #>> '{}') not in ('cash', 'upi', 'card', 'bank_transfer', 'other') then
        perform app_error('VALIDATION', 'Unknown payment mode in settings.');
      end if;
    end loop;
  end if;
  return settings_update_base(case when p_payload ? 'settings'
    then jsonb_set(p_payload, '{settings}', v_incoming) else p_payload end);
end;
$$;

-- ---------------------------------------------------------------------------
-- Scheduled expiry: the existing daily status-refresh job also expires unpaid
-- orders (no new cron job); every UPI RPC also expires lazily on read.
-- ---------------------------------------------------------------------------
create or replace function cron_membership_status_refresh()
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_result jsonb;
begin
  perform cron_as_service();
  v_result := membership_status_refresh(null);
  return v_result || jsonb_build_object('upi_orders_expired', upi_orders_expire_due(null));
end;
$$;

-- ---------------------------------------------------------------------------
-- Grants
-- ---------------------------------------------------------------------------
revoke all on function upi_can_verify() from public, anon, authenticated;
revoke all on function upi_new_order_ref(uuid) from public, anon, authenticated;
revoke all on function upi_orders_expire_due(uuid) from public, anon, authenticated;
revoke all on function upi_assert_utr_unused(uuid, text, uuid) from public, anon, authenticated;
revoke all on function upi_order_json(payment_orders) from public, anon, authenticated;
revoke all on function upi_order_for_actor(uuid, boolean) from public, anon, authenticated;
revoke all on function upi_order_close_task(payment_orders, task_status) from public, anon, authenticated;
revoke all on function upi_payment_reversed_free_coupon() from public, anon, authenticated;
revoke all on function upi_order_create(jsonb) from public, anon;
revoke all on function upi_order_submit_utr(uuid, text) from public, anon;
revoke all on function upi_order_verify(uuid, text) from public, anon;
revoke all on function upi_order_reject(uuid, text) from public, anon;
revoke all on function upi_order_cancel(uuid) from public, anon;
revoke all on function upi_order_get(uuid) from public, anon;
revoke all on function upi_orders_list(jsonb) from public, anon;
revoke all on function upi_pending_count() from public, anon;
revoke all on function settings_update(jsonb) from public, anon;
revoke all on function cron_membership_status_refresh() from public, anon, authenticated;

grant execute on function upi_order_create(jsonb) to authenticated;
grant execute on function upi_order_submit_utr(uuid, text) to authenticated;
grant execute on function upi_order_verify(uuid, text) to authenticated;
grant execute on function upi_order_reject(uuid, text) to authenticated;
grant execute on function upi_order_cancel(uuid) to authenticated;
grant execute on function upi_order_get(uuid) to authenticated;
grant execute on function upi_orders_list(jsonb) to authenticated;
grant execute on function upi_pending_count() to authenticated;
grant execute on function settings_update(jsonb) to authenticated;
grant execute on function upi_orders_expire_due(uuid) to service_role;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    execute 'revoke all on function public.cron_membership_status_refresh() from service_role';
  end if;
end;
$$;


-- ---------------------------------------------------------------------------
-- 10.3 Own-WhatsApp queue and invoice share links
-- ---------------------------------------------------------------------------

-- ---------------------------------------------------------------------------
-- 10.3 WhatsApp from the gym's own number + secure invoice share links
--      (owner decisions 1 and 2)
-- ---------------------------------------------------------------------------
-- gyms.settings.whatsapp_mode chooses how WhatsApp reminders leave the gym:
--   own_click (default) : the server renders the final text into the outbox
--                         (status ready_manual, provider own_whatsapp). Staff
--                         open https://wa.me/<number>?text=... on the gym's own
--                         WhatsApp and mark each message sent or skipped.
--   cloud_api           : unchanged pipeline; dispatch-notifications sends via
--                         the WhatsApp Business Platform Cloud API.
--   disabled            : WhatsApp rows are suppressed at queue time.
-- No WhatsApp Web / session automation exists anywhere (TSD 10.2).
-- Opt-out, consent, pause, payment and membership re-checks run when a row is
-- queued, every time the queue is listed and again when it is marked sent; a
-- row that is no longer eligible is cancelled with the reason. Message text
-- never contains health data (only the TSD 10.4 template variables).
--
-- Invoice share links: a random 48-byte token is returned once; only its
-- SHA-256 is stored. invoice_public_get (anon) returns invoice/receipt fields,
-- the member's name and member code only, and is rate limited per token.
--
-- Settings keys whatsapp_mode, whatsapp_own_number and invoice_link_days are
-- validated by settings_update (section 10.2); this section only reads them.
-- Idempotent: safe to re-run on a database that already has it.
--
-- NOTE: the new enum value ready_manual is only referenced inside PL/pgSQL
-- bodies (evaluated at run time), never in DDL, so this section also works
-- when the whole script runs inside one transaction.
-- ---------------------------------------------------------------------------

alter type notification_status add value if not exists 'ready_manual';

alter table notification_outbox add column if not exists provider text;
alter table notification_outbox add column if not exists rendered_text text;
alter table notification_outbox add column if not exists ready_at timestamptz;
alter table notification_outbox add column if not exists handled_by uuid references profiles (id) on delete set null;
alter table notification_outbox add column if not exists handled_at timestamptz;
alter table notification_outbox add column if not exists manual_outcome text;
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'notification_outbox_manual_outcome_check') then
    alter table notification_outbox add constraint notification_outbox_manual_outcome_check
      check (manual_outcome is null or manual_outcome in ('sent', 'skipped', 'auto_cancelled'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'notification_outbox_rendered_text_len') then
    alter table notification_outbox add constraint notification_outbox_rendered_text_len
      check (rendered_text is null or length(rendered_text) <= 4000);
  end if;
end;
$$;
create index if not exists outbox_own_whatsapp_idx on notification_outbox (gym_id, scheduled_at)
  where provider = 'own_whatsapp';

-- ---------------------------------------------------------------------------
-- Helpers (internal: not granted to API roles)
-- ---------------------------------------------------------------------------

create or replace function whatsapp_mode_for(p_gym_id uuid)
returns text
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select case when x.mode in ('own_click', 'cloud_api', 'disabled') then x.mode else 'own_click' end
  from (select coalesce(nullif(g.settings ->> 'whatsapp_mode', ''), 'own_click') as mode from gyms g where g.id = p_gym_id) x;
$$;

-- send_whatsapp: admins default to true (the owner), staff default to false
-- and can be granted it by an admin. Reuses has_app_permission (section 10.1).
create or replace function can_send_whatsapp()
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select has_app_permission('send_whatsapp');
$$;

create or replace function assert_can_send_whatsapp()
returns uuid
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
begin
  if not can_send_whatsapp() then
    perform app_error('FORBIDDEN', 'You do not have permission to send WhatsApp messages. Ask the gym owner to allow it.');
  end if;
  return auth.uid();
end;
$$;

-- Renders a template body with the TSD 10.4 variables. Unknown placeholders
-- are left in place (the caller refuses such a message).
create or replace function whatsapp_render_template(p_body text, p_vars jsonb)
returns text
language plpgsql
immutable
as $$
declare
  v_text text := coalesce(p_body, '');
  v_key text;
  v_value text;
begin
  for v_key, v_value in select key, value from jsonb_each_text(coalesce(p_vars, '{}'::jsonb)) loop
    if v_key ~ '^[a-z_]+$' then
      v_text := regexp_replace(v_text, '\{\{\s*' || v_key || '\s*\}\}',
        replace(coalesce(v_value, ''), '\', '\\'), 'gi');
    end if;
  end loop;
  return v_text;
end;
$$;

-- Eligibility + final text for one WhatsApp outbox row in own_click mode.
-- Mirrors notification_dispatch_context (6.6 + 6.11) except the provider
-- template approval, which does not apply to messages typed from the gym's
-- own WhatsApp. Returns {eligible, reason, text, to_e164}.
create or replace function whatsapp_manual_eval(p_outbox_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_outbox notification_outbox;
  v_member members;
  v_gym gyms;
  v_prefs notification_preferences;
  v_membership memberships;
  v_template notification_templates;
  v_balance integer := 0;
  v_payment payments;
  v_invoice invoices;
  v_eff membership_status;
  v_expiring integer;
  v_reason text;
  v_payment_category boolean;
  v_service_category boolean;
  v_marketing_category boolean;
  v_membership_notice boolean;
  v_vars jsonb;
  v_text text;
  v_portal text;
  v_unknown text;
begin
  select * into v_outbox from notification_outbox where id = p_outbox_id;
  if v_outbox.id is null then
    return jsonb_build_object('eligible', false, 'reason', 'Notification not found.', 'text', null, 'to_e164', null);
  end if;
  select * into v_member from members where id = v_outbox.member_id and gym_id = v_outbox.gym_id;
  select * into v_gym from gyms where id = v_outbox.gym_id;
  v_expiring := coalesce((v_gym.settings ->> 'expiring_soon_days')::integer, 7);
  select * into v_prefs from notification_preferences where member_id = v_member.id;
  if v_outbox.membership_id is not null then
    select * into v_membership from memberships where id = v_outbox.membership_id and gym_id = v_outbox.gym_id;
    select coalesce(sum(balance_minor), 0)::integer into v_balance
      from invoices where membership_id = v_membership.id and status = 'finalised';
    select * into v_invoice from invoices where membership_id = v_membership.id and status <> 'cancelled'
      order by invoice_date desc limit 1;
    if v_membership.id is not null then
      v_eff := effective_membership_status(v_membership.start_date, v_membership.end_date, v_membership.grace_days,
        v_expiring, v_membership.freeze_start, v_membership.freeze_end,
        v_membership.status = 'on_hold', v_membership.status = 'cancelled');
    end if;
  end if;
  select * into v_template from notification_templates
    where gym_id = v_outbox.gym_id and channel = 'whatsapp' and template_key = v_outbox.category and is_active;
  select * into v_payment from payments
    where id::text = split_part(v_outbox.cycle_key, ':', 2) and member_id = v_member.id;

  v_payment_category := notification_is_payment_category(v_outbox.category);
  v_service_category := v_outbox.category::text in ('welcome', 'payment_receipt', 'invoice_ready', 'renewal_confirmed', 'renewal_request', 'membership_expired');
  v_marketing_category := notification_is_marketing_category(v_outbox.category);
  v_membership_notice := v_payment_category or v_outbox.category::text in ('membership_expired', 'membership_rejoin_7d', 'membership_rejoin_final');

  if v_outbox.channel <> 'whatsapp' then
    v_reason := 'Only WhatsApp messages can be sent from the WhatsApp queue.';
  elsif v_member.id is null or v_member.status in ('cancelled', 'enquiry') or v_member.merged_into_member_id is not null then
    v_reason := 'Member record is no longer active.';
  elsif v_prefs.member_id is null then
    v_reason := 'Notification preferences are missing.';
  elsif not v_prefs.whatsapp_enabled or v_member.phone is null then
    v_reason := 'The member has turned off WhatsApp messages or has no mobile number.';
  elsif v_service_category and not v_prefs.service_updates then
    v_reason := 'Service updates are disabled.';
  elsif v_marketing_category and not v_prefs.rejoining_marketing then
    v_reason := 'Rejoining communication is not permitted.';
  elsif v_payment_category and not v_prefs.payment_reminders then
    v_reason := 'Payment reminders are disabled.';
  elsif v_membership_notice and (v_membership.id is null or v_eff in ('cancelled', 'frozen', 'on_hold', 'upcoming')) then
    v_reason := 'Membership is no longer eligible for this notice.';
  elsif v_membership_notice and v_prefs.paused_until is not null and v_prefs.paused_until >= business_today() then
    v_reason := 'Member reminders are paused.';
  elsif v_payment_category and coalesce(v_outbox.anchor_kind, 'due') = 'due' and v_balance <= 0 then
    v_reason := 'The membership balance has been settled.';
  elsif v_membership_notice and exists (
    select 1 from memberships newer where newer.member_id = v_member.id and newer.id <> v_membership.id
      and newer.status <> 'cancelled' and newer.start_date > v_membership.end_date
  ) then
    v_reason := 'A later membership period has replaced this cycle.';
  elsif v_marketing_category and v_eff <> 'expired' then
    v_reason := 'The member is no longer expired.';
  elsif v_outbox.category::text in ('membership_due_4d', 'membership_due_3d')
        and business_today() > v_membership.end_date then
    v_reason := 'The renewal date has passed; this advance reminder is out of date.';
  elsif v_outbox.category::text = 'payment_receipt' and not exists (
    select 1 from payments p where p.member_id = v_member.id and p.status = 'paid'
      and p.id::text = split_part(v_outbox.cycle_key, ':', 2)
  ) then
    v_reason := 'The related payment is no longer recorded as paid.';
  elsif v_template.id is null then
    v_reason := 'No active WhatsApp template is configured for this message. Switch it on under Reminders > Templates.';
  elsif v_outbox.scheduled_at < now() - interval '7 days' then
    v_reason := 'Not sent within 7 days; the message is out of date.';
  end if;

  if v_reason is not null then
    return jsonb_build_object('eligible', false, 'reason', v_reason, 'text', null, 'to_e164', v_member.phone);
  end if;

  v_portal := nullif(rtrim(coalesce(v_gym.settings ->> 'portal_url', ''), '/'), '');
  v_vars := jsonb_build_object(
    'member_name', coalesce(v_member.full_name, ''),
    'member_code', coalesce(v_member.member_code, ''),
    'gym_name', coalesce(v_gym.display_name, ''),
    'gym_phone', coalesce(v_gym.settings ->> 'support_phone', v_gym.phone, ''),
    'gym_email', coalesce(v_gym.settings ->> 'support_email', v_gym.email, ''),
    'gym_address', concat_ws(', ', v_gym.address_line1, v_gym.address_line2, v_gym.city),
    'plan_name', coalesce(v_membership.plan_name_snapshot, ''),
    'due_date', coalesce(to_char(coalesce(v_outbox.anchor_date, v_membership.due_date), 'DD Mon YYYY'), ''),
    'expiry_date', coalesce(to_char(v_membership.end_date, 'DD Mon YYYY'), ''),
    'balance', format_inr(v_balance),
    'amount_paid', format_inr(v_payment.amount_minor),
    'payment_mode', coalesce(v_payment.mode::text, ''),
    'invoice_no', coalesce(v_invoice.invoice_no, ''),
    'receipt_no', coalesce(v_payment.receipt_no, ''),
    'invoice_total', format_inr(v_invoice.total_minor),
    'invoice_link', case when v_portal is null then '' else v_portal || '/member/payments' end,
    'renewal_contact', coalesce(nullif(v_gym.settings ->> 'renewal_contact', ''), v_gym.settings ->> 'support_phone', v_gym.phone, ''),
    'outstanding_amount', format_inr(v_balance),
    'payment_amount', format_inr(v_payment.amount_minor),
    'support_phone', coalesce(v_gym.settings ->> 'support_phone', v_gym.phone, ''),
    'support_email', coalesce(v_gym.settings ->> 'support_email', v_gym.email, '')
  );
  v_text := trim(whatsapp_render_template(v_template.body, v_vars));
  v_unknown := substring(v_text from '\{\{\s*[A-Za-z_]+\s*\}\}');
  if v_unknown is not null then
    return jsonb_build_object('eligible', false, 'to_e164', v_member.phone, 'text', null,
      'reason', 'The WhatsApp template contains an unknown placeholder ' || v_unknown || '. Fix the template and queue it again.');
  end if;
  if v_text = '' then
    return jsonb_build_object('eligible', false, 'reason', 'The WhatsApp template is empty.', 'text', null, 'to_e164', v_member.phone);
  end if;
  return jsonb_build_object('eligible', true, 'reason', null, 'text', left(v_text, 4000), 'to_e164', v_member.phone);
end;
$$;

-- Moves one WhatsApp row (scheduled or ready_manual) into the own-number
-- queue, refreshing its text, or cancels it with the reason. Returns the new
-- status as text.
create or replace function whatsapp_manual_apply(p_outbox_id uuid)
returns text
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_outbox notification_outbox;
  v_eval jsonb;
begin
  select * into v_outbox from notification_outbox where id = p_outbox_id for update;
  if v_outbox.id is null or v_outbox.channel <> 'whatsapp' then return null; end if;
  if v_outbox.status::text not in ('scheduled', 'ready_manual') then return v_outbox.status::text; end if;
  v_eval := whatsapp_manual_eval(p_outbox_id);
  if not coalesce((v_eval ->> 'eligible')::boolean, false) then
    update notification_outbox
    set status = 'cancelled', cancelled_at = now(), failure_kind = 'suppressed',
        cancel_reason = left(coalesce(v_eval ->> 'reason', 'No longer eligible.'), 500),
        manual_outcome = 'auto_cancelled', provider = 'own_whatsapp', locked_at = null, locked_by = null
    where id = p_outbox_id;
    return 'cancelled';
  end if;
  update notification_outbox
  set status = 'ready_manual', provider = 'own_whatsapp', rendered_text = v_eval ->> 'text',
      ready_at = coalesce(ready_at, now()), locked_at = null, locked_by = null
  where id = p_outbox_id
    and (status::text <> 'ready_manual' or rendered_text is distinct from v_eval ->> 'text' or provider is distinct from 'own_whatsapp');
  return 'ready_manual';
end;
$$;

-- Routes 'scheduled' WhatsApp rows by the gym's mode and re-checks rows that
-- are waiting in the own-number queue. p_gym_id null = every gym (service).
create or replace function whatsapp_manual_sweep(p_gym_id uuid, p_recheck boolean default true)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_row record;
  v_status text;
  v_ready integer := 0;
  v_cancelled integer := 0;
  v_suppressed integer := 0;
begin
  for v_row in
    select o.id, whatsapp_mode_for(o.gym_id) as mode
    from notification_outbox o
    where o.channel = 'whatsapp' and o.status = 'scheduled'
      and (p_gym_id is null or o.gym_id = p_gym_id)
      and whatsapp_mode_for(o.gym_id) <> 'cloud_api'
    order by o.scheduled_at
  loop
    if v_row.mode = 'disabled' then
      update notification_outbox
      set status = 'suppressed', failure_kind = 'suppressed', cancelled_at = now(),
          cancel_reason = 'WhatsApp messages are turned off in Settings.'
      where id = v_row.id and status = 'scheduled';
      v_suppressed := v_suppressed + 1;
    else
      v_status := whatsapp_manual_apply(v_row.id);
      if v_status = 'ready_manual' then v_ready := v_ready + 1; else v_cancelled := v_cancelled + 1; end if;
    end if;
  end loop;

  if p_recheck then
    for v_row in
      select o.id from notification_outbox o
      where o.provider = 'own_whatsapp' and o.status::text = 'ready_manual'
        and (p_gym_id is null or o.gym_id = p_gym_id)
    loop
      if whatsapp_manual_apply(v_row.id) = 'cancelled' then v_cancelled := v_cancelled + 1; end if;
    end loop;
  end if;
  return jsonb_build_object('ready', v_ready, 'cancelled', v_cancelled, 'suppressed', v_suppressed);
end;
$$;

-- Queue-time routing: every new WhatsApp outbox row (reminder scheduler,
-- welcome, receipts, renewal notices, UPI payment messages) follows the mode.
create or replace function notification_outbox_whatsapp_route()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_mode text;
begin
  if new.channel <> 'whatsapp' or new.status::text <> 'scheduled' then return null; end if;
  v_mode := whatsapp_mode_for(new.gym_id);
  if v_mode = 'cloud_api' then return null; end if;
  if v_mode = 'disabled' then
    update notification_outbox
    set status = 'suppressed', failure_kind = 'suppressed', cancelled_at = now(),
        cancel_reason = 'WhatsApp messages are turned off in Settings.'
    where id = new.id;
  else
    perform whatsapp_manual_apply(new.id);
  end if;
  return null;
end;
$$;
drop trigger if exists notification_outbox_whatsapp_route on notification_outbox;
create trigger notification_outbox_whatsapp_route after insert on notification_outbox
  for each row execute function notification_outbox_whatsapp_route();

-- Payment re-check: when an invoice is settled or cancelled, fee reminders
-- waiting in the own-number queue are re-evaluated (and cancelled).
create or replace function invoice_whatsapp_queue_recheck()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_id uuid;
begin
  for v_id in
    select o.id from notification_outbox o
    where o.membership_id = new.membership_id and o.provider = 'own_whatsapp' and o.status::text = 'ready_manual'
  loop
    perform whatsapp_manual_apply(v_id);
  end loop;
  return null;
end;
$$;
drop trigger if exists invoices_whatsapp_queue_recheck on invoices;
create trigger invoices_whatsapp_queue_recheck after update of balance_minor, status on invoices
  for each row when (new.balance_minor = 0 or new.status <> 'finalised')
  execute function invoice_whatsapp_queue_recheck();

-- The dispatcher claims through this wrapper: WhatsApp rows queued while the
-- gym was in cloud_api mode and later switched to own_click / disabled are
-- moved to the queue / suppressed first, so they are never sent by the API.
do $$
begin
  if not exists (select 1 from pg_proc where proname = 'notification_claim_due_base' and pronamespace = 'public'::regnamespace) then
    alter function notification_claim_due(integer) rename to notification_claim_due_base;
  end if;
end;
$$;
revoke all on function notification_claim_due_base(integer) from public, anon, authenticated;

create or replace function notification_claim_due(p_limit integer default 20)
returns setof notification_outbox
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if not is_service_role() then perform app_error('FORBIDDEN', 'Only the reminder worker can claim notifications.'); end if;
  perform whatsapp_manual_sweep(null, false);
  return query select * from notification_claim_due_base(p_limit);
end;
$$;

-- Dispatcher safety net: a claimed WhatsApp row whose gym is not in
-- cloud_api mode is handed back (queue or suppression) instead of being sent.
create or replace function whatsapp_outbox_return_to_queue(p_outbox_id uuid)
returns text
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_outbox notification_outbox;
  v_mode text;
begin
  if not is_service_role() then perform app_error('FORBIDDEN', 'Only the notification worker can return messages to the queue.'); end if;
  select * into v_outbox from notification_outbox where id = p_outbox_id for update;
  if v_outbox.id is null then perform app_error('NOT_FOUND', 'Notification not found.'); end if;
  if v_outbox.channel <> 'whatsapp' or v_outbox.status <> 'processing' then
    perform app_error('CONFLICT', 'Only a claimed WhatsApp message can be returned to the queue.');
  end if;
  v_mode := whatsapp_mode_for(v_outbox.gym_id);
  if v_mode = 'cloud_api' then perform app_error('CONFLICT', 'This gym sends WhatsApp through the Cloud API.'); end if;
  update notification_outbox set status = 'scheduled', locked_at = null, locked_by = null where id = p_outbox_id;
  if v_mode = 'disabled' then
    update notification_outbox
    set status = 'suppressed', failure_kind = 'suppressed', cancelled_at = now(),
        cancel_reason = 'WhatsApp messages are turned off in Settings.'
    where id = p_outbox_id;
    return 'suppressed';
  end if;
  return whatsapp_manual_apply(p_outbox_id);
end;
$$;

-- ---------------------------------------------------------------------------
-- Permissions: same body as section 10.1 (coupons) with send_whatsapp added
-- to the whitelist so it is grantable to staff.
-- ---------------------------------------------------------------------------
create or replace function user_role_update_permissions(p_user_id uuid, p_permissions jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_row user_roles;
  v_key text;
  v_clean jsonb := '{}'::jsonb;
  v_allowed text[] := array['health_access', 'export_reports', 'manage_payments', 'reverse_payments',
                            'manage_staff', 'manage_settings', 'manage_roles',
                            'manage_coupons', 'verify_upi_payments', 'import_data', 'send_whatsapp'];
  v_other_admins integer;
begin
  perform assert_admin();
  if jsonb_typeof(p_permissions) <> 'object' then perform app_error('VALIDATION', 'Permissions must be an object.'); end if;
  select * into v_row from user_roles where user_id = p_user_id and gym_id = current_gym_id() for update;
  if v_row.user_id is null then perform app_error('NOT_FOUND', 'Account not found.'); end if;
  if v_row.role = 'member' then perform app_error('VALIDATION', 'Member accounts do not have staff permissions.'); end if;
  for v_key in select jsonb_object_keys(p_permissions) loop
    if not (v_key = any (v_allowed)) then perform app_error('VALIDATION', 'Unknown permission: ' || v_key); end if;
    if jsonb_typeof(p_permissions -> v_key) <> 'boolean' then perform app_error('VALIDATION', 'Permission values must be true or false.'); end if;
    v_clean := v_clean || jsonb_build_object(v_key, p_permissions -> v_key);
  end loop;
  if v_row.role = 'staff' and (coalesce((v_clean ->> 'manage_roles')::boolean, false) or coalesce((v_clean ->> 'manage_settings')::boolean, false)) then
    perform app_error('VALIDATION', 'Staff accounts cannot manage roles or settings.');
  end if;
  if p_user_id = auth.uid() and (v_clean ->> 'manage_roles') = 'false' then
    select count(*) into v_other_admins from user_roles ur join profiles p on p.id = ur.user_id
      where ur.gym_id = current_gym_id() and ur.role = 'admin' and p.account_status = 'active' and ur.user_id <> p_user_id
        and coalesce((ur.permissions ->> 'manage_roles')::boolean, true);
    if v_other_admins = 0 then perform app_error('CONFLICT', 'Another administrator must be able to manage roles first.'); end if;
  end if;
  update user_roles set permissions = permissions || v_clean, assigned_by = auth.uid(), assigned_at = now()
  where user_id = p_user_id returning * into v_row;
  return jsonb_build_object('user_id', v_row.user_id, 'role', v_row.role, 'permissions', v_row.permissions);
end;
$$;

-- ---------------------------------------------------------------------------
-- WhatsApp queue RPCs (admin + staff with send_whatsapp)
-- ---------------------------------------------------------------------------

-- p_filters: {group: 'all'|'today'|'overdue', category, search, page, page_size}
-- Returns {rows, total, page, page_size, counts: {today, overdue, total}, mode, own_number}.
create or replace function whatsapp_queue_list(p_filters jsonb default '{}'::jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_gym uuid := current_gym_id();
  v_today date := business_today();
  v_group text := coalesce(nullif(p_filters ->> 'group', ''), 'all');
  v_category text := coalesce(nullif(p_filters ->> 'category', ''), 'all');
  v_search text := lower(trim(coalesce(p_filters ->> 'search', '')));
  v_page integer := greatest(1, coalesce((p_filters ->> 'page')::integer, 1));
  v_page_size integer := least(100, greatest(1, coalesce((p_filters ->> 'page_size')::integer, 50)));
  v_rows jsonb;
  v_total integer;
  v_today_count integer;
  v_overdue_count integer;
  v_settings jsonb;
begin
  perform assert_can_send_whatsapp();
  if v_group not in ('all', 'today', 'overdue') then perform app_error('VALIDATION', 'Unknown queue group.'); end if;
  perform whatsapp_manual_sweep(v_gym, true);
  select settings into v_settings from gyms where id = v_gym;

  select count(*) filter (where (o.scheduled_at at time zone 'Asia/Kolkata')::date >= v_today),
         count(*) filter (where (o.scheduled_at at time zone 'Asia/Kolkata')::date < v_today)
    into v_today_count, v_overdue_count
  from notification_outbox o
  where o.gym_id = v_gym and o.provider = 'own_whatsapp' and o.status::text = 'ready_manual';

  with base as (
    select o.id, o.member_id, o.membership_id, o.category, o.anchor_date, o.scheduled_at, o.ready_at,
      o.rendered_text, o.created_at, m.full_name, m.member_code, m.phone,
      case when (o.scheduled_at at time zone 'Asia/Kolkata')::date < v_today then 'overdue' else 'today' end as grp
    from notification_outbox o join members m on m.id = o.member_id
    where o.gym_id = v_gym and o.provider = 'own_whatsapp' and o.status::text = 'ready_manual'
      and (v_category = 'all' or o.category::text = v_category)
      and (v_search = '' or lower(m.full_name) like '%' || v_search || '%'
           or lower(m.member_code) like '%' || v_search || '%'
           or m.phone like '%' || v_search || '%')
  ), filtered as (
    select b.*, row_number() over (order by case when b.grp = 'overdue' then 0 else 1 end, b.scheduled_at, b.id) as rn
    from base b where v_group = 'all' or b.grp = v_group
  )
  select (select count(*)::integer from filtered),
    coalesce((select jsonb_agg(jsonb_build_object(
      'id', f.id, 'member_id', f.member_id, 'member_name', f.full_name, 'member_code', f.member_code,
      'phone', f.phone, 'membership_id', f.membership_id, 'category', f.category,
      'anchor_date', f.anchor_date, 'scheduled_at', f.scheduled_at, 'ready_at', f.ready_at,
      'group', f.grp, 'text', f.rendered_text, 'created_at', f.created_at
    ) order by f.rn) from filtered f
      where f.rn > (v_page - 1) * v_page_size and f.rn <= v_page * v_page_size), '[]'::jsonb)
  into v_total, v_rows;

  return jsonb_build_object(
    'rows', v_rows, 'total', v_total, 'page', v_page, 'page_size', v_page_size,
    'counts', jsonb_build_object('today', v_today_count, 'overdue', v_overdue_count, 'total', v_today_count + v_overdue_count),
    'mode', whatsapp_mode_for(v_gym),
    'own_number', nullif(v_settings ->> 'whatsapp_own_number', '')
  );
end;
$$;

-- Cheap counters for the admin dashboard / staff home (no re-check).
-- Never raises for staff without the permission: returns can_send = false.
create or replace function whatsapp_queue_counts()
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_gym uuid := current_gym_id();
  v_today date := business_today();
  v_today_count integer := 0;
  v_overdue_count integer := 0;
  v_can boolean := can_send_whatsapp();
begin
  if not (is_admin() or is_staff()) then
    perform app_error('FORBIDDEN', 'You do not have permission to view the WhatsApp queue.');
  end if;
  if v_can then
    select count(*) filter (where (o.scheduled_at at time zone 'Asia/Kolkata')::date >= v_today),
           count(*) filter (where (o.scheduled_at at time zone 'Asia/Kolkata')::date < v_today)
      into v_today_count, v_overdue_count
    from notification_outbox o
    where o.gym_id = v_gym and o.provider = 'own_whatsapp' and o.status::text = 'ready_manual';
  end if;
  return jsonb_build_object('can_send', v_can, 'mode', whatsapp_mode_for(v_gym),
    'today', v_today_count, 'overdue', v_overdue_count, 'total', v_today_count + v_overdue_count);
end;
$$;

-- Records that the message was sent from the gym's own WhatsApp. Re-checks
-- eligibility first: a row that is no longer eligible is cancelled with the
-- reason and {status: 'cancelled', reason} is returned (not an error).
create or replace function whatsapp_queue_mark_sent(p_outbox_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_outbox notification_outbox;
  v_eval jsonb;
begin
  perform assert_can_send_whatsapp();
  select * into v_outbox from notification_outbox
    where id = p_outbox_id and gym_id = current_gym_id() for update;
  if v_outbox.id is null or v_outbox.channel <> 'whatsapp' then perform app_error('NOT_FOUND', 'Message not found in the WhatsApp queue.'); end if;
  if v_outbox.manual_outcome = 'sent' then perform app_error('CONFLICT', 'This message is already marked as sent.'); end if;
  if v_outbox.status::text <> 'ready_manual' then
    perform app_error('CONFLICT', 'This message is no longer waiting in the WhatsApp queue.');
  end if;
  v_eval := whatsapp_manual_eval(p_outbox_id);
  if not coalesce((v_eval ->> 'eligible')::boolean, false) then
    update notification_outbox
    set status = 'cancelled', cancelled_at = now(), failure_kind = 'suppressed',
        cancel_reason = left(coalesce(v_eval ->> 'reason', 'No longer eligible.'), 500),
        manual_outcome = 'auto_cancelled', handled_by = auth.uid(), handled_at = now()
    where id = p_outbox_id returning * into v_outbox;
    perform write_audit('whatsapp.auto_cancelled', 'notification_outbox', p_outbox_id, v_outbox.cancel_reason,
      jsonb_build_object('category', v_outbox.category, 'member_id', v_outbox.member_id, 'at', 'mark_sent'));
    return jsonb_build_object('id', v_outbox.id, 'status', 'cancelled', 'reason', v_outbox.cancel_reason);
  end if;
  update notification_outbox
  set status = 'sent', sent_at = now(), attempts = attempts + 1, manual_outcome = 'sent',
      handled_by = auth.uid(), handled_at = now(), last_error = null, last_error_code = null, failure_kind = null
  where id = p_outbox_id returning * into v_outbox;
  insert into notification_attempts (outbox_id, provider, attempt_number, result)
  values (p_outbox_id, 'own_whatsapp', v_outbox.attempts, 'sent');
  perform write_audit('whatsapp.manual_sent', 'notification_outbox', p_outbox_id, null,
    jsonb_build_object('category', v_outbox.category, 'member_id', v_outbox.member_id));
  return jsonb_build_object('id', v_outbox.id, 'status', 'sent', 'sent_at', v_outbox.sent_at, 'reason', null);
end;
$$;

create or replace function whatsapp_queue_skip(p_outbox_id uuid, p_reason text)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_outbox notification_outbox;
  v_reason text := trim(coalesce(p_reason, ''));
begin
  perform assert_can_send_whatsapp();
  if length(v_reason) < 3 then perform app_error('VALIDATION', 'Give a short reason for skipping this message.'); end if;
  if length(v_reason) > 300 then perform app_error('VALIDATION', 'Keep the reason under 300 characters.'); end if;
  select * into v_outbox from notification_outbox
    where id = p_outbox_id and gym_id = current_gym_id() for update;
  if v_outbox.id is null or v_outbox.channel <> 'whatsapp' then perform app_error('NOT_FOUND', 'Message not found in the WhatsApp queue.'); end if;
  if v_outbox.status::text <> 'ready_manual' then
    perform app_error('CONFLICT', 'This message is no longer waiting in the WhatsApp queue.');
  end if;
  update notification_outbox
  set status = 'cancelled', cancelled_at = now(), cancel_reason = 'Skipped: ' || v_reason,
      manual_outcome = 'skipped', handled_by = auth.uid(), handled_at = now()
  where id = p_outbox_id returning * into v_outbox;
  perform write_audit('whatsapp.manual_skipped', 'notification_outbox', p_outbox_id, v_reason,
    jsonb_build_object('category', v_outbox.category, 'member_id', v_outbox.member_id));
  return jsonb_build_object('id', v_outbox.id, 'status', 'cancelled', 'reason', v_outbox.cancel_reason);
end;
$$;

-- ---------------------------------------------------------------------------
-- Invoice share links
-- ---------------------------------------------------------------------------
create table if not exists invoice_share_links (
  id uuid primary key default gen_random_uuid(),
  gym_id uuid not null references gyms (id) on delete restrict,
  invoice_id uuid not null references invoices (id) on delete restrict,
  token_hash text not null unique check (token_hash ~ '^[0-9a-f]{64}$'),
  created_by uuid references profiles (id) on delete set null,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  revoked_at timestamptz,
  revoked_by uuid references profiles (id) on delete set null,
  revoke_reason text,
  last_accessed_at timestamptz,
  access_count integer not null default 0 check (access_count >= 0),
  rl_window_start timestamptz,
  rl_count integer not null default 0 check (rl_count >= 0),
  check (expires_at > created_at)
);
create index if not exists invoice_share_links_invoice_idx on invoice_share_links (invoice_id, created_at desc);
create index if not exists invoice_share_links_gym_idx on invoice_share_links (gym_id, created_at desc);

alter table invoice_share_links enable row level security;
revoke all on invoice_share_links from anon, authenticated;
grant all on invoice_share_links to service_role;

create or replace function invoice_share_token_hash(p_token text)
returns text
language sql
immutable
as $$
  select encode(sha256(convert_to(coalesce(p_token, ''), 'UTF8')), 'hex');
$$;

-- Issues a link (internal). Token: 48 random bytes (three v4 UUIDs from the
-- server's strong RNG), base64url, 64 characters. Only the hash is stored.
create or replace function invoice_share_link_issue(p_invoice invoices, p_days integer)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_token text;
  v_link invoice_share_links;
  v_days integer;
begin
  v_days := coalesce(p_days,
    (select case when jsonb_typeof(g.settings -> 'invoice_link_days') = 'number'
                 then (g.settings ->> 'invoice_link_days')::numeric::integer end
     from gyms g where g.id = p_invoice.gym_id),
    30);
  if v_days < 1 or v_days > 365 then perform app_error('VALIDATION', 'Link validity must be between 1 and 365 days.'); end if;
  v_token := translate(encode(
    decode(replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', '')
      || replace(gen_random_uuid()::text, '-', ''), 'hex'), 'base64'), E'+/=\n', '-_');
  insert into invoice_share_links (gym_id, invoice_id, token_hash, created_by, expires_at)
  values (p_invoice.gym_id, p_invoice.id, invoice_share_token_hash(v_token), auth.uid(), now() + make_interval(days => v_days))
  returning * into v_link;
  perform write_audit('invoice.share_link_created', 'invoice', p_invoice.id, null,
    jsonb_build_object('link_id', v_link.id, 'invoice_no', p_invoice.invoice_no, 'expires_at', v_link.expires_at));
  return jsonb_build_object('id', v_link.id, 'token', v_token, 'url_path', '/i/' || v_token, 'expires_at', v_link.expires_at);
end;
$$;

create or replace function invoice_share_invoice_for_admin(p_invoice_id uuid)
returns invoices
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_invoice invoices;
begin
  perform assert_admin();
  select * into v_invoice from invoices where id = p_invoice_id and gym_id = current_gym_id();
  if v_invoice.id is null then perform app_error('NOT_FOUND', 'Invoice not found.'); end if;
  if v_invoice.status = 'cancelled' then perform app_error('CONFLICT', 'This invoice was cancelled and cannot be shared.'); end if;
  if v_invoice.status = 'draft' then perform app_error('CONFLICT', 'Only issued invoices can be shared.'); end if;
  return v_invoice;
end;
$$;

-- Admin (staff cannot view invoices). p_days null = settings invoice_link_days or 30.
create or replace function invoice_share_link_create(p_invoice_id uuid, p_days integer default null)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  return invoice_share_link_issue(invoice_share_invoice_for_admin(p_invoice_id), p_days);
end;
$$;

create or replace function invoice_share_link_revoke(p_link_id uuid, p_reason text default null)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_link invoice_share_links;
begin
  perform assert_admin();
  select * into v_link from invoice_share_links where id = p_link_id and gym_id = current_gym_id() for update;
  if v_link.id is null then perform app_error('NOT_FOUND', 'Share link not found.'); end if;
  if v_link.revoked_at is null then
    update invoice_share_links set revoked_at = now(), revoked_by = auth.uid(),
      revoke_reason = nullif(left(trim(coalesce(p_reason, '')), 300), '')
    where id = p_link_id returning * into v_link;
    perform write_audit('invoice.share_link_revoked', 'invoice', v_link.invoice_id, v_link.revoke_reason,
      jsonb_build_object('link_id', v_link.id));
  end if;
  return jsonb_build_object('id', v_link.id, 'invoice_id', v_link.invoice_id, 'revoked_at', v_link.revoked_at);
end;
$$;

create or replace function invoice_share_links_list(p_invoice_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
begin
  perform assert_admin();
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', l.id, 'invoice_id', l.invoice_id, 'created_at', l.created_at, 'created_by_name', p.display_name,
      'expires_at', l.expires_at, 'revoked_at', l.revoked_at, 'last_accessed_at', l.last_accessed_at,
      'access_count', l.access_count,
      'active', l.revoked_at is null and l.expires_at > now()
    ) order by l.created_at desc)
    from invoice_share_links l left join profiles p on p.id = l.created_by
    where l.invoice_id = p_invoice_id and l.gym_id = current_gym_id()
  ), '[]'::jsonb);
end;
$$;

-- Polite message + fresh secure link for "Share on WhatsApp".
-- p_base_url is used only when settings.portal_url is not set (web origin).
create or replace function whatsapp_message_for_invoice(p_invoice_id uuid, p_base_url text default null)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_invoice invoices;
  v_member members;
  v_gym gyms;
  v_prefs notification_preferences;
  v_link jsonb;
  v_base text;
  v_url text;
  v_first text;
  v_text text;
  v_status text;
begin
  perform assert_can_send_whatsapp();
  v_invoice := invoice_share_invoice_for_admin(p_invoice_id);
  select * into v_member from members where id = v_invoice.member_id;
  select * into v_gym from gyms where id = v_invoice.gym_id;
  select * into v_prefs from notification_preferences where member_id = v_member.id;
  v_base := nullif(rtrim(coalesce(v_gym.settings ->> 'portal_url', ''), '/'), '');
  if v_base is null then
    v_base := nullif(rtrim(trim(coalesce(p_base_url, '')), '/'), '');
    if v_base is not null and v_base !~ '^https?://[A-Za-z0-9.-]+(:[0-9]{1,5})?$' then v_base := null; end if;
  end if;
  if v_base is null then
    perform app_error('VALIDATION', 'Set the app address (portal URL) in Settings so invoice links can be shared.');
  end if;
  v_link := invoice_share_link_issue(v_invoice, null);
  v_url := v_base || (v_link ->> 'url_path');
  v_first := split_part(trim(coalesce(v_member.full_name, v_invoice.member_name_snapshot)), ' ', 1);
  v_status := case when v_invoice.balance_minor > 0
    then 'Balance due: ' || format_inr(v_invoice.balance_minor) || ' by ' || to_char(v_invoice.due_date, 'DD Mon YYYY') || '.'
    else 'Paid in full. Thank you!' end;
  v_text := 'Hello ' || v_first || ', thank you for being a member of ' || v_gym.display_name || '.' || E'\n'
    || 'Your invoice ' || v_invoice.invoice_no || ' for ' || v_invoice.plan_name_snapshot
    || ' (' || format_inr(v_invoice.total_minor) || ') is ready. ' || v_status || E'\n'
    || 'View or download it here: ' || v_url || E'\n'
    || 'This secure link works until ' || to_char((v_link ->> 'expires_at')::timestamptz at time zone 'Asia/Kolkata', 'DD Mon YYYY') || '.' || E'\n'
    || '- ' || v_gym.display_name;
  return jsonb_build_object(
    'to_e164', coalesce(v_member.phone, v_invoice.member_phone_snapshot),
    'text', v_text,
    'url', v_url,
    'link_id', v_link ->> 'id',
    'expires_at', v_link ->> 'expires_at',
    'whatsapp_opted_out', coalesce(not v_prefs.whatsapp_enabled, false),
    'own_number', nullif(v_gym.settings ->> 'whatsapp_own_number', '')
  );
end;
$$;

-- Public (anon) invoice view for /i/<token>. Same NOT_FOUND for unknown,
-- expired and revoked links. At most 30 reads per link per hour.
create or replace function invoice_public_get(p_token text)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_link invoice_share_links;
  v_invoice invoices;
  v_member members;
  v_gym gyms;
  v_payments jsonb;
begin
  if coalesce(p_token, '') !~ '^[A-Za-z0-9_-]{43,128}$' then
    perform app_error('NOT_FOUND', 'This invoice link is invalid or has expired. Ask the gym for a new link.');
  end if;
  select * into v_link from invoice_share_links where token_hash = invoice_share_token_hash(p_token) for update;
  if v_link.id is null or v_link.revoked_at is not null or v_link.expires_at <= now() then
    perform app_error('NOT_FOUND', 'This invoice link is invalid or has expired. Ask the gym for a new link.');
  end if;
  if v_link.rl_window_start is null or v_link.rl_window_start < now() - interval '1 hour' then
    update invoice_share_links set rl_window_start = now(), rl_count = 1,
      access_count = access_count + 1, last_accessed_at = now()
    where id = v_link.id;
  else
    if v_link.rl_count >= 30 then
      perform app_error('RATE_LIMITED', 'This link has been opened too many times. Try again in an hour.');
    end if;
    update invoice_share_links set rl_count = rl_count + 1,
      access_count = access_count + 1, last_accessed_at = now()
    where id = v_link.id;
  end if;

  select * into v_invoice from invoices where id = v_link.invoice_id and gym_id = v_link.gym_id;
  if v_invoice.id is null or v_invoice.status = 'draft' then
    perform app_error('NOT_FOUND', 'This invoice link is invalid or has expired. Ask the gym for a new link.');
  end if;
  select * into v_member from members where id = v_invoice.member_id;
  select * into v_gym from gyms where id = v_invoice.gym_id;
  select coalesce(jsonb_agg(jsonb_build_object(
      'receipt_no', p.receipt_no, 'received_at', p.received_at, 'mode', p.mode,
      'amount_minor', p.amount_minor, 'status', p.status
    ) order by p.received_at), '[]'::jsonb)
    into v_payments
  from payments p where p.invoice_id = v_invoice.id and p.status in ('paid', 'reversed', 'disputed', 'adjusted');

  return jsonb_build_object(
    'gym', jsonb_build_object(
      'display_name', v_gym.display_name, 'legal_name', v_gym.legal_name,
      'address_line1', v_gym.address_line1, 'address_line2', v_gym.address_line2,
      'city', v_gym.city, 'state', v_gym.state, 'postal_code', v_gym.postal_code, 'country', v_gym.country,
      'phone', coalesce(nullif(v_gym.settings ->> 'support_phone', ''), v_gym.phone),
      'email', coalesce(nullif(v_gym.settings ->> 'support_email', ''), v_gym.email),
      'gst_enabled', v_gym.gst_enabled,
      'gstin', case when v_gym.gst_enabled then v_gym.gstin end
    ),
    'invoice', jsonb_build_object(
      'invoice_no', v_invoice.invoice_no, 'financial_year', v_invoice.financial_year,
      'invoice_date', v_invoice.invoice_date, 'status', v_invoice.status,
      'plan_name_snapshot', v_invoice.plan_name_snapshot,
      'service_period_start', v_invoice.service_period_start, 'service_period_end', v_invoice.service_period_end,
      'taxable_minor', v_invoice.taxable_minor, 'discount_minor', v_invoice.discount_minor,
      'tax_rate_bps', v_invoice.tax_rate_bps, 'tax_minor', v_invoice.tax_minor,
      'total_minor', v_invoice.total_minor, 'amount_paid_minor', v_invoice.amount_paid_minor,
      'balance_minor', v_invoice.balance_minor, 'due_date', v_invoice.due_date,
      'cancelled_at', v_invoice.cancelled_at,
      'cancellation_reason', case when v_invoice.status = 'cancelled' then v_invoice.cancellation_reason end
    ),
    'member', jsonb_build_object('full_name', v_invoice.member_name_snapshot, 'member_code', v_member.member_code),
    'payments', v_payments,
    'link', jsonb_build_object('expires_at', v_link.expires_at)
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- Grants
-- ---------------------------------------------------------------------------
revoke all on function whatsapp_mode_for(uuid) from public, anon, authenticated;
revoke all on function can_send_whatsapp() from public, anon;
revoke all on function assert_can_send_whatsapp() from public, anon, authenticated;
revoke all on function whatsapp_render_template(text, jsonb) from public, anon, authenticated;
revoke all on function whatsapp_manual_eval(uuid) from public, anon, authenticated;
revoke all on function whatsapp_manual_apply(uuid) from public, anon, authenticated;
revoke all on function whatsapp_manual_sweep(uuid, boolean) from public, anon, authenticated;
revoke all on function notification_outbox_whatsapp_route() from public, anon, authenticated;
revoke all on function invoice_whatsapp_queue_recheck() from public, anon, authenticated;
revoke all on function notification_claim_due(integer) from public, anon, authenticated;
revoke all on function whatsapp_outbox_return_to_queue(uuid) from public, anon, authenticated;
revoke all on function user_role_update_permissions(uuid, jsonb) from public, anon;
revoke all on function whatsapp_queue_list(jsonb) from public, anon;
revoke all on function whatsapp_queue_counts() from public, anon;
revoke all on function whatsapp_queue_mark_sent(uuid) from public, anon;
revoke all on function whatsapp_queue_skip(uuid, text) from public, anon;
revoke all on function invoice_share_token_hash(text) from public, anon, authenticated;
revoke all on function invoice_share_link_issue(invoices, integer) from public, anon, authenticated;
revoke all on function invoice_share_invoice_for_admin(uuid) from public, anon, authenticated;
revoke all on function invoice_share_link_create(uuid, integer) from public, anon;
revoke all on function invoice_share_link_revoke(uuid, text) from public, anon;
revoke all on function invoice_share_links_list(uuid) from public, anon;
revoke all on function whatsapp_message_for_invoice(uuid, text) from public, anon;
revoke all on function invoice_public_get(text) from public;

grant execute on function can_send_whatsapp() to authenticated;
grant execute on function user_role_update_permissions(uuid, jsonb) to authenticated;
grant execute on function whatsapp_queue_list(jsonb) to authenticated;
grant execute on function whatsapp_queue_counts() to authenticated;
grant execute on function whatsapp_queue_mark_sent(uuid) to authenticated;
grant execute on function whatsapp_queue_skip(uuid, text) to authenticated;
grant execute on function invoice_share_link_create(uuid, integer) to authenticated;
grant execute on function invoice_share_link_revoke(uuid, text) to authenticated;
grant execute on function invoice_share_links_list(uuid) to authenticated;
grant execute on function whatsapp_message_for_invoice(uuid, text) to authenticated;
grant execute on function invoice_public_get(text) to anon, authenticated;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    execute 'grant execute on function public.notification_claim_due(integer) to service_role';
    execute 'grant execute on function public.whatsapp_outbox_return_to_queue(uuid) to service_role';
    execute 'grant execute on function public.whatsapp_manual_sweep(uuid, boolean) to service_role';
  end if;
end;
$$;


-- ---------------------------------------------------------------------------
-- 10.4 Legacy data import
-- ---------------------------------------------------------------------------

-- ---------------------------------------------------------------------------
-- 10.4 Legacy data import (owner decision 3)
-- ---------------------------------------------------------------------------
-- Existing members, memberships, invoices and payments from the gym's previous
-- register can be brought in through CSV (dry-run, then commit in batches of
-- at most 500 rows) or single-row manual entry. Every imported row is flagged
-- source = 'import' and linked to an import batch that can be undone while no
-- later record depends on it.
--
-- Rules:
--  * Members are matched by normalised mobile number or member code (current
--    or legacy). A matched row is skipped, never duplicated.
--  * Imported members receive a code from the normal allocator unless the
--    file gives an unused code in the app format <prefix>-YYYY-NNNN (then the
--    member counter for that year moves past it). Any other legacy code is kept
--    in members.legacy_member_code and stays searchable/matchable.
--  * Communication consent is OFF for imported members unless the file says
--    the member agreed (explicit yes per purpose). Marketing is never imported.
--  * Imported invoices keep their original number, date and totals. They never
--    use the app's FY invoice counter; a number in the app format
--    <prefix>/YY-YY/NNNNN moves that FY counter past it so the app can never
--    issue the same number.
--  * Imported payments attach to an issued invoice (the schema requires it), so
--    the import order is members -> memberships -> invoices -> payments.
--  * Imports never queue receipts, invoice or welcome messages. Reminders for
--    imported memberships are blocked for trigger or anchor dates before the
--    import date (guard trigger on notification_outbox); current and future
--    expiries get normal reminders. Status refresh treats imported rows normally.
--  * Commit is all-or-nothing per call; any row error aborts the whole call.
-- ---------------------------------------------------------------------------

create table if not exists import_batches (
  id uuid primary key default gen_random_uuid(),
  gym_id uuid not null references gyms (id) on delete restrict,
  kind text not null check (kind in ('members', 'memberships', 'invoices', 'payments')),
  label text not null check (length(trim(label)) between 1 and 120),
  row_count integer not null default 0 check (row_count >= 0),
  inserted_count integer not null default 0 check (inserted_count >= 0),
  skipped_count integer not null default 0 check (skipped_count >= 0),
  inserted_ids jsonb not null default '[]'::jsonb,
  created_by uuid references profiles (id) on delete set null,
  created_at timestamptz not null default now(),
  undone_at timestamptz,
  undone_by uuid references profiles (id) on delete set null,
  undo_reason text
);
create index if not exists import_batches_gym_created_idx on import_batches (gym_id, created_at desc);
alter table import_batches enable row level security;
drop policy if exists import_batches_admin on import_batches;
create policy import_batches_admin on import_batches for select to authenticated
  using (gym_id = current_gym_id() and is_admin());
revoke all on import_batches from anon, authenticated;

alter table members add column if not exists source text not null default 'app'
  constraint members_source_check check (source in ('app', 'import'));
alter table members add column if not exists import_batch_id uuid references import_batches (id) on delete set null;
alter table members add column if not exists legacy_member_code text;
create unique index if not exists members_legacy_code_idx on members (gym_id, upper(legacy_member_code))
  where legacy_member_code is not null;

alter table memberships add column if not exists source text not null default 'app'
  constraint memberships_source_check check (source in ('app', 'import'));
alter table memberships add column if not exists import_batch_id uuid references import_batches (id) on delete set null;
alter table memberships add column if not exists legacy_paid_minor integer
  constraint memberships_legacy_paid_check check (legacy_paid_minor is null or legacy_paid_minor >= 0);

alter table invoices add column if not exists source text not null default 'app'
  constraint invoices_source_check check (source in ('app', 'import'));
alter table invoices add column if not exists import_batch_id uuid references import_batches (id) on delete set null;

alter table payments add column if not exists source text not null default 'app'
  constraint payments_source_check check (source in ('app', 'import'));
alter table payments add column if not exists import_batch_id uuid references import_batches (id) on delete set null;

create index if not exists members_import_batch_idx on members (import_batch_id) where import_batch_id is not null;
create index if not exists memberships_import_batch_idx on memberships (import_batch_id) where import_batch_id is not null;
create index if not exists invoices_import_batch_idx on invoices (import_batch_id) where import_batch_id is not null;
create index if not exists payments_import_batch_idx on payments (import_batch_id) where import_batch_id is not null;
create index if not exists invoices_gym_upper_no_idx on invoices (gym_id, upper(invoice_no));

-- ---------------------------------------------------------------------------
-- Internal helpers (never granted to API roles)
-- ---------------------------------------------------------------------------

-- Admin (default allowed) or staff explicitly granted import_data; active account.
-- Requires section 10.1 (has_app_permission).
create or replace function import_can()
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  -- Shared permission helper from section 10.1 (admins default true, staff false).
  select has_app_permission('import_data');
$$;

create or replace function import_assert()
returns uuid
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
begin
  if auth.uid() is null then perform app_error('UNAUTHENTICATED', 'Please sign in to continue.'); end if;
  if not import_can() then
    perform app_error('FORBIDDEN', 'You do not have permission to import data.');
  end if;
  return current_gym_id();
end;
$$;

create or replace function import_text(p_row jsonb, p_key text)
returns text
language sql
immutable
as $$
  select nullif(btrim(replace(coalesce(p_row ->> p_key, ''), chr(160), ' ')), '');
$$;

-- Accepts yyyy-mm-dd, dd/mm/yyyy, dd-mm-yyyy, dd.mm.yyyy (2-digit years = 20yy),
-- with an optional time part (Excel exports). Returns null when invalid.
create or replace function import_parse_date(p_text text)
returns date
language plpgsql
immutable
as $$
declare
  v text := btrim(coalesce(p_text, ''));
  m text[];
  y integer;
  mo integer;
  d integer;
begin
  if v = '' then return null; end if;
  v := split_part(split_part(v, 'T', 1), ' ', 1);
  if v ~ '^[0-9]{4}-[0-9]{1,2}-[0-9]{1,2}$' then
    m := regexp_match(v, '^([0-9]{4})-([0-9]{1,2})-([0-9]{1,2})$');
    y := m[1]::integer; mo := m[2]::integer; d := m[3]::integer;
  elsif v ~ '^[0-9]{1,2}[/.-][0-9]{1,2}[/.-]([0-9]{2}|[0-9]{4})$' then
    m := regexp_match(v, '^([0-9]{1,2})[/.-]([0-9]{1,2})[/.-]([0-9]{2}|[0-9]{4})$');
    d := m[1]::integer; mo := m[2]::integer; y := m[3]::integer;
    if length(m[3]) = 2 then y := 2000 + y; end if;
  else
    return null;
  end if;
  if y < 1900 or y > 2100 then return null; end if;
  return make_date(y, mo, d);
exception when others then
  return null;
end;
$$;

-- Rupee amount text ("₹1,50,000.50", "Rs. 1500", "1500") -> paise. Null when invalid.
create or replace function import_parse_amount(p_text text)
returns bigint
language plpgsql
immutable
as $$
declare
  v text := lower(btrim(coalesce(p_text, '')));
begin
  if v = '' then return null; end if;
  v := regexp_replace(v, '(₹|rs\.?|inr|,|\s|' || chr(160) || ')', '', 'g');
  if v !~ '^[0-9]{1,8}(\.[0-9]{1,2})?$' then return null; end if;
  -- Integer paise columns: anything above ₹2 crore is treated as a typo.
  if v::numeric > 20000000 then return null; end if;
  return round(v::numeric * 100)::bigint;
end;
$$;

-- yes/no style flags. Null when the text is not recognised.
create or replace function import_parse_bool(p_text text)
returns boolean
language sql
immutable
as $$
  select case
    when p_text is null or btrim(p_text) = '' then false
    when lower(btrim(p_text)) in ('yes', 'y', 'true', '1', 'agreed', 'opted in', 'on') then true
    when lower(btrim(p_text)) in ('no', 'n', 'false', '0', 'off', 'opted out') then false
    else null end;
$$;

create or replace function import_try_phone(p_text text)
returns text
language plpgsql
immutable
as $$
begin
  if p_text is null or btrim(p_text) = '' then return null; end if;
  return normalise_phone(p_text);
exception when others then
  return null;
end;
$$;

create or replace function import_try_uuid(p_text text)
returns uuid
language plpgsql
immutable
as $$
begin
  if p_text is null or btrim(p_text) = '' then return null; end if;
  return btrim(p_text)::uuid;
exception when others then
  return null;
end;
$$;

create or replace function import_regex_escape(p_text text)
returns text
language sql
immutable
as $$
  select regexp_replace(coalesce(p_text, ''), '([.^$*+?()\[\]{}|\\/-])', '\\\1', 'g');
$$;

create or replace function import_row_no(p_item jsonb, p_index integer)
returns integer
language sql
immutable
as $$
  select case when coalesce(p_item ->> 'row', '') ~ '^[0-9]{1,7}$' then (p_item ->> 'row')::integer else p_index end;
$$;

create or replace function import_inr(p_minor bigint)
returns text
language sql
immutable
as $$
  select '₹' || to_char(coalesce(p_minor, 0) / 100.0, 'FM999,999,999,990.00');
$$;

-- Resolves the member a membership/invoice/payment row refers to.
-- Returns {member_id, member_code, member_name, status} or {error}.
create or replace function import_resolve_member(p_gym uuid, p_row jsonb)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_id_text text := import_text(p_row, 'member_id');
  v_code text := upper(import_text(p_row, 'member_code'));
  v_phone_raw text := import_text(p_row, 'phone');
  v_phone text;
  v_by_code members;
  v_by_phone members;
  v_phone_count integer := 0;
  v_member members;
begin
  if v_id_text is not null then
    select * into v_member from members where id = import_try_uuid(v_id_text) and gym_id = p_gym;
    if v_member.id is null then return jsonb_build_object('error', 'Member not found.'); end if;
  else
    if v_code is null and v_phone_raw is null then
      return jsonb_build_object('error', 'Give the member code or mobile number of an existing member.');
    end if;
    if v_code is not null then
      select * into v_by_code from members
      where gym_id = p_gym and (upper(member_code) = v_code or upper(legacy_member_code) = v_code)
      order by (upper(member_code) = v_code) desc limit 1;
    end if;
    if v_phone_raw is not null then
      v_phone := import_try_phone(v_phone_raw);
      if v_phone is null then
        return jsonb_build_object('error', format('Mobile number "%s" is not a valid Indian mobile number.', v_phone_raw));
      end if;
      select count(*) into v_phone_count from members
      where gym_id = p_gym and phone = v_phone and merged_into_member_id is null;
      select * into v_by_phone from members
      where gym_id = p_gym and phone = v_phone and merged_into_member_id is null
      order by created_at limit 1;
    end if;
    if v_code is not null and v_by_code.id is null then
      return jsonb_build_object('error', format('No member with code %s. Import members first.', v_code));
    end if;
    if v_code is not null and v_phone is not null and v_by_phone.id is not null
       and v_by_code.id <> v_by_phone.id and v_by_code.phone <> v_phone then
      return jsonb_build_object('error', format('Member code %s and mobile number belong to different members.', v_code));
    end if;
    if v_code is not null then
      v_member := v_by_code;
    else
      if v_by_phone.id is null then
        return jsonb_build_object('error', format('No member with mobile number %s. Import members first.', v_phone));
      end if;
      if v_phone_count > 1 then
        return jsonb_build_object('error', 'Several members share this mobile number. Add the member code.');
      end if;
      v_member := v_by_phone;
    end if;
  end if;
  if v_member.merged_into_member_id is not null then
    return jsonb_build_object('error', format('Member %s was merged into another record. Use the kept record.', v_member.member_code));
  end if;
  return jsonb_build_object('member_id', v_member.id, 'member_code', v_member.member_code,
    'member_name', v_member.full_name, 'status', v_member.status);
end;
$$;

-- Resolves the membership of p_member a row refers to: membership_id,
-- membership_start_date, the only membership, or the one covering p_date.
create or replace function import_resolve_membership(p_member_id uuid, p_row jsonb, p_date date)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_id_text text := import_text(p_row, 'membership_id');
  v_start_text text := import_text(p_row, 'membership_start_date');
  v_start date;
  v_ms memberships;
  v_count integer;
begin
  if v_id_text is not null then
    select * into v_ms from memberships where id = import_try_uuid(v_id_text) and member_id = p_member_id;
    if v_ms.id is null then return jsonb_build_object('error', 'Membership not found for this member.'); end if;
  elsif v_start_text is not null then
    v_start := import_parse_date(v_start_text);
    if v_start is null then
      return jsonb_build_object('error', format('Membership start date "%s" is not a valid date (use dd/mm/yyyy or yyyy-mm-dd).', v_start_text));
    end if;
    select * into v_ms from memberships
    where member_id = p_member_id and start_date = v_start
    order by (status <> 'cancelled') desc, created_at desc limit 1;
    if v_ms.id is null then
      return jsonb_build_object('error', format('This member has no membership starting %s. Import memberships first.', to_char(v_start, 'DD/MM/YYYY')));
    end if;
  else
    select count(*) into v_count from memberships where member_id = p_member_id and status <> 'cancelled';
    if v_count = 0 then
      return jsonb_build_object('error', 'This member has no membership yet. Import memberships first.');
    elsif v_count = 1 then
      select * into v_ms from memberships where member_id = p_member_id and status <> 'cancelled';
    else
      select * into v_ms from memberships
      where member_id = p_member_id and status <> 'cancelled' and p_date is not null
        and p_date between start_date and end_date
      order by start_date desc limit 1;
      if v_ms.id is null then
        return jsonb_build_object('error', 'This member has several memberships. Add membership_start_date to choose one.');
      end if;
    end if;
  end if;
  return jsonb_build_object('membership_id', v_ms.id, 'start_date', v_ms.start_date, 'end_date', v_ms.end_date,
    'status', v_ms.status, 'plan_name', v_ms.plan_name_snapshot);
end;
$$;

create or replace function import_result(p_row integer, p_errors text[], p_warnings text[], p_match jsonb, p_action text)
returns jsonb
language sql
immutable
as $$
  select jsonb_build_object(
    'row', p_row,
    'ok', coalesce(cardinality(p_errors), 0) = 0,
    'errors', to_jsonb(coalesce(p_errors, '{}'::text[])),
    'warnings', to_jsonb(coalesce(p_warnings, '{}'::text[])),
    'match', p_match,
    'action', case when coalesce(cardinality(p_errors), 0) > 0 then 'error' else p_action end
  );
$$;

-- ---------------------------------------------------------------------------
-- Members
-- ---------------------------------------------------------------------------
create or replace function import_process_members(p_gym uuid, p_rows jsonb, p_commit boolean, p_batch uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_item jsonb;
  v_idx integer := 0;
  v_rowno integer;
  v_errors text[];
  v_warnings text[];
  v_match jsonb;
  v_action text;
  v_results jsonb := '[]'::jsonb;
  v_ids jsonb := '[]'::jsonb;
  v_inserted integer := 0;
  v_skipped integer := 0;
  v_error_rows integer := 0;
  v_seen_phone jsonb := '{}'::jsonb;
  v_seen_code jsonb := '{}'::jsonb;
  v_today date := business_today();
  v_prefix text;
  v_code_re text;
  v_name text;
  v_phone_raw text;
  v_phone text;
  v_email text;
  v_dob_text text;
  v_dob date;
  v_joined_text text;
  v_joined date;
  v_code text;
  v_em_name text;
  v_em_phone_raw text;
  v_em_phone text;
  v_channel text;
  v_address text;
  v_notes text;
  v_wa boolean;
  v_mail boolean;
  v_svc boolean;
  v_pay boolean;
  v_by_phone members;
  v_by_code members;
  v_parts text[];
  v_final_code text;
  v_legacy text;
  v_seq bigint;
  v_member members;
begin
  select coalesce(nullif(settings ->> 'member_id_prefix', ''), 'RG') into v_prefix from gyms where id = p_gym;
  v_code_re := '^' || import_regex_escape(upper(v_prefix)) || '-([0-9]{4})-([0-9]{4,9})$';

  for v_item in select value from jsonb_array_elements(p_rows) loop
    v_idx := v_idx + 1;
    v_rowno := import_row_no(v_item, v_idx);
    v_errors := '{}';
    v_warnings := '{}';
    v_match := null;
    v_action := 'insert';
    v_by_phone := null;
    v_by_code := null;
    v_phone := null;

    if jsonb_typeof(v_item) <> 'object' then
      v_results := v_results || jsonb_build_array(import_result(v_rowno, array['Row is not readable.'], '{}', null, 'error'));
      v_error_rows := v_error_rows + 1;
      continue;
    end if;

    v_name := import_text(v_item, 'full_name');
    if v_name is null or length(v_name) < 2 then
      v_errors := v_errors || 'Full name is required.'::text;
    elsif length(v_name) > 120 then
      v_errors := v_errors || 'Full name is longer than 120 characters.'::text;
    end if;

    v_phone_raw := import_text(v_item, 'phone');
    if v_phone_raw is null then
      v_errors := v_errors || 'Mobile number is required.'::text;
    else
      v_phone := import_try_phone(v_phone_raw);
      if v_phone is null then
        v_errors := v_errors || format('Mobile number "%s" is not a valid Indian mobile number.', v_phone_raw);
      end if;
    end if;

    v_email := lower(import_text(v_item, 'email'));
    if v_email is not null and v_email !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]{2,}$' then
      v_errors := v_errors || format('Email "%s" is not valid.', v_email);
    end if;

    v_dob_text := import_text(v_item, 'date_of_birth');
    v_dob := import_parse_date(v_dob_text);
    if v_dob_text is not null and v_dob is null then
      v_errors := v_errors || format('Date of birth "%s" is not a valid date (use dd/mm/yyyy or yyyy-mm-dd).', v_dob_text);
    elsif v_dob is not null and v_dob > v_today then
      v_errors := v_errors || 'Date of birth cannot be in the future.'::text;
    end if;

    v_joined_text := import_text(v_item, 'joined_on');
    v_joined := import_parse_date(v_joined_text);
    if v_joined_text is not null and v_joined is null then
      v_errors := v_errors || format('Joined date "%s" is not a valid date (use dd/mm/yyyy or yyyy-mm-dd).', v_joined_text);
    elsif v_joined is not null and v_joined > v_today then
      v_errors := v_errors || 'Joined date cannot be in the future.'::text;
    elsif v_joined is null then
      v_joined := v_today;
      v_warnings := v_warnings || 'Joined date missing: today will be used.'::text;
    end if;

    v_em_name := import_text(v_item, 'emergency_contact_name');
    v_em_phone_raw := import_text(v_item, 'emergency_contact_phone');
    v_em_phone := null;
    if v_em_phone_raw is not null then
      v_em_phone := import_try_phone(v_em_phone_raw);
      if v_em_phone is null then
        v_errors := v_errors || format('Emergency contact number "%s" is not a valid Indian mobile number.', v_em_phone_raw);
      end if;
    end if;
    if v_em_name is null or v_em_phone_raw is null then
      v_warnings := v_warnings || 'Emergency contact missing: recorded as "Not provided". Update the member later.'::text;
    end if;

    v_channel := lower(coalesce(import_text(v_item, 'preferred_channel'), 'whatsapp'));
    if v_channel not in ('whatsapp', 'email', 'sms', 'none') then
      v_errors := v_errors || format('Preferred channel "%s" must be whatsapp, email, sms or none.', v_channel);
    end if;

    v_wa := import_parse_bool(import_text(v_item, 'whatsapp_consent'));
    v_mail := import_parse_bool(import_text(v_item, 'email_consent'));
    v_svc := import_parse_bool(import_text(v_item, 'service_updates_consent'));
    v_pay := import_parse_bool(import_text(v_item, 'payment_reminders_consent'));
    if v_wa is null or v_mail is null or v_svc is null or v_pay is null then
      v_errors := v_errors || 'Consent columns must be yes or no (blank means no).'::text;
    elsif v_wa or v_mail or v_svc or v_pay then
      v_warnings := v_warnings || 'Consent marked yes: import this only if the member actually agreed.'::text;
      if v_mail and v_email is null then
        v_warnings := v_warnings || 'Email consent ignored: no email address.'::text;
      end if;
    end if;

    v_address := import_text(v_item, 'address');
    v_notes := import_text(v_item, 'notes');
    if v_notes is not null and length(v_notes) > 1000 then
      v_errors := v_errors || 'Notes are longer than 1000 characters.'::text;
    end if;

    v_code := upper(import_text(v_item, 'member_code'));
    if v_code is not null and length(v_code) > 40 then
      v_errors := v_errors || 'Member code is longer than 40 characters.'::text;
    end if;

    -- Duplicates inside the file.
    if v_phone is not null and v_seen_phone ? v_phone then
      v_errors := v_errors || format('Same mobile number as row %s in this file.', v_seen_phone ->> v_phone);
    end if;
    if v_code is not null and v_seen_code ? v_code then
      v_errors := v_errors || format('Same member code as row %s in this file.', v_seen_code ->> v_code);
    end if;
    if v_phone is not null and not (v_seen_phone ? v_phone) then
      v_seen_phone := v_seen_phone || jsonb_build_object(v_phone, v_rowno);
    end if;
    if v_code is not null and not (v_seen_code ? v_code) then
      v_seen_code := v_seen_code || jsonb_build_object(v_code, v_rowno);
    end if;

    -- Duplicates against the database.
    if v_phone is not null then
      select * into v_by_phone from members
      where gym_id = p_gym and phone = v_phone and merged_into_member_id is null
      order by created_at limit 1;
    end if;
    if v_code is not null then
      select * into v_by_code from members
      where gym_id = p_gym and (upper(member_code) = v_code or upper(legacy_member_code) = v_code)
      limit 1;
    end if;
    if v_by_phone.id is not null and v_by_code.id is not null and v_by_phone.id <> v_by_code.id then
      v_errors := v_errors || format('Mobile number matches %s but member code matches %s. Fix the row.',
        v_by_phone.member_code, v_by_code.member_code);
    elsif coalesce(v_by_phone.id, v_by_code.id) is not null then
      v_member := case when v_by_code.id is not null then v_by_code else v_by_phone end;
      v_action := 'skip';
      v_match := jsonb_build_object('member_id', v_member.id, 'member_code', v_member.member_code,
        'member_name', v_member.full_name, 'by', case when v_by_code.id is not null then 'member_code' else 'phone' end);
      v_warnings := v_warnings || format('Already in the app as %s (%s, matched by %s). This row will be skipped.',
        v_member.member_code, v_member.full_name, case when v_by_code.id is not null then 'member code' else 'mobile number' end);
    end if;

    if cardinality(v_errors) > 0 then
      v_error_rows := v_error_rows + 1;
    elsif v_action = 'skip' then
      v_skipped := v_skipped + 1;
    elsif p_commit then
      v_legacy := null;
      if v_code is not null and v_code ~ v_code_re then
        v_parts := regexp_match(v_code, v_code_re);
        v_final_code := v_code;
        insert into document_counters (gym_id, counter_type, period_key, last_value)
        values (p_gym, 'member', v_parts[1], v_parts[2]::bigint)
        on conflict (gym_id, counter_type, period_key)
        do update set last_value = greatest(document_counters.last_value, excluded.last_value);
      else
        v_legacy := v_code;
        loop
          v_seq := next_counter(p_gym, 'member', extract(year from v_joined)::integer::text);
          v_final_code := v_prefix || '-' || extract(year from v_joined)::integer::text || '-' || lpad(v_seq::text, 4, '0');
          exit when not exists (select 1 from members where gym_id = p_gym and upper(member_code) = upper(v_final_code));
        end loop;
      end if;

      insert into members (
        gym_id, member_code, full_name, phone, email, date_of_birth, address,
        emergency_contact_name, emergency_contact_phone, joined_on, preferred_channel,
        status, notes, created_by, updated_by, consent_wording_version,
        source, import_batch_id, legacy_member_code
      ) values (
        p_gym, v_final_code, v_name, v_phone, v_email, v_dob, v_address,
        coalesce(v_em_name, 'Not provided'), coalesce(v_em_phone, ''), v_joined, v_channel::preferred_channel,
        'enquiry', v_notes, auth.uid(), auth.uid(), 'legacy-import-v1',
        'import', p_batch, v_legacy
      ) returning * into v_member;

      insert into notification_preferences (member_id, gym_id, whatsapp_enabled, email_enabled, service_updates,
        payment_reminders, rejoining_marketing, updated_by)
      values (v_member.id, p_gym, v_wa, v_mail and v_email is not null, v_svc, v_pay, false, auth.uid());

      insert into consent_records (gym_id, subject_id, purpose, channel, choice, wording_version, source)
      values
        (p_gym, v_member.id, 'notification_channel', 'whatsapp', v_wa, 'legacy-import-v1', 'legacy_import'),
        (p_gym, v_member.id, 'notification_channel', 'email', v_mail and v_email is not null, 'legacy-import-v1', 'legacy_import'),
        (p_gym, v_member.id, 'service_updates', 'all', v_svc, 'legacy-import-v1', 'legacy_import'),
        (p_gym, v_member.id, 'payment_reminders', 'all', v_pay, 'legacy-import-v1', 'legacy_import'),
        (p_gym, v_member.id, 'rejoining_marketing', 'all', false, 'legacy-import-v1', 'legacy_import');

      perform write_audit('member.imported', 'member', v_member.id, null, jsonb_build_object(
        'batch_id', p_batch, 'member_code', v_member.member_code, 'legacy_member_code', v_legacy,
        'communication_consent', jsonb_build_object('whatsapp', v_wa, 'email', v_mail and v_email is not null,
          'service_updates', v_svc, 'payment_reminders', v_pay, 'rejoining_marketing', false)));
      v_ids := v_ids || to_jsonb(v_member.id);
      v_inserted := v_inserted + 1;
      v_match := jsonb_build_object('member_id', v_member.id, 'member_code', v_member.member_code, 'member_name', v_member.full_name);
    end if;

    if not p_commit and cardinality(v_errors) = 0 and v_action = 'insert' and v_code is not null then
      if v_code ~ v_code_re then
        v_warnings := v_warnings || format('Member code %s will be kept.', v_code);
      else
        v_warnings := v_warnings || format('Legacy code %s does not fit the app format; a new member code will be issued and %s kept as the legacy code.', v_code, v_code);
      end if;
    end if;

    v_results := v_results || jsonb_build_array(import_result(v_rowno, v_errors, v_warnings, v_match, v_action));
  end loop;

  return jsonb_build_object('results', v_results, 'ids', v_ids, 'inserted', v_inserted,
    'skipped', v_skipped, 'error_rows', v_error_rows);
end;
$$;

-- ---------------------------------------------------------------------------
-- Memberships
-- ---------------------------------------------------------------------------
create or replace function import_process_memberships(p_gym uuid, p_rows jsonb, p_commit boolean, p_batch uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_item jsonb;
  v_idx integer := 0;
  v_rowno integer;
  v_errors text[];
  v_warnings text[];
  v_match jsonb;
  v_action text;
  v_results jsonb := '[]'::jsonb;
  v_ids jsonb := '[]'::jsonb;
  v_inserted integer := 0;
  v_skipped integer := 0;
  v_error_rows integer := 0;
  v_seen jsonb := '[]'::jsonb;
  v_members uuid[] := '{}';
  v_member_id uuid;
  v_today date := business_today();
  v_expiring integer;
  v_ref jsonb;
  v_plan_text text;
  v_plan membership_plans;
  v_start_text text;
  v_start date;
  v_end_text text;
  v_end date;
  v_due_text text;
  v_due date;
  v_price_text text;
  v_price bigint;
  v_discount_text text;
  v_discount bigint;
  v_paid_text text;
  v_paid bigint;
  v_total_minor integer;
  v_tax_minor integer;
  v_disc_minor integer;
  v_notes text;
  v_existing memberships;
  v_prev jsonb;
  v_ms memberships;
begin
  select coalesce((settings ->> 'expiring_soon_days')::integer, 7) into v_expiring from gyms where id = p_gym;

  for v_item in select value from jsonb_array_elements(p_rows) loop
    v_idx := v_idx + 1;
    v_rowno := import_row_no(v_item, v_idx);
    v_errors := '{}';
    v_warnings := '{}';
    v_match := null;
    v_action := 'insert';
    v_member_id := null;
    v_plan := null;
    v_start := null;
    v_end := null;
    v_total_minor := null;
    v_tax_minor := null;
    v_disc_minor := null;
    v_existing := null;

    if jsonb_typeof(v_item) <> 'object' then
      v_results := v_results || jsonb_build_array(import_result(v_rowno, array['Row is not readable.'], '{}', null, 'error'));
      v_error_rows := v_error_rows + 1;
      continue;
    end if;

    v_ref := import_resolve_member(p_gym, v_item);
    if v_ref ? 'error' then
      v_errors := v_errors || (v_ref ->> 'error');
    else
      v_member_id := (v_ref ->> 'member_id')::uuid;
      v_match := v_ref;
      if v_ref ->> 'status' = 'cancelled' then
        v_errors := v_errors || format('Member %s is deactivated.', v_ref ->> 'member_code');
      end if;
    end if;

    v_plan_text := coalesce(import_text(v_item, 'plan_id'), import_text(v_item, 'plan'));
    if v_plan_text is null then
      v_errors := v_errors || 'Plan is required (plan name or plan id).'::text;
    else
      select * into v_plan from membership_plans
      where gym_id = p_gym and (id = import_try_uuid(v_plan_text) or lower(btrim(name)) = lower(v_plan_text))
      limit 1;
      if v_plan.id is null then
        v_errors := v_errors || format('Unknown plan "%s". Create it under Plans first or use an existing plan name.', v_plan_text);
      elsif not v_plan.is_active then
        v_warnings := v_warnings || format('Plan "%s" is inactive; the membership is still imported.', v_plan.name);
      end if;
    end if;

    v_start_text := import_text(v_item, 'start_date');
    v_start := import_parse_date(v_start_text);
    if v_start_text is null then
      v_errors := v_errors || 'Start date is required.'::text;
    elsif v_start is null then
      v_errors := v_errors || format('Start date "%s" is not a valid date (use dd/mm/yyyy or yyyy-mm-dd).', v_start_text);
    end if;

    v_end_text := import_text(v_item, 'end_date');
    v_end := import_parse_date(v_end_text);
    if v_end_text is not null and v_end is null then
      v_errors := v_errors || format('End date "%s" is not a valid date (use dd/mm/yyyy or yyyy-mm-dd).', v_end_text);
    elsif v_end_text is null and v_start is not null and v_plan.id is not null then
      v_end := membership_end_date(v_start, v_plan.duration_months, v_plan.duration_days);
      v_warnings := v_warnings || format('End date calculated from the plan: %s.', to_char(v_end, 'DD/MM/YYYY'));
    end if;
    if v_start is not null and v_end is not null and v_end < v_start then
      v_errors := v_errors || 'End date is before the start date.'::text;
    end if;

    v_due_text := import_text(v_item, 'due_date');
    v_due := import_parse_date(v_due_text);
    if v_due_text is not null and v_due is null then
      v_errors := v_errors || format('Due date "%s" is not a valid date.', v_due_text);
    elsif v_due is not null and v_start is not null and v_end is not null and (v_due < v_start or v_due > v_end) then
      v_errors := v_errors || 'Due date must fall within the membership period.'::text;
    end if;
    v_due := coalesce(v_due, v_start);

    v_price_text := import_text(v_item, 'price');
    v_price := import_parse_amount(v_price_text);
    if v_price_text is not null and v_price is null then
      v_errors := v_errors || format('Price "%s" is not a valid amount.', v_price_text);
    elsif v_price is null and v_plan.id is not null then
      v_price := v_plan.price_minor;
    end if;
    if v_price is not null and v_price <= 0 then
      v_errors := v_errors || 'Price must be more than zero.'::text;
    end if;

    v_discount_text := import_text(v_item, 'discount');
    v_discount := coalesce(import_parse_amount(v_discount_text), 0);
    if v_discount_text is not null and import_parse_amount(v_discount_text) is null then
      v_errors := v_errors || format('Discount "%s" is not a valid amount.', v_discount_text);
    elsif v_price is not null and v_discount >= v_price then
      v_errors := v_errors || 'Discount must be less than the price.'::text;
    end if;

    if v_plan.id is not null and v_price is not null and v_price > 0 and v_discount < v_price then
      select t.total_minor, t.tax_minor, t.discount_minor into v_total_minor, v_tax_minor, v_disc_minor
      from calc_invoice_totals(v_price::integer, v_discount::integer, v_plan.tax_rate_bps, v_plan.tax_inclusive) t;
    end if;

    v_paid_text := import_text(v_item, 'paid');
    v_paid := import_parse_amount(v_paid_text);
    if v_paid_text is not null and v_paid is null then
      v_errors := v_errors || format('Paid "%s" is not a valid amount.', v_paid_text);
    elsif v_paid is not null and v_total_minor is not null and v_paid > v_total_minor then
      v_errors := v_errors || format('Paid %s is more than the total %s.', import_inr(v_paid), import_inr(v_total_minor));
    elsif v_paid is not null and v_total_minor is not null and v_paid < v_total_minor then
      v_warnings := v_warnings || format('Paid %s of %s: import the invoice and payments to track the balance due.',
        import_inr(v_paid), import_inr(v_total_minor));
    end if;

    v_notes := import_text(v_item, 'notes');

    if v_member_id is not null and v_start is not null and v_end is not null and v_end >= v_start then
      -- Overlaps with earlier rows of this file.
      for v_prev in select value from jsonb_array_elements(v_seen) loop
        if (v_prev ->> 'member_id')::uuid = v_member_id
           and (v_prev ->> 'start')::date <= v_end and (v_prev ->> 'end')::date >= v_start then
          v_errors := v_errors || format('Overlaps the membership in row %s of this file.', v_prev ->> 'row');
          exit;
        end if;
      end loop;
      v_seen := v_seen || jsonb_build_array(jsonb_build_object('member_id', v_member_id, 'start', v_start, 'end', v_end, 'row', v_rowno));

      -- Overlaps with memberships already in the app.
      select * into v_existing from memberships
      where member_id = v_member_id and status <> 'cancelled' and start_date <= v_end and end_date >= v_start
      order by start_date limit 1;
      if v_existing.id is not null then
        if v_existing.start_date = v_start and v_existing.end_date = v_end and v_existing.plan_id = v_plan.id then
          v_action := 'skip';
          v_match := coalesce(v_match, '{}'::jsonb) || jsonb_build_object('membership_id', v_existing.id);
          v_warnings := v_warnings || 'This membership is already in the app. This row will be skipped.'::text;
        else
          v_errors := v_errors || format('Overlaps the existing %s membership (%s to %s).', v_existing.plan_name_snapshot,
            to_char(v_existing.start_date, 'DD/MM/YYYY'), to_char(v_existing.end_date, 'DD/MM/YYYY'));
        end if;
      end if;
    end if;

    if cardinality(v_errors) > 0 then
      v_error_rows := v_error_rows + 1;
    elsif v_action = 'skip' then
      v_skipped := v_skipped + 1;
    elsif p_commit then
      insert into memberships (
        gym_id, member_id, plan_id, plan_name_snapshot, start_date, end_date, due_date,
        price_minor, discount_minor, tax_minor, tax_rate_bps, tax_inclusive, total_minor,
        status, grace_days, notes, created_by, updated_by, source, import_batch_id, legacy_paid_minor
      ) values (
        p_gym, v_member_id, v_plan.id, v_plan.name, v_start, v_end, v_due,
        v_price, v_disc_minor, v_tax_minor, v_plan.tax_rate_bps, v_plan.tax_inclusive, v_total_minor,
        effective_membership_status(v_start, v_end, v_plan.grace_days, v_expiring, null, null, false, false, v_today),
        v_plan.grace_days, v_notes, auth.uid(), auth.uid(), 'import', p_batch, v_paid
      ) returning * into v_ms;
      perform write_audit('membership.imported', 'membership', v_ms.id, null, jsonb_build_object(
        'batch_id', p_batch, 'member_id', v_member_id, 'plan_id', v_plan.id, 'start_date', v_start,
        'end_date', v_end, 'total_minor', v_ms.total_minor, 'legacy_paid_minor', v_paid));
      v_ids := v_ids || to_jsonb(v_ms.id);
      v_inserted := v_inserted + 1;
      if not (v_member_id = any (v_members)) then v_members := v_members || v_member_id; end if;
      v_match := coalesce(v_match, '{}'::jsonb) || jsonb_build_object('membership_id', v_ms.id);
    end if;

    v_results := v_results || jsonb_build_array(import_result(v_rowno, v_errors, v_warnings, v_match, v_action));
  end loop;

  -- Imported members start as enquiries; a membership makes them regular
  -- members whose status is derived exactly like app-created ones.
  if p_commit and cardinality(v_members) > 0 then
    update members set status = 'active', updated_by = auth.uid()
    where id = any (v_members) and status = 'enquiry';
    update members set status = derive_member_status(id)
    where id = any (v_members) and status not in ('cancelled', 'enquiry');
  end if;

  return jsonb_build_object('results', v_results, 'ids', v_ids, 'inserted', v_inserted,
    'skipped', v_skipped, 'error_rows', v_error_rows);
end;
$$;

-- ---------------------------------------------------------------------------
-- Invoices
-- ---------------------------------------------------------------------------
create or replace function import_process_invoices(p_gym uuid, p_rows jsonb, p_commit boolean, p_batch uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_item jsonb;
  v_idx integer := 0;
  v_rowno integer;
  v_errors text[];
  v_warnings text[];
  v_match jsonb;
  v_action text;
  v_results jsonb := '[]'::jsonb;
  v_ids jsonb := '[]'::jsonb;
  v_inserted integer := 0;
  v_skipped integer := 0;
  v_error_rows integer := 0;
  v_seen jsonb := '{}'::jsonb;
  v_today date := business_today();
  v_prefix text;
  v_no_re text;
  v_no text;
  v_date_text text;
  v_date date;
  v_due_text text;
  v_due date;
  v_ref jsonb;
  v_ms_ref jsonb;
  v_member members;
  v_ms memberships;
  v_status_text text;
  v_cancelled boolean;
  v_total bigint;
  v_tax bigint;
  v_taxable bigint;
  v_discount bigint;
  v_rate_text text;
  v_rate integer;
  v_text text;
  v_existing invoices;
  v_other invoices;
  v_parts text[];
  v_fy text;
  v_reason text;
  v_inv invoices;
begin
  select invoice_prefix into v_prefix from gyms where id = p_gym;
  v_no_re := '^' || import_regex_escape(upper(v_prefix)) || '/([0-9]{2}-[0-9]{2})/([0-9]{1,9})$';

  for v_item in select value from jsonb_array_elements(p_rows) loop
    v_idx := v_idx + 1;
    v_rowno := import_row_no(v_item, v_idx);
    v_errors := '{}';
    v_warnings := '{}';
    v_match := null;
    v_action := 'insert';
    v_member := null;
    v_ms := null;
    v_existing := null;
    v_parts := null;

    if jsonb_typeof(v_item) <> 'object' then
      v_results := v_results || jsonb_build_array(import_result(v_rowno, array['Row is not readable.'], '{}', null, 'error'));
      v_error_rows := v_error_rows + 1;
      continue;
    end if;

    v_no := import_text(v_item, 'invoice_no');
    if v_no is null then
      v_errors := v_errors || 'Invoice number is required.'::text;
    elsif length(v_no) > 40 then
      v_errors := v_errors || 'Invoice number is longer than 40 characters.'::text;
    end if;

    v_date_text := import_text(v_item, 'invoice_date');
    v_date := import_parse_date(v_date_text);
    if v_date_text is null then
      v_errors := v_errors || 'Invoice date is required.'::text;
    elsif v_date is null then
      v_errors := v_errors || format('Invoice date "%s" is not a valid date (use dd/mm/yyyy or yyyy-mm-dd).', v_date_text);
    elsif v_date > v_today then
      v_errors := v_errors || 'Invoice date cannot be in the future.'::text;
    end if;

    v_ref := import_resolve_member(p_gym, v_item);
    if v_ref ? 'error' then
      v_errors := v_errors || (v_ref ->> 'error');
    else
      select * into v_member from members where id = (v_ref ->> 'member_id')::uuid;
      v_match := v_ref;
      v_ms_ref := import_resolve_membership(v_member.id, v_item, v_date);
      if v_ms_ref ? 'error' then
        v_errors := v_errors || (v_ms_ref ->> 'error');
      else
        select * into v_ms from memberships where id = (v_ms_ref ->> 'membership_id')::uuid;
        v_match := v_match || jsonb_build_object('membership_id', v_ms.id, 'plan_name', v_ms.plan_name_snapshot);
        if v_ms.status = 'cancelled' then
          v_errors := v_errors || 'The linked membership is cancelled.'::text;
        end if;
      end if;
    end if;

    v_status_text := lower(coalesce(import_text(v_item, 'status'), 'issued'));
    if v_status_text in ('issued', 'finalised', 'finalized', 'final', 'paid', 'unpaid', 'partially paid', 'part paid') then
      v_cancelled := false;
    elsif v_status_text in ('cancelled', 'canceled', 'void') then
      v_cancelled := true;
    else
      v_cancelled := false;
      v_errors := v_errors || format('Status "%s" must be issued or cancelled.', v_status_text);
    end if;

    v_text := import_text(v_item, 'total');
    v_total := import_parse_amount(v_text);
    if v_text is null then
      v_errors := v_errors || 'Total is required.'::text;
    elsif v_total is null then
      v_errors := v_errors || format('Total "%s" is not a valid amount.', v_text);
    elsif v_total <= 0 then
      v_errors := v_errors || 'Total must be more than zero.'::text;
    end if;

    v_text := import_text(v_item, 'tax');
    v_tax := coalesce(import_parse_amount(v_text), 0);
    if v_text is not null and import_parse_amount(v_text) is null then
      v_errors := v_errors || format('Tax "%s" is not a valid amount.', v_text);
    end if;
    v_text := import_text(v_item, 'discount');
    v_discount := coalesce(import_parse_amount(v_text), 0);
    if v_text is not null and import_parse_amount(v_text) is null then
      v_errors := v_errors || format('Discount "%s" is not a valid amount.', v_text);
    end if;
    v_text := import_text(v_item, 'taxable');
    v_taxable := import_parse_amount(v_text);
    if v_text is not null and v_taxable is null then
      v_errors := v_errors || format('Taxable value "%s" is not a valid amount.', v_text);
    end if;
    if v_total is not null and v_total > 0 then
      if v_taxable is null then v_taxable := v_total - v_tax; end if;
      if v_taxable + v_tax <> v_total then
        v_errors := v_errors || format('Taxable %s plus tax %s must equal the total %s.', import_inr(v_taxable), import_inr(v_tax), import_inr(v_total));
      elsif v_taxable <= 0 then
        v_errors := v_errors || 'Taxable value must be more than zero.'::text;
      end if;
    end if;

    v_rate_text := replace(coalesce(import_text(v_item, 'tax_rate'), ''), '%', '');
    v_rate := null;
    if btrim(v_rate_text) <> '' then
      if btrim(v_rate_text) ~ '^[0-9]{1,2}(\.[0-9]{1,2})?$' then
        v_rate := round(btrim(v_rate_text)::numeric * 100)::integer;
      else
        v_errors := v_errors || format('Tax rate "%s" must be a percentage such as 18.', v_rate_text);
      end if;
    elsif v_taxable is not null and v_taxable > 0 then
      v_rate := round(v_tax::numeric * 10000 / v_taxable)::integer;
    end if;
    if v_rate is not null and v_rate > 5000 then
      v_errors := v_errors || 'Tax rate cannot be more than 50%.'::text;
    end if;

    v_due_text := import_text(v_item, 'due_date');
    v_due := import_parse_date(v_due_text);
    if v_due_text is not null and v_due is null then
      v_errors := v_errors || format('Due date "%s" is not a valid date.', v_due_text);
    end if;
    v_due := coalesce(v_due, v_date);

    v_reason := coalesce(import_text(v_item, 'cancellation_reason'), 'Cancelled in the previous system.');

    if v_no is not null then
      if v_seen ? upper(v_no) then
        v_errors := v_errors || format('Same invoice number as row %s in this file.', v_seen ->> upper(v_no));
      else
        v_seen := v_seen || jsonb_build_object(upper(v_no), v_rowno);
      end if;
      select * into v_existing from invoices where gym_id = p_gym and upper(invoice_no) = upper(v_no) limit 1;
      if v_existing.id is not null then
        if v_existing.source = 'import' and v_existing.member_id = v_member.id
           and v_existing.total_minor = v_total and v_existing.invoice_date = v_date then
          v_action := 'skip';
          v_match := coalesce(v_match, '{}'::jsonb) || jsonb_build_object('invoice_id', v_existing.id);
          v_warnings := v_warnings || format('Invoice %s is already imported. This row will be skipped.', v_existing.invoice_no);
        else
          v_errors := v_errors || format('Invoice number %s is already used in the app.', v_existing.invoice_no);
        end if;
      elsif upper(v_no) ~ v_no_re then
        v_parts := regexp_match(upper(v_no), v_no_re);
        v_warnings := v_warnings || format('Number matches the app''s numbering; the %s invoice counter will move past %s.', v_parts[1], v_parts[2]);
      end if;
    end if;

    if v_ms.id is not null and v_action = 'insert' then
      select * into v_other from invoices where membership_id = v_ms.id and status <> 'cancelled' order by invoice_date desc limit 1;
      if v_other.id is not null and not v_cancelled then
        v_warnings := v_warnings || format('Membership already has invoice %s. Payments go to the latest invoice unless invoice_no is given.', v_other.invoice_no);
      end if;
    end if;
    if not v_cancelled and v_total is not null and v_total > 0 and v_action = 'insert' then
      v_warnings := v_warnings || format('Shows %s due until its payments are imported.', import_inr(v_total));
    end if;

    if cardinality(v_errors) > 0 then
      v_error_rows := v_error_rows + 1;
    elsif v_action = 'skip' then
      v_skipped := v_skipped + 1;
    elsif p_commit then
      v_fy := coalesce(v_parts[1], financial_year_for(v_date));
      insert into invoices (
        gym_id, member_id, membership_id, invoice_no, financial_year, invoice_date, status,
        member_name_snapshot, member_phone_snapshot, member_address_snapshot, plan_name_snapshot,
        service_period_start, service_period_end, taxable_minor, discount_minor,
        tax_rate_bps, tax_minor, total_minor, amount_paid_minor, balance_minor,
        due_date, finalised_at, cancelled_at, cancellation_reason, created_by, source, import_batch_id
      ) values (
        p_gym, v_member.id, v_ms.id, v_no, v_fy, v_date,
        case when v_cancelled then 'cancelled'::invoice_status else 'finalised'::invoice_status end,
        v_member.full_name, v_member.phone, v_member.address, v_ms.plan_name_snapshot,
        v_ms.start_date, v_ms.end_date, v_taxable, v_discount,
        coalesce(v_rate, 0), v_tax, v_total, 0, case when v_cancelled then 0 else v_total end,
        v_due, (v_date::timestamp + time '12:00') at time zone 'Asia/Kolkata',
        case when v_cancelled then now() end, case when v_cancelled then v_reason end,
        auth.uid(), 'import', p_batch
      ) returning * into v_inv;
      insert into invoice_lines (invoice_id, description, period_start, period_end, amount_minor, sort_order)
      values (v_inv.id, v_ms.plan_name_snapshot || ' membership', v_ms.start_date, v_ms.end_date, v_taxable, 1);
      if v_parts is not null then
        insert into document_counters (gym_id, counter_type, period_key, last_value)
        values (p_gym, 'invoice', v_parts[1], v_parts[2]::bigint)
        on conflict (gym_id, counter_type, period_key)
        do update set last_value = greatest(document_counters.last_value, excluded.last_value);
      end if;
      perform write_audit('invoice.imported', 'invoice', v_inv.id, null, jsonb_build_object(
        'batch_id', p_batch, 'invoice_no', v_inv.invoice_no, 'invoice_date', v_inv.invoice_date,
        'total_minor', v_inv.total_minor, 'status', v_inv.status, 'membership_id', v_ms.id,
        'counter_bumped', v_parts is not null));
      v_ids := v_ids || to_jsonb(v_inv.id);
      v_inserted := v_inserted + 1;
      v_match := coalesce(v_match, '{}'::jsonb) || jsonb_build_object('invoice_id', v_inv.id);
    end if;

    v_results := v_results || jsonb_build_array(import_result(v_rowno, v_errors, v_warnings, v_match, v_action));
  end loop;

  return jsonb_build_object('results', v_results, 'ids', v_ids, 'inserted', v_inserted,
    'skipped', v_skipped, 'error_rows', v_error_rows);
end;
$$;

-- ---------------------------------------------------------------------------
-- Payments
-- ---------------------------------------------------------------------------
create or replace function import_process_payments(p_gym uuid, p_rows jsonb, p_commit boolean, p_batch uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_item jsonb;
  v_idx integer := 0;
  v_rowno integer;
  v_errors text[];
  v_warnings text[];
  v_match jsonb;
  v_action text;
  v_results jsonb := '[]'::jsonb;
  v_ids jsonb := '[]'::jsonb;
  v_inserted integer := 0;
  v_skipped integer := 0;
  v_error_rows integer := 0;
  v_seen jsonb := '{}'::jsonb;
  v_remaining jsonb := '{}'::jsonb;
  v_today date := business_today();
  v_ref jsonb;
  v_ms_ref jsonb;
  v_member_id uuid;
  v_inv invoices;
  v_no text;
  v_date_text text;
  v_date date;
  v_amount_text text;
  v_amount bigint;
  v_mode_text text;
  v_mode payment_mode;
  v_reference text;
  v_notes text;
  v_left bigint;
  v_key text;
  v_pay payments;
  v_balance integer;
begin
  for v_item in select value from jsonb_array_elements(p_rows) loop
    v_idx := v_idx + 1;
    v_rowno := import_row_no(v_item, v_idx);
    v_errors := '{}';
    v_warnings := '{}';
    v_match := null;
    v_action := 'insert';
    v_member_id := null;
    v_inv := null;
    v_mode := null;

    if jsonb_typeof(v_item) <> 'object' then
      v_results := v_results || jsonb_build_array(import_result(v_rowno, array['Row is not readable.'], '{}', null, 'error'));
      v_error_rows := v_error_rows + 1;
      continue;
    end if;

    v_date_text := import_text(v_item, 'payment_date');
    v_date := import_parse_date(v_date_text);
    if v_date_text is null then
      v_errors := v_errors || 'Payment date is required.'::text;
    elsif v_date is null then
      v_errors := v_errors || format('Payment date "%s" is not a valid date (use dd/mm/yyyy or yyyy-mm-dd).', v_date_text);
    elsif v_date > v_today then
      v_errors := v_errors || 'Payment date cannot be in the future.'::text;
    end if;

    v_amount_text := import_text(v_item, 'amount');
    v_amount := import_parse_amount(v_amount_text);
    if v_amount_text is null then
      v_errors := v_errors || 'Amount is required.'::text;
    elsif v_amount is null then
      v_errors := v_errors || format('Amount "%s" is not a valid amount.', v_amount_text);
    elsif v_amount <= 0 then
      v_errors := v_errors || 'Amount must be more than zero.'::text;
    end if;

    v_mode_text := lower(coalesce(import_text(v_item, 'mode'), ''));
    v_mode := case
      when v_mode_text in ('cash') then 'cash'
      when v_mode_text in ('upi', 'gpay', 'google pay', 'phonepe', 'paytm', 'bhim') then 'upi'
      when v_mode_text in ('card', 'debit card', 'credit card') then 'card'
      when v_mode_text in ('bank_transfer', 'bank transfer', 'bank', 'neft', 'imps', 'rtgs') then 'bank_transfer'
      when v_mode_text in ('other', 'cheque', 'check') then 'other'
      else null end::payment_mode;
    if v_mode_text = '' then
      v_errors := v_errors || 'Payment mode is required (cash, upi, card, bank_transfer or other).'::text;
    elsif v_mode is null then
      v_errors := v_errors || format('Payment mode "%s" must be cash, upi, card, bank_transfer or other.', v_mode_text);
    end if;

    v_reference := import_text(v_item, 'reference');
    if v_reference is not null and length(v_reference) > 80 then
      v_errors := v_errors || 'Reference is longer than 80 characters.'::text;
    end if;
    if v_reference is null and v_mode is not null and v_mode <> 'cash' then
      v_reference := 'LEGACY-NO-REF';
      v_warnings := v_warnings || 'No reference for a non-cash payment: recorded as LEGACY-NO-REF.'::text;
    end if;
    v_notes := import_text(v_item, 'notes');

    v_ref := import_resolve_member(p_gym, v_item);
    if v_ref ? 'error' then
      v_errors := v_errors || (v_ref ->> 'error');
    else
      v_member_id := (v_ref ->> 'member_id')::uuid;
      v_match := v_ref;
      v_no := import_text(v_item, 'invoice_no');
      if v_no is not null then
        select * into v_inv from invoices where gym_id = p_gym and upper(invoice_no) = upper(v_no) limit 1;
        if v_inv.id is null then
          v_errors := v_errors || format('Invoice %s not found. Import invoices before payments.', v_no);
        elsif v_inv.member_id <> v_member_id then
          v_errors := v_errors || format('Invoice %s belongs to a different member.', v_inv.invoice_no);
        end if;
      else
        v_ms_ref := import_resolve_membership(v_member_id, v_item, v_date);
        if v_ms_ref ? 'error' then
          v_errors := v_errors || (v_ms_ref ->> 'error');
        else
          select * into v_inv from invoices
          where membership_id = (v_ms_ref ->> 'membership_id')::uuid and status = 'finalised'
          order by invoice_date desc limit 1;
          if v_inv.id is null then
            v_errors := v_errors || 'This membership has no issued invoice. Import its invoice before its payments.'::text;
          end if;
        end if;
      end if;
      if v_inv.id is not null then
        v_match := v_match || jsonb_build_object('invoice_id', v_inv.id, 'invoice_no', v_inv.invoice_no,
          'membership_id', v_inv.membership_id);
        if v_inv.status <> 'finalised' then
          v_errors := v_errors || format('Invoice %s is %s; payments can only go to an issued invoice.', v_inv.invoice_no, v_inv.status);
          v_inv := null;
        end if;
      end if;
    end if;

    if v_inv.id is not null and v_amount is not null and v_amount > 0 and v_date is not null then
      v_key := v_inv.id::text || '|' || v_date::text || '|' || v_amount::text || '|' || coalesce(upper(v_reference), '');
      if v_seen ? v_key then
        v_errors := v_errors || format('Same payment as row %s in this file.', v_seen ->> v_key);
      else
        v_seen := v_seen || jsonb_build_object(v_key, v_rowno);
      end if;
      if exists (
        select 1 from payments p
        where p.invoice_id = v_inv.id and p.amount_minor = v_amount and p.status = 'paid'
          and (p.received_at at time zone 'Asia/Kolkata')::date = v_date
          and coalesce(upper(p.reference), '') = coalesce(upper(v_reference), '')
      ) then
        v_action := 'skip';
        v_warnings := v_warnings || 'This payment is already recorded. This row will be skipped.'::text;
      else
        v_left := coalesce((v_remaining ->> v_inv.id::text)::bigint, v_inv.balance_minor);
        if v_amount > v_left then
          v_errors := v_errors || format('Amount %s is more than the %s still due on invoice %s.',
            import_inr(v_amount), import_inr(v_left), v_inv.invoice_no);
        else
          v_remaining := v_remaining || jsonb_build_object(v_inv.id::text, v_left - v_amount);
        end if;
      end if;
    end if;

    if cardinality(v_errors) > 0 then
      v_error_rows := v_error_rows + 1;
    elsif v_action = 'skip' then
      v_skipped := v_skipped + 1;
    elsif p_commit then
      insert into payments (gym_id, member_id, membership_id, invoice_id, receipt_no, amount_minor, mode, reference,
        status, received_at, notes, recorded_by, source, import_batch_id)
      values (p_gym, v_member_id, v_inv.membership_id, v_inv.id, null, v_amount, v_mode, v_reference,
        'paid', (v_date::timestamp + time '12:00') at time zone 'Asia/Kolkata', v_notes, auth.uid(), 'import', p_batch)
      returning * into v_pay;
      insert into payment_allocations (payment_id, invoice_id, amount_minor) values (v_pay.id, v_inv.id, v_amount);
      update invoices set updated_at = now() where id = v_inv.id returning balance_minor into v_balance;
      if v_balance <= 0 then
        perform cancel_payment_reminders(v_inv.membership_id, 'Imported payment settled this billing cycle.');
      end if;
      perform write_audit('payment.imported', 'payment', v_pay.id, null, jsonb_build_object(
        'batch_id', p_batch, 'member_id', v_member_id, 'invoice_id', v_inv.id, 'invoice_no', v_inv.invoice_no,
        'amount_minor', v_amount, 'mode', v_mode, 'received_on', v_date, 'balance_after', v_balance));
      v_ids := v_ids || to_jsonb(v_pay.id);
      v_inserted := v_inserted + 1;
      v_match := coalesce(v_match, '{}'::jsonb) || jsonb_build_object('payment_id', v_pay.id);
    end if;

    v_results := v_results || jsonb_build_array(import_result(v_rowno, v_errors, v_warnings, v_match, v_action));
  end loop;

  return jsonb_build_object('results', v_results, 'ids', v_ids, 'inserted', v_inserted,
    'skipped', v_skipped, 'error_rows', v_error_rows);
end;
$$;

create or replace function import_process(p_kind text, p_gym uuid, p_rows jsonb, p_commit boolean, p_batch uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if p_kind = 'members' then return import_process_members(p_gym, p_rows, p_commit, p_batch); end if;
  if p_kind = 'memberships' then return import_process_memberships(p_gym, p_rows, p_commit, p_batch); end if;
  if p_kind = 'invoices' then return import_process_invoices(p_gym, p_rows, p_commit, p_batch); end if;
  if p_kind = 'payments' then return import_process_payments(p_gym, p_rows, p_commit, p_batch); end if;
  perform app_error('VALIDATION', 'Choose what to import: members, memberships, invoices or payments.');
  return null;
end;
$$;

create or replace function import_check_rows(p_kind text, p_rows jsonb)
returns void
language plpgsql
immutable
as $$
begin
  if p_kind is null or p_kind not in ('members', 'memberships', 'invoices', 'payments') then
    perform app_error('VALIDATION', 'Choose what to import: members, memberships, invoices or payments.');
  end if;
  if p_rows is null or jsonb_typeof(p_rows) <> 'array' or jsonb_array_length(p_rows) = 0 then
    perform app_error('VALIDATION', 'The file has no rows to import.');
  end if;
  if jsonb_array_length(p_rows) > 500 then
    perform app_error('VALIDATION', 'Send at most 500 rows at a time.');
  end if;
end;
$$;

-- Why a batch cannot be undone (null when it can).
create or replace function import_undo_blocker(p_batch import_batches)
returns text
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_ids uuid[];
  v_count integer;
begin
  if p_batch.undone_at is not null then return 'This import was already undone.'; end if;
  select coalesce(array_agg(value::uuid), '{}') into v_ids from jsonb_array_elements_text(p_batch.inserted_ids);
  if cardinality(v_ids) = 0 then return null; end if;

  if p_batch.kind = 'members' then
    select count(*) into v_count from memberships where member_id = any (v_ids);
    if v_count > 0 then return format('%s membership(s) were added for these members. Undo or remove those first.', v_count); end if;
    select count(*) into v_count from invoices where member_id = any (v_ids);
    if v_count > 0 then return format('%s invoice(s) exist for these members.', v_count); end if;
    select count(*) into v_count from payments where member_id = any (v_ids);
    if v_count > 0 then return format('%s payment(s) exist for these members.', v_count); end if;
    if exists (select 1 from members where id = any (v_ids) and (auth_user_id is not null or merged_into_member_id is not null)) then
      return 'A member from this import now has an app login or was merged.';
    end if;
    if exists (select 1 from member_merge_log where target_member_id = any (v_ids) or source_member_id = any (v_ids)) then
      return 'A member from this import was involved in a merge.';
    end if;
    if exists (select 1 from health_declarations where member_id = any (v_ids)) then
      return 'A health declaration was recorded for a member from this import.';
    end if;
    if exists (select 1 from member_notes where member_id = any (v_ids)) then
      return 'Notes were added for a member from this import.';
    end if;
    if exists (select 1 from tasks where member_id = any (v_ids)) then
      return 'Tasks were created for a member from this import.';
    end if;
    if exists (select 1 from privacy_requests where member_id = any (v_ids)) then
      return 'A privacy request exists for a member from this import.';
    end if;
    if exists (select 1 from notification_outbox where member_id = any (v_ids) and status::text not in ('scheduled', 'cancelled', 'suppressed', 'ready_manual')) then
      return 'Messages were already sent to a member from this import.';
    end if;
  elsif p_batch.kind = 'memberships' then
    select count(*) into v_count from invoices where membership_id = any (v_ids);
    if v_count > 0 then return format('%s invoice(s) were added for these memberships. Undo those first.', v_count); end if;
    select count(*) into v_count from payments where membership_id = any (v_ids);
    if v_count > 0 then return format('%s payment(s) exist for these memberships.', v_count); end if;
    if exists (select 1 from memberships where renewed_from_id = any (v_ids)) then
      return 'A membership from this import was renewed in the app.';
    end if;
    if exists (select 1 from tasks where membership_id = any (v_ids)
               and (status not in ('open') or created_by is not null or task_type <> 'renewal_follow_up')) then
      return 'Follow-up work was recorded against a membership from this import.';
    end if;
    if exists (select 1 from notification_outbox where membership_id = any (v_ids) and status::text not in ('scheduled', 'cancelled', 'suppressed', 'ready_manual')) then
      return 'Reminders were already sent for a membership from this import.';
    end if;
  elsif p_batch.kind = 'invoices' then
    select count(*) into v_count from payments where invoice_id = any (v_ids);
    if v_count > 0 then return format('%s payment(s) were recorded against these invoices. Undo those first.', v_count); end if;
    if exists (select 1 from invoice_adjustments where invoice_id = any (v_ids)) then
      return 'An invoice from this import was adjusted or cancelled in the app.';
    end if;
  elsif p_batch.kind = 'payments' then
    if exists (select 1 from payments where id = any (v_ids) and (status <> 'paid' or dispute_status is not null)) then
      return 'A payment from this import was reversed or disputed in the app.';
    end if;
    if exists (select 1 from receipts where payment_id = any (v_ids)) then
      return 'A receipt was issued for a payment from this import.';
    end if;
  end if;
  return null;
end;
$$;

create or replace function import_batch_json(p_batch import_batches)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_blocker text := import_undo_blocker(p_batch);
begin
  return jsonb_build_object(
    'id', p_batch.id,
    'kind', p_batch.kind,
    'label', p_batch.label,
    'row_count', p_batch.row_count,
    'inserted', p_batch.inserted_count,
    'skipped', p_batch.skipped_count,
    'created_at', p_batch.created_at,
    'created_by', p_batch.created_by,
    'created_by_name', (select display_name from profiles where id = p_batch.created_by),
    'undone_at', p_batch.undone_at,
    'undone_by', p_batch.undone_by,
    'undone_by_name', (select display_name from profiles where id = p_batch.undone_by),
    'undo_reason', p_batch.undo_reason,
    'can_undo', v_blocker is null,
    'undo_blocker', v_blocker
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- Guard: imported past cycles never produce reminders for dates that had
-- already passed at import time. Current/future cycles behave normally.
-- ---------------------------------------------------------------------------
create or replace function import_outbox_guard()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_import_date date;
begin
  if new.membership_id is null or new.anchor_date is null then return new; end if;
  select (b.created_at at time zone 'Asia/Kolkata')::date into v_import_date
  from memberships m join import_batches b on b.id = m.import_batch_id
  where m.id = new.membership_id and m.source = 'import';
  if v_import_date is null then return new; end if;
  if (new.scheduled_at at time zone 'Asia/Kolkata')::date < v_import_date or new.anchor_date < v_import_date then
    return null;
  end if;
  return new;
end;
$$;
drop trigger if exists notification_outbox_import_guard on notification_outbox;
create trigger notification_outbox_import_guard before insert on notification_outbox
  for each row execute function import_outbox_guard();

-- ---------------------------------------------------------------------------
-- RPCs
-- ---------------------------------------------------------------------------
create or replace function import_validate(p_kind text, p_rows jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_gym uuid := import_assert();
  v_out jsonb;
begin
  perform import_check_rows(p_kind, p_rows);
  v_out := import_process(p_kind, v_gym, p_rows, false, null);
  perform write_audit('import.validated', 'import_batch', null, null, jsonb_build_object(
    'kind', p_kind, 'rows', jsonb_array_length(p_rows), 'error_rows', (v_out ->> 'error_rows')::integer,
    'skip_rows', (v_out ->> 'skipped')::integer));
  return v_out -> 'results';
end;
$$;

create or replace function import_commit(p_kind text, p_rows jsonb, p_label text)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_gym uuid := import_assert();
  v_label text := left(coalesce(nullif(btrim(p_label), ''), 'Import'), 120);
  v_batch import_batches;
  v_out jsonb;
  v_errors jsonb;
begin
  perform import_check_rows(p_kind, p_rows);
  insert into import_batches (gym_id, kind, label, row_count, created_by)
  values (v_gym, p_kind, v_label, jsonb_array_length(p_rows), auth.uid())
  returning * into v_batch;
  v_out := import_process(p_kind, v_gym, p_rows, true, v_batch.id);
  if (v_out ->> 'error_rows')::integer > 0 then
    select coalesce(jsonb_agg(r), '[]'::jsonb) into v_errors
    from jsonb_array_elements(v_out -> 'results') r where not (r ->> 'ok')::boolean;
    -- Raising rolls back every row of this call (all-or-nothing).
    perform app_error('VALIDATION',
      format('%s row(s) have errors. Nothing was imported. Fix them and try again.', v_out ->> 'error_rows'), v_errors);
  end if;
  update import_batches set
    inserted_count = (v_out ->> 'inserted')::integer,
    skipped_count = (v_out ->> 'skipped')::integer,
    inserted_ids = v_out -> 'ids'
  where id = v_batch.id;
  perform write_audit('import.committed', 'import_batch', v_batch.id, null, jsonb_build_object(
    'kind', p_kind, 'label', v_label, 'rows', jsonb_array_length(p_rows),
    'inserted', (v_out ->> 'inserted')::integer, 'skipped', (v_out ->> 'skipped')::integer));
  return jsonb_build_object('batch_id', v_batch.id, 'inserted', (v_out ->> 'inserted')::integer,
    'skipped', (v_out ->> 'skipped')::integer);
end;
$$;

create or replace function import_batches_list()
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_gym uuid := import_assert();
begin
  return coalesce((
    select jsonb_agg(import_batch_json(b) order by b.created_at desc)
    from (select * from import_batches where gym_id = v_gym order by created_at desc limit 200) b
  ), '[]'::jsonb);
end;
$$;

create or replace function import_batch_undo(p_batch_id uuid, p_reason text)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_gym uuid := import_assert();
  v_batch import_batches;
  v_blocker text;
  v_ids uuid[];
  v_members uuid[];
  v_invoices uuid[];
  v_count integer;
begin
  if length(btrim(coalesce(p_reason, ''))) < 5 then
    perform app_error('VALIDATION', 'Give a reason of at least 5 characters for undoing this import.');
  end if;
  select * into v_batch from import_batches where id = p_batch_id and gym_id = v_gym for update;
  if v_batch.id is null then perform app_error('NOT_FOUND', 'Import batch not found.'); end if;
  v_blocker := import_undo_blocker(v_batch);
  if v_blocker is not null then perform app_error('CONFLICT', 'This import cannot be undone: ' || v_blocker); end if;
  select coalesce(array_agg(value::uuid), '{}') into v_ids from jsonb_array_elements_text(v_batch.inserted_ids);
  v_count := cardinality(v_ids);

  begin
    if v_batch.kind = 'members' then
      delete from notification_outbox where member_id = any (v_ids);
      delete from consent_records where subject_id = any (v_ids) and source = 'legacy_import';
      delete from members where id = any (v_ids) and import_batch_id = v_batch.id;
    elsif v_batch.kind = 'memberships' then
      select coalesce(array_agg(distinct member_id), '{}') into v_members from memberships where id = any (v_ids);
      delete from notification_outbox where membership_id = any (v_ids)
        and status::text in ('scheduled', 'cancelled', 'suppressed', 'ready_manual');
      delete from tasks where membership_id = any (v_ids) and status = 'open' and created_by is null and task_type = 'renewal_follow_up';
      delete from memberships where id = any (v_ids) and import_batch_id = v_batch.id;
      update members set status = derive_member_status(id), updated_by = auth.uid()
      where id = any (v_members) and status not in ('cancelled', 'enquiry');
    elsif v_batch.kind = 'invoices' then
      delete from invoices where id = any (v_ids) and import_batch_id = v_batch.id;
    elsif v_batch.kind = 'payments' then
      select coalesce(array_agg(distinct invoice_id), '{}') into v_invoices from payments where id = any (v_ids);
      delete from payments where id = any (v_ids) and import_batch_id = v_batch.id;
      update invoices set updated_at = now() where id = any (v_invoices) and status = 'finalised';
    end if;
  exception when foreign_key_violation then
    perform app_error('CONFLICT', 'This import cannot be undone: records created later still refer to it.');
  end;

  update import_batches set undone_at = now(), undone_by = auth.uid(), undo_reason = btrim(p_reason)
  where id = v_batch.id returning * into v_batch;
  perform write_audit('import.undone', 'import_batch', v_batch.id, btrim(p_reason), jsonb_build_object(
    'kind', v_batch.kind, 'label', v_batch.label, 'removed', v_count));
  return import_batch_json(v_batch);
end;
$$;

-- ---------------------------------------------------------------------------
-- Grants
-- ---------------------------------------------------------------------------
revoke all on function import_can() from public, anon, authenticated;
revoke all on function import_assert() from public, anon, authenticated;
revoke all on function import_text(jsonb, text) from public, anon, authenticated;
revoke all on function import_parse_date(text) from public, anon, authenticated;
revoke all on function import_parse_amount(text) from public, anon, authenticated;
revoke all on function import_parse_bool(text) from public, anon, authenticated;
revoke all on function import_try_phone(text) from public, anon, authenticated;
revoke all on function import_try_uuid(text) from public, anon, authenticated;
revoke all on function import_regex_escape(text) from public, anon, authenticated;
revoke all on function import_row_no(jsonb, integer) from public, anon, authenticated;
revoke all on function import_inr(bigint) from public, anon, authenticated;
revoke all on function import_resolve_member(uuid, jsonb) from public, anon, authenticated;
revoke all on function import_resolve_membership(uuid, jsonb, date) from public, anon, authenticated;
revoke all on function import_result(integer, text[], text[], jsonb, text) from public, anon, authenticated;
revoke all on function import_process_members(uuid, jsonb, boolean, uuid) from public, anon, authenticated;
revoke all on function import_process_memberships(uuid, jsonb, boolean, uuid) from public, anon, authenticated;
revoke all on function import_process_invoices(uuid, jsonb, boolean, uuid) from public, anon, authenticated;
revoke all on function import_process_payments(uuid, jsonb, boolean, uuid) from public, anon, authenticated;
revoke all on function import_process(text, uuid, jsonb, boolean, uuid) from public, anon, authenticated;
revoke all on function import_check_rows(text, jsonb) from public, anon, authenticated;
revoke all on function import_undo_blocker(import_batches) from public, anon, authenticated;
revoke all on function import_batch_json(import_batches) from public, anon, authenticated;
revoke all on function import_outbox_guard() from public, anon, authenticated;

revoke all on function import_validate(text, jsonb) from public, anon;
revoke all on function import_commit(text, jsonb, text) from public, anon;
revoke all on function import_batches_list() from public, anon;
revoke all on function import_batch_undo(uuid, text) from public, anon;
grant execute on function import_validate(text, jsonb) to authenticated;
grant execute on function import_commit(text, jsonb, text) to authenticated;
grant execute on function import_batches_list() to authenticated;
grant execute on function import_batch_undo(uuid, text) to authenticated;


-- ---------------------------------------------------------------------------
-- 10.5 Performance, privileges and rate limits
-- ---------------------------------------------------------------------------

-- ===========================================================================
-- 10.5 v2: performance and security hardening (applied LAST in section 10)
-- ===========================================================================
-- Sized for one gym with ~2,000 members and several years of history
-- (~10k invoices/payments, 60k+ outbox rows, 100k+ audit rows). Everything is
-- idempotent: it is applied to fresh installs and as a delta to the live DB.
--
--   1. pg_trgm (guarded) and indexes: missing FK indexes, list/sort indexes,
--      outbox claim/stale partial indexes, trigram member search.
--   2. Bug fix: membership_json() ignored its argument and returned the first
--      membership of the whole table (wrong data in membership_list /
--      membership_get / memberships_for_member / member portal once a gym has
--      more than one membership, and O(n^2) cost in membership_list).
--   3. List RPCs rewritten to page in the database instead of numbering every
--      row (notifications_list, settings_audit, membership_list) and to stop
--      calling per-row helper functions (members_list). Output is unchanged.
--   4. report_run: the staff_attendance report now honours its month filter;
--      the two unbounded history reports (audit_logs, notification_history)
--      default to the last 30 days when no dates are given and say so in totals.
--   5. Rate-limit counter table + rate_limit_hit()/rate_limit_peek()/
--      request_client_ip() (also used by 10.6): auth_login_failure_record is
--      capped per client IP; coupon_quote (10.1) is capped per user on unknown
--      codes (its 10.1 body is kept as coupon_quote_internal).
--   6. RLS policies: auth.uid() and the zero-argument helper calls are wrapped
--      in (select ...) so they are evaluated once per statement (initplan).
--   7. Privilege sweep: no table/sequence access for anon, only the four
--      reference tables readable by authenticated, no function executable by
--      anon except the explicit allow-list, no trigger/internal function
--      executable by API roles, member-scoped helpers (member_outstanding,
--      current_membership_for, derive_member_status) no longer callable by
--      clients, statement_timeout for anon/authenticated.
--   Not touched here (owned by other sections): notification_claim_due,
--   user_role_update_permissions, settings_update.
-- ===========================================================================

-- ---------------------------------------------------------------------------
-- 10.5.1 Extensions (guarded: pg_trgm lives in the extensions schema on Supabase)
-- ---------------------------------------------------------------------------
do $$
begin
  if not exists (select 1 from pg_extension where extname = 'pg_trgm')
     and exists (select 1 from pg_available_extensions where name = 'pg_trgm') then
    create schema if not exists extensions;
    begin
      create extension if not exists pg_trgm with schema extensions;
    exception when others then
      raise notice 'pg_trgm could not be created (%); trigram indexes skipped', sqlerrm;
    end;
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- 10.5.2 Indexes
-- ---------------------------------------------------------------------------
-- Foreign keys that are joined on or cascaded through and had no index.
create index if not exists invoices_membership_idx on invoices (membership_id, invoice_date desc);
create index if not exists payments_membership_idx on payments (membership_id);
create index if not exists receipts_invoice_idx on receipts (invoice_id) where invoice_id is not null;
create index if not exists payment_allocations_payment_idx on payment_allocations (payment_id);
create index if not exists payment_allocations_invoice_idx on payment_allocations (invoice_id);
create index if not exists invoice_lines_invoice_idx on invoice_lines (invoice_id, sort_order);
create index if not exists invoice_adjustments_invoice_idx on invoice_adjustments (invoice_id, created_at);
create index if not exists outbox_membership_idx on notification_outbox (membership_id) where membership_id is not null;
create index if not exists tasks_membership_idx on tasks (membership_id) where membership_id is not null;
create index if not exists attendance_corrections_attendance_idx on attendance_corrections (attendance_id);
create index if not exists members_merged_into_idx on members (merged_into_member_id) where merged_into_member_id is not null;
create index if not exists memberships_renewed_from_idx on memberships (renewed_from_id) where renewed_from_id is not null;
create index if not exists audit_actor_idx on audit_logs (actor_id, created_at desc) where actor_id is not null;

-- List / sort / dashboard access paths.
create index if not exists outbox_gym_scheduled_idx on notification_outbox (gym_id, scheduled_at desc, id);
create index if not exists outbox_due_claim_idx on notification_outbox (scheduled_at) where status = 'scheduled';
create index if not exists outbox_stale_processing_idx on notification_outbox (locked_at) where status = 'processing';
create index if not exists audit_gym_created_id_idx on audit_logs (gym_id, created_at desc, id);
create index if not exists payments_gym_received_idx on payments (gym_id, received_at desc, id);
create index if not exists invoices_gym_date_idx on invoices (gym_id, invoice_date desc, invoice_no desc);
create index if not exists invoices_member_open_idx on invoices (member_id) include (balance_minor) where status = 'finalised';
create index if not exists memberships_gym_start_idx on memberships (gym_id, start_date desc, id);
create index if not exists memberships_gym_end_idx on memberships (gym_id, end_date);
create index if not exists members_gym_joined_idx on members (gym_id, joined_on desc) where merged_into_member_id is null;
create index if not exists tasks_gym_open_due_idx on tasks (gym_id, due_date) where status in ('open', 'in_progress');
create index if not exists auth_security_events_type_created_idx on auth_security_events (event_type, created_at desc);
create index if not exists profiles_lower_email_idx on profiles (lower(email));

-- Member/finance foreign keys on tables from later master sections and from
-- sections 10.1-10.4 (guarded: skipped when a table or column is absent).
do $$
declare
  v_specs text[][] := array[
    array['invoice_adjustments_member_idx',        'invoice_adjustments', 'member_id',                '(member_id)', 'true'],
    array['privacy_requests_member_idx',           'privacy_requests',    'member_id',                '(member_id)', 'true'],
    array['health_reviews_member_idx',             'health_declaration_reviews', 'member_id',         '(member_id)', 'true'],
    array['coupon_redemptions_member_only_idx',    'coupon_redemptions',  'member_id',                '(member_id)', 'true'],
    array['payment_orders_membership_idx',         'payment_orders',      'membership_id',            '(membership_id)', 'membership_id is not null'],
    array['payment_orders_invoice_idx',            'payment_orders',      'invoice_id',               '(invoice_id)', 'invoice_id is not null'],
    array['payment_orders_payment_idx',            'payment_orders',      'payment_id',               '(payment_id)', 'payment_id is not null'],
    array['payment_orders_task_idx',               'payment_orders',      'task_id',                  '(task_id)', 'task_id is not null'],
    array['payment_orders_renew_from_idx',         'payment_orders',      'renew_from_membership_id', '(renew_from_membership_id)', 'renew_from_membership_id is not null']
  ];
  i integer;
begin
  for i in 1 .. array_length(v_specs, 1) loop
    if exists (select 1 from information_schema.columns
               where table_schema = 'public' and table_name = v_specs[i][2] and column_name = v_specs[i][3]) then
      execute format('create index if not exists %I on public.%I %s', v_specs[i][1], v_specs[i][2], v_specs[i][4])
        || case when v_specs[i][5] = 'true' then '' else ' where ' || v_specs[i][5] end;
    end if;
  end loop;
end;
$$;

-- Trigram indexes for the members_list substring search (lower(x) like '%q%').
do $$
declare
  v_schema text;
begin
  select n.nspname into v_schema
  from pg_extension e join pg_namespace n on n.oid = e.extnamespace
  where e.extname = 'pg_trgm';
  if v_schema is null then
    raise notice 'pg_trgm not installed; member search trigram indexes skipped';
    return;
  end if;
  execute format('create index if not exists members_name_trgm_idx on public.members using gin (lower(full_name) %I.gin_trgm_ops)', v_schema);
  execute format('create index if not exists members_code_trgm_idx on public.members using gin (lower(member_code) %I.gin_trgm_ops)', v_schema);
  execute format('create index if not exists members_phone_trgm_idx on public.members using gin (lower(phone) %I.gin_trgm_ops)', v_schema);
  execute format('create index if not exists members_email_trgm_idx on public.members using gin (lower(coalesce(email, %L)) %I.gin_trgm_ops)', '', v_schema);
end;
$$;

-- ---------------------------------------------------------------------------
-- 10.5.3 membership_json: use the row that was passed in
-- ---------------------------------------------------------------------------
-- The master version selected "from memberships m" without referencing
-- p_membership, so it returned an arbitrary membership. Same output keys.
create or replace function membership_json(p_membership memberships, p_include_financial boolean)
returns jsonb
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select jsonb_build_object(
    'id', m.id,
    'gym_id', m.gym_id,
    'member_id', m.member_id,
    'plan_id', m.plan_id,
    'plan_name', m.plan_name_snapshot,
    'start_date', m.start_date,
    'end_date', m.end_date,
    'due_date', m.due_date,
    'price_minor', case when p_include_financial then m.price_minor else 0 end,
    'discount_minor', case when p_include_financial then m.discount_minor else 0 end,
    'tax_minor', case when p_include_financial then m.tax_minor else 0 end,
    'total_minor', case when p_include_financial then m.total_minor else 0 end,
    'status', m.status,
    'freeze_start', m.freeze_start,
    'freeze_end', m.freeze_end,
    'extension_days', m.extension_days,
    'grace_days', m.grace_days,
    'renewed_from_id', m.renewed_from_id,
    'notes', m.notes,
    'created_at', m.created_at,
    'updated_at', m.updated_at,
    'member_name', mem.full_name,
    'member_code', mem.member_code,
    'invoice', case when p_include_financial and inv.id is not null then to_jsonb(inv) else null end,
    'paid_minor', case when p_include_financial then coalesce(inv.amount_paid_minor, 0) else 0 end,
    'outstanding_minor', case when p_include_financial then coalesce(inv.balance_minor, 0) else 0 end,
    'days_remaining', (m.end_date - business_today()),
    'effective_status', effective_membership_status(
      m.start_date, m.end_date, m.grace_days,
      coalesce((g.settings ->> 'expiring_soon_days')::integer, 7),
      m.freeze_start, m.freeze_end, m.status = 'on_hold', m.status = 'cancelled'
    )
  )
  from (select (p_membership).*) m
  join members mem on mem.id = m.member_id
  join gyms g on g.id = m.gym_id
  left join lateral (
    select * from invoices i where i.membership_id = m.id and i.status <> 'cancelled' order by i.invoice_date desc limit 1
  ) inv on true;
$$;
revoke all on function membership_json(memberships, boolean) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 10.5.4 List RPCs (same filters, ordering and output; paged in the database)
-- ---------------------------------------------------------------------------

-- members_list: derive_member_status() and member_outstanding() were called per
-- row (three queries each). The same rules are now evaluated inline from the
-- lateral "current membership" row that the list already joins.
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
  v_status text := coalesce(nullif(p_filters ->> 'status', ''), 'all');
  v_plan uuid := nullif(p_filters ->> 'plan_id', '')::uuid;
  v_membership_state text := coalesce(p_filters ->> 'membership_state', '');
  v_joined_from date := nullif(p_filters ->> 'joined_from', '')::date;
  v_joined_to date := nullif(p_filters ->> 'joined_to', '')::date;
  v_expiry_from date := nullif(p_filters ->> 'expiry_from', '')::date;
  v_expiry_to date := nullif(p_filters ->> 'expiry_to', '')::date;
  v_has_outstanding boolean := nullif(p_filters ->> 'has_outstanding', '')::boolean;
  v_sort text := coalesce(p_filters ->> 'sort', 'newest');
  v_page integer := greatest(1, coalesce((p_filters ->> 'page')::integer, 1));
  v_page_size integer := least(100, greatest(1, coalesce((p_filters ->> 'page_size')::integer, 20)));
  v_today date := business_today();
  v_expiring integer;
  v_rows jsonb;
  v_total integer;
begin
  select * into v_profile from profiles where id = auth.uid();
  if v_profile.id is null then perform app_error('UNAUTHENTICATED', 'Please sign in to continue.'); end if;
  v_role := current_role_name();
  if v_role is null or v_role not in ('admin', 'staff') then
    perform app_error('FORBIDDEN', 'You do not have permission to view the member register.');
  end if;
  select coalesce((settings ->> 'expiring_soon_days')::integer, 7) into v_expiring from gyms where id = v_profile.gym_id;

  with base as (
    select
      m.*,
      case
        when m.status in ('cancelled', 'enquiry') then m.status
        when cur.id is null then 'enquiry'::member_status
        else case effective_membership_status(cur.start_date, cur.end_date, cur.grace_days, v_expiring,
                    cur.freeze_start, cur.freeze_end, cur.status = 'on_hold', false, v_today)
          when 'expired' then 'expired'::member_status
          when 'on_hold' then 'on_hold'::member_status
          when 'expiring_soon' then 'expiring_soon'::member_status
          when 'cancelled' then 'cancelled'::member_status
          else 'active'::member_status
        end
      end as display_status,
      cur.plan_id as current_plan_id,
      cur.plan_name_snapshot as plan_name,
      cur.start_date,
      cur.end_date as membership_end_date,
      cur.freeze_start,
      cur.freeze_end,
      cur.grace_days,
      case when cur.end_date is null then null else (cur.end_date - v_today) end as days_remaining,
      case when v_role = 'admin' then coalesce(outst.balance, 0) else 0 end as outstanding_minor
    from members m
    left join lateral (
      select * from memberships mm
      where mm.member_id = m.id and mm.status <> 'cancelled'
      order by mm.end_date desc limit 1
    ) cur on true
    left join lateral (
      select sum(i.balance_minor)::integer as balance
      from invoices i
      where v_role = 'admin' and i.member_id = m.id and i.status = 'finalised'
    ) outst on true
    where m.gym_id = v_profile.gym_id
      and m.merged_into_member_id is null
      and (v_search = '' or lower(m.full_name) like '%' || v_search || '%'
           or lower(m.member_code) like '%' || v_search || '%'
           or lower(m.phone) like '%' || v_search || '%'
           or lower(coalesce(m.email, '')) like '%' || v_search || '%')
      and (v_joined_from is null or m.joined_on >= v_joined_from)
      and (v_joined_to is null or m.joined_on <= v_joined_to)
  ),
  filtered as (
    select * from base
    where (v_status = 'all' or display_status::text = v_status)
      and (v_plan is null or current_plan_id = v_plan)
      and (v_membership_state = '' or case
        when v_membership_state = 'none' then membership_end_date is null
        when v_membership_state = 'active' then display_status in ('active', 'expiring_soon')
        when v_membership_state = 'expiring' then display_status = 'expiring_soon'
        when v_membership_state = 'expired' then display_status = 'expired'
        else true end)
      and (v_expiry_from is null or membership_end_date >= v_expiry_from)
      and (v_expiry_to is null or membership_end_date <= v_expiry_to)
      and (v_has_outstanding is null or (outstanding_minor > 0) = v_has_outstanding)
  ),
  paged as (
    select *, row_number() over (order by
      case when v_sort = 'name' then full_name end asc,
      case when v_sort = 'expiry' then membership_end_date end asc nulls last,
      case when v_sort = 'outstanding' then outstanding_minor end desc,
      case when v_sort = 'newest' then joined_on end desc,
      full_name asc) as rn
    from filtered
  )
  select
    (select count(*)::integer from filtered),
    coalesce((select jsonb_agg(jsonb_build_object(
      'id', id,
      'member_code', member_code,
      'full_name', full_name,
      'phone', phone,
      'email', email,
      'status', display_status,
      'joined_on', joined_on,
      'plan_name', plan_name,
      'membership_status', case when membership_end_date is null then null else
        effective_membership_status(start_date, membership_end_date, grace_days, v_expiring,
          freeze_start, freeze_end, false, false, v_today) end,
      'membership_end_date', membership_end_date,
      'outstanding_minor', outstanding_minor,
      'days_remaining', days_remaining,
      'auth_linked', auth_user_id is not null
    ) order by rn) from paged
      where rn > (v_page - 1) * v_page_size and rn <= v_page * v_page_size), '[]'::jsonb)
  into v_total, v_rows;
  return jsonb_build_object('rows', v_rows, 'total', v_total, 'page', v_page, 'page_size', v_page_size);
end;
$$;

-- membership_list: filter on the computed status first, build JSON only for
-- the requested page.
create or replace function membership_list(p_filters jsonb default '{}'::jsonb)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_search text := lower(trim(coalesce(p_filters ->> 'search', '')));
  v_status text := coalesce(nullif(p_filters ->> 'status', ''), 'all');
  v_member uuid := nullif(p_filters ->> 'member_id', '')::uuid;
  v_plan uuid := nullif(p_filters ->> 'plan_id', '')::uuid;
  v_end_from date := nullif(p_filters ->> 'end_date_from', '')::date;
  v_end_to date := nullif(p_filters ->> 'end_date_to', '')::date;
  v_page integer := greatest(1, coalesce((p_filters ->> 'page')::integer, 1));
  v_page_size integer := least(100, greatest(1, coalesce((p_filters ->> 'page_size')::integer, 20)));
  v_gym uuid;
  v_expiring integer;
  v_today date := business_today();
  v_rows jsonb;
  v_total integer;
begin
  perform assert_admin();
  v_gym := current_gym_id();
  select coalesce((settings ->> 'expiring_soon_days')::integer, 7) into v_expiring from gyms where id = v_gym;
  with base as (
    select m as mrow, m.start_date, m.id
    from memberships m
    join members mem on mem.id = m.member_id
    where m.gym_id = v_gym
      and (v_member is null or m.member_id = v_member)
      and (v_plan is null or m.plan_id = v_plan)
      and (v_end_from is null or m.end_date >= v_end_from)
      and (v_end_to is null or m.end_date <= v_end_to)
      and (v_search = '' or lower(mem.full_name) like '%' || v_search || '%'
           or lower(mem.member_code) like '%' || v_search || '%'
           or lower(m.plan_name_snapshot) like '%' || v_search || '%')
      and (v_status = 'all' or effective_membership_status(
            m.start_date, m.end_date, m.grace_days, v_expiring,
            m.freeze_start, m.freeze_end, m.status = 'on_hold', m.status = 'cancelled', v_today)::text = v_status)
  )
  select (select count(*)::integer from base),
    coalesce((select jsonb_agg(membership_json(p.mrow, true) order by p.start_date desc, p.id)
      from (select * from base order by start_date desc, id
            limit v_page_size offset (v_page - 1) * v_page_size) p), '[]'::jsonb)
  into v_total, v_rows;
  return jsonb_build_object('rows', v_rows, 'total', v_total, 'page', v_page, 'page_size', v_page_size);
end;
$$;

-- notifications_list: one materialised pass over matching ids, JSON only for
-- the page; the IST date filters are sargable.
create or replace function notifications_list(p_filters jsonb default '{}'::jsonb)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_search text := lower(trim(coalesce(p_filters ->> 'search', '')));
  v_channel text := coalesce(nullif(p_filters ->> 'channel', ''), 'all');
  v_status text := coalesce(nullif(p_filters ->> 'status', ''), 'all');
  v_category text := coalesce(nullif(p_filters ->> 'category', ''), 'all');
  v_failure text := coalesce(nullif(p_filters ->> 'failure_kind', ''), 'all');
  v_member uuid := nullif(p_filters ->> 'member_id', '')::uuid;
  v_from date := nullif(p_filters ->> 'from', '')::date;
  v_to date := nullif(p_filters ->> 'to', '')::date;
  v_page integer := greatest(1, coalesce((p_filters ->> 'page')::integer, 1));
  v_page_size integer := least(100, greatest(1, coalesce((p_filters ->> 'page_size')::integer, 20)));
  v_from_ts timestamptz;
  v_to_ts timestamptz;
  v_gym uuid;
  v_rows jsonb;
  v_total integer;
begin
  perform assert_admin();
  v_gym := current_gym_id();
  -- (ts at time zone IST)::date >= d  <=>  ts >= d 00:00 IST ; <= d  <=>  ts < (d + 1) 00:00 IST
  v_from_ts := case when v_from is null then null else v_from::timestamp at time zone 'Asia/Kolkata' end;
  v_to_ts := case when v_to is null then null else (v_to + 1)::timestamp at time zone 'Asia/Kolkata' end;

  if v_search = '' then
    -- No text search: count, then walk (gym_id, scheduled_at desc, id) for the page.
    -- member_id is a NOT NULL foreign key, so the inner join to members never drops rows.
    select count(*)::integer into v_total
    from notification_outbox o
    where o.gym_id = v_gym
      and (v_channel = 'all' or o.channel::text = v_channel)
      and (v_status = 'all' or o.status::text = v_status)
      and (v_category = 'all' or o.category::text = v_category)
      and (v_failure = 'all' or o.failure_kind = v_failure)
      and (v_member is null or o.member_id = v_member)
      and (v_from_ts is null or o.scheduled_at >= v_from_ts)
      and (v_to_ts is null or o.scheduled_at < v_to_ts)
    ;
    select coalesce(jsonb_agg(jsonb_build_object(
      'id', x.id, 'member_id', x.member_id, 'member_name', x.full_name, 'member_code', x.member_code,
      'membership_id', x.membership_id, 'category', x.category, 'channel', x.channel,
      'template_key', x.template_key, 'scheduled_at', x.scheduled_at, 'status', x.status,
      'attempts', x.attempts, 'max_attempts', x.max_attempts, 'next_attempt_at', x.next_attempt_at,
      'provider_message_id', x.provider_message_id, 'last_error', x.last_error,
      'last_error_code', x.last_error_code, 'failure_kind', x.failure_kind,
      'anchor_kind', x.anchor_kind, 'anchor_date', x.anchor_date,
      'sent_at', x.sent_at, 'delivered_at', x.delivered_at, 'cancelled_at', x.cancelled_at,
      'cancel_reason', x.cancel_reason, 'cycle_key', x.cycle_key,
      'idempotency_key', x.idempotency_key, 'created_at', x.created_at
    ) order by x.scheduled_at desc, x.id), '[]'::jsonb) into v_rows
    from (
      select o.*, m.full_name, m.member_code
      from (
        select o.* from notification_outbox o
        where o.gym_id = v_gym
          and (v_channel = 'all' or o.channel::text = v_channel)
          and (v_status = 'all' or o.status::text = v_status)
          and (v_category = 'all' or o.category::text = v_category)
          and (v_failure = 'all' or o.failure_kind = v_failure)
          and (v_member is null or o.member_id = v_member)
          and (v_from_ts is null or o.scheduled_at >= v_from_ts)
          and (v_to_ts is null or o.scheduled_at < v_to_ts)
        order by o.scheduled_at desc, o.id
        limit v_page_size offset (v_page - 1) * v_page_size
      ) o join members m on m.id = o.member_id
    ) x;
    return jsonb_build_object('rows', v_rows, 'total', v_total, 'page', v_page, 'page_size', v_page_size);
  end if;
  -- Text search: one pass over the matching ids (materialised), then the page.
  with matched as materialized (
    select o.id, o.scheduled_at
    from notification_outbox o join members m on m.id = o.member_id
    where o.gym_id = v_gym
      and (v_channel = 'all' or o.channel::text = v_channel)
      and (v_status = 'all' or o.status::text = v_status)
      and (v_category = 'all' or o.category::text = v_category)
      and (v_failure = 'all' or o.failure_kind = v_failure)
      and (v_member is null or o.member_id = v_member)
      and (v_from_ts is null or o.scheduled_at >= v_from_ts)
      and (v_to_ts is null or o.scheduled_at < v_to_ts)
      and (v_search = '' or lower(m.full_name) like '%' || v_search || '%'
           or lower(m.member_code) like '%' || v_search || '%'
           or lower(o.category::text) like '%' || v_search || '%'
           or lower(coalesce(o.last_error, '')) like '%' || v_search || '%')
  ),
  page as (
    select id from matched order by scheduled_at desc, id
    limit v_page_size offset (v_page - 1) * v_page_size
  )
  select (select count(*)::integer from matched),
    coalesce((select jsonb_agg(jsonb_build_object(
      'id', x.id, 'member_id', x.member_id, 'member_name', x.full_name, 'member_code', x.member_code,
      'membership_id', x.membership_id, 'category', x.category, 'channel', x.channel,
      'template_key', x.template_key, 'scheduled_at', x.scheduled_at, 'status', x.status,
      'attempts', x.attempts, 'max_attempts', x.max_attempts, 'next_attempt_at', x.next_attempt_at,
      'provider_message_id', x.provider_message_id, 'last_error', x.last_error,
      'last_error_code', x.last_error_code, 'failure_kind', x.failure_kind,
      'anchor_kind', x.anchor_kind, 'anchor_date', x.anchor_date,
      'sent_at', x.sent_at, 'delivered_at', x.delivered_at, 'cancelled_at', x.cancelled_at,
      'cancel_reason', x.cancel_reason, 'cycle_key', x.cycle_key,
      'idempotency_key', x.idempotency_key, 'created_at', x.created_at
    ) order by x.scheduled_at desc, x.id)
      from (select o.*, m.full_name, m.member_code
            from page pg join notification_outbox o on o.id = pg.id
            join members m on m.id = o.member_id) x), '[]'::jsonb)
  into v_total, v_rows;
  return jsonb_build_object('rows', v_rows, 'total', v_total, 'page', v_page, 'page_size', v_page_size);
end;
$$;

-- settings_audit: same approach.
create or replace function settings_audit(p_filters jsonb default '{}'::jsonb)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_search text := lower(trim(coalesce(p_filters ->> 'search', '')));
  v_action text := coalesce(nullif(p_filters ->> 'action', ''), 'all');
  v_entity_type text := coalesce(nullif(p_filters ->> 'entity_type', ''), 'all');
  v_entity_id uuid := nullif(p_filters ->> 'entity_id', '')::uuid;
  v_actor uuid := nullif(p_filters ->> 'actor_id', '')::uuid;
  v_from date := nullif(p_filters ->> 'from', '')::date;
  v_to date := nullif(p_filters ->> 'to', '')::date;
  v_page integer := greatest(1, coalesce((p_filters ->> 'page')::integer, 1));
  v_page_size integer := least(100, greatest(1, coalesce((p_filters ->> 'page_size')::integer, 25)));
  v_from_ts timestamptz;
  v_to_ts timestamptz;
  v_gym uuid;
  v_rows jsonb;
  v_total integer;
begin
  perform assert_admin();
  v_gym := current_gym_id();
  v_from_ts := case when v_from is null then null else v_from::timestamp at time zone 'Asia/Kolkata' end;
  v_to_ts := case when v_to is null then null else (v_to + 1)::timestamp at time zone 'Asia/Kolkata' end;

  if v_search = '' then
    -- No text search: count, then walk (gym_id, created_at desc, id) for the page.
    select count(*)::integer into v_total
    from audit_logs a
    where a.gym_id = v_gym
      and (v_action = 'all' or a.action = v_action or a.action like v_action || '.%')
      and (v_entity_type = 'all' or a.entity_type = v_entity_type)
      and (v_entity_id is null or a.entity_id = v_entity_id)
      and (v_actor is null or a.actor_id = v_actor)
      and (v_from_ts is null or a.created_at >= v_from_ts)
      and (v_to_ts is null or a.created_at < v_to_ts)
    ;
    select coalesce(jsonb_agg(to_jsonb(x) order by x.created_at desc, x.id), '[]'::jsonb) into v_rows
    from (
      select a.*, p.display_name as actor_name
      from (
        select a.* from audit_logs a
        where a.gym_id = v_gym
          and (v_action = 'all' or a.action = v_action or a.action like v_action || '.%')
          and (v_entity_type = 'all' or a.entity_type = v_entity_type)
          and (v_entity_id is null or a.entity_id = v_entity_id)
          and (v_actor is null or a.actor_id = v_actor)
          and (v_from_ts is null or a.created_at >= v_from_ts)
          and (v_to_ts is null or a.created_at < v_to_ts)
        order by a.created_at desc, a.id
        limit v_page_size offset (v_page - 1) * v_page_size
      ) a left join profiles p on p.id = a.actor_id
    ) x;
    return jsonb_build_object('rows', v_rows, 'total', v_total, 'page', v_page, 'page_size', v_page_size);
  end if;
  -- Text search: one pass over the matching ids (materialised), then the page.
  with matched as materialized (
    select a.id, a.created_at
    from audit_logs a left join profiles p on p.id = a.actor_id
    where a.gym_id = v_gym
      and (v_action = 'all' or a.action = v_action or a.action like v_action || '.%')
      and (v_entity_type = 'all' or a.entity_type = v_entity_type)
      and (v_entity_id is null or a.entity_id = v_entity_id)
      and (v_actor is null or a.actor_id = v_actor)
      and (v_from_ts is null or a.created_at >= v_from_ts)
      and (v_to_ts is null or a.created_at < v_to_ts)
      and (v_search = '' or lower(a.action) like '%' || v_search || '%'
           or lower(a.entity_type) like '%' || v_search || '%'
           or lower(coalesce(p.display_name, '')) like '%' || v_search || '%'
           or lower(coalesce(a.reason, '')) like '%' || v_search || '%')
  ),
  page as (
    select id from matched order by created_at desc, id
    limit v_page_size offset (v_page - 1) * v_page_size
  )
  select (select count(*)::integer from matched),
    coalesce((select jsonb_agg(to_jsonb(x) order by x.created_at desc, x.id)
      from (select a.*, p.display_name as actor_name
            from page pg join audit_logs a on a.id = pg.id
            left join profiles p on p.id = a.actor_id) x), '[]'::jsonb)
  into v_total, v_rows;
  return jsonb_build_object('rows', v_rows, 'total', v_total, 'page', v_page, 'page_size', v_page_size);
end;
$$;

revoke all on function members_list(jsonb) from public, anon;
revoke all on function membership_list(jsonb) from public, anon;
revoke all on function notifications_list(jsonb) from public, anon;
revoke all on function settings_audit(jsonb) from public, anon;
grant execute on function members_list(jsonb) to authenticated;
grant execute on function membership_list(jsonb) to authenticated;
grant execute on function notifications_list(jsonb) to authenticated;
grant execute on function settings_audit(jsonb) to authenticated;

-- ---------------------------------------------------------------------------
-- 10.5.5 report_run: month filter for staff_attendance, bounded default window
-- for the two unbounded history reports. Otherwise identical to the master.
-- ---------------------------------------------------------------------------
create or replace function report_run(p_type text, p_filters jsonb default '{}'::jsonb)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_gym uuid;
  v_from date := nullif(p_filters ->> 'from', '')::date;
  v_to date := nullif(p_filters ->> 'to', '')::date;
  v_rows jsonb;
  v_columns jsonb;
  v_totals jsonb;
  v_title text;
  v_note text;
  v_result jsonb;
  v_month text;
  v_month_start date;
begin
  perform assert_admin();
  v_gym := current_gym_id();
  if p_type = 'staff_attendance' and v_from is null and v_to is null then
    -- The Reports screen sends month=YYYY-MM for this report; the base report only read from/to.
    v_month := nullif(p_filters ->> 'month', '');
    if v_month ~ '^[0-9]{4}-(0[1-9]|1[0-2])$' then
      v_month_start := to_date(v_month || '-01', 'YYYY-MM-DD');
      p_filters := coalesce(p_filters, '{}'::jsonb) || jsonb_build_object(
        'from', v_month_start, 'to', (v_month_start + interval '1 month' - interval '1 day')::date);
    end if;
  elsif p_type in ('audit_logs', 'notification_history') and v_from is null and v_to is null then
    -- These tables grow without bound; an undated run returned every row ever written.
    p_filters := coalesce(p_filters, '{}'::jsonb) || jsonb_build_object('from', business_today() - 29, 'to', business_today());
    v_note := 'Last 30 days (choose dates for older records)';
  end if;
  if p_type = 'refunds_adjustments' then
    v_title := 'Refunds & adjustments';
    v_columns := jsonb_build_array(
      jsonb_build_object('key','document_no','label','Document','format','text'),
      jsonb_build_object('key','kind','label','Type','format','text'),
      jsonb_build_object('key','invoice_no','label','Invoice','format','text'),
      jsonb_build_object('key','member_name','label','Member','format','text'),
      jsonb_build_object('key','amount_minor','label','Amount','format','money'),
      jsonb_build_object('key','occurred_at','label','Date','format','datetime'),
      jsonb_build_object('key','reason','label','Reason','format','text'),
      jsonb_build_object('key','actor','label','By','format','text')
    );
    with combined as (
      select coalesce(a.adjustment_no, i.invoice_no || ' (cancelled)') as document_no,
        case a.adjustment_type when 'credit_note' then 'Credit note' when 'debit_note' then 'Debit note' else 'Cancellation' end as kind,
        i.invoice_no, m.full_name as member_name, a.amount_minor, a.created_at as occurred_at, a.reason,
        pr.display_name as actor,
        case a.adjustment_type when 'debit_note' then 0 else a.amount_minor end as reduces_minor
      from invoice_adjustments a join invoices i on i.id = a.invoice_id join members m on m.id = i.member_id
      left join profiles pr on pr.id = coalesce(a.created_by, a.approved_by)
      where a.gym_id = v_gym
      union all
      select p.receipt_no, 'Payment reversal', i.invoice_no, m.full_name, p.amount_minor, p.reversed_at, p.reversal_reason,
        pr.display_name, p.amount_minor
      from payments p join invoices i on i.id = p.invoice_id join members m on m.id = p.member_id
      left join audit_logs al on al.entity_id = p.id and al.action = 'payment.reversed'
      left join profiles pr on pr.id = al.actor_id
      where p.gym_id = v_gym and p.status = 'reversed'
    )
    select coalesce(jsonb_agg(to_jsonb(c) - 'reduces_minor' order by c.occurred_at desc), '[]'::jsonb),
           jsonb_build_array(
             jsonb_build_object('label','Entries','value', count(*)::text),
             jsonb_build_object('label','Value credited / reversed','value', to_char(coalesce(sum(c.reduces_minor), 0) / 100.0, 'FM999999990.00'))
           )
      into v_rows, v_totals
    from combined c
    where (v_from is null or (c.occurred_at at time zone 'Asia/Kolkata')::date >= v_from)
      and (v_to is null or (c.occurred_at at time zone 'Asia/Kolkata')::date <= v_to);
  elsif p_type = 'payment_disputes' then
    v_title := 'Payment disputes';
    v_columns := jsonb_build_array(
      jsonb_build_object('key','receipt_no','label','Receipt','format','text'),
      jsonb_build_object('key','member_name','label','Member','format','text'),
      jsonb_build_object('key','amount_minor','label','Amount','format','money'),
      jsonb_build_object('key','flagged_at','label','Flagged','format','datetime'),
      jsonb_build_object('key','reason','label','Reason','format','text'),
      jsonb_build_object('key','dispute_status','label','Status','format','status'),
      jsonb_build_object('key','resolved_at','label','Resolved','format','datetime'),
      jsonb_build_object('key','resolution_note','label','Resolution','format','text')
    );
    select coalesce(jsonb_agg(jsonb_build_object(
      'receipt_no', p.receipt_no, 'member_name', m.full_name, 'amount_minor', p.amount_minor,
      'flagged_at', p.dispute_flagged_at, 'reason', p.dispute_reason,
      'dispute_status', coalesce(p.dispute_status, 'open'), 'resolved_at', p.dispute_resolved_at,
      'resolution_note', p.dispute_resolution_note
    ) order by coalesce(p.dispute_flagged_at, p.received_at) desc), '[]'::jsonb) into v_rows
    from payments p join members m on m.id = p.member_id
    where p.gym_id = v_gym and (p.dispute_status is not null or p.status = 'disputed')
      and (v_from is null or (coalesce(p.dispute_flagged_at, p.received_at) at time zone 'Asia/Kolkata')::date >= v_from)
      and (v_to is null or (coalesce(p.dispute_flagged_at, p.received_at) at time zone 'Asia/Kolkata')::date <= v_to);
    v_totals := jsonb_build_array(
      jsonb_build_object('label','Disputes','value', jsonb_array_length(v_rows)::text),
      jsonb_build_object('label','Open','value', (select count(*) from jsonb_array_elements(v_rows) r where r ->> 'dispute_status' = 'open')::text)
    );
  else
    v_result := report_run_base(p_type, p_filters);
    if v_note is not null then
      v_result := jsonb_set(v_result, '{totals}', coalesce(v_result -> 'totals', '[]'::jsonb)
        || jsonb_build_array(jsonb_build_object('label', 'Period', 'value', v_note)));
    end if;
    return v_result;
  end if;
  return jsonb_build_object('title', v_title, 'columns', v_columns, 'rows', coalesce(v_rows, '[]'::jsonb),
    'totals', coalesce(v_totals, '[]'::jsonb), 'generated_at', now());
end;
$$;
revoke all on function report_run(text, jsonb) from public, anon;
grant execute on function report_run(text, jsonb) to authenticated;

-- ---------------------------------------------------------------------------
-- 10.5.6 Rate limiting for anon-callable RPCs
-- ---------------------------------------------------------------------------
-- Fixed-window counters keyed by an opaque bucket string such as
-- 'login_failed:ip:<addr>' or 'invoice_public:token:<sha256>'. Rows older than a
-- day are pruned opportunistically. Not exposed to API roles.
create table if not exists rate_limit_counters (
  bucket text not null,
  window_start timestamptz not null,
  hits integer not null default 0,
  primary key (bucket, window_start)
);
create index if not exists rate_limit_counters_window_idx on rate_limit_counters (window_start);
alter table rate_limit_counters enable row level security;
revoke all on rate_limit_counters from public, anon, authenticated;
grant all on rate_limit_counters to service_role;

-- Returns true when the call is allowed (hit counted), false once p_max hits
-- have been recorded in the current p_window_seconds window.
create or replace function rate_limit_hit(p_bucket text, p_max integer, p_window_seconds integer)
returns boolean
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  v_window timestamptz;
  v_hits integer;
begin
  if p_bucket is null or p_max is null or p_window_seconds is null or p_window_seconds < 1 then
    return true;
  end if;
  v_window := to_timestamp(floor(extract(epoch from clock_timestamp()) / p_window_seconds) * p_window_seconds);
  insert into rate_limit_counters as c (bucket, window_start, hits)
  values (left(p_bucket, 200), v_window, 1)
  on conflict (bucket, window_start) do update set hits = c.hits + 1
  returning hits into v_hits;
  if random() < 0.01 then
    delete from rate_limit_counters where window_start < now() - interval '1 day';
  end if;
  return v_hits <= p_max;
end;
$$;

-- Best-effort client address from the PostgREST request headers (Supabase
-- puts the caller in the first x-forwarded-for entry). Null when unknown.
create or replace function request_client_ip()
returns text
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_headers jsonb;
  v_ip text;
begin
  begin
    v_headers := nullif(current_setting('request.headers', true), '')::jsonb;
  exception when others then
    return null;
  end;
  v_ip := coalesce(
    nullif(trim(split_part(coalesce(v_headers ->> 'x-forwarded-for', ''), ',', 1)), ''),
    nullif(trim(coalesce(v_headers ->> 'cf-connecting-ip', '')), ''),
    nullif(trim(coalesce(v_headers ->> 'x-real-ip', '')), '')
  );
  return left(v_ip, 64);
end;
$$;

revoke all on function rate_limit_hit(text, integer, integer) from public, anon, authenticated;
revoke all on function request_client_ip() from public, anon, authenticated;
grant execute on function rate_limit_hit(text, integer, integer) to service_role;

-- auth_login_failure_record: master behaviour plus a per-client-IP ceiling
-- (30 failures per 5 minutes) so one client cannot use up the global quota.
create or replace function auth_login_failure_record(p_email text, p_reason text default null)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_hash text;
  v_profile profiles;
  v_recent integer;
  v_global integer;
  v_ip text;
begin
  if p_email is null or length(p_email) > 320 or position('@' in p_email) = 0 then return; end if;
  v_ip := request_client_ip();
  if v_ip is not null and not rate_limit_hit('login_failed:ip:' || v_ip, 30, 300) then return; end if;
  v_hash := security_email_hash(p_email);
  select count(*) into v_global from auth_security_events
    where event_type = 'login_failed' and created_at > now() - interval '5 minutes';
  if v_global >= 300 then return; end if;
  select count(*) into v_recent from auth_security_events
    where email_hash = v_hash and created_at > now() - interval '15 minutes';
  if v_recent >= 20 then return; end if;
  select * into v_profile from profiles where lower(email) = lower(trim(p_email)) limit 1;
  insert into auth_security_events (gym_id, user_id, event_type, email_hash, reason)
  values (v_profile.gym_id, v_profile.id,
    case when v_recent = 19 then 'login_rate_limited' else 'login_failed' end,
    v_hash, left(coalesce(p_reason, 'invalid_credentials'), 80));
  if v_profile.id is not null then
    insert into audit_logs (gym_id, actor_id, actor_role, action, entity_type, entity_id, reason, context)
    values (v_profile.gym_id, null, null, 'auth.login_failed', 'profile', v_profile.id,
      left(coalesce(p_reason, 'invalid_credentials'), 80), jsonb_build_object('attempts_15m', v_recent + 1));
  end if;
end;
$$;
revoke all on function auth_login_failure_record(text, text) from public;
grant execute on function auth_login_failure_record(text, text) to anon, authenticated;


-- Current hit count of a bucket in its current window (no increment).
create or replace function rate_limit_peek(p_bucket text, p_window_seconds integer)
returns integer
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select coalesce((
    select hits from rate_limit_counters
    where bucket = left(p_bucket, 200)
      and window_start = to_timestamp(floor(extract(epoch from clock_timestamp()) / p_window_seconds) * p_window_seconds)
  ), 0);
$$;
revoke all on function rate_limit_peek(text, integer) from public, anon, authenticated;

-- coupon_quote (section 10.1) lets a signed-in member probe codes. The 10.1
-- body is kept as coupon_quote_internal (not executable by API roles) and
-- coupon_quote becomes a wrapper that counts unknown codes per user:
-- members 10, staff/admin 60 per 15 minutes; beyond that it raises
-- RATE_LIMITED until the window ends. Valid or otherwise-invalid quotes are
-- not counted. Re-applying 10.1 replaces the wrapper with the plain body; this
-- block then moves it aside again.
do $$
declare
  v_def text;
begin
  if to_regprocedure('public.coupon_quote(text, uuid, uuid, text)') is null then
    raise notice 'coupon_quote not present; coupon rate limit skipped';
    return;
  end if;
  v_def := pg_get_functiondef('public.coupon_quote(text, uuid, uuid, text)'::regprocedure);
  if position('coupon_quote_internal' in v_def) = 0 then
    drop function if exists public.coupon_quote_internal(text, uuid, uuid, text);
    alter function public.coupon_quote(text, uuid, uuid, text) rename to coupon_quote_internal;
    revoke all on function public.coupon_quote_internal(text, uuid, uuid, text) from public, anon, authenticated;
    execute $f$
      create function public.coupon_quote(p_code text, p_plan_id uuid, p_member_id uuid, p_kind text)
      returns jsonb
      language plpgsql
      volatile
      security definer
      set search_path = public, pg_temp
      as $b$
      declare
        v_bucket text;
        v_max integer;
        v_quote jsonb;
      begin
        if auth.uid() is not null then
          v_bucket := 'coupon_quote:unknown:' || auth.uid()::text;
          v_max := case when current_role_name() = 'member' then 10 else 60 end;
          if rate_limit_peek(v_bucket, 900) >= v_max then
            perform app_error('RATE_LIMITED', 'Too many coupon codes tried. Try again in 15 minutes.');
          end if;
        end if;
        v_quote := coupon_quote_internal(p_code, p_plan_id, p_member_id, p_kind);
        if v_bucket is not null and v_quote ->> 'reason_code' = 'not_found' then
          perform rate_limit_hit(v_bucket, v_max, 900);
        end if;
        return v_quote;
      end;
      $b$
    $f$;
  end if;
  revoke all on function public.coupon_quote(text, uuid, uuid, text) from public, anon;
  grant execute on function public.coupon_quote(text, uuid, uuid, text) to authenticated;
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant execute on function public.coupon_quote(text, uuid, uuid, text) to service_role;
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- 10.5.7 RLS policies: evaluate auth.uid() and zero-argument helpers once per
-- statement. "(select f())" becomes an initplan instead of a per-row call.
-- Applies to every policy in schema public, including the v2 tables. Running
-- it again is a no-op (already-wrapped calls are skipped).
-- ---------------------------------------------------------------------------
do $$
declare
  r record;
  v_helpers text[] := array['auth.uid', 'auth.role', 'auth.jwt', 'is_admin', 'is_staff', 'is_member', 'current_gym_id',
                            'has_health_access', 'current_member_id', 'current_role_name', 'is_service_role'];
  v_helper text;
  v_qual text;
  v_check text;
  v_pattern text;
begin
  for r in select * from pg_policies where schemaname = 'public' loop
    v_qual := r.qual;
    v_check := r.with_check;
    foreach v_helper in array v_helpers loop
      -- Not already inside "SELECT f()" and not a qualified name such as public.is_admin / x.auth.uid.
      v_pattern := '(?<!SELECT )(?<![.\w])' || replace(v_helper, '.', '\.') || '\(\)';
      if v_qual is not null then
        v_qual := regexp_replace(v_qual, v_pattern, '(select ' || v_helper || '())', 'g');
      end if;
      if v_check is not null then
        v_check := regexp_replace(v_check, v_pattern, '(select ' || v_helper || '())', 'g');
      end if;
    end loop;
    if v_qual is distinct from r.qual then
      execute format('alter policy %I on %I.%I using (%s)', r.policyname, r.schemaname, r.tablename, v_qual);
    end if;
    if v_check is distinct from r.with_check then
      execute format('alter policy %I on %I.%I with check (%s)', r.policyname, r.schemaname, r.tablename, v_check);
    end if;
  end loop;
end;
$$;

-- ---------------------------------------------------------------------------
-- 10.5.8 Security definer functions always pin search_path (safety net; every
-- function in the master and v2 sections already sets it).
-- ---------------------------------------------------------------------------
do $$
declare
  r record;
begin
  for r in
    select p.oid::regprocedure as sig
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.prosecdef
      and not exists (select 1 from unnest(coalesce(p.proconfig, '{}')) c where c like 'search_path=%')
      and not exists (select 1 from pg_depend d where d.classid = 'pg_proc'::regclass and d.objid = p.oid and d.deptype = 'e')
  loop
    execute format('alter function %s set search_path = public, pg_temp', r.sig);
  end loop;
end;
$$;

-- ---------------------------------------------------------------------------
-- 10.5.9 Privilege sweep
-- ---------------------------------------------------------------------------
-- Supabase's default privileges grant anon/authenticated full access to new
-- tables and EXECUTE on new functions in schema public. Earlier sections revoke
-- per object; this sweep makes the end state explicit and catches anything
-- missed. It is re-run at the end of every delta.

-- Tables, views, sequences: anon gets nothing; authenticated may only SELECT
-- the four reference tables (still row-filtered by RLS). Writes go via RPCs.
do $$
declare
  r record;
  v_readable text[] := array['gyms', 'membership_plans', 'profiles', 'user_roles'];
begin
  for r in
    select c.oid::regclass as rel, c.relname
    from pg_class c
    where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p', 'v', 'm', 'f')
      and not exists (select 1 from pg_depend d where d.classid = 'pg_class'::regclass and d.objid = c.oid and d.deptype = 'e')
  loop
    execute format('revoke all on %s from public, anon', r.rel);
    if r.relname = any (v_readable) then
      execute format('revoke insert, update, delete, truncate, references, trigger on %s from authenticated', r.rel);
      execute format('grant select on %s to authenticated', r.rel);
    else
      execute format('revoke all on %s from authenticated', r.rel);
    end if;
  end loop;
end;
$$;
revoke all on all sequences in schema public from public, anon, authenticated;

-- Functions: nothing is executable through PUBLIC. authenticated keeps exactly
-- the functions it could already execute, minus trigger functions and
-- *_base / *_internal helpers. anon may execute only the allow-list below.
-- service_role keeps whatever it could already execute.
do $$
declare
  r record;
  v_anon_allow text[] := array[
    'auth_login_failure_record(text, text)',
    'invoice_public_get(text)',
    'public_site_profile(uuid)'
  ];
  -- SECURITY DEFINER helpers that take an arbitrary member id and return that
  -- member's status / balance / membership row without any tenant or role
  -- check. They are only meant to be called from other server functions.
  v_auth_deny text[] := array[
    'derive_member_status(uuid)',
    'member_outstanding(uuid)',
    'current_membership_for(uuid)'
  ];
  v_auth boolean;
  v_service boolean;
begin
  for r in
    select p.oid, p.oid::regprocedure as sig, p.proname || '(' || oidvectortypes(p.proargtypes) || ')' as shortsig,
           p.prorettype = 'trigger'::regtype as is_trigger, p.proname
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.prokind in ('f', 'p')
      and not exists (select 1 from pg_depend d where d.classid = 'pg_proc'::regclass and d.objid = p.oid and d.deptype = 'e')
  loop
    v_auth := has_function_privilege('authenticated', r.oid, 'execute')
      and not r.is_trigger and r.proname not like '%\_base' and r.proname not like '%\_internal'
      and not (r.shortsig = any (v_auth_deny));
    v_service := has_function_privilege('service_role', r.oid, 'execute');
    execute format('revoke execute on function %s from public, anon', r.sig);
    if v_auth then
      execute format('grant execute on function %s to authenticated', r.sig);
    else
      execute format('revoke execute on function %s from authenticated', r.sig);
    end if;
    if v_service then
      execute format('grant execute on function %s to service_role', r.sig);
    end if;
    if r.shortsig = any (v_anon_allow) then
      execute format('grant execute on function %s to anon', r.sig);
    end if;
  end loop;
end;
$$;

-- ---------------------------------------------------------------------------
-- 10.5.10 Statement timeouts for API roles (Supabase ships 3s/8s; set them only
-- where nothing is configured so a dashboard override is never clobbered).
-- ---------------------------------------------------------------------------
do $$
declare
  v_role text;
  v_value text;
begin
  foreach v_role in array array['anon', 'authenticated'] loop
    v_value := case v_role when 'anon' then '3s' else '8s' end;
    if exists (select 1 from pg_roles where rolname = v_role)
       and not exists (
         select 1 from pg_db_role_setting s join pg_roles r on r.oid = s.setrole
         where r.rolname = v_role and s.setdatabase = 0
           and exists (select 1 from unnest(s.setconfig) c where c like 'statement_timeout=%')
       ) then
      begin
        execute format('alter role %I set statement_timeout = %L', v_role, v_value);
      exception when insufficient_privilege then
        raise notice 'statement_timeout for % not set (insufficient privilege)', v_role;
      end;
    end if;
  end loop;
end;
$$;

-- Fresh planner statistics for the new indexes.
analyze members;
analyze memberships;
analyze invoices;
analyze payments;
analyze notification_outbox;
analyze audit_logs;


-- ---------------------------------------------------------------------------
-- 10.6 Public site profile
-- ---------------------------------------------------------------------------

-- ===========================================================================
-- 10.6 Public website profile + app download links
-- ===========================================================================
-- The public landing page (https://rangade-gymnasium.vercel.app/) reads one
-- anon-callable RPC, public_site_profile(), that returns ONLY public business
-- facts: display name, address, phone, email, opening hours text, WhatsApp
-- number, app download links and (when settings.public_show_plans is not
-- false) the active plans' name / duration label / price / tax flag. Nothing
-- about members, staff, payments or health is ever read or returned.
--
-- Settings keys (gyms.settings), validated by a trigger on gyms so every
-- write path (settings_update, public_site_settings_save, service role) is
-- covered:
--   public_show_plans     boolean (default true)
--   public_opening_hours  text <= 300 chars
--   android_apk_url, play_store_url, app_store_url, ios_testflight_url
--                         https:// URLs only (<= 500 chars)
--
-- Rate limit: reuses the 10.5 performance section's rate_limit_hit() /
-- request_client_ip() (so 10.5 must be applied first): 60 calls per minute
-- per client address (hashed in the bucket key) plus a global ceiling.
--
-- Idempotent: safe to apply to a database that already has the master.

-- ---------------------------------------------------------------------------
-- Settings validation (trigger on gyms)
-- ---------------------------------------------------------------------------
create or replace function public_site_url_is_valid(p_url text)
returns boolean
language sql
immutable
set search_path = public, pg_temp
as $$
  select p_url is not null
    and length(p_url) <= 500
    and p_url ~ '^https://[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?(\.[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?)+(:[0-9]{1,5})?(/[^[:space:]"<>\\`]*)?$';
$$;

create or replace function public_site_settings_validate(p_settings jsonb)
returns void
language plpgsql
immutable
set search_path = public, pg_temp
as $$
declare
  v_key text;
  v_val jsonb;
begin
  if p_settings is null or jsonb_typeof(p_settings) <> 'object' then return; end if;
  v_val := p_settings -> 'public_show_plans';
  if v_val is not null and jsonb_typeof(v_val) not in ('boolean', 'null') then
    perform app_error('VALIDATION', 'Show plan prices must be on or off.');
  end if;
  v_val := p_settings -> 'public_opening_hours';
  if v_val is not null and jsonb_typeof(v_val) <> 'null' then
    if jsonb_typeof(v_val) <> 'string' or length(v_val #>> '{}') > 300 then
      perform app_error('VALIDATION', 'Opening hours must be text of at most 300 characters.');
    end if;
  end if;
  foreach v_key in array array['android_apk_url', 'play_store_url', 'app_store_url', 'ios_testflight_url'] loop
    v_val := p_settings -> v_key;
    if v_val is not null and jsonb_typeof(v_val) <> 'null' and not (jsonb_typeof(v_val) = 'string' and (v_val #>> '{}') = '') then
      if jsonb_typeof(v_val) <> 'string' or not public_site_url_is_valid(v_val #>> '{}') then
        perform app_error('VALIDATION', 'App links must be full https:// web addresses.', jsonb_build_object('field', v_key));
      end if;
    end if;
  end loop;
end;
$$;

create or replace function gyms_public_site_settings_check()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  if tg_op = 'INSERT' or new.settings is distinct from old.settings then
    perform public_site_settings_validate(new.settings);
  end if;
  return new;
end;
$$;

drop trigger if exists gyms_public_site_settings_check on gyms;
create trigger gyms_public_site_settings_check
  before insert or update of settings on gyms
  for each row execute function gyms_public_site_settings_check();

-- ---------------------------------------------------------------------------
-- Public profile (anon)
-- ---------------------------------------------------------------------------
create or replace function public_site_duration_label(p_plan membership_plans)
returns text
language sql
immutable
set search_path = public, pg_temp
as $$
  select case
    when p_plan.plan_type = 'custom' or coalesce(p_plan.duration_months, 0) = 0 then
      coalesce(p_plan.duration_days, 0)::text || case when p_plan.duration_days = 1 then ' day' else ' days' end
    when p_plan.duration_months % 12 = 0 then
      (p_plan.duration_months / 12)::text || case when p_plan.duration_months = 12 then ' year' else ' years' end
    else
      p_plan.duration_months::text || case when p_plan.duration_months = 1 then ' month' else ' months' end
  end;
$$;

-- The deployment serves one gym. p_gym_id is optional (tests / future
-- multi-site); without it the oldest gym is used.
create or replace function public_site_profile(p_gym_id uuid default null)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_gym gyms;
  v_settings jsonb;
  v_client text;
  v_show_plans boolean;
  v_plans jsonb := '[]'::jsonb;
  v_whatsapp text;
  v_link text;
  v_links jsonb := '{}'::jsonb;
  v_key text;
begin
  if not rate_limit_hit('public_site:all', 3000, 60) then
    perform app_error('RATE_LIMITED', 'Too many requests. Try again in a minute.');
  end if;
  v_client := request_client_ip();
  if v_client is not null
     and not rate_limit_hit('public_site:ip:' || encode(sha256(convert_to(v_client, 'UTF8')), 'hex'), 60, 60) then
    perform app_error('RATE_LIMITED', 'Too many requests. Try again in a minute.');
  end if;

  if p_gym_id is not null then
    select * into v_gym from gyms where id = p_gym_id;
  else
    select * into v_gym from gyms order by created_at, id limit 1;
  end if;
  if v_gym.id is null then
    perform app_error('NOT_FOUND', 'The gym profile is not available.');
  end if;
  v_settings := coalesce(v_gym.settings, '{}'::jsonb);
  v_show_plans := coalesce(case when jsonb_typeof(v_settings -> 'public_show_plans') = 'boolean'
    then (v_settings ->> 'public_show_plans')::boolean end, true);

  if v_show_plans then
    select coalesce(jsonb_agg(jsonb_build_object(
        'name', p.name,
        'duration_label', public_site_duration_label(p),
        'price_minor', p.price_minor,
        -- true when the shown price is the final price (inclusive of tax, or untaxed)
        'tax_inclusive', (p.tax_inclusive or p.tax_rate_bps = 0)
      ) order by p.price_minor, p.name), '[]'::jsonb)
      into v_plans
    from membership_plans p
    where p.gym_id = v_gym.id and p.is_active;
  end if;

  foreach v_key in array array['android_apk_url', 'play_store_url', 'app_store_url', 'ios_testflight_url'] loop
    v_link := nullif(trim(coalesce(v_settings ->> v_key, '')), '');
    v_links := v_links || jsonb_build_object(
      case v_key when 'android_apk_url' then 'android_url' when 'ios_testflight_url' then 'ios_url' else v_key end,
      case when public_site_url_is_valid(v_link) then v_link end);
  end loop;

  v_whatsapp := regexp_replace(coalesce(nullif(v_settings ->> 'whatsapp_own_number', ''),
    nullif(v_settings ->> 'support_phone', ''), v_gym.phone, ''), '[^0-9]', '', 'g');
  if length(v_whatsapp) = 10 then v_whatsapp := '91' || v_whatsapp; end if;

  return jsonb_build_object(
    'display_name', v_gym.display_name,
    'address_line1', v_gym.address_line1,
    'address_line2', v_gym.address_line2,
    'city', v_gym.city,
    'state', v_gym.state,
    'postal_code', v_gym.postal_code,
    'country', v_gym.country,
    'phone', coalesce(nullif(v_settings ->> 'support_phone', ''), v_gym.phone),
    'email', coalesce(nullif(v_settings ->> 'support_email', ''), v_gym.email),
    'opening_hours', nullif(trim(coalesce(v_settings ->> 'public_opening_hours', '')), ''),
    'whatsapp', nullif(v_whatsapp, ''),
    'show_plans', v_show_plans,
    'plans', v_plans
  ) || v_links;
end;
$$;

-- ---------------------------------------------------------------------------
-- Admin read/save of the website keys (manage_settings)
-- ---------------------------------------------------------------------------
create or replace function assert_public_site_admin()
returns void
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_perm text;
begin
  perform assert_admin();
  select ur.permissions ->> 'manage_settings' into v_perm
  from user_roles ur where ur.user_id = auth.uid();
  if coalesce(v_perm::boolean, true) = false then
    perform app_error('FORBIDDEN', 'You need the manage settings permission to change the website.');
  end if;
end;
$$;

create or replace function public_site_settings_get()
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_settings jsonb;
begin
  perform assert_admin();
  select coalesce(settings, '{}'::jsonb) into v_settings from gyms where id = current_gym_id();
  return jsonb_build_object(
    'public_show_plans', coalesce(case when jsonb_typeof(v_settings -> 'public_show_plans') = 'boolean'
      then (v_settings ->> 'public_show_plans')::boolean end, true),
    'public_opening_hours', nullif(v_settings ->> 'public_opening_hours', ''),
    'android_apk_url', nullif(v_settings ->> 'android_apk_url', ''),
    'play_store_url', nullif(v_settings ->> 'play_store_url', ''),
    'app_store_url', nullif(v_settings ->> 'app_store_url', ''),
    'ios_testflight_url', nullif(v_settings ->> 'ios_testflight_url', '')
  );
end;
$$;

create or replace function public_site_settings_save(p_payload jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_allowed text[] := array['public_show_plans', 'public_opening_hours', 'android_apk_url', 'play_store_url', 'app_store_url', 'ios_testflight_url'];
  v_key text;
  v_patch jsonb := '{}'::jsonb;
  v_remove text[] := '{}';
  v_val jsonb;
  v_gym_id uuid := current_gym_id();
  v_before jsonb;
begin
  perform assert_public_site_admin();
  if p_payload is null or jsonb_typeof(p_payload) <> 'object' then
    perform app_error('VALIDATION', 'Nothing to save.');
  end if;
  for v_key in select jsonb_object_keys(p_payload) loop
    if not v_key = any (v_allowed) then
      perform app_error('VALIDATION', 'Unknown website setting.', jsonb_build_object('field', v_key));
    end if;
    v_val := p_payload -> v_key;
    if v_key <> 'public_show_plans' and v_val is not null and jsonb_typeof(v_val) = 'string' then
      v_val := to_jsonb(trim(v_val #>> '{}'));
    end if;
    if jsonb_typeof(v_val) = 'null' or v_val = '""'::jsonb then
      v_remove := v_remove || v_key;
    else
      v_patch := v_patch || jsonb_build_object(v_key, v_val);
    end if;
  end loop;
  perform public_site_settings_validate(v_patch);

  select public_site_settings_get() into v_before;
  update gyms
     set settings = (coalesce(settings, '{}'::jsonb) - v_remove) || v_patch,
         updated_at = now()
   where id = v_gym_id;
  perform write_audit('settings.public_site_update', 'gym', v_gym_id, null,
    jsonb_build_object('before', v_before, 'changed_keys', to_jsonb(array(select jsonb_object_keys(p_payload)))));
  return public_site_settings_get();
end;
$$;

-- ---------------------------------------------------------------------------
-- Grants
-- ---------------------------------------------------------------------------
revoke all on function public_site_url_is_valid(text) from public, anon;
revoke all on function public_site_settings_validate(jsonb) from public, anon, authenticated;
revoke all on function gyms_public_site_settings_check() from public, anon, authenticated;
revoke all on function public_site_duration_label(membership_plans) from public, anon, authenticated;
revoke all on function assert_public_site_admin() from public, anon, authenticated;
revoke all on function public_site_profile(uuid) from public;
revoke all on function public_site_settings_get() from public, anon;
revoke all on function public_site_settings_save(jsonb) from public, anon;
grant execute on function public_site_profile(uuid) to anon, authenticated, service_role;
grant execute on function public_site_url_is_valid(text) to authenticated, service_role;
grant execute on function public_site_settings_get() to authenticated, service_role;
grant execute on function public_site_settings_save(jsonb) to authenticated, service_role;


-- ===========================================================================
-- 11. PRODUCTION AUDIT FIXES (idempotent; also applied as a delta to live)
--     11.1 security -> 11.2 business correctness -> 11.3 scale/performance
-- ===========================================================================

-- ---------------------------------------------------------------------------
-- 11.1 Security: authorization fixes, search_path, policies, rate limits
-- ---------------------------------------------------------------------------

-- ===========================================================================
-- 11.1 v3: security hardening (auth, privileges, RLS, search_path, rate limits)
-- ===========================================================================
-- Idempotent: applied after section 10 on fresh installs and as a delta to the
-- live database. Found by the 11.1 RPC authorization catalogue test, which calls
-- every function executable by `authenticated` as anon / member / staff /
-- admin-of-another-gym / suspended admin / owner and checks for denials, data
-- leaks (victim sentinels) and cross-tenant writes.
--
--   1. health_list: a member could read the full health-declaration history of
--      any other member of the gym who has no linked login (auth_user_id NULL
--      made the ownership test NULL, and `not (NULL or false)` does not raise).
--      Fixed with null-safe ownership.
--   2. member_get: a suspended/deactivated admin or staff account (JWT still
--      valid until expiry) could read full member records including the health
--      declaration, because member_get_base reads user_roles without the
--      account-status check. The wrapper now requires an active role first.
--   3. hook_password_verification_attempt (optional Auth hook): besides the
--      audit row it now enforces an attempt limit (SOP 6: attempt limits) -
--      after 10 failed password checks for an account in 15 minutes further
--      attempts are rejected until the window passes. Only failures recorded
--      by the hook itself count (the anon-callable auth_login_failure_record
--      cannot lock anybody out).
--   4. request_client_ip: prefer Cloudflare's cf-connecting-ip (set by the edge,
--      not by the client) over the client-supplied first X-Forwarded-For hop.
--   5. search_path pinned on every remaining public function (advisor
--      function_search_path_mutable, 38 functions). Generic and re-runnable.
--   6. Explicit deny-all policies on the four server-only tables
--      (rls_enabled_no_policy): health_declaration_reviews, invoice_share_links,
--      provider_webhook_events, rate_limit_counters. No client grants exist;
--      the policies document that and keep the advisor quiet.
--   7. multiple_permissive_policies (17): each table's `*_admin FOR ALL` policy
--      plus the per-command policies are merged into one permissive policy per
--      command (USING / WITH CHECK OR-ed), which is exactly the same access.
--   8. Storage policies: helper calls wrapped in (select ...) so they are
--      evaluated once per statement, same access (guarded: storage schema).
-- ===========================================================================

-- ---------------------------------------------------------------------------
-- 11.1.1 health_list: null-safe "own declaration" test
-- ---------------------------------------------------------------------------
create or replace function health_list(p_member_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_role user_role;
  v_member members;
  v_rows jsonb;
  v_own boolean;
begin
  v_role := current_role_name();
  if v_role is null then perform app_error('FORBIDDEN', 'You do not have permission to view this health information.'); end if;
  select * into v_member from members where id = p_member_id and gym_id = current_gym_id();
  if v_member.id is null then perform app_error('NOT_FOUND', 'Member record not found.'); end if;
  -- auth_user_id is NULL for members without a login: never "own" in that case.
  v_own := coalesce(v_role = 'member' and v_member.auth_user_id is not null and v_member.auth_user_id = auth.uid(), false);
  if not (v_own or (v_role in ('admin', 'staff') and coalesce(has_health_access(), false))) then
    perform app_error('FORBIDDEN', 'You do not have permission to view this health information.');
  end if;
  select coalesce(jsonb_agg(
    case when v_own then to_jsonb(h) else to_jsonb(h) || jsonb_build_object(
      'requires_owner_review', coalesce(r.requires_owner_review, false),
      'flag_reason', r.flag_reason, 'flagged_at', r.flagged_at,
      'reviewed_by', r.reviewed_by, 'reviewed_by_name', rp.display_name,
      'reviewed_at', r.reviewed_at, 'review_note', r.review_note) end
    order by h.version desc), '[]'::jsonb) into v_rows
  from health_declarations h
  left join health_declaration_reviews r on r.declaration_id = h.id
  left join profiles rp on rp.id = r.reviewed_by
  where h.member_id = p_member_id;
  if not v_own then
    perform log_health_access(p_member_id, 'history_view');
    perform write_audit('health_declaration.viewed', 'health_declaration', null, null, jsonb_build_object('member_id', p_member_id));
  end if;
  return v_rows;
end;
$$;
revoke all on function health_list(uuid) from public, anon;
grant execute on function health_list(uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- 11.1.2 member_get: active role required before the base read
-- ---------------------------------------------------------------------------
create or replace function member_get(p_member_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_result jsonb;
  v_role user_role;
begin
  -- current_role_name() is NULL for suspended/deactivated/invited accounts.
  v_role := current_role_name();
  if v_role is null then perform app_error('FORBIDDEN', 'This account is not active. Contact the gym owner.'); end if;
  v_result := member_get_base(p_member_id);
  if v_role in ('admin', 'staff') then
    if not coalesce(has_health_access(), false) then
      v_result := v_result || jsonb_build_object('health_declaration', null, 'health_restricted', true);
    elsif v_result -> 'health_declaration' is not null and jsonb_typeof(v_result -> 'health_declaration') = 'object' then
      perform log_health_access(p_member_id, 'profile_view');
    end if;
  end if;
  return v_result;
end;
$$;
revoke all on function member_get(uuid) from public, anon;
grant execute on function member_get(uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- 11.1.3 Password verification hook: audit + attempt limit
-- ---------------------------------------------------------------------------
create or replace function hook_password_verification_attempt(event jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_profile profiles;
  v_hash text;
  v_failures integer;
begin
  select * into v_profile from profiles where id = nullif(event ->> 'user_id', '')::uuid;
  if v_profile.id is null then return jsonb_build_object('decision', 'continue'); end if;
  v_hash := security_email_hash(v_profile.email);
  if coalesce((event ->> 'valid')::boolean, true) = false then
    insert into auth_security_events (gym_id, user_id, event_type, email_hash, reason)
    values (v_profile.gym_id, v_profile.id, 'login_failed', v_hash, 'auth_hook');
  end if;
  -- Only failures recorded here (real password checks) count towards the limit.
  select count(*) into v_failures from auth_security_events
  where email_hash = v_hash and event_type = 'login_failed' and reason = 'auth_hook'
    and created_at > now() - interval '15 minutes';
  if v_failures >= 10 then
    if v_failures = 10 and coalesce((event ->> 'valid')::boolean, true) = false then
      insert into auth_security_events (gym_id, user_id, event_type, email_hash, reason)
      values (v_profile.gym_id, v_profile.id, 'login_rate_limited', v_hash, 'auth_hook');
    end if;
    return jsonb_build_object('decision', 'reject',
      'message', 'Too many failed sign-in attempts. Wait 15 minutes or reset your password.',
      'should_logout_user', false);
  end if;
  return jsonb_build_object('decision', 'continue');
exception when others then
  return jsonb_build_object('decision', 'continue');
end;
$$;
revoke all on function hook_password_verification_attempt(jsonb) from public, anon, authenticated;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'supabase_auth_admin') then
    execute 'grant execute on function public.hook_password_verification_attempt(jsonb) to supabase_auth_admin';
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- 11.1.4 Client IP for rate limits: edge-set header first
-- ---------------------------------------------------------------------------
create or replace function request_client_ip()
returns text
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_headers jsonb;
  v_ip text;
begin
  begin
    v_headers := nullif(current_setting('request.headers', true), '')::jsonb;
  exception when others then
    return null;
  end;
  -- cf-connecting-ip is written by Cloudflare in front of the Supabase API and
  -- cannot be supplied by the client; the first X-Forwarded-For hop can.
  v_ip := coalesce(
    nullif(trim(coalesce(v_headers ->> 'cf-connecting-ip', '')), ''),
    nullif(trim(split_part(coalesce(v_headers ->> 'x-forwarded-for', ''), ',', 1)), ''),
    nullif(trim(coalesce(v_headers ->> 'x-real-ip', '')), '')
  );
  return left(v_ip, 64);
end;
$$;
revoke all on function request_client_ip() from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 11.1.5 Pin search_path on every public function that has none
-- (re-runnable; run again after any later section that recreates functions)
-- ---------------------------------------------------------------------------
do $$
declare
  r record;
begin
  for r in
    select p.oid::regprocedure as sig
    from pg_proc p
    where p.pronamespace = 'public'::regnamespace
      and p.prokind in ('f', 'p')
      and not exists (select 1 from pg_depend d where d.classid = 'pg_proc'::regclass and d.objid = p.oid and d.deptype = 'e')
      and not exists (select 1 from unnest(coalesce(p.proconfig, '{}')) c where c like 'search_path=%')
  loop
    -- extensions: pgcrypto / pg_trgm live there on Supabase
    execute format('alter function %s set search_path = public, extensions, pg_temp', r.sig);
  end loop;
end;
$$;

-- ---------------------------------------------------------------------------
-- 11.1.6 Server-only tables: explicit deny-all policies
-- ---------------------------------------------------------------------------
do $$
declare
  v_table text;
begin
  foreach v_table in array array['health_declaration_reviews', 'invoice_share_links', 'provider_webhook_events', 'rate_limit_counters'] loop
    if to_regclass('public.' || v_table) is not null then
      execute format('alter table public.%I enable row level security', v_table);
      execute format('drop policy if exists %I on public.%I', v_table || '_no_client_access', v_table);
      -- Read and written only by SECURITY DEFINER functions / the service role.
      execute format('create policy %I on public.%I as restrictive for all to anon, authenticated using (false) with check (false)',
        v_table || '_no_client_access', v_table);
    end if;
  end loop;
end;
$$;

-- ---------------------------------------------------------------------------
-- 11.1.7 One permissive policy per (table, command) for `authenticated`
-- ---------------------------------------------------------------------------
-- For every table where more than one permissive policy applies to the same
-- command (a FOR ALL policy applies to every command), replace them with one
-- policy per command whose USING / WITH CHECK is the OR of the policies that
-- applied to that command. Postgres combines
-- permissive policies with OR, so access is unchanged.
do $$
declare
  t record;
  v_cmd text;
  v_using text;
  v_check text;
  v_names text[];
  v_name text;
begin
  for t in
    select distinct a.tablename
    from pg_policies a
    join pg_policies b on b.schemaname = a.schemaname and b.tablename = a.tablename and b.policyname <> a.policyname
    where a.schemaname = 'public' and a.permissive = 'PERMISSIVE' and b.permissive = 'PERMISSIVE'
      and a.roles = '{authenticated}' and b.roles = '{authenticated}'
      and (a.cmd = b.cmd or a.cmd = 'ALL' or b.cmd = 'ALL')
  loop
    -- every permissive authenticated policy on the table must be one we can merge
    if exists (select 1 from pg_policies p where p.schemaname = 'public' and p.tablename = t.tablename
                 and p.permissive = 'PERMISSIVE' and p.roles <> '{authenticated}') then
      continue;
    end if;
    create temp table if not exists rg_policy_merge (tablename text, cmd text, using_expr text, check_expr text);
    delete from rg_policy_merge;
    foreach v_cmd in array array['SELECT', 'INSERT', 'UPDATE', 'DELETE'] loop
      select string_agg('(' || p.qual || ')', ' or ' order by p.policyname)
        into v_using
      from pg_policies p
      where p.schemaname = 'public' and p.tablename = t.tablename and p.permissive = 'PERMISSIVE'
        and p.roles = '{authenticated}' and p.cmd in ('ALL', v_cmd) and p.qual is not null;
      select string_agg('(' || coalesce(p.with_check, p.qual) || ')', ' or ' order by p.policyname)
        into v_check
      from pg_policies p
      where p.schemaname = 'public' and p.tablename = t.tablename and p.permissive = 'PERMISSIVE'
        and p.roles = '{authenticated}' and p.cmd in ('ALL', v_cmd) and coalesce(p.with_check, p.qual) is not null;
      insert into rg_policy_merge values (t.tablename, v_cmd, v_using, v_check);
    end loop;
    select array_agg(p.policyname) into v_names from pg_policies p
    where p.schemaname = 'public' and p.tablename = t.tablename and p.permissive = 'PERMISSIVE' and p.roles = '{authenticated}';
    foreach v_name in array v_names loop
      execute format('drop policy %I on public.%I', v_name, t.tablename);
    end loop;
    for v_cmd, v_using, v_check in select m.cmd, m.using_expr, m.check_expr from rg_policy_merge m loop
      v_name := t.tablename || '_' || lower(v_cmd);
      if v_cmd = 'SELECT' and v_using is not null then
        execute format('create policy %I on public.%I for select to authenticated using (%s)', v_name, t.tablename, v_using);
      elsif v_cmd = 'INSERT' and v_check is not null then
        execute format('create policy %I on public.%I for insert to authenticated with check (%s)', v_name, t.tablename, v_check);
      elsif v_cmd = 'UPDATE' and v_using is not null then
        execute format('create policy %I on public.%I for update to authenticated using (%s) with check (%s)',
          v_name, t.tablename, v_using, coalesce(v_check, v_using));
      elsif v_cmd = 'DELETE' and v_using is not null then
        execute format('create policy %I on public.%I for delete to authenticated using (%s)', v_name, t.tablename, v_using);
      end if;
    end loop;
  end loop;
  drop table if exists rg_policy_merge;
end;
$$;

-- ---------------------------------------------------------------------------
-- 11.1.8 Storage policies (unchanged access; helpers evaluated once per statement)
-- ---------------------------------------------------------------------------
do $$
begin
  if to_regclass('storage.buckets') is null or to_regclass('storage.objects') is null then
    raise notice 'storage schema not present; skipping storage policy refresh';
    return;
  end if;
  -- Private buckets with size and type limits (no SVG/HTML: never rendered inline).
  update storage.buckets set public = false where id in ('member-photos', 'documents') and public;

  execute 'drop policy if exists rangade_member_photos_read on storage.objects';
  execute $p$create policy rangade_member_photos_read on storage.objects for select to authenticated
    using (bucket_id = 'member-photos' and (storage.foldername(name))[1] = (select public.current_gym_id())::text
      and ((select public.is_admin()) or (select public.is_staff())
           or exists (select 1 from public.members m where m.auth_user_id = (select auth.uid())
                        and m.id::text = (storage.foldername(name))[2])))$p$;
  execute 'drop policy if exists rangade_member_photos_write on storage.objects';
  execute $p$create policy rangade_member_photos_write on storage.objects for insert to authenticated
    with check (bucket_id = 'member-photos' and (select public.is_admin())
      and (storage.foldername(name))[1] = (select public.current_gym_id())::text)$p$;
  execute 'drop policy if exists rangade_member_photos_update on storage.objects';
  execute $p$create policy rangade_member_photos_update on storage.objects for update to authenticated
    using (bucket_id = 'member-photos' and (select public.is_admin()) and (storage.foldername(name))[1] = (select public.current_gym_id())::text)
    with check (bucket_id = 'member-photos' and (select public.is_admin()) and (storage.foldername(name))[1] = (select public.current_gym_id())::text)$p$;
  execute 'drop policy if exists rangade_member_photos_delete on storage.objects';
  execute $p$create policy rangade_member_photos_delete on storage.objects for delete to authenticated
    using (bucket_id = 'member-photos' and (select public.is_admin()) and (storage.foldername(name))[1] = (select public.current_gym_id())::text)$p$;
  execute 'drop policy if exists rangade_documents_read on storage.objects';
  execute $p$create policy rangade_documents_read on storage.objects for select to authenticated
    using (bucket_id = 'documents' and (storage.foldername(name))[1] = (select public.current_gym_id())::text
      and ((select public.is_admin())
           or exists (select 1 from public.members m where m.auth_user_id = (select auth.uid())
                        and m.id::text = (storage.foldername(name))[2])))$p$;
  execute 'drop policy if exists rangade_documents_write on storage.objects';
  execute $p$create policy rangade_documents_write on storage.objects for insert to authenticated
    with check (bucket_id = 'documents' and (select public.is_admin()) and (storage.foldername(name))[1] = (select public.current_gym_id())::text)$p$;
end;
$$;


-- ---------------------------------------------------------------------------
-- 11.2 Business correctness: merge, freeze/extend, locking, reminders policy, attendance
-- ---------------------------------------------------------------------------

-- ===========================================================================
-- 11.2 Business correctness (v3 audit)
-- ===========================================================================
-- Idempotent: safe to append to the master and to apply as a delta to a live
-- database that already has sections 1-10 (and 11.1). Owns domain RPC bodies.
--
--  11.2.1  Schema: outbox occurrence (overdue cadence), membership freeze days used
--  11.2.2  Append-only guards accept a member_id-only move during a merge
--  11.2.3  member_merge moves every child record, locks both rows, refuses
--          overlapping periods, carries the member login across
--  11.2.4  member_create serialises on the normalised mobile number
--  11.2.5  Plans/memberships: GST off means no tax, discount < price, member
--          row lock against overlapping concurrent periods, one invoice per
--          membership under concurrency, invoice dated in the current FY
--  11.2.6  Freeze/extend/hold: cumulative freeze cap, no overlap with a later
--          period, status from effective dates
--  11.2.7  Payments: reminder stop / follow-up use the real balance (credit and
--          debit notes included)
--  11.2.8  Reminder cancellation also clears the own-WhatsApp manual queue
--  11.2.9  Scheduler applies settings.reminder_policy (overdue cadence, stop
--          condition, delivery attempts)
--  11.2.10 Attendance: check-out after midnight IST, correction validation,
--          monthly summary keeps staff deactivated later
--  11.2.11 Health declarations: version allocation serialised per member
--  11.2.12 Registration welcome reaches the own-WhatsApp queue for an enquiry
--          (IT-1); scheduler reports skipped_inactive_template (IT-2)
-- ===========================================================================

-- ---------------------------------------------------------------------------
-- 11.2.1 Schema
-- ---------------------------------------------------------------------------
alter table notification_outbox add column if not exists occurrence integer not null default 1;
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'notification_outbox_occurrence_check'
                 and conrelid = 'notification_outbox'::regclass) then
    alter table notification_outbox add constraint notification_outbox_occurrence_check check (occurrence between 1 and 50);
  end if;
end $$;

alter table memberships add column if not exists freeze_days_used integer not null default 0;
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'memberships_freeze_days_used_check'
                 and conrelid = 'memberships'::regclass) then
    alter table memberships add constraint memberships_freeze_days_used_check check (freeze_days_used >= 0);
    -- One-time backfill: before 11.2 only the latest freeze was kept on the row.
    update memberships set freeze_days_used = (freeze_end - freeze_start) + 1
    where freeze_start is not null and freeze_end is not null and freeze_days_used = 0;
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- 11.2.2 Append-only guards: allow only a member_id move inside member_merge
-- (transaction-local flag set by member_merge; API roles cannot write these
-- tables directly, so they cannot use the flag).
-- ---------------------------------------------------------------------------
create or replace function protect_invoice_adjustment()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $fn$
begin
  if tg_op = 'UPDATE'
     and coalesce(current_setting('rangade.member_merge', true), '') = 'on'
     and (to_jsonb(new) - 'member_id') = (to_jsonb(old) - 'member_id') then
    return new;
  end if;
  raise exception 'Invoice adjustments are append-only.' using errcode = 'check_violation';
end;
$fn$;

create or replace function protect_append_only()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $fn$
begin
  if tg_op = 'UPDATE' and tg_table_name = 'health_access_log'
     and coalesce(current_setting('rangade.member_merge', true), '') = 'on'
     and (to_jsonb(new) - 'member_id') = (to_jsonb(old) - 'member_id') then
    return new;
  end if;
  raise exception '% is append-only.', tg_table_name using errcode = 'check_violation';
end;
$fn$;

-- ---------------------------------------------------------------------------
-- 11.2.3 member_merge
-- ---------------------------------------------------------------------------
create or replace function member_merge(p_source_id uuid, p_target_id uuid, p_reason text)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_gym uuid;
  v_source members;
  v_target members;
  v_counts jsonb := '{}'::jsonb;
  v_count integer;
  v_max_version integer;
  v_current uuid;
  v_login text := 'none';
begin
  perform assert_admin();
  if p_source_id is null or p_target_id is null then perform app_error('VALIDATION', 'Choose two member records.'); end if;
  if p_source_id = p_target_id then perform app_error('VALIDATION', 'Choose two different member records.'); end if;
  if length(trim(coalesce(p_reason, ''))) < 5 then perform app_error('VALIDATION', 'Add a reason for merging these records.'); end if;
  v_gym := current_gym_id();
  -- Lock both rows in a fixed order so two merges (or a merge and a renewal)
  -- cannot interleave.
  perform 1 from members where id in (p_source_id, p_target_id) and gym_id = v_gym order by id for update;
  select * into v_source from members where id = p_source_id and gym_id = v_gym;
  select * into v_target from members where id = p_target_id and gym_id = v_gym;
  if v_source.id is null or v_target.id is null then perform app_error('NOT_FOUND', 'One of the member records was not found.'); end if;
  if v_source.merged_into_member_id is not null or v_target.merged_into_member_id is not null then
    perform app_error('CONFLICT', 'One of these records has already been merged.');
  end if;
  if exists (
    select 1 from memberships s join memberships t on t.member_id = p_target_id
    where s.member_id = p_source_id and s.status <> 'cancelled' and t.status <> 'cancelled'
      and s.start_date <= t.end_date and s.end_date >= t.start_date
  ) then
    perform app_error('CONFLICT', 'Both records have memberships covering the same dates. Cancel the duplicate membership before merging.');
  end if;

  perform set_config('rangade.member_merge', 'on', true);

  update memberships set member_id = p_target_id, updated_by = auth.uid() where member_id = p_source_id;
  get diagnostics v_count = row_count; v_counts := v_counts || jsonb_build_object('memberships', v_count);
  update invoices set member_id = p_target_id where member_id = p_source_id;
  get diagnostics v_count = row_count; v_counts := v_counts || jsonb_build_object('invoices', v_count);
  update invoice_adjustments set member_id = p_target_id where member_id = p_source_id;
  get diagnostics v_count = row_count; v_counts := v_counts || jsonb_build_object('invoice_adjustments', v_count);
  update payments set member_id = p_target_id where member_id = p_source_id;
  get diagnostics v_count = row_count; v_counts := v_counts || jsonb_build_object('payments', v_count);
  update receipts set member_id = p_target_id where member_id = p_source_id;
  get diagnostics v_count = row_count; v_counts := v_counts || jsonb_build_object('receipts', v_count);
  update payment_orders set member_id = p_target_id where member_id = p_source_id;
  get diagnostics v_count = row_count; v_counts := v_counts || jsonb_build_object('payment_orders', v_count);
  update coupon_redemptions set member_id = p_target_id where member_id = p_source_id;
  get diagnostics v_count = row_count; v_counts := v_counts || jsonb_build_object('coupon_redemptions', v_count);
  update notification_outbox set member_id = p_target_id where member_id = p_source_id;
  get diagnostics v_count = row_count; v_counts := v_counts || jsonb_build_object('notifications', v_count);
  update tasks set member_id = p_target_id where member_id = p_source_id;
  get diagnostics v_count = row_count; v_counts := v_counts || jsonb_build_object('tasks', v_count);
  update member_notes set member_id = p_target_id where member_id = p_source_id;
  get diagnostics v_count = row_count; v_counts := v_counts || jsonb_build_object('member_notes', v_count);
  update privacy_requests set member_id = p_target_id where member_id = p_source_id;
  get diagnostics v_count = row_count; v_counts := v_counts || jsonb_build_object('privacy_requests', v_count);
  update consent_records set subject_id = p_target_id where subject_id = p_source_id;
  get diagnostics v_count = row_count; v_counts := v_counts || jsonb_build_object('consent_records', v_count);
  update health_declaration_reviews set member_id = p_target_id where member_id = p_source_id;
  get diagnostics v_count = row_count; v_counts := v_counts || jsonb_build_object('health_reviews', v_count);
  update health_access_log set member_id = p_target_id where member_id = p_source_id;
  get diagnostics v_count = row_count; v_counts := v_counts || jsonb_build_object('health_access_log', v_count);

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
  get diagnostics v_count = row_count; v_counts := v_counts || jsonb_build_object('health_declarations', v_count);
  if v_current is null then
    update health_declarations set is_current = true
    where id = (select id from health_declarations where member_id = p_target_id order by version desc limit 1);
  end if;

  perform set_config('rangade.member_merge', '', true);

  -- The member login follows the person: move it when the kept record has
  -- none; when both have one, the kept record's login wins and the other is
  -- detached (recorded in the audit context).
  if v_source.auth_user_id is not null then
    update members set auth_user_id = null where id = p_source_id;
    if v_target.auth_user_id is null then
      update members set auth_user_id = v_source.auth_user_id where id = p_target_id;
      v_login := 'moved';
    else
      v_login := 'detached';
    end if;
  end if;

  delete from notification_preferences where member_id = p_source_id;
  update members set status = 'cancelled', merged_into_member_id = p_target_id, deactivated_at = now(), updated_by = auth.uid()
  where id = p_source_id;
  update members set
    status = case when status = 'enquiry' and exists (
        select 1 from memberships m where m.member_id = p_target_id and m.status <> 'cancelled')
      then 'active'::member_status else status end,
    updated_by = auth.uid()
  where id = p_target_id;
  insert into member_merge_log (gym_id, source_member_id, target_member_id, reason, merged_by, moved_records)
  values (v_gym, p_source_id, p_target_id, trim(p_reason), auth.uid(), v_counts || jsonb_build_object('login', v_login));
  perform write_audit('member.merged', 'member', p_target_id, p_reason, jsonb_build_object(
    'source_member_id', p_source_id,
    'source_member_code', v_source.member_code,
    'target_member_code', v_target.member_code,
    'moved', v_counts,
    'login', v_login,
    'detached_login_user_id', case when v_login = 'detached' then v_source.auth_user_id end
  ));
end;
$fn$;

-- ---------------------------------------------------------------------------
-- 11.2.4 member_create: two desks registering the same mobile number at the
-- same moment both passed the duplicate check. Serialise on the gym + number
-- for the rest of the transaction; the second caller then sees the first
-- record and gets DUPLICATE_MEMBER (or keeps it with an override reason).
-- ---------------------------------------------------------------------------
create or replace function member_create(p_payload jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_result jsonb;
  v_member_id uuid;
  v_override text := nullif(trim(coalesce(p_payload ->> 'duplicate_override_reason', '')), '');
  v_notice text := nullif(trim(coalesce(p_payload ->> 'privacy_notice_version', '')), '');
  v_wording text := nullif(trim(coalesce(p_payload ->> 'consent_wording_version', '')), '');
  v_phone text;
begin
  if v_override is not null and length(v_override) < 5 then
    perform app_error('VALIDATION', 'Give a reason of at least 5 characters for keeping a duplicate.');
  end if;
  begin
    v_phone := normalise_phone(p_payload ->> 'phone');
  exception when sqlstate 'P0001' then
    v_phone := null; -- member_create_base reports the validation error
  end;
  if v_phone is not null and current_gym_id() is not null then
    perform pg_advisory_xact_lock(hashtextextended('member_phone:' || current_gym_id()::text || ':' || v_phone, 0));
  end if;
  perform set_config('rangade.consent_wording_version', coalesce(v_wording, ''), true);
  perform set_config('rangade.privacy_notice_version', coalesce(v_notice, ''), true);
  v_result := member_create_base(p_payload);
  perform set_config('rangade.consent_wording_version', '', true);
  perform set_config('rangade.privacy_notice_version', '', true);
  v_member_id := (v_result -> 'member' ->> 'id')::uuid;
  update members set
    privacy_notice_version = coalesce(v_notice, (select nullif(settings ->> 'privacy_notice_version', '') from gyms where id = members.gym_id)),
    consent_wording_version = coalesce(v_wording, 'registration-consent-v1'),
    duplicate_override_reason = case when jsonb_array_length(coalesce(v_result -> 'duplicates', '[]'::jsonb)) > 0 then v_override end
  where id = v_member_id;
  if jsonb_array_length(coalesce(v_result -> 'duplicates', '[]'::jsonb)) > 0 then
    perform write_audit('member.duplicate_override', 'member', v_member_id, v_override,
      jsonb_build_object('duplicates', v_result -> 'duplicates'));
  end if;
  return v_result || jsonb_build_object('member', (select to_jsonb(m) from members m where m.id = v_member_id));
end;
$fn$;

-- ---------------------------------------------------------------------------
-- 11.2.5 Plans, memberships and invoices
-- ---------------------------------------------------------------------------
-- SOP 7 / 12.3: GST fields must not be applied unless GST is enabled for the
-- gym. The plan screen hides tax while GST is off but used to resend the stored
-- rate, so a plan could keep charging tax with GST switched off. While GST is
-- off a plan is saved with no tax. (Plans that already carry a rate keep it
-- until re-saved; see the 11.2 report.)
create or replace function plan_save(p_payload jsonb)
returns membership_plans
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_before membership_plans;
  v_plan membership_plans;
  v_id uuid := nullif(p_payload ->> 'id', '')::uuid;
  v_type plan_type := (p_payload ->> 'plan_type')::plan_type;
  v_name text := trim(coalesce(p_payload ->> 'name', ''));
  v_price integer := (p_payload ->> 'price_minor')::integer;
  v_months integer := coalesce((p_payload ->> 'duration_months')::integer, 1);
  v_days integer := nullif(p_payload ->> 'duration_days', '')::integer;
  v_gst boolean;
  v_tax integer := coalesce((p_payload ->> 'tax_rate_bps')::integer, 0);
  v_freeze_days integer := coalesce((p_payload ->> 'max_freeze_days')::integer, 0);
  v_grace integer := coalesce((p_payload ->> 'grace_days')::integer, 0);
begin
  perform assert_admin();
  if length(v_name) < 2 then perform app_error('VALIDATION', 'Enter a plan name.'); end if;
  if v_price is null or v_price <= 0 then perform app_error('VALIDATION', 'Plan price must be greater than zero.'); end if;
  if v_type = 'custom' and (v_days is null or v_days < 1) then
    perform app_error('VALIDATION', 'Custom plans need a duration in days.');
  end if;
  if v_type <> 'custom' and v_months < 1 then
    perform app_error('VALIDATION', 'Plan duration must be at least one month.');
  end if;
  if v_tax < 0 or v_tax > 5000 then perform app_error('VALIDATION', 'Enter a tax rate between 0 and 50 percent.'); end if;
  if v_freeze_days < 0 or v_freeze_days > 365 then perform app_error('VALIDATION', 'Freeze days must be between 0 and 365.'); end if;
  if v_grace < 0 or v_grace > 90 then perform app_error('VALIDATION', 'Grace days must be between 0 and 90.'); end if;
  select gst_enabled into v_gst from gyms where id = current_gym_id();
  if not coalesce(v_gst, false) then v_tax := 0; end if;
  if v_id is null then
    insert into membership_plans (
      gym_id, name, description, plan_type, duration_months, duration_days,
      price_minor, tax_rate_bps, tax_inclusive, freeze_allowed, max_freeze_days,
      grace_days, is_active, created_by, updated_by
    ) values (
      current_gym_id(), v_name, nullif(trim(p_payload ->> 'description'), ''), v_type,
      case when v_type = 'custom' then 0 else v_months end,
      case when v_type = 'custom' then v_days else null end,
      v_price, v_tax,
      coalesce((p_payload ->> 'tax_inclusive')::boolean, false),
      coalesce((p_payload ->> 'freeze_allowed')::boolean, false),
      v_freeze_days, v_grace,
      coalesce((p_payload ->> 'is_active')::boolean, true),
      auth.uid(), auth.uid()
    ) returning * into v_plan;
    perform write_audit('plan.created', 'membership_plan', v_plan.id, null, jsonb_build_object('name', v_plan.name, 'price_minor', v_plan.price_minor));
  else
    select * into v_before from membership_plans where id = v_id and gym_id = current_gym_id() for update;
    if v_before.id is null then perform app_error('NOT_FOUND', 'Membership plan not found.'); end if;
    update membership_plans set
      name = v_name,
      description = nullif(trim(p_payload ->> 'description'), ''),
      plan_type = v_type,
      duration_months = case when v_type = 'custom' then 0 else v_months end,
      duration_days = case when v_type = 'custom' then v_days else null end,
      price_minor = v_price,
      tax_rate_bps = v_tax,
      tax_inclusive = coalesce((p_payload ->> 'tax_inclusive')::boolean, false),
      freeze_allowed = coalesce((p_payload ->> 'freeze_allowed')::boolean, false),
      max_freeze_days = v_freeze_days,
      grace_days = v_grace,
      is_active = coalesce((p_payload ->> 'is_active')::boolean, true),
      updated_by = auth.uid()
    where id = v_id returning * into v_plan;
    perform write_audit('plan.updated', 'membership_plan', v_plan.id, null, jsonb_build_object('before', to_jsonb(v_before), 'after', to_jsonb(v_plan)));
  end if;
  return v_plan;
end;
$fn$;

-- membership_create: same contract as 10.1, plus
--  * locks the member row so two concurrent creates/renewals for one member
--    cannot both pass the overlap check;
--  * a manual discount must leave a positive total (was a raw check error).
create or replace function membership_create(p_payload jsonb)
returns memberships
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_member members;
  v_plan membership_plans;
  v_start date := coalesce(nullif(p_payload ->> 'start_date', '')::date, business_today());
  v_due date;
  v_end date;
  v_discount integer := coalesce((p_payload ->> 'discount_minor')::integer, 0);
  v_totals record;
  v_membership memberships;
  v_id uuid := gen_random_uuid();
  v_coupon_code text := nullif(upper(trim(coalesce(p_payload ->> 'coupon_code', ''))), '');
  v_coupon_kind text;
  v_coupon jsonb;
begin
  perform assert_admin();
  select * into v_member from members where id = (p_payload ->> 'member_id')::uuid and gym_id = current_gym_id() for update;
  if v_member.id is null then perform app_error('NOT_FOUND', 'Member record not found.'); end if;
  if v_member.status = 'cancelled' then perform app_error('CONFLICT', 'A cancelled member cannot be assigned a membership.'); end if;
  select * into v_plan from membership_plans where id = (p_payload ->> 'plan_id')::uuid and gym_id = current_gym_id();
  if v_plan.id is null then perform app_error('NOT_FOUND', 'Membership plan not found.'); end if;
  if not v_plan.is_active then perform app_error('CONFLICT', 'This membership plan is inactive.'); end if;
  v_end := membership_end_date(v_start, v_plan.duration_months, v_plan.duration_days);
  v_due := coalesce(nullif(p_payload ->> 'due_date', '')::date, v_start);
  if v_due < v_start or v_due > v_end then
    perform app_error('VALIDATION', 'The due date must fall within the membership period.');
  end if;
  if v_discount < 0 or v_discount >= v_plan.price_minor then
    perform app_error('VALIDATION', 'The discount must be less than the plan price.');
  end if;
  perform assert_no_membership_overlap(v_member.id, v_start, v_end, null);
  if v_coupon_code is not null then
    if v_discount > 0 then
      perform app_error('VALIDATION', 'Use either a manual discount or a coupon, not both.');
    end if;
    v_coupon_kind := coalesce(nullif(p_payload ->> 'coupon_kind', ''),
      case when nullif(p_payload ->> 'renewed_from_id', '') is not null then 'renewal' else 'new' end);
    v_coupon := coupon_redeem_internal(v_coupon_code, v_plan.id, v_member.id, v_coupon_kind,
      coalesce(nullif(trim(p_payload ->> 'coupon_reference'), ''), 'membership:' || v_id::text));
    if not coalesce((v_coupon ->> 'valid')::boolean, false) then
      perform app_error('VALIDATION', coalesce(v_coupon ->> 'reason', 'This coupon cannot be applied.'),
        jsonb_build_object('reason_code', v_coupon ->> 'reason_code'));
    end if;
    v_discount := (v_coupon ->> 'discount_minor')::integer;
  end if;
  select * into v_totals from calc_invoice_totals(v_plan.price_minor, v_discount, v_plan.tax_rate_bps, v_plan.tax_inclusive);
  insert into memberships (
    id, gym_id, member_id, plan_id, plan_name_snapshot, start_date, end_date, due_date,
    price_minor, discount_minor, tax_minor, tax_rate_bps, tax_inclusive, total_minor,
    status, grace_days, renewed_from_id, notes, created_by, updated_by
  ) values (
    v_id, v_member.gym_id, v_member.id, v_plan.id, v_plan.name, v_start, v_end, v_due,
    v_plan.price_minor, v_totals.discount_minor, v_totals.tax_minor, v_plan.tax_rate_bps,
    v_plan.tax_inclusive, v_totals.total_minor,
    case when v_start > business_today() then 'upcoming'::membership_status else 'active'::membership_status end,
    v_plan.grace_days, nullif(p_payload ->> 'renewed_from_id', '')::uuid,
    nullif(trim(p_payload ->> 'notes'), ''), auth.uid(), auth.uid()
  ) returning * into v_membership;
  update members set status = case when status = 'enquiry' then 'active' else status end, updated_by = auth.uid() where id = v_member.id;
  perform write_audit('membership.created', 'membership', v_membership.id, null, jsonb_build_object(
    'member_id', v_member.id,
    'plan_id', v_plan.id,
    'start_date', v_start,
    'end_date', v_end,
    'price_minor', v_plan.price_minor,
    'discount_minor', v_totals.discount_minor,
    'total_minor', v_totals.total_minor,
    'renewed_from_id', v_membership.renewed_from_id,
    'coupon_code', v_coupon ->> 'code',
    'coupon_discount_minor', (v_coupon ->> 'discount_minor')::integer
  ));
  if coalesce((p_payload ->> 'create_invoice')::boolean, true) then
    perform invoice_finalize(v_membership.id, business_today());
  end if;
  select * into v_membership from memberships where id = v_membership.id;
  return v_membership;
end;
$fn$;

-- invoice_finalize: lock the membership so two callers cannot both pass the
-- "already invoiced" check and issue two numbers; the invoice date must lie
-- in the current financial year and not in the future (legacy invoices come in
-- through the import, which keeps their own numbers).
create or replace function invoice_finalize(p_membership_id uuid, p_invoice_date date default business_today())
returns invoices
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_membership memberships;
  v_member members;
  v_existing invoices;
  v_invoice invoices;
  v_fy text;
  v_seq bigint;
  v_prefix text;
  v_date date := coalesce(p_invoice_date, business_today());
begin
  perform assert_admin();
  select * into v_membership from memberships where id = p_membership_id and gym_id = current_gym_id() for update;
  if v_membership.id is null then perform app_error('NOT_FOUND', 'Membership not found.'); end if;
  if v_membership.status = 'cancelled' then perform app_error('CONFLICT', 'A cancelled membership cannot be invoiced.'); end if;
  select * into v_existing from invoices where membership_id = p_membership_id and status <> 'cancelled' order by invoice_date desc limit 1;
  if v_existing.id is not null then return v_existing; end if;
  if v_date > business_today() or financial_year_for(v_date) <> financial_year_for(business_today()) then
    perform app_error('VALIDATION', 'An invoice must be dated today or earlier in the current financial year.');
  end if;
  select * into v_member from members where id = v_membership.member_id;
  select invoice_prefix into v_prefix from gyms where id = v_membership.gym_id;
  v_fy := financial_year_for(v_date);
  v_seq := next_counter(v_membership.gym_id, 'invoice', v_fy);
  insert into invoices (
    gym_id, member_id, membership_id, invoice_no, financial_year, invoice_date, status,
    member_name_snapshot, member_phone_snapshot, member_address_snapshot, plan_name_snapshot,
    service_period_start, service_period_end, taxable_minor, discount_minor,
    tax_rate_bps, tax_minor, total_minor, amount_paid_minor, balance_minor,
    due_date, finalised_at, created_by
  ) values (
    v_membership.gym_id, v_member.id, v_membership.id,
    v_prefix || '/' || v_fy || '/' || lpad(v_seq::text, greatest(5, length(v_seq::text)), '0'),
    v_fy, v_date, 'finalised',
    v_member.full_name, v_member.phone, v_member.address, v_membership.plan_name_snapshot,
    v_membership.start_date, v_membership.end_date,
    v_membership.total_minor - v_membership.tax_minor, v_membership.discount_minor,
    v_membership.tax_rate_bps, v_membership.tax_minor, v_membership.total_minor, 0, v_membership.total_minor,
    v_membership.due_date, now(), auth.uid()
  ) returning * into v_invoice;
  insert into invoice_lines (invoice_id, description, period_start, period_end, amount_minor, sort_order)
  values (
    v_invoice.id,
    v_membership.plan_name_snapshot || ' membership',
    v_membership.start_date,
    v_membership.end_date,
    v_invoice.taxable_minor,
    1
  );
  perform write_audit('invoice.finalised', 'invoice', v_invoice.id, null, jsonb_build_object(
    'invoice_no', v_invoice.invoice_no,
    'total_minor', v_invoice.total_minor,
    'membership_id', v_membership.id
  ));
  perform queue_notification(v_member.id, v_membership.id, 'invoice_ready', 'whatsapp', now(), v_membership.id::text || ':' || v_invoice.id::text);
  perform queue_notification(v_member.id, v_membership.id, 'invoice_ready', 'email', now(), v_membership.id::text || ':' || v_invoice.id::text);
  return v_invoice;
end;
$fn$;

-- ---------------------------------------------------------------------------
-- 11.2.6 Freeze, extension, hold
-- ---------------------------------------------------------------------------
-- Before: every freeze could use the plan's full max_freeze_days again (three
-- 10-day freezes on a 10-day plan), a later freeze overwrote the earlier
-- dates, and moving end_date did not check the member's next (renewal)
-- period, leaving two overlapping memberships. The status was set to
-- 'frozen' even for a freeze starting next month.
create or replace function membership_freeze(p_membership_id uuid, p_start date, p_end date, p_reason text)
returns memberships
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_membership memberships;
  v_plan membership_plans;
  v_days integer;
  v_before jsonb;
  v_new_end date;
  v_next memberships;
  v_expiring integer;
  v_eff membership_status;
begin
  perform assert_admin();
  if length(trim(coalesce(p_reason, ''))) < 5 then perform app_error('VALIDATION', 'A reason is required for a freeze.'); end if;
  if p_start is null or p_end is null or p_end < p_start then perform app_error('VALIDATION', 'Enter a valid freeze period.'); end if;
  select * into v_membership from memberships where id = p_membership_id and gym_id = current_gym_id() for update;
  if v_membership.id is null then perform app_error('NOT_FOUND', 'Membership not found.'); end if;
  perform 1 from members where id = v_membership.member_id for update;
  select coalesce((settings ->> 'expiring_soon_days')::integer, 7) into v_expiring from gyms where id = v_membership.gym_id;
  v_eff := effective_membership_status(v_membership.start_date, v_membership.end_date, v_membership.grace_days, v_expiring,
    v_membership.freeze_start, v_membership.freeze_end, false, v_membership.status = 'cancelled');
  if v_membership.status = 'cancelled' or v_eff = 'expired' then
    perform app_error('CONFLICT', 'Only an active or upcoming membership can be frozen.');
  end if;
  if p_start < v_membership.start_date or p_start > v_membership.end_date then
    perform app_error('VALIDATION', 'The freeze must start inside the membership period.');
  end if;
  if v_membership.freeze_end is not null and p_start <= v_membership.freeze_end then
    perform app_error('CONFLICT', 'A freeze is already recorded until ' || to_char(v_membership.freeze_end, 'DD Mon YYYY')
      || '. A new freeze must start after it.');
  end if;
  select * into v_plan from membership_plans where id = v_membership.plan_id;
  if not v_plan.freeze_allowed then perform app_error('CONFLICT', 'Freezing is not allowed on this plan.'); end if;
  v_days := (p_end - p_start) + 1;
  if v_membership.freeze_days_used + v_days > v_plan.max_freeze_days then
    perform app_error('VALIDATION', 'This plan allows at most ' || v_plan.max_freeze_days || ' freeze days per membership; '
      || greatest(0, v_plan.max_freeze_days - v_membership.freeze_days_used) || ' remain.');
  end if;
  v_new_end := v_membership.end_date + v_days;
  select * into v_next from memberships
  where member_id = v_membership.member_id and id <> v_membership.id and status <> 'cancelled'
    and start_date > v_membership.end_date and start_date <= v_new_end
  order by start_date limit 1;
  if v_next.id is not null then
    perform app_error('CONFLICT', 'The member already has a membership starting ' || to_char(v_next.start_date, 'DD Mon YYYY')
      || '. Freezing would overlap it; move or cancel that membership first.');
  end if;
  v_before := to_jsonb(v_membership);
  update memberships set
    freeze_start = p_start,
    freeze_end = p_end,
    freeze_days_used = freeze_days_used + v_days,
    end_date = v_new_end,
    status = case when status = 'on_hold' then 'on_hold'::membership_status
      else effective_membership_status(start_date, v_new_end, grace_days, v_expiring, p_start, p_end, false, false) end,
    updated_by = auth.uid()
  where id = p_membership_id returning * into v_membership;
  perform cancel_fee_reminders(p_membership_id, 'Membership freeze applied; reminder schedule recalculated.');
  perform write_audit('membership.frozen', 'membership', p_membership_id, p_reason, jsonb_build_object(
    'before', v_before, 'after', to_jsonb(v_membership), 'freeze_days', v_days,
    'freeze_start', p_start, 'freeze_end', p_end, 'freeze_days_used', v_membership.freeze_days_used));
  return v_membership;
end;
$fn$;

create or replace function membership_extend(p_membership_id uuid, p_days integer, p_reason text)
returns memberships
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_membership memberships;
  v_before jsonb;
  v_new_end date;
  v_next memberships;
  v_expiring integer;
begin
  perform assert_admin();
  if p_days is null or p_days < 1 or p_days > 365 then perform app_error('VALIDATION', 'Enter an extension between 1 and 365 days.'); end if;
  if length(trim(coalesce(p_reason, ''))) < 5 then perform app_error('VALIDATION', 'A reason is required for an extension.'); end if;
  select * into v_membership from memberships where id = p_membership_id and gym_id = current_gym_id() for update;
  if v_membership.id is null then perform app_error('NOT_FOUND', 'Membership not found.'); end if;
  if v_membership.status = 'cancelled' then perform app_error('CONFLICT', 'A cancelled membership cannot be extended.'); end if;
  perform 1 from members where id = v_membership.member_id for update;
  v_new_end := v_membership.end_date + p_days;
  select * into v_next from memberships
  where member_id = v_membership.member_id and id <> v_membership.id and status <> 'cancelled'
    and start_date > v_membership.end_date and start_date <= v_new_end
  order by start_date limit 1;
  if v_next.id is not null then
    perform app_error('CONFLICT', 'The member already has a membership starting ' || to_char(v_next.start_date, 'DD Mon YYYY')
      || '. Extending would overlap it; move or cancel that membership first.');
  end if;
  select coalesce((settings ->> 'expiring_soon_days')::integer, 7) into v_expiring from gyms where id = v_membership.gym_id;
  v_before := to_jsonb(v_membership);
  update memberships set
    end_date = v_new_end,
    extension_days = extension_days + p_days,
    status = case when status = 'on_hold' then 'on_hold'::membership_status
      else effective_membership_status(start_date, v_new_end, grace_days, v_expiring, freeze_start, freeze_end, false, false) end,
    updated_by = auth.uid()
  where id = p_membership_id returning * into v_membership;
  perform cancel_fee_reminders(p_membership_id, 'Membership extended; reminder schedule recalculated.');
  perform write_audit('membership.extended', 'membership', p_membership_id, p_reason, jsonb_build_object('before', v_before, 'after', to_jsonb(v_membership), 'extension_days', p_days));
  return v_membership;
end;
$fn$;

-- Releasing a hold used to set 'active' even for an expired or upcoming
-- period; the status now follows the dates.
create or replace function membership_set_hold(p_membership_id uuid, p_on_hold boolean, p_reason text)
returns memberships
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_membership memberships;
  v_expiring integer;
begin
  perform assert_admin();
  if p_on_hold is null then perform app_error('VALIDATION', 'Choose whether to place or release the hold.'); end if;
  if length(trim(coalesce(p_reason, ''))) < 5 then perform app_error('VALIDATION', 'A reason is required to change a hold.'); end if;
  select * into v_membership from memberships where id = p_membership_id and gym_id = current_gym_id() for update;
  if v_membership.id is null then perform app_error('NOT_FOUND', 'Membership not found.'); end if;
  if v_membership.status = 'cancelled' then perform app_error('CONFLICT', 'A cancelled membership cannot be changed.'); end if;
  select coalesce((settings ->> 'expiring_soon_days')::integer, 7) into v_expiring from gyms where id = v_membership.gym_id;
  update memberships set
    status = case when p_on_hold then 'on_hold'::membership_status
      else effective_membership_status(start_date, end_date, grace_days, v_expiring, freeze_start, freeze_end, false, false) end,
    updated_by = auth.uid()
  where id = p_membership_id returning * into v_membership;
  if p_on_hold then
    perform cancel_fee_reminders(p_membership_id, 'Membership placed on hold.');
  end if;
  perform write_audit(case when p_on_hold then 'membership.held' else 'membership.hold_released' end, 'membership', p_membership_id, p_reason,
    jsonb_build_object('status', v_membership.status));
  return v_membership;
end;
$fn$;

-- ---------------------------------------------------------------------------
-- 11.2.7 Payments: decisions use the invoice's real balance
-- ---------------------------------------------------------------------------
-- payment_record_base stopped fee reminders only when total - paid <= 0 and
-- payment_reverse opened a follow-up only when total - paid > 0, ignoring
-- credit/debit notes: paying the balance left after a credit note kept the
-- overdue reminders queued, and the audit 'balance_after' was wrong.
create or replace function payment_record_base(p_payload jsonb)
returns payments
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_membership memberships;
  v_member members;
  v_invoice invoices;
  v_payment payments;
  v_amount integer := (p_payload ->> 'amount_minor')::integer;
  v_mode payment_mode := (p_payload ->> 'mode')::payment_mode;
  v_reference text := nullif(trim(p_payload ->> 'reference'), '');
  v_received timestamptz := coalesce(nullif(p_payload ->> 'received_at', '')::timestamptz, now());
  v_receipt_no text;
  v_fy text;
  v_seq bigint;
  v_prefix text;
begin
  perform assert_admin();
  if v_amount is null or v_amount <= 0 then perform app_error('VALIDATION', 'Payment must be a positive amount.'); end if;
  if v_mode <> 'cash' and v_reference is null then perform app_error('VALIDATION', 'A transaction or reference ID is required for this payment mode.'); end if;
  if (v_received at time zone 'Asia/Kolkata')::date > business_today() then perform app_error('VALIDATION', 'Payment date cannot be in the future.'); end if;
  select * into v_membership from memberships where id = (p_payload ->> 'membership_id')::uuid and gym_id = current_gym_id();
  if v_membership.id is null then perform app_error('NOT_FOUND', 'Membership not found.'); end if;
  if v_membership.member_id <> (p_payload ->> 'member_id')::uuid then perform app_error('VALIDATION', 'The membership does not belong to this member.'); end if;
  if v_membership.status = 'cancelled' then perform app_error('CONFLICT', 'A cancelled membership cannot receive payments.'); end if;
  select * into v_invoice from invoices where membership_id = v_membership.id and status = 'finalised' order by invoice_date desc limit 1 for update;
  if v_invoice.id is null then perform app_error('CONFLICT', 'Issue a membership invoice before recording a payment.'); end if;
  if v_invoice.balance_minor <= 0 then perform app_error('CONFLICT', 'This invoice is already settled.'); end if;
  if v_amount > v_invoice.balance_minor then perform app_error('VALIDATION', 'Payment cannot exceed the outstanding balance.'); end if;
  select * into v_member from members where id = v_membership.member_id for key share; -- lock member before the receipt counter (deadlock fix, 11.3 load test)
  select invoice_prefix into v_prefix from gyms where id = v_membership.gym_id;
  v_fy := financial_year_for((v_received at time zone 'Asia/Kolkata')::date);
  v_seq := next_counter(v_membership.gym_id, 'receipt', v_fy);
  v_receipt_no := v_prefix || '/RCP/' || v_fy || '/' || lpad(v_seq::text, greatest(5, length(v_seq::text)), '0');
  insert into payments (gym_id, member_id, membership_id, invoice_id, receipt_no, amount_minor, mode, reference, status, received_at, notes, recorded_by)
  values (v_membership.gym_id, v_member.id, v_membership.id, v_invoice.id, v_receipt_no, v_amount, v_mode, v_reference, 'paid', v_received, nullif(trim(p_payload ->> 'notes'), ''), auth.uid())
  returning * into v_payment;
  insert into payment_allocations (payment_id, invoice_id, amount_minor) values (v_payment.id, v_invoice.id, v_amount);
  insert into receipts (gym_id, receipt_no, payment_id, member_id, invoice_id, amount_minor, issued_at)
  values (v_membership.gym_id, v_receipt_no, v_payment.id, v_member.id, v_invoice.id, v_amount, v_received);
  -- The invoice trigger re-derives paid / balance (payments, credit and debit notes).
  update invoices set updated_at = now() where id = v_invoice.id returning * into v_invoice;
  if v_invoice.balance_minor <= 0 then perform cancel_payment_reminders(v_membership.id, 'Payment settled this billing cycle.'); end if;
  perform queue_notification(v_member.id, v_membership.id, 'payment_receipt', 'whatsapp', now(), v_membership.id::text || ':' || v_payment.id::text);
  perform queue_notification(v_member.id, v_membership.id, 'payment_receipt', 'email', now(), v_membership.id::text || ':' || v_payment.id::text);
  perform write_audit('payment.recorded', 'payment', v_payment.id, null, jsonb_build_object(
    'member_id', v_member.id, 'invoice_id', v_invoice.id, 'amount_minor', v_amount,
    'mode', v_mode, 'receipt_no', v_receipt_no, 'balance_after', v_invoice.balance_minor
  ));
  return v_payment;
end;
$fn$;

create or replace function payment_reverse(p_payment_id uuid, p_reason text)
returns payments
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_payment payments;
  v_invoice invoices;
begin
  perform assert_admin();
  if length(trim(coalesce(p_reason, ''))) < 5 then perform app_error('VALIDATION', 'A reason is required to reverse a payment.'); end if;
  select * into v_payment from payments where id = p_payment_id and gym_id = current_gym_id() for update;
  if v_payment.id is null then perform app_error('NOT_FOUND', 'Payment not found.'); end if;
  if v_payment.status <> 'paid' then perform app_error('CONFLICT', 'Only a completed payment can be reversed.'); end if;
  select * into v_invoice from invoices where id = v_payment.invoice_id for update;
  update payments set status = 'reversed', reversed_at = now(), reversal_reason = trim(p_reason), updated_at = now()
  where id = p_payment_id returning * into v_payment;
  update invoices set updated_at = now() where id = v_payment.invoice_id returning * into v_invoice;
  if v_invoice.status = 'finalised' and v_invoice.balance_minor > 0 then
    if not exists (
      select 1 from tasks where membership_id = v_invoice.membership_id and task_type = 'payment_follow_up' and status = 'open'
    ) then
      insert into tasks (gym_id, member_id, membership_id, task_type, title, description, due_date, priority, created_by)
      values (
        v_invoice.gym_id, v_payment.member_id, v_invoice.membership_id, 'payment_follow_up',
        'Review reversed payment and outstanding balance',
        'Payment ' || coalesce(v_payment.receipt_no, v_payment.id::text) || ' was reversed. Balance is outstanding again.',
        business_today() + 1, 'high', auth.uid()
      );
    end if;
  end if;
  perform write_audit('payment.reversed', 'payment', p_payment_id, p_reason, jsonb_build_object(
    'amount_minor', v_payment.amount_minor,
    'receipt_no', v_payment.receipt_no,
    'invoice_id', v_payment.invoice_id,
    'balance_after', v_invoice.balance_minor
  ));
  return v_payment;
end;
$fn$;

-- ---------------------------------------------------------------------------
-- 11.2.8 Cancelling reminders also withdraws rows waiting in the own-WhatsApp
-- queue (status ready_manual); before, a paid / frozen / held member's
-- reminder stayed in the staff queue until the next sweep.
-- ---------------------------------------------------------------------------
create or replace function cancel_fee_reminders(p_membership_id uuid, p_reason text)
returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_count integer;
begin
  update notification_outbox
  set status = 'cancelled', cancelled_at = now(), cancel_reason = p_reason
  where membership_id = p_membership_id
    and status in ('scheduled', 'ready_manual')
    and category in (
      'membership_due_4d', 'membership_due_3d', 'membership_due_date',
      'membership_overdue', 'membership_expired',
      'membership_rejoin_7d', 'membership_rejoin_final'
    );
  get diagnostics v_count = row_count;
  return v_count;
end;
$fn$;

create or replace function cancel_payment_reminders(p_membership_id uuid, p_reason text)
returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
declare v_count integer;
begin
  update notification_outbox
  set status = 'cancelled', cancelled_at = now(), cancel_reason = p_reason
  where membership_id = p_membership_id and status in ('scheduled', 'ready_manual')
    and category in ('membership_due_4d', 'membership_due_3d', 'membership_due_date', 'membership_overdue');
  get diagnostics v_count = row_count;
  return v_count;
end;
$fn$;

-- ---------------------------------------------------------------------------
-- 11.2.9 Reminder policy: overdue cadence, stop condition, delivery attempts
-- ---------------------------------------------------------------------------
-- The settings screen stores settings.reminder_policy {overdue_repeat_days,
-- overdue_max_reminders, overdue_stop, max_delivery_attempts} but the
-- scheduler sent a single overdue notice and every row kept max_attempts = 3.
-- An overdue occurrence number keeps repeats idempotent per cycle.
drop function if exists queue_membership_notice(uuid, uuid, notification_category, notification_channel, timestamptz, text, date);
create or replace function queue_membership_notice(
  p_member_id uuid,
  p_membership_id uuid,
  p_category notification_category,
  p_channel notification_channel,
  p_scheduled_at timestamptz,
  p_anchor_kind text,
  p_anchor_date date,
  p_occurrence integer default 1
)
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_member members;
  v_membership memberships;
  v_prefs notification_preferences;
  v_template notification_templates;
  v_key text;
  v_id uuid;
begin
  select * into v_member from members where id = p_member_id;
  if v_member.id is null then return null; end if;
  select * into v_membership from memberships where id = p_membership_id and member_id = p_member_id;
  if v_membership.id is null then return null; end if;
  select * into v_prefs from notification_preferences where member_id = p_member_id;
  if v_prefs.member_id is null then return null; end if;
  if p_channel = 'whatsapp' and (not v_prefs.whatsapp_enabled or v_member.phone is null) then return null; end if;
  if p_channel = 'email' and (not v_prefs.email_enabled or v_member.email is null) then return null; end if;
  if notification_is_marketing_category(p_category) and not v_prefs.rejoining_marketing then return null; end if;
  if p_category = 'membership_expired' and not v_prefs.service_updates then return null; end if;
  if notification_is_payment_category(p_category) and not v_prefs.payment_reminders then return null; end if;
  select * into v_template from notification_templates
  where gym_id = v_member.gym_id and channel = p_channel and template_key = p_category and is_active;
  if v_template.id is null then return null; end if;

  -- Secondary guard: one message per member + cycle + trigger + anchor +
  -- channel regardless of template version, so a template edit between two
  -- scheduler runs on the same day cannot cause a duplicate delivery.
  if exists (
    select 1 from notification_outbox o
    where o.member_id = p_member_id and o.membership_id = p_membership_id
      and o.category = p_category and o.channel = p_channel
      and o.anchor_date is not distinct from p_anchor_date
      and o.occurrence = coalesce(p_occurrence, 1)
  ) then
    return null;
  end if;

  v_key := notification_idempotency_key(v_member.gym_id, p_member_id, p_membership_id,
    v_membership.start_date, p_category, p_anchor_date, p_channel, v_template.version)
    || case when coalesce(p_occurrence, 1) > 1 then ':n' || p_occurrence::text else '' end;
  insert into notification_outbox (
    gym_id, member_id, membership_id, category, channel, template_key,
    scheduled_at, status, cycle_key, idempotency_key, anchor_kind, anchor_date, occurrence
  ) values (
    v_member.gym_id, p_member_id, p_membership_id, p_category, p_channel,
    p_channel::text || '_' || p_category::text, p_scheduled_at, 'scheduled',
    p_membership_id::text || ':' || v_membership.start_date::text, v_key, p_anchor_kind, p_anchor_date, coalesce(p_occurrence, 1)
  ) on conflict (idempotency_key) do nothing
  returning id into v_id;
  return v_id;
end;
$fn$;
revoke execute on function queue_membership_notice(uuid, uuid, notification_category, notification_channel, timestamptz, text, date, integer) from public, anon, authenticated;

create or replace function reminder_schedule(p_today date default null)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_today date;
  v_gym uuid;
  v_expiring integer;
  v_membership memberships;
  v_member members;
  v_prefs notification_preferences;
  v_rule reminder_rules;
  v_eff membership_status;
  v_outstanding integer;
  v_queued integer := 0;
  v_cancelled integer := 0;
  v_suppressed integer := 0;
  v_tasks integer := 0;
  v_id uuid;
  v_expiry_enabled boolean;
  v_paused boolean;
  v_kind text;
  v_anchor date;
  v_anchors jsonb;
  v_anchor_item jsonb;
  v_rejoin_offset integer;
  v_count integer;
  v_scheduled_at timestamptz;
  v_policy jsonb;
  v_repeat integer;
  v_max_overdue integer;
  v_stop text;
  v_first date;
  v_occurrence integer;
  v_no_template integer := 0;
begin
  if not is_service_role() then perform assert_admin(); end if;
  v_today := case when p_today is not null and is_service_role() then p_today else business_today() end;

  for v_gym in select id from gyms where is_service_role() or id = current_gym_id() loop
    select coalesce((settings ->> 'expiring_soon_days')::integer, 7),
           case when jsonb_typeof(settings -> 'reminder_policy') = 'object' then settings -> 'reminder_policy' else '{}'::jsonb end
      into v_expiring, v_policy
    from gyms where id = v_gym;
    -- settings.reminder_policy (Reminders > Overdue cadence). Invalid or
    -- missing values fall back to the defaults shown on that screen.
    v_repeat := case when jsonb_typeof(v_policy -> 'overdue_repeat_days') = 'number'
      then least(30, greatest(1, floor((v_policy ->> 'overdue_repeat_days')::numeric)::integer)) else 3 end;
    v_max_overdue := case when jsonb_typeof(v_policy -> 'overdue_max_reminders') = 'number'
      then least(10, greatest(1, floor((v_policy ->> 'overdue_max_reminders')::numeric)::integer)) else 3 end;
    v_stop := case when v_policy ->> 'overdue_stop' in ('paid', 'paid_or_expired_30d', 'paid_or_max')
      then v_policy ->> 'overdue_stop' else 'paid_or_max' end;

    -- Payment / eligibility re-check for rows that have not been sent yet.
    update notification_outbox o
    set status = 'cancelled', cancelled_at = now(), failure_kind = 'suppressed',
        cancel_reason = 'Membership cycle is settled, cancelled, paused, replaced or no longer active.'
    from memberships m
    where o.membership_id = m.id and o.gym_id = v_gym and o.status = 'scheduled'
      and o.category in ('membership_due_4d', 'membership_due_3d', 'membership_due_date', 'membership_overdue',
                         'membership_expired', 'membership_rejoin_7d', 'membership_rejoin_final')
      and (
        m.status in ('cancelled', 'on_hold')
        or effective_membership_status(m.start_date, m.end_date, m.grace_days, v_expiring,
             m.freeze_start, m.freeze_end, false, false, v_today) in ('frozen', 'upcoming')
        or not exists (select 1 from members mem where mem.id = m.member_id and mem.status not in ('cancelled', 'enquiry'))
        or exists (select 1 from memberships newer where newer.member_id = m.member_id and newer.id <> m.id
                     and newer.status <> 'cancelled' and newer.start_date > m.end_date)
        or (notification_is_payment_category(o.category) and coalesce(o.anchor_kind, 'due') = 'due'
            and not exists (select 1 from invoices i where i.membership_id = m.id and i.status = 'finalised' and i.balance_minor > 0))
      );
    get diagnostics v_count = row_count;
    v_cancelled := v_cancelled + v_count;

    select exists (select 1 from reminder_rules where gym_id = v_gym and trigger_key = 'membership_expired' and enabled)
      into v_expiry_enabled;
    select coalesce((select offset_days from reminder_rules where gym_id = v_gym and trigger_key = 'membership_rejoin_7d'), 7)
      into v_rejoin_offset;

    for v_membership in
      select m.* from memberships m join members mem on mem.id = m.member_id
      where m.gym_id = v_gym and m.status not in ('cancelled', 'on_hold')
        and mem.status not in ('cancelled', 'enquiry') and mem.merged_into_member_id is null
        and not exists (select 1 from memberships newer where newer.member_id = m.member_id and newer.id <> m.id
                          and newer.status <> 'cancelled' and newer.start_date > m.end_date)
      order by m.end_date
    loop
      v_eff := effective_membership_status(v_membership.start_date, v_membership.end_date, v_membership.grace_days,
        v_expiring, v_membership.freeze_start, v_membership.freeze_end, false, false, v_today);
      if v_eff in ('frozen', 'upcoming') then continue; end if;
      select * into v_member from members where id = v_membership.member_id;
      select * into v_prefs from notification_preferences where member_id = v_membership.member_id;
      if v_prefs.member_id is null then continue; end if;
      v_paused := v_prefs.paused_until is not null and v_prefs.paused_until >= v_today;
      select coalesce(sum(balance_minor), 0)::integer into v_outstanding
      from invoices where membership_id = v_membership.id and status = 'finalised';

      for v_rule in select * from reminder_rules where gym_id = v_gym and enabled order by sort_order loop
        -- Candidate anchors for this rule.
        v_anchors := '[]'::jsonb;
        if v_rule.trigger_key in ('membership_due_4d', 'membership_due_3d', 'membership_due_date') then
          if v_outstanding > 0 then
            v_anchors := v_anchors || jsonb_build_array(jsonb_build_object('kind', 'due', 'date', v_membership.due_date));
          end if;
          -- The renewal fee falls due at expiry. A newer membership (already
          -- excluded above) means the next cycle has been arranged.
          if not (v_outstanding > 0 and v_membership.due_date = v_membership.end_date) then
            v_anchors := v_anchors || jsonb_build_array(jsonb_build_object('kind', 'expiry', 'date', v_membership.end_date));
          end if;
        elsif v_rule.trigger_key = 'membership_overdue' then
          if v_outstanding > 0 then
            v_anchors := jsonb_build_array(jsonb_build_object('kind', 'due', 'date', v_membership.due_date));
          end if;
        elsif v_rule.trigger_key in ('membership_expired', 'membership_rejoin_7d', 'membership_rejoin_final') then
          v_anchors := jsonb_build_array(jsonb_build_object('kind', 'expiry', 'date', v_membership.end_date));
        end if;

        for v_anchor_item in select value from jsonb_array_elements(v_anchors) loop
          v_kind := v_anchor_item ->> 'kind';
          v_anchor := (v_anchor_item ->> 'date')::date;
          v_occurrence := 1;
          if v_rule.trigger_key = 'membership_overdue' then
            -- First overdue notice offset_days after the due date, then every
            -- overdue_repeat_days while a balance remains, at most
            -- overdue_max_reminders per cycle ('paid' is still capped by the
            -- maximum, as the settings screen states).
            v_first := v_anchor + v_rule.offset_days;
            if v_today < v_first or ((v_today - v_first) % v_repeat) <> 0 then continue; end if;
            v_occurrence := (v_today - v_first) / v_repeat + 1;
            if v_occurrence > v_max_overdue then continue; end if;
            if v_stop = 'paid_or_expired_30d' and v_today > v_membership.end_date + 30 then continue; end if;
          elsif v_anchor + v_rule.offset_days <> v_today then
            continue;
          end if;
          -- The expiry notice replaces a generic due-date notice on expiry day.
          if v_rule.trigger_key = 'membership_due_date' and v_kind = 'expiry' and v_expiry_enabled then continue; end if;
          -- Advance reminders are irrelevant after the membership has ended.
          if v_rule.offset_days < 0 and v_today > v_membership.end_date then continue; end if;
          -- Lifecycle notices after expiry only apply once the membership is actually expired.
          if v_rule.trigger_key in ('membership_rejoin_7d', 'membership_rejoin_final') and v_eff <> 'expired' then continue; end if;
          if notification_is_payment_category(v_rule.trigger_key) and not v_prefs.payment_reminders then
            v_suppressed := v_suppressed + 1; continue;
          end if;
          if v_rule.trigger_key = 'membership_expired' and not v_prefs.service_updates then
            v_suppressed := v_suppressed + 1; continue;
          end if;
          -- Rejoining is marketing: it needs its own permission (TSD 10.3).
          if notification_is_marketing_category(v_rule.trigger_key) and not v_prefs.rejoining_marketing then
            v_suppressed := v_suppressed + 1; continue;
          end if;
          if v_paused then v_suppressed := v_suppressed + 1; continue; end if;
          v_scheduled_at := (v_today + v_rule.send_time) at time zone 'Asia/Kolkata';
          if v_rule.channel_whatsapp and v_prefs.whatsapp_enabled and v_member.phone is not null
             and not exists (select 1 from notification_templates where gym_id = v_gym and channel = 'whatsapp'
                             and template_key = v_rule.trigger_key and is_active) then
            v_no_template := v_no_template + 1;
          elsif v_rule.channel_whatsapp and v_prefs.whatsapp_enabled and v_member.phone is not null then
            v_id := queue_membership_notice(v_member.id, v_membership.id, v_rule.trigger_key, 'whatsapp', v_scheduled_at, v_kind, v_anchor, v_occurrence);
            if v_id is not null then v_queued := v_queued + 1; end if;
          end if;
          if v_rule.channel_email and v_prefs.email_enabled and v_member.email is not null
             and not exists (select 1 from notification_templates where gym_id = v_gym and channel = 'email'
                             and template_key = v_rule.trigger_key and is_active) then
            v_no_template := v_no_template + 1;
          elsif v_rule.channel_email and v_prefs.email_enabled and v_member.email is not null then
            v_id := queue_membership_notice(v_member.id, v_membership.id, v_rule.trigger_key, 'email', v_scheduled_at, v_kind, v_anchor, v_occurrence);
            if v_id is not null then v_queued := v_queued + 1; end if;
          end if;
        end loop;
      end loop;

      -- SOP 4 / TSD 8.3: an internal follow-up task is created for expired
      -- members regardless of marketing permission (it is not a message).
      if v_eff = 'expired'
         and v_today >= v_membership.end_date + v_rejoin_offset
         and v_today <= v_membership.end_date + 30
         and not exists (
           select 1 from tasks t where t.membership_id = v_membership.id and t.task_type = 'renewal_follow_up'
         ) then
        insert into tasks (gym_id, member_id, membership_id, task_type, title, description, due_date, priority)
        values (v_gym, v_member.id, v_membership.id, 'renewal_follow_up',
          'Rejoining follow-up: ' || v_member.full_name,
          'Membership ended on ' || to_char(v_membership.end_date, 'DD Mon YYYY')
            || '. Contact only through permitted channels'
            || case when v_prefs.rejoining_marketing then '.' else ' (member has not opted in to rejoining messages).' end,
          v_today, 'normal');
        v_tasks := v_tasks + 1;
      end if;
    end loop;

    insert into audit_logs (gym_id, actor_id, actor_role, action, entity_type, context)
    values (v_gym, auth.uid(), case when auth.uid() is null then null else current_role_name() end,
      'notification.scheduler_run', 'notification_outbox',
      jsonb_build_object('queued', v_queued, 'cancelled', v_cancelled, 'suppressed', v_suppressed,
        'tasks_created', v_tasks, 'skipped_inactive_template', v_no_template, 'business_date', v_today));
  end loop;
  return jsonb_build_object('queued', v_queued, 'cancelled', v_cancelled, 'suppressed', v_suppressed,
    'tasks_created', v_tasks, 'skipped_inactive_template', v_no_template, 'business_date', v_today);
end;
$fn$;

create or replace function notification_outbox_apply_policy()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $fn$
declare
  v_value jsonb;
begin
  select settings -> 'reminder_policy' -> 'max_delivery_attempts' into v_value from gyms where id = new.gym_id;
  if jsonb_typeof(v_value) = 'number' then
    new.max_attempts := least(5, greatest(1, floor((v_value #>> '{}')::numeric)::integer));
  end if;
  return new;
end;
$fn$;
revoke execute on function notification_outbox_apply_policy() from public, anon, authenticated;
drop trigger if exists notification_outbox_apply_policy on notification_outbox;
create trigger notification_outbox_apply_policy
  before insert on notification_outbox
  for each row execute function notification_outbox_apply_policy();

-- ---------------------------------------------------------------------------
-- 11.2.10 Attendance
-- ---------------------------------------------------------------------------
-- A shift that crosses midnight IST could never be checked out: check-out only
-- looked at today's business date, so the record stayed open for ever and the
-- next check-in started a second open shift. Check-out now closes the latest
-- open shift begun within the last 24 hours (older ones need an admin
-- correction), and check-in refuses while such a shift is still open.
create or replace function attendance_check_in()
returns attendance_records
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_staff staff_profiles;
  v_record attendance_records;
  v_settings jsonb;
  v_today date := business_today();
  v_completed integer;
  v_max integer;
  v_shift integer;
  v_threshold text;
  v_now_local timestamp := now() at time zone 'Asia/Kolkata';
  v_late integer := 0;
begin
  if not is_staff() then perform app_error('FORBIDDEN', 'Only staff can check in.'); end if;
  select * into v_staff from current_staff_profile();
  if v_staff.id is null then perform app_error('FORBIDDEN', 'No active staff profile is linked to this account.'); end if;
  perform 1 from staff_profiles where id = v_staff.id for update;
  v_settings := attendance_settings_for(v_staff.gym_id);
  if exists (select 1 from attendance_records where staff_id = v_staff.id and attendance_date = v_today
             and check_in_at is not null and check_out_at is null) then
    perform app_error('CONFLICT', 'You are already checked in for today.');
  end if;
  if exists (select 1 from attendance_records where staff_id = v_staff.id and attendance_date = v_today - 1
             and check_in_at is not null and check_out_at is null and check_in_at > now() - interval '24 hours') then
    perform app_error('CONFLICT', 'You are still checked in from yesterday. Check out first.');
  end if;
  if exists (select 1 from attendance_records where staff_id = v_staff.id and attendance_date = v_today
             and status in ('leave', 'absent', 'weekly_off')) then
    perform app_error('CONFLICT', 'Today is marked as leave or an off day. Contact the admin.');
  end if;
  select count(*) into v_completed from attendance_records where staff_id = v_staff.id and attendance_date = v_today;
  v_max := case when (v_settings ->> 'split_shifts_enabled')::boolean then 2 else 1 end;
  if v_completed >= v_max then
    perform app_error('CONFLICT', 'Today’s shift is already complete.');
  end if;
  v_shift := v_completed + 1;
  v_threshold := case when v_shift = 1 then v_settings ->> 'late_after' else v_settings ->> 'second_shift_late_after' end;
  if v_threshold is not null then
    v_late := greatest(0, floor(extract(epoch from (v_now_local - (v_today + v_threshold::time))) / 60)::integer);
  end if;
  insert into attendance_records (gym_id, staff_id, attendance_date, shift_no, check_in_at, status, late_minutes)
  values (v_staff.gym_id, v_staff.id, v_today, v_shift, now(),
    case when v_late > 0 then 'late'::attendance_status else 'present'::attendance_status end, v_late)
  returning * into v_record;
  perform write_audit('attendance.checked_in', 'attendance_record', v_record.id, null,
    jsonb_build_object('check_in_at', v_record.check_in_at, 'status', v_record.status, 'shift_no', v_shift, 'late_minutes', v_late));
  return v_record;
exception when unique_violation then
  perform app_error('CONFLICT', 'You are already checked in for today.');
end;
$fn$;

create or replace function attendance_check_out()
returns attendance_records
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_staff staff_profiles;
  v_record attendance_records;
  v_minutes integer;
begin
  if not is_staff() then perform app_error('FORBIDDEN', 'Only staff can check out.'); end if;
  select * into v_staff from current_staff_profile();
  if v_staff.id is null then perform app_error('FORBIDDEN', 'No active staff profile is linked to this account.'); end if;
  select * into v_record from attendance_records
  where staff_id = v_staff.id
    and check_in_at is not null and check_out_at is null
    and (attendance_date = business_today()
         or (attendance_date = business_today() - 1 and check_in_at > now() - interval '24 hours'))
  order by check_in_at desc
  limit 1
  for update;
  if v_record.id is null then perform app_error('CONFLICT', 'No active check-in was found for today.'); end if;
  v_minutes := greatest(0, floor(extract(epoch from (now() - v_record.check_in_at)) / 60)::integer);
  update attendance_records set check_out_at = now(), worked_minutes = v_minutes, updated_at = now()
  where id = v_record.id;
  perform attendance_recompute_day(v_staff.id, v_record.attendance_date);
  select * into v_record from attendance_records where id = v_record.id;
  perform write_audit('attendance.checked_out', 'attendance_record', v_record.id, null,
    jsonb_build_object('check_out_at', v_record.check_out_at, 'worked_minutes', v_minutes, 'status', v_record.status,
      'shift_no', v_record.shift_no, 'attendance_date', v_record.attendance_date));
  return v_record;
end;
$fn$;

-- attendance_correct: bad times and a check-out before check-in surfaced as raw
-- database errors. Times are HH:MM (IST) on the record's date; a check-out
-- earlier than the check-in is taken as the next morning (overnight shift).
create or replace function attendance_correct(p_attendance_id uuid, p_check_in text, p_check_out text, p_status attendance_status, p_reason text)
returns attendance_records
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_before attendance_records;
  v_record attendance_records;
  v_in timestamptz;
  v_out timestamptz;
begin
  perform assert_admin();
  if length(trim(coalesce(p_reason, ''))) < 5 then perform app_error('VALIDATION', 'A reason is required for an attendance correction.'); end if;
  if p_status is null then perform app_error('VALIDATION', 'Choose an attendance status.'); end if;
  if nullif(trim(coalesce(p_check_in, '')), '') is not null and trim(p_check_in) !~ '^([01][0-9]|2[0-3]):[0-5][0-9](:[0-5][0-9])?$' then
    perform app_error('VALIDATION', 'Enter the check-in time as HH:MM.');
  end if;
  if nullif(trim(coalesce(p_check_out, '')), '') is not null and trim(p_check_out) !~ '^([01][0-9]|2[0-3]):[0-5][0-9](:[0-5][0-9])?$' then
    perform app_error('VALIDATION', 'Enter the check-out time as HH:MM.');
  end if;
  select * into v_before from attendance_records where id = p_attendance_id and gym_id = current_gym_id() for update;
  if v_before.id is null then perform app_error('NOT_FOUND', 'Attendance record not found.'); end if;
  v_in := case when nullif(trim(coalesce(p_check_in, '')), '') is null then v_before.check_in_at
    else ((v_before.attendance_date + trim(p_check_in)::time) at time zone 'Asia/Kolkata') end;
  v_out := case when nullif(trim(coalesce(p_check_out, '')), '') is null then v_before.check_out_at
    else ((v_before.attendance_date + trim(p_check_out)::time) at time zone 'Asia/Kolkata') end;
  if v_out is not null and v_in is null then
    perform app_error('VALIDATION', 'Enter a check-in time before a check-out time.');
  end if;
  if v_out is not null and v_out < v_in then
    if nullif(trim(coalesce(p_check_out, '')), '') is not null then
      v_out := v_out + interval '1 day';
    else
      perform app_error('VALIDATION', 'Check-in must be before the recorded check-out.');
    end if;
  end if;
  if v_out is not null and v_out - v_in > interval '24 hours' then
    perform app_error('VALIDATION', 'A shift cannot be longer than 24 hours.');
  end if;
  update attendance_records set
    check_in_at = v_in,
    check_out_at = v_out,
    status = p_status,
    worked_minutes = case when v_in is not null and v_out is not null
      then greatest(0, floor(extract(epoch from (v_out - v_in)) / 60)::integer) else null end,
    is_corrected = true,
    correction_note = trim(p_reason)
  where id = p_attendance_id returning * into v_record;
  insert into attendance_corrections (gym_id, attendance_id, old_values, new_values, reason, corrected_by)
  values (v_record.gym_id, v_record.id, to_jsonb(v_before), to_jsonb(v_record), trim(p_reason), auth.uid());
  perform write_audit('attendance.corrected', 'attendance_record', v_record.id, p_reason, jsonb_build_object('before', to_jsonb(v_before), 'after', to_jsonb(v_record)));
  return v_record;
exception when unique_violation then
  perform app_error('CONFLICT', 'Another open shift already exists for this date.');
end;
$fn$;

-- ---------------------------------------------------------------------------
-- 11.2.11 Health declarations: two submissions at once computed the same next
-- version and the second failed with a raw unique-violation. Serialise per
-- member (versions stay gap-free).
-- ---------------------------------------------------------------------------
create or replace function health_declaration_submit(p_member_id uuid, p_payload jsonb)
returns health_declarations
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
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
  if v_role is null or v_role not in ('admin', 'member') then
    perform app_error('FORBIDDEN', 'You do not have permission to submit a health declaration.');
  end if;
  if not coalesce((p_payload ->> 'privacy_acknowledged')::boolean, false) then
    perform app_error('VALIDATION', 'Please acknowledge the health information notice.');
  end if;
  if length(trim(coalesce(p_payload ->> 'emergency_contact_name', ''))) < 2 then
    perform app_error('VALIDATION', 'Enter an emergency contact name.');
  end if;
  perform pg_advisory_xact_lock(hashtextextended('health_declaration:' || p_member_id::text, 0));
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
$fn$;

-- ---------------------------------------------------------------------------
-- 11.2.12 Registration welcome (IT-1): member_create queues the welcome while
-- the new record is still an 'enquiry' (the membership is added in the next
-- step), and both eligibility checks treated 'enquiry' as inactive, so the
-- own-WhatsApp queue cancelled every welcome at once. The welcome service
-- message is allowed for an enquiry; every other check is unchanged.
-- ---------------------------------------------------------------------------
create or replace function whatsapp_manual_eval(p_outbox_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $fn$
declare
  v_outbox notification_outbox;
  v_member members;
  v_gym gyms;
  v_prefs notification_preferences;
  v_membership memberships;
  v_template notification_templates;
  v_balance integer := 0;
  v_payment payments;
  v_invoice invoices;
  v_eff membership_status;
  v_expiring integer;
  v_reason text;
  v_payment_category boolean;
  v_service_category boolean;
  v_marketing_category boolean;
  v_membership_notice boolean;
  v_vars jsonb;
  v_text text;
  v_portal text;
  v_unknown text;
begin
  select * into v_outbox from notification_outbox where id = p_outbox_id;
  if v_outbox.id is null then
    return jsonb_build_object('eligible', false, 'reason', 'Notification not found.', 'text', null, 'to_e164', null);
  end if;
  select * into v_member from members where id = v_outbox.member_id and gym_id = v_outbox.gym_id;
  select * into v_gym from gyms where id = v_outbox.gym_id;
  v_expiring := coalesce((v_gym.settings ->> 'expiring_soon_days')::integer, 7);
  select * into v_prefs from notification_preferences where member_id = v_member.id;
  if v_outbox.membership_id is not null then
    select * into v_membership from memberships where id = v_outbox.membership_id and gym_id = v_outbox.gym_id;
    select coalesce(sum(balance_minor), 0)::integer into v_balance
      from invoices where membership_id = v_membership.id and status = 'finalised';
    select * into v_invoice from invoices where membership_id = v_membership.id and status <> 'cancelled'
      order by invoice_date desc limit 1;
    if v_membership.id is not null then
      v_eff := effective_membership_status(v_membership.start_date, v_membership.end_date, v_membership.grace_days,
        v_expiring, v_membership.freeze_start, v_membership.freeze_end,
        v_membership.status = 'on_hold', v_membership.status = 'cancelled');
    end if;
  end if;
  select * into v_template from notification_templates
    where gym_id = v_outbox.gym_id and channel = 'whatsapp' and template_key = v_outbox.category and is_active;
  select * into v_payment from payments
    where id::text = split_part(v_outbox.cycle_key, ':', 2) and member_id = v_member.id;

  v_payment_category := notification_is_payment_category(v_outbox.category);
  v_service_category := v_outbox.category::text in ('welcome', 'payment_receipt', 'invoice_ready', 'renewal_confirmed', 'renewal_request', 'membership_expired');
  v_marketing_category := notification_is_marketing_category(v_outbox.category);
  v_membership_notice := v_payment_category or v_outbox.category::text in ('membership_expired', 'membership_rejoin_7d', 'membership_rejoin_final');

  if v_outbox.channel <> 'whatsapp' then
    v_reason := 'Only WhatsApp messages can be sent from the WhatsApp queue.';
  elsif v_member.id is null or (v_member.status = 'cancelled' or (v_member.status = 'enquiry' and v_outbox.category::text <> 'welcome')) or v_member.merged_into_member_id is not null then
    v_reason := 'Member record is no longer active.';
  elsif v_prefs.member_id is null then
    v_reason := 'Notification preferences are missing.';
  elsif not v_prefs.whatsapp_enabled or v_member.phone is null then
    v_reason := 'The member has turned off WhatsApp messages or has no mobile number.';
  elsif v_service_category and not v_prefs.service_updates then
    v_reason := 'Service updates are disabled.';
  elsif v_marketing_category and not v_prefs.rejoining_marketing then
    v_reason := 'Rejoining communication is not permitted.';
  elsif v_payment_category and not v_prefs.payment_reminders then
    v_reason := 'Payment reminders are disabled.';
  elsif v_membership_notice and (v_membership.id is null or v_eff in ('cancelled', 'frozen', 'on_hold', 'upcoming')) then
    v_reason := 'Membership is no longer eligible for this notice.';
  elsif v_membership_notice and v_prefs.paused_until is not null and v_prefs.paused_until >= business_today() then
    v_reason := 'Member reminders are paused.';
  elsif v_payment_category and coalesce(v_outbox.anchor_kind, 'due') = 'due' and v_balance <= 0 then
    v_reason := 'The membership balance has been settled.';
  elsif v_membership_notice and exists (
    select 1 from memberships newer where newer.member_id = v_member.id and newer.id <> v_membership.id
      and newer.status <> 'cancelled' and newer.start_date > v_membership.end_date
  ) then
    v_reason := 'A later membership period has replaced this cycle.';
  elsif v_marketing_category and v_eff <> 'expired' then
    v_reason := 'The member is no longer expired.';
  elsif v_outbox.category::text in ('membership_due_4d', 'membership_due_3d')
        and business_today() > v_membership.end_date then
    v_reason := 'The renewal date has passed; this advance reminder is out of date.';
  elsif v_outbox.category::text = 'payment_receipt' and not exists (
    select 1 from payments p where p.member_id = v_member.id and p.status = 'paid'
      and p.id::text = split_part(v_outbox.cycle_key, ':', 2)
  ) then
    v_reason := 'The related payment is no longer recorded as paid.';
  elsif v_template.id is null then
    v_reason := 'No active WhatsApp template is configured for this message. Switch it on under Reminders > Templates.';
  elsif v_outbox.scheduled_at < now() - interval '7 days' then
    v_reason := 'Not sent within 7 days; the message is out of date.';
  end if;

  if v_reason is not null then
    return jsonb_build_object('eligible', false, 'reason', v_reason, 'text', null, 'to_e164', v_member.phone);
  end if;

  v_portal := nullif(rtrim(coalesce(v_gym.settings ->> 'portal_url', ''), '/'), '');
  v_vars := jsonb_build_object(
    'member_name', coalesce(v_member.full_name, ''),
    'member_code', coalesce(v_member.member_code, ''),
    'gym_name', coalesce(v_gym.display_name, ''),
    'gym_phone', coalesce(v_gym.settings ->> 'support_phone', v_gym.phone, ''),
    'gym_email', coalesce(v_gym.settings ->> 'support_email', v_gym.email, ''),
    'gym_address', concat_ws(', ', v_gym.address_line1, v_gym.address_line2, v_gym.city),
    'plan_name', coalesce(v_membership.plan_name_snapshot, ''),
    'due_date', coalesce(to_char(coalesce(v_outbox.anchor_date, v_membership.due_date), 'DD Mon YYYY'), ''),
    'expiry_date', coalesce(to_char(v_membership.end_date, 'DD Mon YYYY'), ''),
    'balance', format_inr(v_balance),
    'amount_paid', format_inr(v_payment.amount_minor),
    'payment_mode', coalesce(v_payment.mode::text, ''),
    'invoice_no', coalesce(v_invoice.invoice_no, ''),
    'receipt_no', coalesce(v_payment.receipt_no, ''),
    'invoice_total', format_inr(v_invoice.total_minor),
    'invoice_link', case when v_portal is null then '' else v_portal || '/member/payments' end,
    'renewal_contact', coalesce(nullif(v_gym.settings ->> 'renewal_contact', ''), v_gym.settings ->> 'support_phone', v_gym.phone, ''),
    'outstanding_amount', format_inr(v_balance),
    'payment_amount', format_inr(v_payment.amount_minor),
    'support_phone', coalesce(v_gym.settings ->> 'support_phone', v_gym.phone, ''),
    'support_email', coalesce(v_gym.settings ->> 'support_email', v_gym.email, '')
  );
  v_text := trim(whatsapp_render_template(v_template.body, v_vars));
  v_unknown := substring(v_text from '\{\{\s*[A-Za-z_]+\s*\}\}');
  if v_unknown is not null then
    return jsonb_build_object('eligible', false, 'to_e164', v_member.phone, 'text', null,
      'reason', 'The WhatsApp template contains an unknown placeholder ' || v_unknown || '. Fix the template and queue it again.');
  end if;
  if v_text = '' then
    return jsonb_build_object('eligible', false, 'reason', 'The WhatsApp template is empty.', 'text', null, 'to_e164', v_member.phone);
  end if;
  return jsonb_build_object('eligible', true, 'reason', null, 'text', left(v_text, 4000), 'to_e164', v_member.phone);
end;
$fn$;

create or replace function notification_dispatch_context_base(p_outbox_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $fn$
declare
  v_outbox notification_outbox;
  v_member members;
  v_gym gyms;
  v_preferences notification_preferences;
  v_membership memberships;
  v_template notification_templates;
  v_balance integer := 0;
  v_payment payments;
  v_invoice invoices;
  v_allowed boolean := true;
  v_reason text;
  v_destination text;
  v_payment_category boolean;
  v_service_category boolean;
  v_marketing_category boolean;
  v_membership_notice boolean;
  v_eff membership_status;
  v_expiring integer;
begin
  if not is_service_role() then perform app_error('FORBIDDEN', 'Only the notification worker can authorize delivery.'); end if;
  select * into v_outbox from notification_outbox where id = p_outbox_id for update;
  if v_outbox.id is null then perform app_error('NOT_FOUND', 'Notification not found.'); end if;
  if v_outbox.status <> 'processing' then perform app_error('CONFLICT', 'Notification is not claimed for delivery.'); end if;
  select * into v_member from members where id = v_outbox.member_id and gym_id = v_outbox.gym_id;
  select * into v_gym from gyms where id = v_outbox.gym_id;
  v_expiring := coalesce((v_gym.settings ->> 'expiring_soon_days')::integer, 7);
  select * into v_preferences from notification_preferences where member_id = v_member.id;
  if v_outbox.membership_id is not null then
    select * into v_membership from memberships where id = v_outbox.membership_id and gym_id = v_outbox.gym_id;
    select coalesce(sum(balance_minor), 0)::integer into v_balance
      from invoices where membership_id = v_membership.id and status = 'finalised';
    select * into v_invoice from invoices where membership_id = v_membership.id and status <> 'cancelled'
      order by invoice_date desc limit 1;
    if v_membership.id is not null then
      v_eff := effective_membership_status(v_membership.start_date, v_membership.end_date, v_membership.grace_days,
        v_expiring, v_membership.freeze_start, v_membership.freeze_end,
        v_membership.status = 'on_hold', v_membership.status = 'cancelled');
    end if;
  end if;
  -- Bug fix: templates are keyed by category, not by '<channel>_<category>'.
  select * into v_template from notification_templates
    where gym_id = v_outbox.gym_id and channel = v_outbox.channel and template_key = v_outbox.category and is_active;
  v_payment_category := notification_is_payment_category(v_outbox.category);
  v_service_category := v_outbox.category::text in ('welcome', 'payment_receipt', 'invoice_ready', 'renewal_confirmed', 'renewal_request', 'membership_expired');
  v_marketing_category := notification_is_marketing_category(v_outbox.category);
  v_membership_notice := v_payment_category or v_outbox.category::text in ('membership_expired', 'membership_rejoin_7d', 'membership_rejoin_final');

  if v_member.id is null or (v_member.status = 'cancelled' or (v_member.status = 'enquiry' and v_outbox.category::text <> 'welcome')) or v_member.merged_into_member_id is not null then
    v_allowed := false; v_reason := 'Member record is no longer active.';
  elsif v_preferences.member_id is null then
    v_allowed := false; v_reason := 'Notification preferences are missing.';
  elsif v_outbox.channel = 'whatsapp' and (not v_preferences.whatsapp_enabled or v_member.phone is null) then
    v_allowed := false; v_reason := 'WhatsApp is disabled or no mobile number is available.';
  elsif v_outbox.channel = 'email' and (not v_preferences.email_enabled or v_member.email is null) then
    v_allowed := false; v_reason := 'Email is disabled or no email address is available.';
  elsif v_service_category and not v_preferences.service_updates then
    v_allowed := false; v_reason := 'Service updates are disabled.';
  elsif v_marketing_category and not v_preferences.rejoining_marketing then
    v_allowed := false; v_reason := 'Rejoining communication is not permitted.';
  elsif v_payment_category and not v_preferences.payment_reminders then
    v_allowed := false; v_reason := 'Payment reminders are disabled.';
  elsif v_membership_notice and (v_membership.id is null or v_eff in ('cancelled', 'frozen', 'on_hold', 'upcoming')) then
    v_allowed := false; v_reason := 'Membership is no longer eligible for this notice.';
  elsif v_membership_notice and v_preferences.paused_until is not null and v_preferences.paused_until >= business_today() then
    v_allowed := false; v_reason := 'Member reminders are paused.';
  elsif v_payment_category and coalesce(v_outbox.anchor_kind, 'due') = 'due' and v_balance <= 0 then
    v_allowed := false; v_reason := 'The membership balance has been settled.';
  elsif v_membership_notice and exists (
    select 1 from memberships newer where newer.member_id = v_member.id and newer.id <> v_membership.id
      and newer.status <> 'cancelled' and newer.start_date > v_membership.end_date
  ) then
    v_allowed := false; v_reason := 'A later membership period has replaced this cycle.';
  elsif v_marketing_category and v_eff <> 'expired' then
    v_allowed := false; v_reason := 'The member is no longer expired.';
  elsif v_outbox.category::text = 'payment_receipt' and not exists (
    select 1 from payments p where p.member_id = v_member.id and p.status = 'paid'
      and p.id::text = split_part(v_outbox.cycle_key, ':', 2)
  ) then
    v_allowed := false; v_reason := 'The related payment is no longer recorded as paid.';
  elsif v_template.id is null then
    v_allowed := false; v_reason := 'No active template is configured for this message.';
  elsif v_outbox.channel = 'whatsapp' and (v_template.approved_at is null or nullif(v_template.provider_template_name, '') is null) then
    v_allowed := false; v_reason := 'The WhatsApp template has not been approved by the provider.';
  end if;

  v_destination := case when v_outbox.channel = 'whatsapp' then v_member.phone else v_member.email end;
  select * into v_payment from payments where id::text = split_part(v_outbox.cycle_key, ':', 2) and member_id = v_member.id;
  return jsonb_build_object(
    'outbox_id', v_outbox.id,
    'idempotency_key', v_outbox.idempotency_key,
    'eligible', v_allowed, 'reason', v_reason, 'destination', v_destination,
    'category', v_outbox.category, 'channel', v_outbox.channel, 'template_key', v_outbox.template_key,
    'member_name', v_member.full_name, 'member_code', v_member.member_code,
    'plan_name', v_membership.plan_name_snapshot, 'due_date', coalesce(v_outbox.anchor_date, v_membership.due_date),
    'expiry_date', v_membership.end_date, 'outstanding_minor', v_balance,
    'payment_amount_minor', v_payment.amount_minor, 'payment_mode', v_payment.mode,
    'receipt_no', v_payment.receipt_no, 'invoice_no', v_invoice.invoice_no,
    'gym_name', v_gym.display_name,
    'support_phone', coalesce(v_gym.settings ->> 'support_phone', v_gym.phone),
    'support_email', coalesce(v_gym.settings ->> 'support_email', v_gym.email),
    'template', case when v_template.id is null then null else jsonb_build_object(
      'channel', v_template.channel, 'provider_template_name', v_template.provider_template_name,
      'language', v_template.language, 'subject', v_template.subject, 'body', v_template.body,
      'version', v_template.version) end
  );
end;
$fn$;



-- ---------------------------------------------------------------------------
-- 11.3 Scale: FK indexes, bounded lists/reports, faster dashboard and queues
-- ---------------------------------------------------------------------------

-- ===========================================================================
-- 11.3 Scale and performance (v3 audit, design load 2,000-5,000 members)
-- ===========================================================================
-- Idempotent: safe to append to the master and to apply as a delta to a live
-- database that already has sections 1-10, 11.1 and 11.2. Owns indexes,
-- list/report pagination and bounds, and query plans. Business rules are
-- unchanged: every rewritten function returns the same rows and totals as
-- before for the same filters (verified against a 5,000-member dataset).
--
--  11.3.1  Indexes for the 56 unindexed foreign keys (advisor 0001)
--  11.3.2  Lookup indexes: member code (imports), task lists, reports
--  11.3.3  task_list: bounded by default (closed tasks of the last 90 days,
--          at most 500 rows), 'active' status group, limit/offset
--  11.3.4  report_run / report_run_base: optional limit/offset paged in the
--          database with totals over the full filtered set ('total_rows');
--          without limit the full result is returned as before (exports)
--  11.3.5  dashboard_data_base: six-month trend in one range scan instead of
--          18 full scans of payments/invoices
--  11.3.6  attendance_history: last 62 days when called without dates
-- ===========================================================================

-- ---------------------------------------------------------------------------
-- 11.3.1 Foreign-key indexes. Deleting or re-pointing a profile/gym/plan row
-- otherwise scans every referencing table. Actor columns are mostly null, so
-- they get partial indexes (an FK check `col = $1` implies `col is not null`).
-- ---------------------------------------------------------------------------
create index if not exists attendance_corrections_approved_by_idx on attendance_corrections (approved_by) where approved_by is not null;
create index if not exists attendance_corrections_corrected_by_idx on attendance_corrections (corrected_by) where corrected_by is not null;
create index if not exists attendance_corrections_gym_idx on attendance_corrections (gym_id);
create index if not exists auth_security_events_user_idx on auth_security_events (user_id) where user_id is not null;
create index if not exists consent_records_gym_idx on consent_records (gym_id);
create index if not exists coupon_redemptions_plan_idx on coupon_redemptions (plan_id) where plan_id is not null;
create index if not exists coupon_redemptions_redeemed_by_idx on coupon_redemptions (redeemed_by) where redeemed_by is not null;
create index if not exists coupon_redemptions_reversed_by_idx on coupon_redemptions (reversed_by) where reversed_by is not null;
create index if not exists coupons_created_by_idx on coupons (created_by) where created_by is not null;
create index if not exists coupons_updated_by_idx on coupons (updated_by) where updated_by is not null;
create index if not exists health_access_log_accessed_by_idx on health_access_log (accessed_by) where accessed_by is not null;
create index if not exists health_access_log_gym_idx on health_access_log (gym_id);
create index if not exists health_declaration_reviews_flagged_by_idx on health_declaration_reviews (flagged_by) where flagged_by is not null;
create index if not exists health_declaration_reviews_gym_idx on health_declaration_reviews (gym_id);
create index if not exists health_declaration_reviews_reviewed_by_idx on health_declaration_reviews (reviewed_by) where reviewed_by is not null;
create index if not exists health_declarations_gym_idx on health_declarations (gym_id);
create index if not exists health_declarations_submitted_by_idx on health_declarations (submitted_by) where submitted_by is not null;
create index if not exists import_batches_created_by_idx on import_batches (created_by) where created_by is not null;
create index if not exists import_batches_undone_by_idx on import_batches (undone_by) where undone_by is not null;
create index if not exists invoice_adjustments_approved_by_idx on invoice_adjustments (approved_by) where approved_by is not null;
create index if not exists invoice_adjustments_created_by_idx on invoice_adjustments (created_by) where created_by is not null;
create index if not exists invoice_share_links_created_by_idx on invoice_share_links (created_by) where created_by is not null;
create index if not exists invoice_share_links_revoked_by_idx on invoice_share_links (revoked_by) where revoked_by is not null;
create index if not exists invoices_created_by_idx on invoices (created_by) where created_by is not null;
create index if not exists member_merge_log_gym_idx on member_merge_log (gym_id);
create index if not exists member_merge_log_merged_by_idx on member_merge_log (merged_by) where merged_by is not null;
create index if not exists member_notes_archived_by_idx on member_notes (archived_by) where archived_by is not null;
create index if not exists member_notes_created_by_idx on member_notes (created_by) where created_by is not null;
create index if not exists member_notes_gym_idx on member_notes (gym_id);
create index if not exists members_created_by_idx on members (created_by) where created_by is not null;
create index if not exists members_updated_by_idx on members (updated_by) where updated_by is not null;
create index if not exists membership_plans_created_by_idx on membership_plans (created_by) where created_by is not null;
create index if not exists membership_plans_updated_by_idx on membership_plans (updated_by) where updated_by is not null;
create index if not exists memberships_created_by_idx on memberships (created_by) where created_by is not null;
create index if not exists memberships_updated_by_idx on memberships (updated_by) where updated_by is not null;
create index if not exists outbox_handled_by_idx on notification_outbox (handled_by) where handled_by is not null;
create index if not exists notification_preferences_gym_idx on notification_preferences (gym_id);
create index if not exists notification_preferences_updated_by_idx on notification_preferences (updated_by) where updated_by is not null;
create index if not exists payment_orders_cancelled_by_idx on payment_orders (cancelled_by) where cancelled_by is not null;
create index if not exists payment_orders_created_by_idx on payment_orders (created_by, created_at desc) where created_by is not null;
create index if not exists payment_orders_plan_idx on payment_orders (plan_id);
create index if not exists payment_orders_rejected_by_idx on payment_orders (rejected_by) where rejected_by is not null;
create index if not exists payment_orders_submitted_by_idx on payment_orders (submitted_by) where submitted_by is not null;
create index if not exists payment_orders_verified_by_idx on payment_orders (verified_by) where verified_by is not null;
create index if not exists payments_dispute_flagged_by_idx on payments (dispute_flagged_by) where dispute_flagged_by is not null;
create index if not exists payments_dispute_resolved_by_idx on payments (dispute_resolved_by) where dispute_resolved_by is not null;
create index if not exists payments_recorded_by_idx on payments (recorded_by) where recorded_by is not null;
create index if not exists privacy_requests_resolved_by_idx on privacy_requests (resolved_by) where resolved_by is not null;
create index if not exists privacy_requests_submitted_by_idx on privacy_requests (submitted_by) where submitted_by is not null;
create index if not exists profiles_gym_idx on profiles (gym_id);
create index if not exists staff_profiles_created_by_idx on staff_profiles (created_by) where created_by is not null;
create index if not exists staff_profiles_updated_by_idx on staff_profiles (updated_by) where updated_by is not null;
-- staff task lists read by assignee; leading column is the FK
create index if not exists tasks_assigned_to_idx on tasks (assigned_to, status, due_date) where assigned_to is not null;
create index if not exists tasks_created_by_idx on tasks (created_by) where created_by is not null;
create index if not exists user_roles_assigned_by_idx on user_roles (assigned_by) where assigned_by is not null;
create index if not exists user_roles_gym_idx on user_roles (gym_id);

-- ---------------------------------------------------------------------------
-- 11.3.2 Lookup indexes
-- ---------------------------------------------------------------------------
-- import_resolve_member matches upper(member_code) (or the legacy code) once
-- per row: a 500-row payments/invoices import ran 500 sequential scans of
-- members (~0.9 s at 5,000 members). Pairs with members_legacy_code_idx.
create index if not exists members_gym_upper_code_idx on members (gym_id, upper(member_code));
-- import undo checks look up merges by either side
create index if not exists member_merge_log_source_idx on member_merge_log (source_member_id);
create index if not exists member_merge_log_target_idx on member_merge_log (target_member_id);

-- ---------------------------------------------------------------------------
-- 11.3.3 task_list: bounded by default.
-- It returned every task ever created (4.3 MB at 7,500 tasks), and three
-- screens load it on open. Same array contract; new optional filters:
--   status      'all' (default) | 'active' (open, in_progress, escalated) | a task status
--   closed_days with status 'all', completed/cancelled tasks closed in the last N days (default 90)
--   limit       default 500, at most 1000;  offset default 0
-- Order: open, in progress, escalated (by due date), then closed (latest first).
-- ---------------------------------------------------------------------------
create or replace function task_list(p_filters jsonb default '{}'::jsonb)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_role user_role;
  v_filters jsonb := coalesce(p_filters, '{}'::jsonb);
  v_status text := coalesce(nullif(v_filters ->> 'status', ''), 'all');
  v_type text := coalesce(nullif(v_filters ->> 'task_type', ''), 'all');
  v_member uuid;
  v_assignee uuid;
  v_closed_days integer;
  v_limit integer;
  v_offset integer;
  v_closed_since timestamptz;
  v_rows jsonb;
begin
  v_role := current_role_name();  -- status-aware (REQUESTS SEC-1)
  if v_role not in ('admin', 'staff', 'member') then
    perform app_error('FORBIDDEN', 'You do not have permission to view tasks.');
  end if;
  if v_status not in ('all', 'active') and not v_status = any (enum_range(null::task_status)::text[]) then
    perform app_error('VALIDATION', 'Unknown task status filter.');
  end if;
  begin
    v_member := nullif(v_filters ->> 'member_id', '')::uuid;
    v_assignee := nullif(v_filters ->> 'assigned_to', '')::uuid;
    v_closed_days := least(3650, greatest(1, coalesce(nullif(v_filters ->> 'closed_days', '')::integer, 90)));
    v_limit := least(1000, greatest(1, coalesce(nullif(v_filters ->> 'limit', '')::integer, 500)));
    v_offset := least(100000, greatest(0, coalesce(nullif(v_filters ->> 'offset', '')::integer, 0)));
  exception when invalid_text_representation or numeric_value_out_of_range then
    perform app_error('VALIDATION', 'Task filters are not valid.');
  end;
  v_closed_since := now() - make_interval(days => v_closed_days);

  select coalesce(jsonb_agg(jsonb_build_object(
    'id', x.id, 'gym_id', x.gym_id, 'member_id', x.member_id, 'member_name', x.full_name,
    'member_code', x.member_code, 'membership_id', x.membership_id,
    'assigned_to', case when v_role = 'member' then null else x.assigned_to end,
    'assignee_name', case when v_role = 'member' then null else x.display_name end, 'task_type', x.task_type, 'title', x.title,
    'description', x.description, 'due_date', x.due_date, 'status', x.status,
    'priority', x.priority, 'created_at', x.created_at, 'completed_at', x.completed_at
  ) order by x.ord), '[]'::jsonb) into v_rows
  from (
    select t.*, m.full_name, m.member_code, p.display_name,
      row_number() over (order by
        case t.status when 'open' then 0 when 'in_progress' then 1 when 'escalated' then 2 else 3 end,
        case when t.status in ('open', 'in_progress', 'escalated') then t.due_date end,
        coalesce(t.completed_at, t.updated_at) desc, t.due_date, t.id) as ord
    from tasks t
    join members m on m.id = t.member_id
    left join profiles p on p.id = t.assigned_to
    where t.gym_id = current_gym_id()
      and (v_role <> 'staff' or t.assigned_to = auth.uid())
      and (v_role <> 'member' or m.auth_user_id = auth.uid())
      and (v_status <> 'active' or t.status in ('open', 'in_progress', 'escalated'))
      and (v_status in ('all', 'active') or t.status::text = v_status)
      and (v_status <> 'all' or t.status not in ('completed', 'cancelled')
           or coalesce(t.completed_at, t.updated_at) >= v_closed_since)
      and (v_member is null or t.member_id = v_member)
      and (v_assignee is null or t.assigned_to = v_assignee)
      and (v_type = 'all' or t.task_type::text = v_type)
    order by ord
    limit v_limit offset v_offset
  ) x;
  return v_rows;
end;
$$;

-- ---------------------------------------------------------------------------
-- 11.3.4 Reports paged in the database.
-- Undated member_register / fee_collection / payment_history /
-- invoice_register returned the whole history as one JSON document (1.4-6.3 MB
-- at 5,000 members) and every totals row re-parsed that JSON. New optional
-- filters `limit` (1-5000) and `offset` page the rows in SQL ordered by a
-- stable key; totals and `total_rows` always cover the full filtered set.
-- Without `limit` the full result is returned exactly as before, so exports
-- (and older app builds) still get every row. Date filters on timestamps also
-- get a sargable range (a day of margin each side; the IST date test still
-- decides). The web app shows the first
-- 500 rows with a "showing N of M" notice and exports in 2,000-row chunks.
-- ---------------------------------------------------------------------------
create or replace function report_run_base(p_type text, p_filters jsonb default '{}'::jsonb)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_gym uuid;
  v_today date := business_today();
  v_from date := nullif(p_filters ->> 'from', '')::date;
  v_to date := nullif(p_filters ->> 'to', '')::date;
  v_status text := coalesce(p_filters ->> 'status', 'all');
  v_plan uuid := nullif(p_filters ->> 'plan_id', '')::uuid;
  v_mode text := coalesce(p_filters ->> 'mode', 'all');
  v_staff uuid := nullif(p_filters ->> 'staff_id', '')::uuid;
  v_limit integer := nullif(p_filters ->> 'limit', '')::integer;
  v_offset integer := greatest(0, coalesce(nullif(p_filters ->> 'offset', '')::integer, 0));
  v_rows jsonb;
  v_columns jsonb;
  v_totals jsonb;
  v_expiring integer;
  v_title text;
  v_count bigint;
  v_sum bigint;
  v_n2 bigint;
  v_n3 bigint;
begin
  perform assert_admin();
  v_gym := current_gym_id();
  select coalesce((settings ->> 'expiring_soon_days')::integer, 7) into v_expiring from gyms where id = v_gym;
  if v_limit is not null then v_limit := least(5000, greatest(1, v_limit)); end if;

  if p_type = 'member_register' then
    v_title := 'Member register';
    v_columns := jsonb_build_array(
      jsonb_build_object('key','member_code','label','Member code','format','text'),
      jsonb_build_object('key','full_name','label','Member','format','text'),
      jsonb_build_object('key','phone','label','Phone','format','text'),
      jsonb_build_object('key','email','label','Email','format','text'),
      jsonb_build_object('key','joined_on','label','Joined','format','date'),
      jsonb_build_object('key','status','label','Status','format','status'),
      jsonb_build_object('key','plan_name','label','Current plan','format','text'),
      jsonb_build_object('key','membership_end','label','Expires','format','date'),
      jsonb_build_object('key','emergency_contact','label','Emergency contact','format','text')
    );
    select count(*) into v_count
    from members m
    where m.gym_id = v_gym and m.merged_into_member_id is null
      and (v_from is null or m.joined_on >= v_from) and (v_to is null or m.joined_on <= v_to)
      and (v_status = 'all' or derive_member_status(m.id)::text = v_status);
    select coalesce(jsonb_agg(jsonb_build_object(
      'member_code', q.member_code, 'full_name', q.full_name, 'phone', q.phone, 'email', q.email,
      'joined_on', q.joined_on, 'status', derive_member_status(q.id),
      'plan_name', cur.plan_name_snapshot, 'membership_end', cur.end_date,
      'emergency_contact', q.emergency_contact_name || ' · ' || q.emergency_contact_phone
    ) order by q.joined_on desc, q.id), '[]'::jsonb) into v_rows
    from (
      select m.* from members m
      where m.gym_id = v_gym and m.merged_into_member_id is null
        and (v_from is null or m.joined_on >= v_from) and (v_to is null or m.joined_on <= v_to)
        and (v_status = 'all' or derive_member_status(m.id)::text = v_status)
      order by m.joined_on desc, m.id
      limit v_limit offset v_offset
    ) q
    left join lateral (select * from memberships mm where mm.member_id = q.id and mm.status <> 'cancelled' order by mm.end_date desc limit 1) cur on true;
    v_totals := jsonb_build_array(jsonb_build_object('label','Members','value', v_count::text));

  elsif p_type in ('active_members', 'expiring_members', 'expired_members') then
    v_title := case p_type when 'active_members' then 'Active members' when 'expiring_members' then 'Expiring memberships' else 'Expired memberships' end;
    v_columns := jsonb_build_array(
      jsonb_build_object('key','member_code','label','Member code','format','text'),
      jsonb_build_object('key','full_name','label','Member','format','text'),
      jsonb_build_object('key','phone','label','Phone','format','text'),
      jsonb_build_object('key','plan_name','label','Plan','format','text'),
      jsonb_build_object('key','start_date','label','Started','format','date'),
      jsonb_build_object('key','end_date','label','Expires','format','date'),
      jsonb_build_object('key','days_remaining','label','Days left','format','text'),
      jsonb_build_object('key','status','label','Status','format','status'),
      jsonb_build_object('key','outstanding_minor','label','Outstanding','format','money')
    );
    with src as (
      select m.id as member_id, m.member_code, m.full_name, m.phone, x.id as membership_id, x.plan_name_snapshot,
        x.start_date, x.end_date, x.eff, coalesce(inv.balance_minor, 0) as outstanding_minor
      from members m
      join lateral (
        select mm.*, effective_membership_status(mm.start_date, mm.end_date, mm.grace_days, v_expiring, mm.freeze_start, mm.freeze_end, mm.status = 'on_hold', mm.status = 'cancelled') as eff
        from memberships mm where mm.member_id = m.id and mm.status <> 'cancelled' order by mm.end_date desc limit 1
      ) x on true
      left join lateral (select * from invoices i where i.membership_id = x.id and i.status = 'finalised' order by i.invoice_date desc limit 1) inv on true
      where m.gym_id = v_gym and m.merged_into_member_id is null and m.status <> 'cancelled'
        and (v_plan is null or x.plan_id = v_plan)
        and case p_type
          when 'active_members' then x.eff in ('active', 'expiring_soon', 'frozen')
          when 'expiring_members' then x.eff = 'expiring_soon' or ((x.end_date - v_today) between 0 and v_expiring and x.eff not in ('expired','cancelled'))
          else x.eff = 'expired'
        end
        and (v_from is null or x.end_date >= v_from) and (v_to is null or x.end_date <= v_to)
    )
    select (select count(*) from src), (select coalesce(sum(outstanding_minor), 0) from src),
      (select coalesce(jsonb_agg(jsonb_build_object(
        'member_code', p.member_code, 'full_name', p.full_name, 'phone', p.phone,
        'plan_name', p.plan_name_snapshot, 'start_date', p.start_date, 'end_date', p.end_date,
        'days_remaining', p.end_date - v_today,
        'status', p.eff, 'outstanding_minor', p.outstanding_minor
      ) order by p.end_date, p.member_id), '[]'::jsonb)
       from (select * from src order by end_date, member_id limit v_limit offset v_offset) p)
    into v_count, v_sum, v_rows;
    v_totals := jsonb_build_array(
      jsonb_build_object('label','Memberships','value', v_count::text),
      jsonb_build_object('label','Outstanding','value', to_char(v_sum / 100.0, 'FM999999990.00'))
    );

  elsif p_type = 'plans' then
    v_title := 'Membership plans';
    v_columns := jsonb_build_array(
      jsonb_build_object('key','name','label','Plan','format','text'),
      jsonb_build_object('key','plan_type','label','Type','format','text'),
      jsonb_build_object('key','duration_months','label','Months','format','text'),
      jsonb_build_object('key','duration_days','label','Days','format','text'),
      jsonb_build_object('key','price_minor','label','Price','format','money'),
      jsonb_build_object('key','tax_rate_bps','label','Tax rate (bps)','format','text'),
      jsonb_build_object('key','active_members','label','Active members','format','text'),
      jsonb_build_object('key','is_active','label','Status','format','text')
    );
    select count(*) into v_count from membership_plans p where p.gym_id = v_gym;
    select coalesce(jsonb_agg(jsonb_build_object(
      'name', p.name, 'plan_type', p.plan_type, 'duration_months', p.duration_months,
      'duration_days', p.duration_days, 'price_minor', p.price_minor, 'tax_rate_bps', p.tax_rate_bps,
      'active_members', (select count(*) from memberships m where m.plan_id = p.id and m.status <> 'cancelled'
        and effective_membership_status(m.start_date, m.end_date, m.grace_days, v_expiring, m.freeze_start, m.freeze_end, m.status = 'on_hold', false) in ('active','expiring_soon','frozen')),
      'is_active', case when p.is_active then 'Active' else 'Inactive' end
    ) order by p.price_minor, p.id), '[]'::jsonb) into v_rows
    from (select * from membership_plans p where p.gym_id = v_gym order by p.price_minor, p.id limit v_limit offset v_offset) p;
    v_totals := jsonb_build_array(jsonb_build_object('label','Plans','value', v_count::text));

  elsif p_type = 'fee_collection' then
    v_title := 'Fee collection';
    v_columns := jsonb_build_array(
      jsonb_build_object('key','received_on','label','Received','format','datetime'),
      jsonb_build_object('key','receipt_no','label','Receipt','format','text'),
      jsonb_build_object('key','member_code','label','Member code','format','text'),
      jsonb_build_object('key','member_name','label','Member','format','text'),
      jsonb_build_object('key','plan_name','label','Plan','format','text'),
      jsonb_build_object('key','mode','label','Mode','format','text'),
      jsonb_build_object('key','reference','label','Reference','format','text'),
      jsonb_build_object('key','amount_minor','label','Amount','format','money'),
      jsonb_build_object('key','recorded_by','label','Recorded by','format','text')
    );
    -- membership join kept: a payment without its membership row was never listed
    select count(*), coalesce(sum(p.amount_minor), 0) into v_count, v_sum
    from payments p
    join members m on m.id = p.member_id
    join memberships ms on ms.id = p.membership_id
    where p.gym_id = v_gym and p.status = 'paid'
      and (v_from is null or (p.received_at >= (v_from - 1)::timestamptz and (p.received_at at time zone 'Asia/Kolkata')::date >= v_from))
      and (v_to is null or (p.received_at < (v_to + 2)::timestamptz and (p.received_at at time zone 'Asia/Kolkata')::date <= v_to));
    select coalesce(jsonb_agg(jsonb_build_object(
      'received_on', q.received_at, 'receipt_no', q.receipt_no, 'member_code', q.member_code,
      'member_name', q.full_name, 'plan_name', q.plan_name_snapshot, 'mode', q.mode,
      'reference', q.reference, 'amount_minor', q.amount_minor, 'recorded_by', pr.display_name
    ) order by q.received_at desc, q.id), '[]'::jsonb) into v_rows
    from (
      select p.id, p.received_at, p.receipt_no, p.mode, p.reference, p.amount_minor, p.recorded_by,
        m.member_code, m.full_name, ms.plan_name_snapshot
      from payments p
      join members m on m.id = p.member_id
      join memberships ms on ms.id = p.membership_id
      where p.gym_id = v_gym and p.status = 'paid'
        and (v_from is null or (p.received_at >= (v_from - 1)::timestamptz and (p.received_at at time zone 'Asia/Kolkata')::date >= v_from))
        and (v_to is null or (p.received_at < (v_to + 2)::timestamptz and (p.received_at at time zone 'Asia/Kolkata')::date <= v_to))
      order by p.received_at desc, p.id
      limit v_limit offset v_offset
    ) q
    left join profiles pr on pr.id = q.recorded_by;
    v_totals := jsonb_build_array(
      jsonb_build_object('label','Payments','value', v_count::text),
      jsonb_build_object('label','Collected','value', to_char(v_sum / 100.0, 'FM999999990.00'))
    );

  elsif p_type = 'outstanding_fees' then
    v_title := 'Outstanding fees';
    v_columns := jsonb_build_array(
      jsonb_build_object('key','invoice_no','label','Invoice','format','text'),
      jsonb_build_object('key','member_code','label','Member code','format','text'),
      jsonb_build_object('key','member_name','label','Member','format','text'),
      jsonb_build_object('key','phone','label','Phone','format','text'),
      jsonb_build_object('key','plan_name','label','Plan','format','text'),
      jsonb_build_object('key','due_date','label','Due','format','date'),
      jsonb_build_object('key','total_minor','label','Invoiced','format','money'),
      jsonb_build_object('key','paid_minor','label','Paid','format','money'),
      jsonb_build_object('key','balance_minor','label','Balance','format','money'),
      jsonb_build_object('key','days_overdue','label','Days overdue','format','text')
    );
    select count(*), coalesce(sum(i.balance_minor), 0) into v_count, v_sum
    from invoices i join members m on m.id = i.member_id
    where i.gym_id = v_gym and i.status = 'finalised' and i.balance_minor > 0
      and (v_from is null or i.due_date >= v_from) and (v_to is null or i.due_date <= v_to);
    select coalesce(jsonb_agg(jsonb_build_object(
      'invoice_no', q.invoice_no, 'member_code', q.member_code, 'member_name', q.member_name_snapshot,
      'phone', q.member_phone_snapshot, 'plan_name', q.plan_name_snapshot, 'due_date', q.due_date,
      'total_minor', q.total_minor, 'paid_minor', q.amount_paid_minor, 'balance_minor', q.balance_minor,
      'days_overdue', greatest(0, v_today - q.due_date)
    ) order by q.due_date, q.id), '[]'::jsonb) into v_rows
    from (
      select i.*, m.member_code from invoices i join members m on m.id = i.member_id
      where i.gym_id = v_gym and i.status = 'finalised' and i.balance_minor > 0
        and (v_from is null or i.due_date >= v_from) and (v_to is null or i.due_date <= v_to)
      order by i.due_date, i.id
      limit v_limit offset v_offset
    ) q;
    v_totals := jsonb_build_array(
      jsonb_build_object('label','Unpaid invoices','value', v_count::text),
      jsonb_build_object('label','Outstanding','value', to_char(v_sum / 100.0, 'FM999999990.00'))
    );

  elsif p_type = 'payment_history' then
    v_title := 'Payment history';
    v_columns := jsonb_build_array(
      jsonb_build_object('key','received_on','label','Received','format','datetime'),
      jsonb_build_object('key','receipt_no','label','Receipt','format','text'),
      jsonb_build_object('key','member_code','label','Member code','format','text'),
      jsonb_build_object('key','member_name','label','Member','format','text'),
      jsonb_build_object('key','amount_minor','label','Amount','format','money'),
      jsonb_build_object('key','mode','label','Mode','format','text'),
      jsonb_build_object('key','status','label','Status','format','status'),
      jsonb_build_object('key','reference','label','Reference','format','text'),
      jsonb_build_object('key','reversed_at','label','Reversed','format','datetime'),
      jsonb_build_object('key','reversal_reason','label','Reversal reason','format','text')
    );
    select count(*), coalesce(sum(p.amount_minor) filter (where p.status = 'paid'), 0) into v_count, v_sum
    from payments p join members m on m.id = p.member_id
    where p.gym_id = v_gym
      and (v_from is null or (p.received_at >= (v_from - 1)::timestamptz and (p.received_at at time zone 'Asia/Kolkata')::date >= v_from))
      and (v_to is null or (p.received_at < (v_to + 2)::timestamptz and (p.received_at at time zone 'Asia/Kolkata')::date <= v_to))
      and (v_mode = 'all' or p.mode::text = v_mode);
    select coalesce(jsonb_agg(jsonb_build_object(
      'received_on', q.received_at, 'receipt_no', q.receipt_no, 'member_code', q.member_code,
      'member_name', q.full_name, 'amount_minor', q.amount_minor, 'mode', q.mode, 'status', q.status,
      'reference', q.reference, 'reversed_at', q.reversed_at, 'reversal_reason', q.reversal_reason
    ) order by q.received_at desc, q.id), '[]'::jsonb) into v_rows
    from (
      select p.*, m.member_code, m.full_name from payments p join members m on m.id = p.member_id
      where p.gym_id = v_gym
        and (v_from is null or (p.received_at >= (v_from - 1)::timestamptz and (p.received_at at time zone 'Asia/Kolkata')::date >= v_from))
        and (v_to is null or (p.received_at < (v_to + 2)::timestamptz and (p.received_at at time zone 'Asia/Kolkata')::date <= v_to))
        and (v_mode = 'all' or p.mode::text = v_mode)
      order by p.received_at desc, p.id
      limit v_limit offset v_offset
    ) q;
    v_totals := jsonb_build_array(
      jsonb_build_object('label','Payments','value', v_count::text),
      jsonb_build_object('label','Net collected','value', to_char(v_sum / 100.0, 'FM999999990.00'))
    );

  elsif p_type = 'invoice_register' then
    v_title := 'Invoice register';
    v_columns := jsonb_build_array(
      jsonb_build_object('key','invoice_no','label','Invoice','format','text'),
      jsonb_build_object('key','invoice_date','label','Date','format','date'),
      jsonb_build_object('key','member_code','label','Member code','format','text'),
      jsonb_build_object('key','member_name','label','Member','format','text'),
      jsonb_build_object('key','plan_name','label','Plan','format','text'),
      jsonb_build_object('key','service_period','label','Service period','format','text'),
      jsonb_build_object('key','status','label','Status','format','status'),
      jsonb_build_object('key','total_minor','label','Total','format','money'),
      jsonb_build_object('key','paid_minor','label','Paid','format','money'),
      jsonb_build_object('key','balance_minor','label','Balance','format','money')
    );
    select count(*), coalesce(sum(i.total_minor) filter (where i.status <> 'cancelled'), 0) into v_count, v_sum
    from invoices i join members m on m.id = i.member_id
    where i.gym_id = v_gym
      and (v_from is null or i.invoice_date >= v_from) and (v_to is null or i.invoice_date <= v_to)
      and (v_status = 'all' or i.status::text = v_status);
    select coalesce(jsonb_agg(jsonb_build_object(
      'invoice_no', q.invoice_no, 'invoice_date', q.invoice_date, 'member_code', q.member_code,
      'member_name', q.member_name_snapshot, 'plan_name', q.plan_name_snapshot,
      'service_period', to_char(q.service_period_start, 'DD Mon YYYY') || ' – ' || to_char(q.service_period_end, 'DD Mon YYYY'),
      'status', q.status, 'total_minor', q.total_minor, 'paid_minor', q.amount_paid_minor, 'balance_minor', q.balance_minor
    ) order by q.invoice_date desc, q.invoice_no desc, q.id), '[]'::jsonb) into v_rows
    from (
      select i.*, m.member_code from invoices i join members m on m.id = i.member_id
      where i.gym_id = v_gym
        and (v_from is null or i.invoice_date >= v_from) and (v_to is null or i.invoice_date <= v_to)
        and (v_status = 'all' or i.status::text = v_status)
      order by i.invoice_date desc, i.invoice_no desc, i.id
      limit v_limit offset v_offset
    ) q;
    v_totals := jsonb_build_array(
      jsonb_build_object('label','Invoices','value', v_count::text),
      jsonb_build_object('label','Finalised value','value', to_char(v_sum / 100.0, 'FM999999990.00'))
    );

  elsif p_type = 'refunds_adjustments' then
    -- report_run answers this type itself; kept for direct callers of the base
    v_title := 'Refunds & adjustments';
    v_columns := jsonb_build_array(
      jsonb_build_object('key','receipt_no','label','Receipt','format','text'),
      jsonb_build_object('key','member_name','label','Member','format','text'),
      jsonb_build_object('key','amount_minor','label','Amount','format','money'),
      jsonb_build_object('key','received_on','label','Originally received','format','datetime'),
      jsonb_build_object('key','reversed_at','label','Reversed','format','datetime'),
      jsonb_build_object('key','reason','label','Reason','format','text'),
      jsonb_build_object('key','recorded_by','label','Recorded by','format','text')
    );
    select count(*), coalesce(sum(p.amount_minor), 0) into v_count, v_sum
    from payments p join members m on m.id = p.member_id
    where p.gym_id = v_gym and p.status = 'reversed'
      and (v_from is null or (p.reversed_at >= (v_from - 1)::timestamptz and (p.reversed_at at time zone 'Asia/Kolkata')::date >= v_from))
      and (v_to is null or (p.reversed_at < (v_to + 2)::timestamptz and (p.reversed_at at time zone 'Asia/Kolkata')::date <= v_to));
    select coalesce(jsonb_agg(jsonb_build_object(
      'receipt_no', q.receipt_no, 'member_name', q.full_name, 'amount_minor', q.amount_minor,
      'received_on', q.received_at, 'reversed_at', q.reversed_at, 'reason', q.reversal_reason,
      'recorded_by', pr.display_name
    ) order by q.reversed_at desc, q.id), '[]'::jsonb) into v_rows
    from (
      select p.*, m.full_name from payments p join members m on m.id = p.member_id
      where p.gym_id = v_gym and p.status = 'reversed'
        and (v_from is null or (p.reversed_at >= (v_from - 1)::timestamptz and (p.reversed_at at time zone 'Asia/Kolkata')::date >= v_from))
        and (v_to is null or (p.reversed_at < (v_to + 2)::timestamptz and (p.reversed_at at time zone 'Asia/Kolkata')::date <= v_to))
      order by p.reversed_at desc, p.id
      limit v_limit offset v_offset
    ) q
    left join profiles pr on pr.id = q.recorded_by;
    v_totals := jsonb_build_array(
      jsonb_build_object('label','Reversals','value', v_count::text),
      jsonb_build_object('label','Value reversed','value', to_char(v_sum / 100.0, 'FM999999990.00'))
    );

  elsif p_type = 'staff_attendance' then
    v_title := 'Staff attendance';
    v_columns := jsonb_build_array(
      jsonb_build_object('key','attendance_date','label','Date','format','date'),
      jsonb_build_object('key','staff_code','label','Staff code','format','text'),
      jsonb_build_object('key','staff_name','label','Staff','format','text'),
      jsonb_build_object('key','status','label','Status','format','status'),
      jsonb_build_object('key','check_in_at','label','Check in','format','datetime'),
      jsonb_build_object('key','check_out_at','label','Check out','format','datetime'),
      jsonb_build_object('key','worked_minutes','label','Minutes','format','text'),
      jsonb_build_object('key','corrected','label','Corrected','format','text'),
      jsonb_build_object('key','note','label','Correction note','format','text')
    );
    select count(*), count(*) filter (where a.status in ('present','late','half_day')) into v_count, v_n2
    from attendance_records a join staff_profiles s on s.id = a.staff_id
    where a.gym_id = v_gym
      and (v_from is null or a.attendance_date >= v_from) and (v_to is null or a.attendance_date <= v_to)
      and (v_staff is null or a.staff_id = v_staff);
    select coalesce(jsonb_agg(jsonb_build_object(
      'attendance_date', q.attendance_date, 'staff_code', q.staff_code, 'staff_name', q.full_name,
      'status', q.status, 'check_in_at', q.check_in_at, 'check_out_at', q.check_out_at,
      'worked_minutes', q.worked_minutes, 'corrected', case when q.is_corrected then 'Yes' else 'No' end,
      'note', q.correction_note
    ) order by q.attendance_date desc, q.id), '[]'::jsonb) into v_rows
    from (
      select a.*, s.staff_code, s.full_name from attendance_records a join staff_profiles s on s.id = a.staff_id
      where a.gym_id = v_gym
        and (v_from is null or a.attendance_date >= v_from) and (v_to is null or a.attendance_date <= v_to)
        and (v_staff is null or a.staff_id = v_staff)
      order by a.attendance_date desc, a.id
      limit v_limit offset v_offset
    ) q;
    v_totals := jsonb_build_array(
      jsonb_build_object('label','Records','value', v_count::text),
      jsonb_build_object('label','Present records','value', v_n2::text)
    );

  elsif p_type = 'notification_history' then
    v_title := 'Notification history';
    v_columns := jsonb_build_array(
      jsonb_build_object('key','scheduled_at','label','Scheduled','format','datetime'),
      jsonb_build_object('key','member_code','label','Member code','format','text'),
      jsonb_build_object('key','member_name','label','Member','format','text'),
      jsonb_build_object('key','channel','label','Channel','format','text'),
      jsonb_build_object('key','category','label','Message','format','text'),
      jsonb_build_object('key','status','label','Status','format','status'),
      jsonb_build_object('key','attempts','label','Attempts','format','text'),
      jsonb_build_object('key','sent_at','label','Sent','format','datetime'),
      jsonb_build_object('key','error','label','Last error','format','text')
    );
    select count(*), count(*) filter (where o.status::text in ('sent','delivered')), count(*) filter (where o.status::text = 'failed')
      into v_count, v_n2, v_n3
    from notification_outbox o join members m on m.id = o.member_id
    where o.gym_id = v_gym
      and (v_from is null or (o.scheduled_at >= (v_from - 1)::timestamptz and (o.scheduled_at at time zone 'Asia/Kolkata')::date >= v_from))
      and (v_to is null or (o.scheduled_at < (v_to + 2)::timestamptz and (o.scheduled_at at time zone 'Asia/Kolkata')::date <= v_to))
      and (v_status = 'all' or o.status::text = v_status);
    select coalesce(jsonb_agg(jsonb_build_object(
      'scheduled_at', q.scheduled_at, 'member_code', q.member_code, 'member_name', q.full_name,
      'channel', q.channel, 'category', q.category, 'status', q.status, 'attempts', q.attempts,
      'sent_at', q.sent_at, 'error', q.last_error
    ) order by q.scheduled_at desc, q.id), '[]'::jsonb) into v_rows
    from (
      select o.id, o.scheduled_at, o.channel, o.category, o.status, o.attempts, o.sent_at, o.last_error,
        m.member_code, m.full_name
      from notification_outbox o join members m on m.id = o.member_id
      where o.gym_id = v_gym
        and (v_from is null or (o.scheduled_at >= (v_from - 1)::timestamptz and (o.scheduled_at at time zone 'Asia/Kolkata')::date >= v_from))
        and (v_to is null or (o.scheduled_at < (v_to + 2)::timestamptz and (o.scheduled_at at time zone 'Asia/Kolkata')::date <= v_to))
        and (v_status = 'all' or o.status::text = v_status)
      order by o.scheduled_at desc, o.id
      limit v_limit offset v_offset
    ) q;
    v_totals := jsonb_build_array(
      jsonb_build_object('label','Messages','value', v_count::text),
      jsonb_build_object('label','Delivered','value', v_n2::text),
      jsonb_build_object('label','Failed','value', v_n3::text)
    );

  elsif p_type = 'audit_logs' then
    v_title := 'Audit log';
    v_columns := jsonb_build_array(
      jsonb_build_object('key','created_at','label','Timestamp','format','datetime'),
      jsonb_build_object('key','actor','label','Actor','format','text'),
      jsonb_build_object('key','role','label','Role','format','text'),
      jsonb_build_object('key','action','label','Action','format','text'),
      jsonb_build_object('key','entity_type','label','Entity','format','text'),
      jsonb_build_object('key','entity_id','label','Entity ID','format','text'),
      jsonb_build_object('key','reason','label','Reason','format','text'),
      jsonb_build_object('key','context','label','Context','format','text')
    );
    select count(*) into v_count
    from audit_logs a
    where a.gym_id = v_gym
      and (v_from is null or (a.created_at >= (v_from - 1)::timestamptz and (a.created_at at time zone 'Asia/Kolkata')::date >= v_from))
      and (v_to is null or (a.created_at < (v_to + 2)::timestamptz and (a.created_at at time zone 'Asia/Kolkata')::date <= v_to))
      and (v_status = 'all' or a.action = v_status);
    select coalesce(jsonb_agg(jsonb_build_object(
      'created_at', q.created_at, 'actor', coalesce(pr.display_name, q.actor_id::text),
      'role', q.actor_role, 'action', q.action, 'entity_type', q.entity_type,
      'entity_id', q.entity_id, 'reason', q.reason, 'context', q.context
    ) order by q.created_at desc, q.id), '[]'::jsonb) into v_rows
    from (
      select a.* from audit_logs a
      where a.gym_id = v_gym
        and (v_from is null or (a.created_at >= (v_from - 1)::timestamptz and (a.created_at at time zone 'Asia/Kolkata')::date >= v_from))
        and (v_to is null or (a.created_at < (v_to + 2)::timestamptz and (a.created_at at time zone 'Asia/Kolkata')::date <= v_to))
        and (v_status = 'all' or a.action = v_status)
      order by a.created_at desc, a.id
      limit v_limit offset v_offset
    ) q
    left join profiles pr on pr.id = q.actor_id;
    v_totals := jsonb_build_array(jsonb_build_object('label','Entries','value', v_count::text));

  else
    perform app_error('VALIDATION', 'Unknown report type.');
  end if;

  return jsonb_build_object(
    'title', v_title,
    'columns', v_columns,
    'rows', coalesce(v_rows, '[]'::jsonb),
    'totals', coalesce(v_totals, '[]'::jsonb),
    'generated_at', now(),
    'total_rows', v_count,
    'offset', v_offset,
    'limit', v_limit
  );
end;
$$;

-- report_run: same as 10.5.5 plus limit/offset (also for the two report types
-- it answers itself) and total_rows on every result.
create or replace function report_run(p_type text, p_filters jsonb default '{}'::jsonb)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_gym uuid;
  v_from date := nullif(p_filters ->> 'from', '')::date;
  v_to date := nullif(p_filters ->> 'to', '')::date;
  v_rows jsonb;
  v_columns jsonb;
  v_totals jsonb;
  v_title text;
  v_note text;
  v_result jsonb;
  v_month text;
  v_month_start date;
  v_limit integer := nullif(p_filters ->> 'limit', '')::integer;
  v_offset integer := greatest(0, coalesce(nullif(p_filters ->> 'offset', '')::integer, 0));
  v_total_rows integer;
begin
  if v_limit is not null then v_limit := least(5000, greatest(1, v_limit)); end if;
  perform assert_admin();
  v_gym := current_gym_id();
  if p_type = 'staff_attendance' and v_from is null and v_to is null then
    -- The Reports screen sends month=YYYY-MM for this report; the base report only read from/to.
    v_month := nullif(p_filters ->> 'month', '');
    if v_month ~ '^[0-9]{4}-(0[1-9]|1[0-2])$' then
      v_month_start := to_date(v_month || '-01', 'YYYY-MM-DD');
      p_filters := coalesce(p_filters, '{}'::jsonb) || jsonb_build_object(
        'from', v_month_start, 'to', (v_month_start + interval '1 month' - interval '1 day')::date);
    end if;
  elsif p_type in ('audit_logs', 'notification_history') and v_from is null and v_to is null then
    -- These tables grow without bound; an undated run returned every row ever written.
    p_filters := coalesce(p_filters, '{}'::jsonb) || jsonb_build_object('from', business_today() - 29, 'to', business_today());
    v_note := 'Last 30 days (choose dates for older records)';
  end if;
  if p_type = 'refunds_adjustments' then
    v_title := 'Refunds & adjustments';
    v_columns := jsonb_build_array(
      jsonb_build_object('key','document_no','label','Document','format','text'),
      jsonb_build_object('key','kind','label','Type','format','text'),
      jsonb_build_object('key','invoice_no','label','Invoice','format','text'),
      jsonb_build_object('key','member_name','label','Member','format','text'),
      jsonb_build_object('key','amount_minor','label','Amount','format','money'),
      jsonb_build_object('key','occurred_at','label','Date','format','datetime'),
      jsonb_build_object('key','reason','label','Reason','format','text'),
      jsonb_build_object('key','actor','label','By','format','text')
    );
    with combined as (
      select coalesce(a.adjustment_no, i.invoice_no || ' (cancelled)') as document_no,
        case a.adjustment_type when 'credit_note' then 'Credit note' when 'debit_note' then 'Debit note' else 'Cancellation' end as kind,
        i.invoice_no, m.full_name as member_name, a.amount_minor, a.created_at as occurred_at, a.reason,
        pr.display_name as actor,
        case a.adjustment_type when 'debit_note' then 0 else a.amount_minor end as reduces_minor
      from invoice_adjustments a join invoices i on i.id = a.invoice_id join members m on m.id = i.member_id
      left join profiles pr on pr.id = coalesce(a.created_by, a.approved_by)
      where a.gym_id = v_gym
      union all
      select p.receipt_no, 'Payment reversal', i.invoice_no, m.full_name, p.amount_minor, p.reversed_at, p.reversal_reason,
        pr.display_name, p.amount_minor
      from payments p join invoices i on i.id = p.invoice_id join members m on m.id = p.member_id
      left join audit_logs al on al.entity_id = p.id and al.action = 'payment.reversed'
      left join profiles pr on pr.id = al.actor_id
      where p.gym_id = v_gym and p.status = 'reversed'
    )
    select coalesce(jsonb_agg(to_jsonb(c) - 'reduces_minor' order by c.occurred_at desc), '[]'::jsonb),
           jsonb_build_array(
             jsonb_build_object('label','Entries','value', count(*)::text),
             jsonb_build_object('label','Value credited / reversed','value', to_char(coalesce(sum(c.reduces_minor), 0) / 100.0, 'FM999999990.00'))
           )
      into v_rows, v_totals
    from combined c
    where (v_from is null or (c.occurred_at at time zone 'Asia/Kolkata')::date >= v_from)
      and (v_to is null or (c.occurred_at at time zone 'Asia/Kolkata')::date <= v_to);
  elsif p_type = 'payment_disputes' then
    v_title := 'Payment disputes';
    v_columns := jsonb_build_array(
      jsonb_build_object('key','receipt_no','label','Receipt','format','text'),
      jsonb_build_object('key','member_name','label','Member','format','text'),
      jsonb_build_object('key','amount_minor','label','Amount','format','money'),
      jsonb_build_object('key','flagged_at','label','Flagged','format','datetime'),
      jsonb_build_object('key','reason','label','Reason','format','text'),
      jsonb_build_object('key','dispute_status','label','Status','format','status'),
      jsonb_build_object('key','resolved_at','label','Resolved','format','datetime'),
      jsonb_build_object('key','resolution_note','label','Resolution','format','text')
    );
    select coalesce(jsonb_agg(jsonb_build_object(
      'receipt_no', p.receipt_no, 'member_name', m.full_name, 'amount_minor', p.amount_minor,
      'flagged_at', p.dispute_flagged_at, 'reason', p.dispute_reason,
      'dispute_status', coalesce(p.dispute_status, 'open'), 'resolved_at', p.dispute_resolved_at,
      'resolution_note', p.dispute_resolution_note
    ) order by coalesce(p.dispute_flagged_at, p.received_at) desc), '[]'::jsonb) into v_rows
    from payments p join members m on m.id = p.member_id
    where p.gym_id = v_gym and (p.dispute_status is not null or p.status = 'disputed')
      and (v_from is null or (coalesce(p.dispute_flagged_at, p.received_at) at time zone 'Asia/Kolkata')::date >= v_from)
      and (v_to is null or (coalesce(p.dispute_flagged_at, p.received_at) at time zone 'Asia/Kolkata')::date <= v_to);
    v_totals := jsonb_build_array(
      jsonb_build_object('label','Disputes','value', jsonb_array_length(v_rows)::text),
      jsonb_build_object('label','Open','value', (select count(*) from jsonb_array_elements(v_rows) r where r ->> 'dispute_status' = 'open')::text)
    );
  else
    v_result := report_run_base(p_type, p_filters);
    if v_note is not null then
      v_result := jsonb_set(v_result, '{totals}', coalesce(v_result -> 'totals', '[]'::jsonb)
        || jsonb_build_array(jsonb_build_object('label', 'Period', 'value', v_note)));
    end if;
    return v_result;
  end if;
  v_rows := coalesce(v_rows, '[]'::jsonb);
  v_total_rows := jsonb_array_length(v_rows);
  if v_limit is not null or v_offset > 0 then
    select coalesce(jsonb_agg(e order by n), '[]'::jsonb) into v_rows
    from jsonb_array_elements(v_rows) with ordinality r(e, n)
    where n > v_offset and (v_limit is null or n <= v_offset + v_limit);
  end if;
  return jsonb_build_object('title', v_title, 'columns', v_columns, 'rows', v_rows,
    'totals', coalesce(v_totals, '[]'::jsonb), 'generated_at', now(),
    'total_rows', v_total_rows, 'offset', v_offset, 'limit', v_limit);
end;
$$;

-- ---------------------------------------------------------------------------
-- 11.3.5 dashboard_data_base: same output; effective membership status is
-- computed once per membership (was four passes), the six-month trend reads
-- each table once over the last ~200 days, and "collected this month" gets a
-- sargable lower bound on received_at.
-- ---------------------------------------------------------------------------
create or replace function dashboard_data_base()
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
  v_expiring_count bigint;
  v_expired_count bigint;
  v_fees_due bigint;
begin
  perform assert_admin();
  v_gym := current_gym_id();
  select coalesce((settings ->> 'expiring_soon_days')::integer, 7) into v_expiring from gyms where id = v_gym;

  -- effective status once per membership (was four full passes)
  with ms as (
    select m.id, m.status, m.end_date,
      effective_membership_status(m.start_date, m.end_date, m.grace_days, v_expiring, m.freeze_start, m.freeze_end, m.status = 'on_hold', false) as eff
    from memberships m where m.gym_id = v_gym
  ), live as (
    select * from ms where status <> 'cancelled'
  )
  select
    (select count(*) from live where eff = 'expiring_soon'),
    (select count(*) from live where eff = 'expired'),
    (select coalesce(sum(i.balance_minor), 0) from invoices i join ms on ms.id = i.membership_id
      where i.gym_id = v_gym and i.status = 'finalised' and ms.eff in ('active', 'expiring_soon')),
    (select jsonb_build_array(
      jsonb_build_object('bucket', 'Expired', 'count', count(*) filter (where eff = 'expired')),
      jsonb_build_object('bucket', '0–7 days', 'count', count(*) filter (where eff <> 'expired' and (end_date - v_today) between 0 and 7)),
      jsonb_build_object('bucket', '8–30 days', 'count', count(*) filter (where eff <> 'expired' and (end_date - v_today) between 8 and 30)),
      jsonb_build_object('bucket', '31–90 days', 'count', count(*) filter (where eff <> 'expired' and (end_date - v_today) between 31 and 90)),
      jsonb_build_object('bucket', '90+ days', 'count', count(*) filter (where eff <> 'expired' and (end_date - v_today) > 90))
    ) from live)
  into v_expiring_count, v_expired_count, v_fees_due, v_buckets;

  select jsonb_build_object(
    'total_members', (select count(*) from members where gym_id = v_gym and merged_into_member_id is null and status <> 'cancelled'),
    'active_members', (select count(*) from members where gym_id = v_gym and merged_into_member_id is null and status in ('active', 'expiring_soon')),
    'expiring_memberships', v_expiring_count,
    'expired_memberships', v_expired_count,
    'fees_due_minor', v_fees_due,
    'outstanding_minor', (select coalesce(sum(balance_minor), 0) from invoices where gym_id = v_gym and status = 'finalised'),
    'collected_this_month_minor', (
      select coalesce(sum(amount_minor), 0) from payments
      where gym_id = v_gym and status = 'paid'
        and received_at >= (v_month - 2)::timestamptz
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

  -- one range scan per table (was 18 full scans: three correlated sums per month)
  with months as (
    select generate_series(date_trunc('month', v_today) - interval '5 months', date_trunc('month', v_today), interval '1 month') as month
  ), paid as (
    select date_trunc('month', (p.received_at at time zone 'Asia/Kolkata')) as month, sum(p.amount_minor) as s
    from payments p
    where p.gym_id = v_gym and p.status = 'paid' and p.received_at >= (v_today - 200)::timestamptz
    group by 1
  ), billed as (
    select date_trunc('month', i.invoice_date) as month, sum(i.total_minor) as s
    from invoices i
    where i.gym_id = v_gym and i.status <> 'cancelled' and i.invoice_date >= v_today - 200
    group by 1
  )
  select coalesce(jsonb_agg(jsonb_build_object(
    'month', to_char(m.month, 'YYYY-MM'),
    'label', to_char(m.month, 'Mon YYYY'),
    'collected_minor', coalesce(pd.s, 0),
    'outstanding_minor', greatest(0, coalesce(bl.s, 0) - coalesce(pd.s, 0))
  ) order by m.month), '[]'::jsonb) into v_trend
  from months m
  left join paid pd on pd.month = m.month
  left join billed bl on bl.month = m.month;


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

-- ---------------------------------------------------------------------------
-- 11.3.6 attendance_history: bounded when called without dates
-- ---------------------------------------------------------------------------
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
  v_role := current_role_name();  -- status-aware (REQUESTS SEC-1)
  if v_role = 'staff' then
    select * into v_staff from current_staff_profile();
    if p_staff_id is not null and p_staff_id <> v_staff.id then perform app_error('FORBIDDEN', 'You can only view your own attendance.'); end if;
    p_staff_id := v_staff.id;
  elsif v_role <> 'admin' then
    perform app_error('FORBIDDEN', 'Attendance is not available to this account.');
  end if;
  -- Undated calls returned every record ever (7 MB for 20 staff over two years).
  -- The app always sends a window; an undated call now gets the last 62 days.
  if p_from is null and p_to is null then
    p_from := business_today() - 61;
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

-- ---------------------------------------------------------------------------
-- 11.3.7 payments_list / invoices_list: same filters, order, rows and totals.
-- The filtered set is kept narrow (ids, sort keys, amounts) for the count and
-- totals; only the requested page is joined back and turned into JSON. The
-- wide row_number() pass over every payment/invoice was ~130 ms at 5,000
-- members on each open of the Payments / Invoices screens.
-- ---------------------------------------------------------------------------
create or replace function payments_list(p_filters jsonb default '{}'::jsonb)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_search text := lower(trim(coalesce(p_filters ->> 'search', '')));
  v_mode text := coalesce(nullif(p_filters ->> 'mode', ''), 'all');
  v_status text := coalesce(nullif(p_filters ->> 'status', ''), 'all');
  v_review text := coalesce(nullif(p_filters ->> 'review_status', ''), 'all');
  v_from date := nullif(p_filters ->> 'from', '')::date;
  v_to date := nullif(p_filters ->> 'to', '')::date;
  v_member uuid := nullif(p_filters ->> 'member_id', '')::uuid;
  v_page integer := greatest(1, coalesce((p_filters ->> 'page')::integer, 1));
  v_page_size integer := least(100, greatest(1, coalesce((p_filters ->> 'page_size')::integer, 20)));
  v_rows jsonb;
  v_total integer;
  v_totals jsonb;
begin
  perform assert_admin();
  with base as materialized (
    select p.id, p.received_at, p.amount_minor, p.status, p.dispute_status, p.mode
    from payments p
    join members mem on mem.id = p.member_id
    join memberships ms on ms.id = p.membership_id
    join invoices i on i.id = p.invoice_id
    where p.gym_id = current_gym_id()
      and (v_mode = 'all' or p.mode::text = v_mode)
      and (v_status = 'all' or p.status::text = v_status or (v_status = 'disputed' and p.dispute_status = 'open'))
      and (v_review = 'all'
           or (v_review = 'under_review' and (p.dispute_status = 'open' or p.status = 'disputed'))
           or (v_review = 'clear' and coalesce(p.dispute_status, '') <> 'open' and p.status <> 'disputed'))
      and (v_member is null or p.member_id = v_member)
      and (v_from is null or (p.received_at >= (v_from - 1)::timestamptz and (p.received_at at time zone 'Asia/Kolkata')::date >= v_from))
      and (v_to is null or (p.received_at < (v_to + 2)::timestamptz and (p.received_at at time zone 'Asia/Kolkata')::date <= v_to))
      and (v_search = '' or lower(mem.full_name) like '%' || v_search || '%'
           or lower(mem.member_code) like '%' || v_search || '%'
           or lower(coalesce(p.receipt_no, '')) like '%' || v_search || '%'
           or lower(coalesce(p.reference, '')) like '%' || v_search || '%')
  )
  select
    (select count(*)::integer from base),
    (select jsonb_build_object(
      'count', count(*)::integer,
      'sum_minor', coalesce(sum(amount_minor), 0)::bigint,
      'paid_minor', coalesce(sum(amount_minor) filter (where status = 'paid'), 0)::bigint,
      'reversed_minor', coalesce(sum(amount_minor) filter (where status = 'reversed'), 0)::bigint,
      'under_review_count', (count(*) filter (where dispute_status = 'open' or status = 'disputed'))::integer,
      'by_mode', coalesce((select jsonb_object_agg(mode, s) from (
        select mode::text as mode, sum(amount_minor)::bigint as s from base b2 where b2.status = 'paid' group by mode) bm), '{}'::jsonb)
    ) from base),
    coalesce((select jsonb_agg(jsonb_build_object(
      'id', p.id, 'gym_id', p.gym_id, 'member_id', p.member_id, 'membership_id', p.membership_id,
      'invoice_id', p.invoice_id, 'invoice_no', i.invoice_no, 'receipt_no', p.receipt_no, 'amount_minor', p.amount_minor,
      'mode', p.mode, 'reference', p.reference, 'status', p.status, 'received_at', p.received_at,
      'notes', p.notes, 'recorded_by', p.recorded_by, 'recorded_by_name', pr.display_name,
      'reversed_at', p.reversed_at, 'reversal_reason', p.reversal_reason, 'created_at', p.created_at,
      'dispute_status', p.dispute_status, 'dispute_reason', p.dispute_reason, 'dispute_flagged_at', p.dispute_flagged_at,
      'dispute_resolved_at', p.dispute_resolved_at, 'dispute_resolution_note', p.dispute_resolution_note,
      'member_name', mem.full_name, 'member_code', mem.member_code, 'membership_plan_name', ms.plan_name_snapshot
    ) order by pg.received_at desc, pg.id)
    from (select id, received_at from base order by received_at desc, id
          limit v_page_size offset (v_page - 1) * v_page_size) pg
    join payments p on p.id = pg.id
    join members mem on mem.id = p.member_id
    join memberships ms on ms.id = p.membership_id
    join invoices i on i.id = p.invoice_id
    left join profiles pr on pr.id = p.recorded_by), '[]'::jsonb)
  into v_total, v_totals, v_rows;
  return jsonb_build_object('rows', v_rows, 'total', v_total, 'page', v_page, 'page_size', v_page_size, 'totals', v_totals);
end;
$$;

create or replace function invoices_list(p_filters jsonb default '{}'::jsonb)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_search text := lower(trim(coalesce(p_filters ->> 'search', '')));
  v_status text := coalesce(nullif(p_filters ->> 'status', ''), 'all');
  v_from date := nullif(p_filters ->> 'from', '')::date;
  v_to date := nullif(p_filters ->> 'to', '')::date;
  v_member uuid := nullif(p_filters ->> 'member_id', '')::uuid;
  v_page integer := greatest(1, coalesce((p_filters ->> 'page')::integer, 1));
  v_page_size integer := least(100, greatest(1, coalesce((p_filters ->> 'page_size')::integer, 20)));
  v_rows jsonb;
  v_total integer;
  v_totals jsonb;
begin
  perform assert_admin();
  with base as materialized (
    select i.id, i.invoice_date, i.invoice_no, i.status, i.total_minor, i.tax_minor, i.amount_paid_minor,
      i.balance_minor, i.credit_minor
    from invoices i join members mem on mem.id = i.member_id
    where i.gym_id = current_gym_id()
      and (v_status = 'all' or i.status::text = v_status)
      and (v_member is null or i.member_id = v_member)
      and (v_from is null or i.invoice_date >= v_from)
      and (v_to is null or i.invoice_date <= v_to)
      and (v_search = '' or lower(i.invoice_no) like '%' || v_search || '%'
           or lower(i.member_name_snapshot) like '%' || v_search || '%'
           or lower(mem.member_code) like '%' || v_search || '%'
           or lower(i.plan_name_snapshot) like '%' || v_search || '%')
  )
  select
    (select count(*)::integer from base),
    (select jsonb_build_object(
      'count', count(*)::integer,
      'total_minor', coalesce(sum(total_minor) filter (where status <> 'cancelled'), 0)::bigint,
      'tax_minor', coalesce(sum(tax_minor) filter (where status <> 'cancelled'), 0)::bigint,
      'paid_minor', coalesce(sum(amount_paid_minor) filter (where status <> 'cancelled'), 0)::bigint,
      'balance_minor', coalesce(sum(balance_minor) filter (where status <> 'cancelled'), 0)::bigint,
      'credit_minor', coalesce(sum(credit_minor) filter (where status <> 'cancelled'), 0)::bigint,
      'cancelled_count', (count(*) filter (where status = 'cancelled'))::integer
    ) from base),
    coalesce((select jsonb_agg(to_jsonb(i) || jsonb_build_object('member_code', mem.member_code)
                order by pg.invoice_date desc, pg.invoice_no desc)
      from (select id, invoice_date, invoice_no from base order by invoice_date desc, invoice_no desc
            limit v_page_size offset (v_page - 1) * v_page_size) pg
      join invoices i on i.id = pg.id
      join members mem on mem.id = i.member_id), '[]'::jsonb)
  into v_total, v_totals, v_rows;
  return jsonb_build_object('rows', v_rows, 'total', v_total, 'page', v_page, 'page_size', v_page_size, 'totals', v_totals);
end;
$$;

-- ---------------------------------------------------------------------------
-- 11.3.8 whatsapp_queue_list: bounded work per call.
-- Every call re-evaluated EVERY waiting row (whatsapp_manual_sweep with
-- recheck: ~10 queries and a row lock per row). 245 waiting rows = 60 ms; with
-- 1,500 (one week of receipts and reminders at 5,000 members) several seconds,
-- and 20 staff polling a 27,000-row queue took 117 s per call. Now:
--   * new scheduled rows are still routed (sweep without recheck);
--   * rows past the 7-day send window are retired in one statement (same
--     outcome and reason the per-row check gives them);
--   * only the rows about to be shown are re-checked (page by page until the
--     page is full of still-eligible rows), so what staff see and send is
--     always current. whatsapp_queue_mark_sent re-checks again before sending.
-- Output contract unchanged.
-- ---------------------------------------------------------------------------
create or replace function whatsapp_queue_list(p_filters jsonb default '{}'::jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_gym uuid := current_gym_id();
  v_today date := business_today();
  v_group text := coalesce(nullif(p_filters ->> 'group', ''), 'all');
  v_category text := coalesce(nullif(p_filters ->> 'category', ''), 'all');
  v_search text := lower(trim(coalesce(p_filters ->> 'search', '')));
  v_page integer := greatest(1, coalesce((p_filters ->> 'page')::integer, 1));
  v_page_size integer := least(100, greatest(1, coalesce((p_filters ->> 'page_size')::integer, 50)));
  v_rows jsonb;
  v_total integer;
  v_today_count integer;
  v_overdue_count integer;
  v_settings jsonb;
  v_checked uuid[] := '{}';
  v_ids uuid[];
  v_id uuid;
  v_pass integer := 0;
begin
  perform assert_can_send_whatsapp();
  if v_group not in ('all', 'today', 'overdue') then perform app_error('VALIDATION', 'Unknown queue group.'); end if;
  perform whatsapp_manual_sweep(v_gym, false);

  update notification_outbox
  set status = 'cancelled', cancelled_at = now(), failure_kind = 'suppressed',
      cancel_reason = 'Not sent within 7 days; the message is out of date.',
      manual_outcome = 'auto_cancelled', locked_at = null, locked_by = null
  where gym_id = v_gym and provider = 'own_whatsapp' and status::text = 'ready_manual'
    and scheduled_at < now() - interval '7 days';

  loop
    v_pass := v_pass + 1;
    select array_agg(f.id order by f.rn) into v_ids
    from (
      select o.id, row_number() over (order by
        case when (o.scheduled_at at time zone 'Asia/Kolkata')::date < v_today then 0 else 1 end, o.scheduled_at, o.id) as rn
      from notification_outbox o join members m on m.id = o.member_id
      where o.gym_id = v_gym and o.provider = 'own_whatsapp' and o.status::text = 'ready_manual'
        and (v_category = 'all' or o.category::text = v_category)
        and (v_group = 'all' or (v_group = 'overdue') = ((o.scheduled_at at time zone 'Asia/Kolkata')::date < v_today))
        and (v_search = '' or lower(m.full_name) like '%' || v_search || '%'
             or lower(m.member_code) like '%' || v_search || '%'
             or m.phone like '%' || v_search || '%')
    ) f
    where f.rn > (v_page - 1) * v_page_size and f.rn <= v_page * v_page_size
      and not (f.id = any (v_checked));
    exit when v_ids is null or v_pass > 5;
    foreach v_id in array v_ids loop
      perform whatsapp_manual_apply(v_id);
    end loop;
    v_checked := v_checked || v_ids;
  end loop;

  select settings into v_settings from gyms where id = v_gym;

  select count(*) filter (where (o.scheduled_at at time zone 'Asia/Kolkata')::date >= v_today),
         count(*) filter (where (o.scheduled_at at time zone 'Asia/Kolkata')::date < v_today)
    into v_today_count, v_overdue_count
  from notification_outbox o
  where o.gym_id = v_gym and o.provider = 'own_whatsapp' and o.status::text = 'ready_manual';

  with base as (
    select o.id, o.member_id, o.membership_id, o.category, o.anchor_date, o.scheduled_at, o.ready_at,
      o.rendered_text, o.created_at, m.full_name, m.member_code, m.phone,
      case when (o.scheduled_at at time zone 'Asia/Kolkata')::date < v_today then 'overdue' else 'today' end as grp
    from notification_outbox o join members m on m.id = o.member_id
    where o.gym_id = v_gym and o.provider = 'own_whatsapp' and o.status::text = 'ready_manual'
      and (v_category = 'all' or o.category::text = v_category)
      and (v_search = '' or lower(m.full_name) like '%' || v_search || '%'
           or lower(m.member_code) like '%' || v_search || '%'
           or m.phone like '%' || v_search || '%')
  ), filtered as (
    select b.*, row_number() over (order by case when b.grp = 'overdue' then 0 else 1 end, b.scheduled_at, b.id) as rn
    from base b where v_group = 'all' or b.grp = v_group
  )
  select (select count(*)::integer from filtered),
    coalesce((select jsonb_agg(jsonb_build_object(
      'id', f.id, 'member_id', f.member_id, 'member_name', f.full_name, 'member_code', f.member_code,
      'phone', f.phone, 'membership_id', f.membership_id, 'category', f.category,
      'anchor_date', f.anchor_date, 'scheduled_at', f.scheduled_at, 'ready_at', f.ready_at,
      'group', f.grp, 'text', f.rendered_text, 'created_at', f.created_at
    ) order by f.rn) from filtered f
      where f.rn > (v_page - 1) * v_page_size and f.rn <= v_page * v_page_size), '[]'::jsonb)
  into v_total, v_rows;

  return jsonb_build_object(
    'rows', v_rows, 'total', v_total, 'page', v_page, 'page_size', v_page_size,
    'counts', jsonb_build_object('today', v_today_count, 'overdue', v_overdue_count, 'total', v_today_count + v_overdue_count),
    'mode', whatsapp_mode_for(v_gym),
    'own_number', nullif(v_settings ->> 'whatsapp_own_number', '')
  );
end;
$$;


-- -----------------------------------------------------------------------------
-- 11.4 Admin-managed logins (owner, 2026-12-04): the admin creates member and
-- staff logins with a mobile number + password. Members may change their own
-- password after signing in; staff may not — only the admin sets a staff
-- password (admin-user edge function, action set_password).
-- -----------------------------------------------------------------------------

-- One-time allowances the admin-user function (service role) writes just before
-- it sets a staff password through the Auth admin API. Server-only table.
create table if not exists public.password_change_allowances (
  user_id uuid primary key,
  expires_at timestamptz not null
);
alter table public.password_change_allowances enable row level security;
revoke all on public.password_change_allowances from public, anon, authenticated;
grant select, insert, update, delete on public.password_change_allowances to service_role;
drop policy if exists password_change_allowances_deny_all on public.password_change_allowances;
create policy password_change_allowances_deny_all on public.password_change_allowances
  for all to authenticated using (false) with check (false);

create or replace function public.account_password_change_allow(p_user_id uuid)
returns void
language sql
security definer
set search_path = ''
as $$
  insert into public.password_change_allowances (user_id, expires_at)
  values (p_user_id, now() + interval '2 minutes')
  on conflict (user_id) do update set expires_at = excluded.expires_at;
$$;
revoke all on function public.account_password_change_allow(uuid) from public, anon, authenticated;
grant execute on function public.account_password_change_allow(uuid) to service_role;

-- Staff password changes that were not allowed by the admin are ignored (the
-- stored hash is kept), so a staff login cannot change its own password through
-- the Auth API or a recovery link. Reverting instead of raising keeps any Auth
-- internal rehash from ever breaking a staff sign-in. Members and admins are
-- not affected.
create or replace function public.tg_auth_users_staff_password_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_allowed uuid;
begin
  if new.encrypted_password is not distinct from old.encrypted_password then
    return new;
  end if;
  if not exists (select 1 from public.user_roles r where r.user_id = new.id and r.role = 'staff') then
    return new;
  end if;
  delete from public.password_change_allowances a
   where a.user_id = new.id and a.expires_at > now()
  returning a.user_id into v_allowed;
  if v_allowed is null then
    new.encrypted_password := old.encrypted_password;
  end if;
  return new;
end;
$$;
revoke all on function public.tg_auth_users_staff_password_guard() from public, anon, authenticated;

drop trigger if exists staff_password_guard on auth.users;
create trigger staff_password_guard
  before update of encrypted_password on auth.users
  for each row execute function public.tg_auth_users_staff_password_guard();

-- 11.4.2 member_create_base: a member login no longer needs an email (logins
-- are mobile number + admin-set password). The new login must belong to this
-- gym, be not yet activated and not be linked to any member/staff record.
create or replace function member_create_base(p_payload jsonb)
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
  v_invited_profile profiles;
  v_whatsapp boolean := coalesce((p_payload ->> 'whatsapp_enabled')::boolean, false);
  v_email boolean := coalesce((p_payload ->> 'email_enabled')::boolean, false);
  v_email_address text := nullif(lower(trim(p_payload ->> 'email')), '');
  v_service boolean := coalesce((p_payload ->> 'service_updates')::boolean, false);
  v_payments boolean := coalesce((p_payload ->> 'payment_reminders')::boolean, false);
  v_marketing boolean := coalesce((p_payload ->> 'rejoining_marketing')::boolean, false);
begin
  select * into v_profile from profiles where id = auth.uid();
  if v_profile.id is null then perform app_error('UNAUTHENTICATED', 'Please sign in to continue.'); end if;
  if v_profile.account_status <> 'active' then perform app_error('FORBIDDEN', 'This account is not active. Contact the gym owner.'); end if;
  v_role := current_role_name();
  if v_role is null or v_role not in ('admin', 'staff') then perform app_error('FORBIDDEN', 'You do not have permission to add members.'); end if;
  if length(trim(coalesce(p_payload ->> 'full_name', ''))) < 2 then
    perform app_error('VALIDATION', 'Enter the member’s full name.');
  end if;
  if length(trim(coalesce(p_payload ->> 'emergency_contact_name', ''))) < 2 then
    perform app_error('VALIDATION', 'Enter an emergency contact name.');
  end if;
  if v_email_address is not null and v_email_address !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]{2,}$' then
    perform app_error('VALIDATION', 'Enter a valid email address.');
  end if;
  v_phone := normalise_phone(p_payload ->> 'phone');
  v_emergency := normalise_phone(p_payload ->> 'emergency_contact_phone');
  if v_role = 'staff' and coalesce((p_payload ->> 'create_login')::boolean, false) then
    perform app_error('FORBIDDEN', 'Only the gym owner can create a member login.');
  end if;
  if coalesce((p_payload ->> 'create_login')::boolean, false)
     and nullif(p_payload ->> 'auth_user_id', '') is null then
    perform app_error('VALIDATION', 'Create the member login (mobile number + password) first.');
  end if;
  if nullif(p_payload ->> 'auth_user_id', '') is not null then
    if not coalesce((p_payload ->> 'create_login')::boolean, false) or v_role <> 'admin' then
      perform app_error('FORBIDDEN', 'Only an admin can link a newly created member login.');
    end if;
    -- The login was just created by the admin (admin-user create_login): same gym, not yet activated,
    -- and not linked to any member or staff record.
    select * into v_invited_profile from profiles p
    where p.id = (p_payload ->> 'auth_user_id')::uuid and p.gym_id = v_profile.gym_id
      and p.account_status = 'invited'
      and not exists (select 1 from members m where m.auth_user_id = p.id)
      and not exists (select 1 from staff_profiles s where s.user_id = p.id)
      and not exists (select 1 from user_roles r where r.user_id = p.id);
    if v_invited_profile.id is null then
      perform app_error('CONFLICT', 'The new member login was not found or is already in use.');
    end if;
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
    v_email_address,
    nullif(p_payload ->> 'date_of_birth', '')::date,
    nullif(trim(p_payload ->> 'address'), ''),
    trim(p_payload ->> 'emergency_contact_name'),
    v_emergency,
    v_joined,
    coalesce((p_payload ->> 'preferred_channel')::preferred_channel, 'whatsapp'),
    'enquiry',
    nullif(trim(p_payload ->> 'notes'), ''),
    auth.uid(), auth.uid()
  ) returning * into v_member;

  insert into notification_preferences (
    member_id, gym_id, whatsapp_enabled, email_enabled, service_updates,
    payment_reminders, rejoining_marketing, updated_by
  ) values (
    v_member.id, v_member.gym_id,
    v_whatsapp and v_member.phone is not null,
    v_email and v_member.email is not null,
    v_service, v_payments, v_marketing, auth.uid()
  );

  insert into consent_records (gym_id, subject_id, purpose, channel, choice, wording_version, source)
  values
    (v_member.gym_id, v_member.id, 'notification_channel', 'whatsapp', v_whatsapp, 'registration-consent-v1', 'member_registration'),
    (v_member.gym_id, v_member.id, 'notification_channel', 'email', v_email and v_member.email is not null, 'registration-consent-v1', 'member_registration'),
    (v_member.gym_id, v_member.id, 'service_updates', 'all', v_service, 'registration-consent-v1', 'member_registration'),
    (v_member.gym_id, v_member.id, 'payment_reminders', 'all', v_payments, 'registration-consent-v1', 'member_registration'),
    (v_member.gym_id, v_member.id, 'rejoining_marketing', 'all', v_marketing, 'registration-consent-v1', 'member_registration');

  perform write_audit('member.created', 'member', v_member.id, null, jsonb_build_object(
    'member_code', v_member.member_code,
    'created_login', v_member.auth_user_id is not null,
    'communication_consent', jsonb_build_object(
      'whatsapp', v_whatsapp, 'email', v_email and v_member.email is not null,
      'service_updates', v_service, 'payment_reminders', v_payments, 'rejoining_marketing', v_marketing
    )
  ));
  if v_service then
    if v_whatsapp then perform queue_notification(v_member.id, null, 'welcome', 'whatsapp', now(), v_member.id::text || ':welcome'); end if;
    if v_email then perform queue_notification(v_member.id, null, 'welcome', 'email', now(), v_member.id::text || ':welcome'); end if;
  end if;
  return jsonb_build_object('member', to_jsonb(v_member), 'duplicates', v_duplicates);
end;
$$;
revoke all on function member_create_base(jsonb) from public, anon, authenticated;

-- 11.4.3 member_link_login: same rule for a login created for an existing member.
create or replace function member_link_login(p_member_id uuid, p_user_id uuid, p_actor uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_member members;
  v_profile profiles;
begin
  if not is_service_role() then perform app_error('FORBIDDEN', 'Only the account service can link member logins.'); end if;
  select * into v_member from members where id = p_member_id for update;
  if v_member.id is null then perform app_error('NOT_FOUND', 'Member record not found.'); end if;
  if v_member.auth_user_id is not null then perform app_error('CONFLICT', 'This member already has a login.'); end if;
  if not exists (select 1 from user_roles where user_id = p_actor and gym_id = v_member.gym_id and role = 'admin') then
    perform app_error('FORBIDDEN', 'Only the gym owner can create a member login.');
  end if;
  select * into v_profile from profiles where id = p_user_id;
  -- Mobile-number logins (11.4): the login must be in the member's gym, not yet activated and unlinked.
  if v_profile.id is null or v_profile.gym_id <> v_member.gym_id or v_profile.account_status <> 'invited'
     or exists (select 1 from members m where m.auth_user_id = p_user_id)
     or exists (select 1 from staff_profiles s where s.user_id = p_user_id)
     or exists (select 1 from user_roles r where r.user_id = p_user_id) then
    perform app_error('CONFLICT', 'The new login was not found or is already in use.');
  end if;
  update members set auth_user_id = p_user_id, updated_at = now() where id = p_member_id;
  insert into user_roles (user_id, gym_id, role, permissions, assigned_by)
  values (p_user_id, v_member.gym_id, 'member', '{}'::jsonb, p_actor)
  on conflict (user_id) do nothing;
  insert into audit_logs (gym_id, actor_id, actor_role, action, entity_type, entity_id, context)
  values (v_member.gym_id, p_actor, 'admin', 'member.login_invited', 'member', p_member_id,
    jsonb_build_object('user_id', p_user_id));
  return jsonb_build_object('member_id', p_member_id, 'user_id', p_user_id);
end;
$$;
revoke all on function member_link_login(uuid, uuid, uuid) from public, anon, authenticated;
grant execute on function member_link_login(uuid, uuid, uuid) to service_role;


-- -----------------------------------------------------------------------------
-- 11.5 Member sign-in by full name (owner, 2026-12-05): members sign in with
-- their registered full name + a password that is their registered 10-digit
-- mobile number, unless they changed it later. Email is optional and only used
-- for password reset. Staff/owner sign-in is unchanged. A member with no login
-- yet gets one the first time they sign in with name + mobile number. All of it
-- runs through the anonymous member-sign-in edge function (service role); none
-- of these functions is callable by anon or authenticated.
-- -----------------------------------------------------------------------------

-- 11.5.1 Name key: lower case, trimmed, internal whitespace collapsed to one space.
create or replace function public.member_login_name_key(p text)
returns text
language sql
immutable
parallel safe
set search_path = ''
as $$
  select lower(btrim(regexp_replace(coalesce(p, ''), '\s+', ' ', 'g')));
$$;
revoke all on function public.member_login_name_key(text) from public, anon, authenticated;
grant execute on function public.member_login_name_key(text) to service_role;

create index if not exists members_login_name_key_idx on public.members (public.member_login_name_key(full_name));

-- 11.5.2 Failed name sign-ins per name key (rate limit). Server-only table.
create table if not exists public.member_login_attempts (
  name_key text not null,
  attempted_at timestamptz not null default now()
);
create index if not exists member_login_attempts_key_idx on public.member_login_attempts (name_key, attempted_at);
alter table public.member_login_attempts enable row level security;
revoke all on public.member_login_attempts from public, anon, authenticated;
grant select, insert, update, delete on public.member_login_attempts to service_role;
drop policy if exists member_login_attempts_deny_all on public.member_login_attempts;
create policy member_login_attempts_deny_all on public.member_login_attempts
  for all to authenticated using (false) with check (false);

-- 11.5.3 member_login_resolve: full name + password -> what the edge function does next.
--   {"status":"ok","email"}       an existing member login accepts this password: sign in with that email
--   {"status":"create",...}       no login yet and the password is the member's registered mobile number
--   {"status":"invalid"}          nothing matched (counted towards the rate limit)
--   {"status":"rate_limited"}     10 failures for this name in the last 15 minutes
-- pgcrypto's crypt() lives in schema extensions on Supabase (public in plain Postgres).
create or replace function public.member_login_resolve(p_full_name text, p_password text)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_key text := coalesce(member_login_name_key(p_full_name), '');
  v_password text := coalesce(p_password, '');
  v_digits text;
  v_mobile text;
  v_create record;
  v_create_id uuid;
  r record;
begin
  if not is_service_role() then perform app_error('FORBIDDEN', 'Only the sign-in service can resolve member logins.'); end if;
  if length(v_key) < 2 or length(v_key) > 200 or length(v_password) > 200 then
    return jsonb_build_object('status', 'invalid');
  end if;
  -- One resolution per name at a time, so the failure count cannot be raced past.
  perform pg_advisory_xact_lock(hashtextextended('member_login:' || v_key, 0));
  if (select count(*) from member_login_attempts a
      where a.name_key = v_key and a.attempted_at > now() - interval '15 minutes') >= 10 then
    return jsonb_build_object('status', 'rate_limited');
  end if;

  -- The password as a mobile number: digits with optional spaces, +, -, ( ); 91 / 0 prefixes accepted.
  if v_password ~ '^[0-9+() -]+$' then
    v_digits := regexp_replace(v_password, '\D', '', 'g');
    if length(v_digits) = 12 and left(v_digits, 2) = '91' then
      v_digits := right(v_digits, 10);
    elsif length(v_digits) = 11 and left(v_digits, 1) = '0' then
      v_digits := right(v_digits, 10);
    end if;
    if v_digits ~ '^[6-9][0-9]{9}$' then v_mobile := v_digits; end if;
  end if;

  for r in
    select m.id, m.gym_id, m.full_name, m.phone, m.email, m.auth_user_id,
           u.email as auth_email, u.encrypted_password
    from members m
    left join auth.users u on u.id = m.auth_user_id
    where member_login_name_key(m.full_name) = v_key
      and m.status <> 'cancelled'
      and m.merged_into_member_id is null
    order by m.created_at, m.id
    limit 20
  loop
    if r.auth_user_id is not null then
      -- Only bcrypt hashes (what Supabase Auth writes); anything else is skipped.
      if r.auth_email is not null and r.encrypted_password ~ '^\$2[abxy]\$' then
        begin
          if crypt(v_password, r.encrypted_password) = r.encrypted_password then
            delete from member_login_attempts where name_key = v_key;
            return jsonb_build_object('status', 'ok', 'email', r.auth_email);
          end if;
        exception when others then
          null; -- unreadable hash: treat as no match
        end;
      end if;
    elsif v_mobile is not null and v_create_id is null and r.phone = '+91' || v_mobile then
      v_create := r;
      v_create_id := r.id;
    end if;
  end loop;

  if v_create_id is not null then
    return jsonb_build_object(
      'status', 'create',
      'member_id', v_create.id,
      'gym_id', v_create.gym_id,
      'full_name', v_create.full_name,
      'mobile', v_mobile,
      'email', nullif(lower(btrim(coalesce(v_create.email, ''))), '')
    );
  end if;

  delete from member_login_attempts where attempted_at < now() - interval '1 day';
  insert into member_login_attempts (name_key) values (v_key);
  return jsonb_build_object('status', 'invalid');
end;
$$;
revoke all on function public.member_login_resolve(text, text) from public, anon, authenticated;
grant execute on function public.member_login_resolve(text, text) to service_role;

-- 11.5.4 member_self_link_login: links a login the sign-in function just created
-- (status 'invited', unlinked, same gym) to the member and activates it. Like
-- member_link_login (11.4.3) but there is no admin actor.
create or replace function public.member_self_link_login(p_member_id uuid, p_user_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_member members;
  v_profile profiles;
begin
  if not is_service_role() then perform app_error('FORBIDDEN', 'Only the sign-in service can link member logins.'); end if;
  select * into v_member from members where id = p_member_id for update;
  if v_member.id is null then perform app_error('NOT_FOUND', 'Member record not found.'); end if;
  if v_member.auth_user_id is not null then perform app_error('CONFLICT', 'This member already has a login.'); end if;
  if v_member.status = 'cancelled' or v_member.merged_into_member_id is not null then
    perform app_error('CONFLICT', 'This member record cannot sign in.');
  end if;
  select * into v_profile from profiles where id = p_user_id for update;
  if v_profile.id is null or v_profile.gym_id <> v_member.gym_id or v_profile.account_status <> 'invited'
     or exists (select 1 from members m where m.auth_user_id = p_user_id)
     or exists (select 1 from staff_profiles s where s.user_id = p_user_id)
     or exists (select 1 from user_roles r where r.user_id = p_user_id) then
    perform app_error('CONFLICT', 'The new login was not found or is already in use.');
  end if;
  update members set auth_user_id = p_user_id, updated_at = now() where id = p_member_id;
  insert into user_roles (user_id, gym_id, role, permissions, assigned_by)
  values (p_user_id, v_member.gym_id, 'member', '{}'::jsonb, null);
  update profiles set account_status = 'active', updated_at = now() where id = p_user_id;
  insert into audit_logs (gym_id, actor_id, actor_role, action, entity_type, entity_id, context)
  values (v_member.gym_id, null, null, 'member.login_self_created', 'member', p_member_id,
    jsonb_build_object('user_id', p_user_id));
  return jsonb_build_object('member_id', p_member_id, 'user_id', p_user_id);
end;
$$;
revoke all on function public.member_self_link_login(uuid, uuid) from public, anon, authenticated;
grant execute on function public.member_self_link_login(uuid, uuid) to service_role;

-- 11.5.5 member_reset_email_targets: active member logins whose member record
-- has this email. The sign-in function moves each Auth login onto that email
-- (logins may use an internal mobile address) before Auth sends the reset mail.
create or replace function public.member_reset_email_targets(p_email text)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_email text := lower(btrim(coalesce(p_email, '')));
  v_result jsonb;
begin
  if not is_service_role() then perform app_error('FORBIDDEN', 'Only the sign-in service can look up reset targets.'); end if;
  if v_email = '' then return '[]'::jsonb; end if;
  select coalesce(jsonb_agg(jsonb_build_object(
           'user_id', t.user_id, 'auth_email', t.auth_email, 'member_email', t.member_email
         ) order by t.created_at), '[]'::jsonb)
    into v_result
  from (
    select m.auth_user_id as user_id, u.email as auth_email, lower(btrim(m.email)) as member_email, m.created_at
    from members m
    join profiles p on p.id = m.auth_user_id
    join auth.users u on u.id = m.auth_user_id
    where m.email is not null
      and lower(btrim(m.email)) = v_email
      and p.account_status = 'active'
    order by m.created_at, m.id
    limit 10
  ) t;
  return v_result;
end;
$$;
revoke all on function public.member_reset_email_targets(text) from public, anon, authenticated;
grant execute on function public.member_reset_email_targets(text) to service_role;


-- -----------------------------------------------------------------------------
-- 11.6 Editable membership and joining dates (owner, 2026-12-05)
-- -----------------------------------------------------------------------------
-- A member registered with the wrong date had "Member since 05 Nov 2026" but a
-- membership of 05 Dec 2026 – 04 Dec 2027, and nothing let the owner correct
-- either date (member_update ignored joined_on although the Edit form sent it).
--
-- membership_change_dates (owner only, same gym) moves one membership period:
--   * end_date defaults to the plan duration from the new start plus the
--     extension days already granted (same maths as membership_create);
--   * due_date keeps its offset from the start, clamped into the new period;
--   * a membership with a recorded freeze is refused: freeze dates are real
--     events with a day allowance already added to end_date, and moving them
--     would misstate when the member was away (CONFLICT, explained to the user);
--   * finalised invoices are legal documents and stay unchanged (the
--     protect_finalised_invoice trigger forbids it; corrections go through
--     credit/debit notes). Only draft invoices and their lines follow the new
--     period. Numbers, dates and amounts are never touched;
--   * pending fee/expiry reminders for the membership are cancelled; the daily
--     reminder_schedule() re-queues them from the new due/end dates (anchor
--     dates are part of the idempotency key, so new rows are created);
--   * membership and member status are recomputed for this member only.
-- member_update now saves joined_on (owner only, not in the future). The
-- member code is not changed.
-- -----------------------------------------------------------------------------

-- 11.6.1 membership_change_dates
create or replace function public.membership_change_dates(p_membership_id uuid, p_payload jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_payload jsonb := coalesce(p_payload, '{}'::jsonb);
  v_reason text := trim(coalesce(v_payload ->> 'reason', ''));
  v_start_text text := nullif(trim(coalesce(v_payload ->> 'start_date', '')), '');
  v_end_text text := nullif(trim(coalesce(v_payload ->> 'end_date', '')), '');
  v_start date;
  v_end date;
  v_due date;
  v_bad_date boolean := false;
  v_membership memberships;
  v_before memberships;
  v_plan membership_plans;
  v_today date := business_today();
  v_expiring integer;
  v_draft_invoices integer := 0;
  v_kept_invoices jsonb;
  v_reminders integer := 0;
begin
  perform assert_admin();
  if length(v_reason) < 5 then
    perform app_error('VALIDATION', 'Enter a reason for the date change (at least 5 characters).');
  end if;
  if v_start_text is null then perform app_error('VALIDATION', 'Choose the new start date.'); end if;
  begin
    if v_start_text !~ '^\d{4}-\d{2}-\d{2}$' or (v_end_text is not null and v_end_text !~ '^\d{4}-\d{2}-\d{2}$') then
      v_bad_date := true;
    else
      v_start := v_start_text::date;
      v_end := v_end_text::date;
    end if;
  exception when others then
    v_bad_date := true;
  end;
  if v_bad_date then perform app_error('VALIDATION', 'Enter dates as YYYY-MM-DD.'); end if;
  if v_start < v_today - 730 or v_start > v_today + 365 then
    perform app_error('VALIDATION', 'The start date must be within the last 2 years or the next 12 months.');
  end if;

  select * into v_membership from memberships
  where id = p_membership_id and gym_id = current_gym_id() for update;
  if v_membership.id is null then perform app_error('NOT_FOUND', 'Membership not found.'); end if;
  if v_membership.status = 'cancelled' then
    perform app_error('CONFLICT', 'A cancelled membership cannot be changed.');
  end if;
  if v_membership.freeze_start is not null or v_membership.freeze_end is not null then
    perform app_error('CONFLICT', 'This membership has a freeze recorded ('
      || to_char(v_membership.freeze_start, 'DD Mon YYYY') || ' – ' || to_char(v_membership.freeze_end, 'DD Mon YYYY')
      || '), so its dates cannot be moved. Use Extend to adjust the end date instead.');
  end if;
  -- the member row is locked like freeze/extend, so two changes cannot both pass the overlap check
  perform 1 from members where id = v_membership.member_id for update;

  if v_end is null then
    select * into v_plan from membership_plans where id = v_membership.plan_id;
    if v_plan.id is null then perform app_error('NOT_FOUND', 'Membership plan not found.'); end if;
    v_end := membership_end_date(v_start, v_plan.duration_months, v_plan.duration_days) + v_membership.extension_days;
  end if;
  if v_end < v_start then perform app_error('VALIDATION', 'The end date must be on or after the start date.'); end if;
  if v_end > (v_start + interval '5 years')::date then
    perform app_error('VALIDATION', 'A membership period cannot be longer than 5 years.');
  end if;
  if v_start = v_membership.start_date and v_end = v_membership.end_date then
    perform app_error('VALIDATION', 'The new dates are the same as the current ones.');
  end if;
  perform assert_no_membership_overlap(v_membership.member_id, v_start, v_end, v_membership.id);

  v_due := least(v_end, greatest(v_start, v_membership.due_date + (v_start - v_membership.start_date)));
  select coalesce((settings ->> 'expiring_soon_days')::integer, 7) into v_expiring from gyms where id = v_membership.gym_id;
  v_before := v_membership;

  update memberships set
    start_date = v_start,
    end_date = v_end,
    due_date = v_due,
    status = case when status = 'on_hold' then 'on_hold'::membership_status
      else effective_membership_status(v_start, v_end, grace_days, v_expiring, freeze_start, freeze_end, false, false, v_today) end,
    updated_by = auth.uid()
  where id = v_membership.id
  returning * into v_membership;

  -- Draft invoices follow the period; finalised ones are immutable (listed in the audit).
  update invoice_lines l set period_start = v_start, period_end = v_end
  from invoices i
  where l.invoice_id = i.id and i.membership_id = v_membership.id and i.status = 'draft';
  update invoices set service_period_start = v_start, service_period_end = v_end, updated_at = now()
  where membership_id = v_membership.id and status = 'draft';
  get diagnostics v_draft_invoices = row_count;
  select coalesce(jsonb_agg(invoice_no order by invoice_date), '[]'::jsonb) into v_kept_invoices
  from invoices where membership_id = v_membership.id and status <> 'draft';

  v_reminders := cancel_fee_reminders(v_membership.id, 'Membership dates changed; reminder schedule recalculated.');

  update members set status = derive_member_status(id), updated_by = auth.uid()
  where id = v_membership.member_id and status not in ('cancelled', 'enquiry') and merged_into_member_id is null
    and status is distinct from derive_member_status(id);

  perform write_audit('membership.dates_changed', 'membership', v_membership.id, v_reason, jsonb_build_object(
    'member_id', v_membership.member_id,
    'old', jsonb_build_object('start_date', v_before.start_date, 'end_date', v_before.end_date, 'due_date', v_before.due_date,
      'status', v_before.status),
    'new', jsonb_build_object('start_date', v_start, 'end_date', v_end, 'due_date', v_due, 'status', v_membership.status),
    'end_date_source', case when v_end_text is null then 'plan' else 'entered' end,
    'draft_invoices_updated', v_draft_invoices,
    'invoices_unchanged', v_kept_invoices,
    'reminders_cancelled', v_reminders));

  return membership_json(v_membership, true);
end;
$$;
revoke all on function public.membership_change_dates(uuid, jsonb) from public, anon;
grant execute on function public.membership_change_dates(uuid, jsonb) to authenticated;

-- 11.6.2 member_update: body of section 4.1 plus joined_on. Only the owner may
-- change the joining date (staff resending the same value is fine); it cannot be
-- in the future. A change is audited separately with the old and new date.
create or replace function public.member_update(p_member_id uuid, p_payload jsonb)
returns members
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_role user_role;
  v_before members;
  v_member members;
  v_joined date;
  v_joined_text text;
begin
  perform assert_staff_or_admin();
  select role into v_role from user_roles where user_id = auth.uid();
  select * into v_before from members where id = p_member_id and gym_id = current_gym_id();
  if v_before.id is null then perform app_error('NOT_FOUND', 'Member record not found.'); end if;
  if v_before.merged_into_member_id is not null then
    perform app_error('CONFLICT', 'This member record was merged into another record.');
  end if;
  v_joined := v_before.joined_on;
  if p_payload ? 'joined_on' then
    v_joined_text := nullif(trim(coalesce(p_payload ->> 'joined_on', '')), '');
    if v_joined_text is null or v_joined_text !~ '^\d{4}-\d{2}-\d{2}$' then
      perform app_error('VALIDATION', 'Enter the joining date.');
    end if;
    begin
      v_joined := v_joined_text::date;
    exception when others then
      v_joined := null;
    end;
    if v_joined is null then perform app_error('VALIDATION', 'Enter a valid joining date.'); end if;
    if v_joined is distinct from v_before.joined_on then
      if v_role is distinct from 'admin' then
        perform app_error('FORBIDDEN', 'Only the gym owner can change the joining date.');
      end if;
      if v_joined > business_today() then
        perform app_error('VALIDATION', 'The joining date cannot be in the future.');
      end if;
    end if;
  end if;
  update members set
    full_name = case when p_payload ? 'full_name' then trim(p_payload ->> 'full_name') else full_name end,
    phone = case when p_payload ? 'phone' then normalise_phone(p_payload ->> 'phone') else phone end,
    email = case when p_payload ? 'email' then nullif(lower(trim(p_payload ->> 'email')), '') else email end,
    date_of_birth = case when p_payload ? 'date_of_birth' then nullif(p_payload ->> 'date_of_birth', '')::date else date_of_birth end,
    address = case when p_payload ? 'address' then nullif(trim(p_payload ->> 'address'), '') else address end,
    emergency_contact_name = case when p_payload ? 'emergency_contact_name' then trim(p_payload ->> 'emergency_contact_name') else emergency_contact_name end,
    emergency_contact_phone = case when p_payload ? 'emergency_contact_phone' then normalise_phone(p_payload ->> 'emergency_contact_phone') else emergency_contact_phone end,
    joined_on = v_joined,
    preferred_channel = case when p_payload ? 'preferred_channel' then (p_payload ->> 'preferred_channel')::preferred_channel else preferred_channel end,
    notes = case when p_payload ? 'notes' then nullif(trim(p_payload ->> 'notes'), '') else notes end,
    status = case when p_payload ? 'status' and v_role = 'admin' then (p_payload ->> 'status')::member_status else status end,
    updated_by = auth.uid()
  where id = p_member_id
  returning * into v_member;
  perform write_audit('member.updated', 'member', v_member.id, null, jsonb_build_object('before', to_jsonb(v_before), 'after', to_jsonb(v_member)));
  if v_member.joined_on is distinct from v_before.joined_on then
    perform write_audit('member.joined_on_changed', 'member', v_member.id,
      nullif(trim(coalesce(p_payload ->> 'joined_on_reason', '')), ''),
      jsonb_build_object('old_joined_on', v_before.joined_on, 'new_joined_on', v_member.joined_on,
        'member_code', v_member.member_code));
  end if;
  return v_member;
end;
$$;
revoke all on function public.member_update(uuid, jsonb) from public, anon;
grant execute on function public.member_update(uuid, jsonb) to authenticated;
