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
