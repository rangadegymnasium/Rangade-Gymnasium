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
