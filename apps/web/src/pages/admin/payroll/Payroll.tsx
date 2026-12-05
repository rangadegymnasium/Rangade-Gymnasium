import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronLeft, ChevronRight, FileSpreadsheet, HandCoins, IndianRupee, RefreshCw } from 'lucide-react';
import { api } from '@/lib/api/client';
import { gymToday, monthKey } from '@/lib/dates';
import { formatINR } from '@/lib/money';
import { PAY_TYPE_LABEL, formatDays, payrollCsvRows, payrollMonthLabel, shiftMonth } from '@/lib/payroll';
import {
  Button,
  DataTable,
  DateInput,
  IconButton,
  ListItem,
  Notice,
  PageHeader,
  PermissionDenied,
  notify,
  type DataTableColumn,
} from '@/components/ui';
import type { PayrollMonthRow } from '@/types/payroll';
import { TotalsStrip, downloadText, errorText, toCsv, usePermissions, useUrlFilters } from '../finance/shared';
import { AdvancesDialog, SalaryDialog, type PayrollStaffRef } from './PayrollDialogs';
import { PayslipSheet } from './PayslipSheet';
import { PayslipStatusChip, invalidatePayroll } from './shared';

type Action = { kind: 'salary'; staff: PayrollStaffRef } | { kind: 'advances' } | null;

