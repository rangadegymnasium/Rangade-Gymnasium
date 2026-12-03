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

