-- Rangade Gymnasium — core schema
-- All timestamps are stored in UTC. Business dates are interpreted in Asia/Kolkata
-- by the application and by the date helpers in 20260101000200_functions.sql.
-- Money is stored as integer paise. No floating point is used for money.

create extension if not exists pgcrypto;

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
