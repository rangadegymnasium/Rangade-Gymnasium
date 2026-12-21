drop function if exists membership_extend(uuid, integer, text, integer);

create or replace function membership_extend(
  p_membership_id uuid,
  p_days integer,
  p_reason text,
  p_amount_minor integer,
  p_discount_minor integer default 0
)
returns memberships
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_membership memberships;
  v_invoice invoices;
  v_before jsonb;
  v_old_end date;
  v_new_end date;
  v_discount_minor integer;
  v_net_minor integer;
  v_invoice_created boolean := false;
begin
  perform assert_admin();
  if p_days is null or p_days < 1 or p_days > 365 then
    perform app_error('VALIDATION', 'Enter an extension between 1 and 365 days.');
  end if;
  if p_amount_minor is null or p_amount_minor <= 0 then
    perform app_error('VALIDATION', 'Add-on amount must be greater than zero.');
  end if;
  v_discount_minor := greatest(0, coalesce(p_discount_minor, 0));
  if v_discount_minor > p_amount_minor then
    perform app_error('VALIDATION', 'Discount cannot be more than the add-on amount.');
  end if;
  v_net_minor := p_amount_minor - v_discount_minor;
  if v_net_minor <= 0 then
    perform app_error('VALIDATION', 'The payable add-on amount must be greater than zero.');
  end if;
  if length(trim(coalesce(p_reason, ''))) < 5 then
    perform app_error('VALIDATION', 'A reason is required for an extension.');
  end if;

  select * into v_membership
  from memberships
  where id = p_membership_id and gym_id = current_gym_id()
  for update;

  if v_membership.id is null then
    perform app_error('NOT_FOUND', 'Membership not found.');
  end if;
  if v_membership.status = 'cancelled' then
    perform app_error('CONFLICT', 'A cancelled membership cannot be extended.');
  end if;

  v_before := to_jsonb(v_membership);
  v_old_end := v_membership.end_date;

  update memberships
  set end_date = end_date + p_days,
      extension_days = extension_days + p_days,
      total_minor = total_minor + v_net_minor,
      updated_by = auth.uid(),
      updated_at = now()
  where id = p_membership_id
  returning * into v_membership;

  v_new_end := v_membership.end_date;

  select * into v_invoice
  from invoices
  where membership_id = v_membership.id and status = 'finalised'
  order by invoice_date desc
  limit 1;

  if v_invoice.id is null then
    v_invoice := invoice_finalize(v_membership.id, business_today());
    v_invoice_created := true;
  end if;

  insert into invoice_lines (
    invoice_id,
    description,
    period_start,
    period_end,
    amount_minor,
    sort_order
  ) values (
    v_invoice.id,
    'Membership add-on: ' || trim(p_reason),
    v_old_end + 1,
    v_new_end,
    p_amount_minor,
    coalesce((select max(sort_order) from invoice_lines where invoice_id = v_invoice.id), 0) + 1
  );

  if not v_invoice_created then
    perform invoice_adjustment_create(
      v_invoice.id,
      'debit_note',
      p_amount_minor,
      'Membership add-on: ' || trim(p_reason)
    );

    if v_discount_minor > 0 then
      perform invoice_adjustment_create(
        v_invoice.id,
        'credit_note',
        v_discount_minor,
        'Discount on membership add-on: ' || trim(p_reason)
      );
    end if;
  end if;

  perform cancel_fee_reminders(
    p_membership_id,
    'Membership add-on applied; invoice and payment balance updated.'
  );

  perform write_audit(
    'membership.extended',
    'membership',
    p_membership_id,
    p_reason,
    jsonb_build_object(
      'before', v_before,
      'after', to_jsonb(v_membership),
      'extension_days', p_days,
      'amount_minor', p_amount_minor,
      'discount_minor', v_discount_minor,
      'net_minor', v_net_minor,
      'invoice_id', v_invoice.id
    )
  );

  return v_membership;
end;
$$;

revoke all on function membership_extend(uuid, integer, text, integer, integer) from public, anon;
grant execute on function membership_extend(uuid, integer, text, integer, integer) to authenticated;
