import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CalendarDays, ChevronLeft, ChevronRight, FileSpreadsheet, HandCoins, IndianRupee, RefreshCw, Wallet, WalletCards } from 'lucide-react';
import { api } from '@/lib/api/client';
import { gymToday, monthKey } from '@/lib/dates';
import { formatINR } from '@/lib/money';
import { formatDays, payrollCsvRows, shiftMonth } from '@/lib/payroll';
import { translate, useT } from '@/lib/i18n';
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
import { downloadText, errorText, toCsv, usePermissions, useUrlFilters } from '../finance/shared';
import { AdvancesDialog, SalaryDialog, type PayrollStaffRef } from './PayrollDialogs';
import { PayslipSheet } from './PayslipSheet';
import { KpiTiles } from '../ops/KpiTiles';
import { PayslipStatusChip, invalidatePayroll, monthLabel, payTypeLabel } from './shared';

type Action = { kind: 'salary'; staff: PayrollStaffRef } | { kind: 'advances' } | null;

export default function AdminPayroll() {
  const t = useT();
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
      const counts = { created: result.created, recalculated: result.recalculated };
      notify.success(translate('adminFinance.payroll.updated'), result.skipped_no_salary.length
        ? translate('adminFinance.payroll.runSummaryNoSalary', { ...counts, names: result.skipped_no_salary.map((s) => s.staff_name).join(', ') })
        : translate('adminFinance.payroll.runSummary', counts));
    },
    onError: (error) => notify.error(translate('adminFinance.payroll.runFailed'), errorText(error)),
  });

  if (!canManage) return <PermissionDenied description={t('adminFinance.payroll.denied')} backTo="/" />;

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
      return <Button size="sm" variant="outline" onClick={(e) => { e.stopPropagation(); setAction({ kind: 'salary', staff: staffRef(r) }); }}>{t('adminFinance.payroll.setSalary')}</Button>;
    }
    const s = r.payslip ? { pay_type: r.payslip.pay_type, amount_minor: r.payslip.salary_amount_minor } : r.salary!;
    return <span className="tabular text-sm">{formatINR(s.amount_minor)}<span className="text-muted">{t(s.pay_type === 'per_day' ? 'adminFinance.payroll.perDayShort' : 'adminFinance.payroll.perMonthShort')}</span></span>;
  };

  const columns: DataTableColumn<PayrollMonthRow>[] = [
    {
      id: 'name', header: t('adminFinance.payroll.staff'), sortable: true, sortValue: (r) => r.staff_name, mobile: 'title',
      cell: (r) => <div><div className="font-medium text-fg">{r.staff_name}</div><div className="text-xs text-muted tabular">{r.staff_code} · {r.designation}</div></div>,
    },
    { id: 'salary', header: t('adminFinance.payroll.salary'), hideBelow: 'lg', cell: payCell, mobileLabel: t('adminFinance.payroll.salary') },
    {
      id: 'days', header: t('adminFinance.payroll.presentPayable'), numeric: true, mobileLabel: t('adminFinance.payroll.presentPayable'),
      cell: (r) => r.payslip
        ? <span className="tabular">{formatDays(r.payslip.present_days)} / <span className="font-semibold">{formatDays(r.payslip.payable_days)}</span><span className="text-muted"> {t('adminFinance.payroll.ofWorking', { count: r.payslip.working_days })}</span>{r.payslip.payable_days_override !== null ? <span className="text-info-fg"> *</span> : null}</span>
        : <span className="text-muted">—</span>,
    },
    { id: 'late', header: t('adminFinance.payroll.late'), numeric: true, hideBelow: 'xl', cell: (r) => (r.payslip ? r.payslip.late_count : '—') },
    { id: 'gross', header: t('adminFinance.payroll.gross'), numeric: true, hideBelow: 'md', sortable: true, sortValue: (r) => r.payslip?.gross_minor ?? -1, cell: (r) => (r.payslip ? formatINR(r.payslip.gross_minor) : '—') },
    {
      id: 'adj', header: t('adminFinance.payroll.additionsDeductions'), numeric: true, hideBelow: 'lg',
      cell: (r) => r.payslip
        ? <span className="tabular"><span className="text-positive-fg">+{formatINR(r.payslip.additions_minor)}</span> / <span className="text-danger-fg">−{formatINR(r.payslip.deductions_minor)}</span></span>
        : '—',
    },
    { id: 'net', header: t('adminFinance.payroll.net'), numeric: true, sortable: true, sortValue: (r) => r.payslip?.net_minor ?? -1, cell: (r) => (r.payslip ? <span className="font-semibold">{formatINR(r.payslip.net_minor)}</span> : '—') },
    {
      id: 'status', header: t('adminFinance.labels.status'),
      cell: (r) => r.payslip ? <PayslipStatusChip status={r.payslip.status} /> : r.salary ? <span className="text-xs text-muted">{t('adminFinance.payroll.notGenerated')}</span> : <span className="text-xs text-warn-fg">{t('adminFinance.payroll.noSalary')}</span>,
    },
  ];

  return (
    <div className="space-y-5">
      <PageHeader
        title={t('adminFinance.payroll.title')}
        description={t('adminFinance.payroll.description')}
        actions={
          <>
            <Button variant="secondary" leftIcon={<HandCoins aria-hidden className="size-4" />} onClick={() => setAction({ kind: 'advances' })}>{t('adminFinance.payroll.advances')}</Button>
            <Button variant="secondary" leftIcon={<FileSpreadsheet aria-hidden className="size-4" />} onClick={exportCsv} disabled={!data?.rows.length || !perms.export_reports}>{t('adminFinance.payroll.csv')}</Button>
          </>
        }
      />

      <div className="flex flex-wrap items-center gap-2">
        <IconButton label={t('adminFinance.payroll.previousMonth')} icon={<ChevronLeft aria-hidden className="size-5" />} onClick={() => set({ month: shiftMonth(month, -1), payslip: '' })} />
        <DateInput type="month" aria-label={t('adminFinance.payroll.monthField')} value={month} max={thisMonth} onChange={(e) => e.target.value && set({ month: e.target.value, payslip: '' })} className="w-44" />
        <IconButton label={t('adminFinance.payroll.nextMonth')} icon={<ChevronRight aria-hidden className="size-5" />} disabled={month >= thisMonth} onClick={() => set({ month: shiftMonth(month, 1), payslip: '' })} />
        <span className="font-display text-lg font-semibold">{monthLabel(month)}</span>
        <div className="ml-auto">
          <Button leftIcon={<RefreshCw aria-hidden className="size-4" />} loading={generate.isPending} disabled={futureMonth || !data} onClick={() => generate.mutate()}>
            {t(data && data.totals.payslips > 0 ? 'adminFinance.payroll.recalculateDrafts' : 'adminFinance.payroll.generatePayroll')}
          </Button>
        </div>
      </div>

      {data && !data.month_complete && (
        <Notice tone="warn" title={t('adminFinance.payroll.runningTitle')}>{t('adminFinance.payroll.runningBody')}</Notice>
      )}
      {data && notGenerated > 0 && (
        <Notice tone="info" title={t('adminFinance.payroll.withoutPayslip', { count: notGenerated })} action={<Button size="sm" variant="secondary" onClick={() => generate.mutate()} loading={generate.isPending}>{t('adminFinance.payroll.generate')}</Button>}>
          {t('adminFinance.payroll.generateBody')}
        </Notice>
      )}

      {data && (
        <KpiTiles items={[
          { label: t('adminFinance.payroll.workingDays'), value: <>{data.working_days}</>, icon: <CalendarDays /> },
          { label: t('adminFinance.payroll.gross'), value: formatINR(data.totals.gross_minor), icon: <WalletCards />, tone: 'info' },
          { label: t('adminFinance.payroll.netPayable'), value: formatINR(data.totals.net_minor), icon: <IndianRupee />, tone: 'accent' },
          { label: t('adminFinance.labels.paid'), value: <>{formatINR(data.totals.paid_minor)}</>, icon: <Wallet />, tone: data.totals.paid > 0 && data.totals.paid === data.totals.payslips ? 'positive' : 'default' },
        ]} />
      )}
      {data && data.totals.payslips > 0 && (
        <p className="text-sm text-muted tabular">{t('adminFinance.payroll.counts', { draft: drafts, finalised: data.totals.finalised, paid: data.totals.paid })}</p>
      )}

      <DataTable
        caption={t('adminFinance.payroll.caption', { month: monthLabel(month) })}
        columns={columns}
        rows={data ? rows : undefined}
        getRowId={(r) => r.staff_id}
        loading={payroll.isPending}
        error={payroll.error}
        onRetry={() => void payroll.refetch()}
        onRowClick={openRow}
        defaultSort={{ id: 'name', direction: 'asc' }}
        emptyTitle={t('adminFinance.payroll.emptyTitle')}
        emptyDescription={t('adminFinance.payroll.emptyHint')}
        rowActions={(r) => [
          { label: t('adminFinance.payroll.salarySetup'), icon: <IndianRupee aria-hidden className="size-4" />, onSelect: () => setAction({ kind: 'salary', staff: staffRef(r) }) },
          ...(r.payslip ? [{ label: t('adminFinance.payroll.openPayslip'), onSelect: () => set({ payslip: r.payslip!.id }) }] : []),
        ]}
        renderMobileRow={(r) => (
          <ListItem
            onClick={() => openRow(r)}
            title={r.staff_name}
            subtitle={r.payslip
              ? <span className="tabular">{t('adminFinance.payroll.mobilePayslip', { payable: formatDays(r.payslip.payable_days), working: r.payslip.working_days, amount: formatINR(r.payslip.net_minor) })}</span>
              : r.salary ? <span>{t('adminFinance.payroll.mobileNotGenerated', { payType: payTypeLabel(r.salary.pay_type), amount: formatINR(r.salary.amount_minor) })}</span> : t('adminFinance.payroll.mobileNoSalary')}
            trailing={r.payslip ? <PayslipStatusChip status={r.payslip.status} /> : undefined}
          />
        )}
      />
      <p className="text-xs text-muted">
        {t('adminFinance.payroll.formula')}
      </p>

      {values.payslip && (
        <PayslipSheet payslipId={values.payslip} defaultMode={selectedRow?.salary?.payment_mode} onClose={() => set({ payslip: '' })} />
      )}
      {action?.kind === 'salary' && <SalaryDialog staff={action.staff} onClose={() => setAction(null)} />}
      {action?.kind === 'advances' && <AdvancesDialog staffOptions={rows.map(staffRef)} onClose={() => setAction(null)} />}
    </div>
  );
}
