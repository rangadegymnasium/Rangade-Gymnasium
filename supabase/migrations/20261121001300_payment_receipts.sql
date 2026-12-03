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