export default function AdminPayroll() {
  const perms = usePermissions();
  const canManage = perms.isAdmin && perms.manage_staff;
  const today = gymToday();
  const thisMonth = monthKey(today);
  // Default to last month: payroll is normally run after the month ends.
  const { values, set } = useUrlFilters({ month: shiftMonth(thisMonth, -1), payslip: '' });
  const month = /^\d{4}-\d{2}$/.test(values.month) ? values.month : shiftMonth(thisMonth, -1);
  const [action, setAction] = useState<Action>(null);
  const qc = useQueryClient();

  const payroll = useQuery({ queryKey: ['payroll', 'month', month], queryFn: () => api.payroll.month(month), enabled: canManage });
  const generate = useMutation({
    mutationFn: () => api.payroll.generate(month),
    onSuccess: (result) => {
      qc.setQueryData(['payroll', 'month', month], result.payroll);
      invalidatePayroll(qc);
      const parts = [`${result.created} created`, `${result.recalculated} recalculated`];
      notify.success('Payroll updated', result.skipped_no_salary.length
        ? `${parts.join(', ')}. No salary set for ${result.skipped_no_salary.map((s) => s.staff_name).join(', ')}.`
        : `${parts.join(', ')}.`);
    },
    onError: (error) => notify.error('Couldn’t run payroll', errorText(error)),
  });

  if (!canManage) return <PermissionDenied description="Salaries and payroll are managed by the gym owner." backTo="/" />;

  const data = payroll.data;
  const rows = data?.rows ?? [];
  const staffRef = (r: PayrollMonthRow): PayrollStaffRef => ({ id: r.staff_id, full_name: r.staff_name, staff_code: r.staff_code });
  const openRow = (r: PayrollMonthRow) => {
    if (r.payslip) set({ payslip: r.payslip.id });
    else setAction({ kind: 'salary', staff: staffRef(r) });
  };
  const exportCsv = () => {
    if (!data) return;
    const { headers, rows: csvRows } = payrollCsvRows(data);
    downloadText(`payroll-${month}.csv`, toCsv(headers, csvRows));
  };
  const futureMonth = month > thisMonth;
  const notGenerated = rows.filter((r) => !r.payslip && r.salary).length;
  const drafts = data?.totals.draft ?? 0;
  const selectedRow = rows.find((r) => r.payslip?.id === values.payslip);

  const payCell = (r: PayrollMonthRow) => {
    if (!r.salary && !r.payslip) {
      return <Button size="sm" variant="outline" onClick={(e) => { e.stopPropagation(); setAction({ kind: 'salary', staff: staffRef(r) }); }}>Set salary</Button>;
    }
    const s = r.payslip ? { pay_type: r.payslip.pay_type, amount_minor: r.payslip.salary_amount_minor } : r.salary!;
    return <span className="tabular text-sm">{formatINR(s.amount_minor)}<span className="text-muted">{s.pay_type === 'per_day' ? '/day' : '/mo'}</span></span>;
  };

  const columns: DataTableColumn<PayrollMonthRow>[] = [
    {
      id: 'name', header: 'Staff', sortable: true, sortValue: (r) => r.staff_name, mobile: 'title',
      cell: (r) => <div><div className="font-medium text-fg">{r.staff_name}</div><div className="text-xs text-muted tabular">{r.staff_code} · {r.designation}</div></div>,
    },
    { id: 'salary', header: 'Salary', hideBelow: 'lg', cell: payCell, mobileLabel: 'Salary' },
    {
      id: 'days', header: 'Present / payable', numeric: true, mobileLabel: 'Present / payable',
      cell: (r) => r.payslip
        ? <span className="tabular">{formatDays(r.payslip.present_days)} / <span className="font-semibold">{formatDays(r.payslip.payable_days)}</span><span className="text-muted"> of {r.payslip.working_days}</span>{r.payslip.payable_days_override !== null ? <span className="text-info-fg"> *</span> : null}</span>
        : <span className="text-muted">—</span>,
    },
    { id: 'late', header: 'Late', numeric: true, hideBelow: 'xl', cell: (r) => (r.payslip ? r.payslip.late_count : '—') },
    { id: 'gross', header: 'Gross', numeric: true, hideBelow: 'md', sortable: true, sortValue: (r) => r.payslip?.gross_minor ?? -1, cell: (r) => (r.payslip ? formatINR(r.payslip.gross_minor) : '—') },
    {
      id: 'adj', header: 'Additions / deductions', numeric: true, hideBelow: 'lg',
      cell: (r) => r.payslip
        ? <span className="tabular"><span className="text-positive-fg">+{formatINR(r.payslip.additions_minor)}</span> / <span className="text-danger-fg">−{formatINR(r.payslip.deductions_minor)}</span></span>
        : '—',
    },
    { id: 'net', header: 'Net', numeric: true, sortable: true, sortValue: (r) => r.payslip?.net_minor ?? -1, cell: (r) => (r.payslip ? <span className="font-semibold">{formatINR(r.payslip.net_minor)}</span> : '—') },
    {
      id: 'status', header: 'Status',
      cell: (r) => r.payslip ? <PayslipStatusChip status={r.payslip.status} /> : r.salary ? <span className="text-xs text-muted">Not generated</span> : <span className="text-xs text-warn-fg">No salary</span>,
    },
  ];

  return (
    <div className="space-y-5">
      <PageHeader
        title="Payroll"
        description="Monthly salary from attendance: generate drafts, add bonuses or deductions, finalise and record payment"
        actions={
          <>
            <Button variant="secondary" leftIcon={<HandCoins aria-hidden className="size-4" />} onClick={() => setAction({ kind: 'advances' })}>Advances</Button>
            <Button variant="secondary" leftIcon={<FileSpreadsheet aria-hidden className="size-4" />} onClick={exportCsv} disabled={!data?.rows.length || !perms.export_reports}>CSV</Button>
          </>
        }
      />

      <div className="flex flex-wrap items-center gap-2">
        <IconButton label="Previous month" icon={<ChevronLeft aria-hidden className="size-5" />} onClick={() => set({ month: shiftMonth(month, -1), payslip: '' })} />
        <DateInput type="month" aria-label="Payroll month" value={month} max={thisMonth} onChange={(e) => e.target.value && set({ month: e.target.value, payslip: '' })} className="w-44" />
        <IconButton label="Next month" icon={<ChevronRight aria-hidden className="size-5" />} disabled={month >= thisMonth} onClick={() => set({ month: shiftMonth(month, 1), payslip: '' })} />
        <span className="font-display text-lg font-semibold">{payrollMonthLabel(month)}</span>
        <div className="ml-auto">
          <Button leftIcon={<RefreshCw aria-hidden className="size-4" />} loading={generate.isPending} disabled={futureMonth || !data} onClick={() => generate.mutate()}>
            {data && data.totals.payslips > 0 ? 'Recalculate drafts' : 'Generate payroll'}
          </Button>
        </div>
      </div>

      {data && !data.month_complete && (
        <Notice tone="warn" title="This month is still running">Days after today count as unpaid until the month ends. Recalculate the drafts after month end.</Notice>
      )}
      {data && notGenerated > 0 && (
        <Notice tone="info" title={`${notGenerated} staff member(s) without a payslip`} action={<Button size="sm" variant="secondary" onClick={() => generate.mutate()} loading={generate.isPending}>Generate</Button>}>
          Generating creates a draft from attendance for everyone who has a salary set.
        </Notice>
      )}

      {data && (
        <TotalsStrip items={[
          { label: 'Working days', value: <>{data.working_days}</> },
          { label: 'Gross', value: formatINR(data.totals.gross_minor) },
          { label: 'Net payable', value: formatINR(data.totals.net_minor) },
          { label: 'Paid', value: <>{formatINR(data.totals.paid_minor)}</>, tone: data.totals.paid > 0 && data.totals.paid === data.totals.payslips ? 'positive' : 'default' },
        ]} />
      )}
      {data && data.totals.payslips > 0 && (
        <p className="text-sm text-muted tabular">{drafts} draft · {data.totals.finalised} finalised · {data.totals.paid} paid</p>
      )}

      <DataTable
        caption={`Payroll for ${payrollMonthLabel(month)}`}
        columns={columns}
        rows={data ? rows : undefined}
        getRowId={(r) => r.staff_id}
        loading={payroll.isPending}
        error={payroll.error}
        onRetry={() => void payroll.refetch()}
        onRowClick={openRow}
        defaultSort={{ id: 'name', direction: 'asc' }}
        emptyTitle="No staff for this month"
        emptyDescription="Staff who had joined by the end of the month appear here."
        rowActions={(r) => [
          { label: 'Salary setup', icon: <IndianRupee aria-hidden className="size-4" />, onSelect: () => setAction({ kind: 'salary', staff: staffRef(r) }) },
          ...(r.payslip ? [{ label: 'Open payslip', onSelect: () => set({ payslip: r.payslip!.id }) }] : []),
        ]}
        renderMobileRow={(r) => (
          <ListItem
            onClick={() => openRow(r)}
            title={r.staff_name}
            subtitle={r.payslip
              ? <span className="tabular">{formatDays(r.payslip.payable_days)} of {r.payslip.working_days} days · net {formatINR(r.payslip.net_minor)}</span>
              : r.salary ? <span>{PAY_TYPE_LABEL[r.salary.pay_type]} {formatINR(r.salary.amount_minor)} · not generated</span> : 'No salary set — tap to set'}
            trailing={r.payslip ? <PayslipStatusChip status={r.payslip.status} /> : undefined}
          />
        )}
      />
      <p className="text-xs text-muted">
        Monthly pay = salary × payable days ÷ working days (weekly off excluded), rounded to the rupee. Payable days = full days + ½ per half day + paid leave
        (up to the staff member’s allowance) + admin-marked days off. * = days adjusted by the admin. Change the weekly off and half-day hours in Settings → Attendance.
      </p>

      {values.payslip && (
        <PayslipSheet payslipId={values.payslip} defaultMode={selectedRow?.salary?.payment_mode} onClose={() => set({ payslip: '' })} />
      )}
      {action?.kind === 'salary' && <SalaryDialog staff={action.staff} onClose={() => setAction(null)} />}
      {action?.kind === 'advances' && <AdvancesDialog staffOptions={rows.map(staffRef)} onClose={() => setAction(null)} />}
    </div>
  );
}
