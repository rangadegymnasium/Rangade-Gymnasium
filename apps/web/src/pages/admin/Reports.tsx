import { useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { keepPreviousData, useMutation, useQuery } from '@tanstack/react-query';
import { Download, FileText, RefreshCw, ShieldCheck } from 'lucide-react';
import { api } from '@/lib/api/client';
import type { ReportFilters } from '@/lib/api/types';
import { userMessageForError } from '@/lib/api/errors';
import { formatDate, formatDateTime, gymToday, monthKey } from '@/lib/dates';
import { formatINR } from '@/lib/money';
import { can } from '@/lib/permissions';
import { useAuth } from '@/app/auth-context';
import { useOnlineStatus } from '@/hooks/useOnlineStatus';
import {
  Button,
  Card,
  DataTable,
  DateInput,
  Notice,
  PageHeader,
  PermissionDenied,
  Select,
  StatusChip,
  toast,
  type DataTableColumn,
} from '@/components/ui';
import type { ReportColumn, ReportResult, ReportType } from '@/types/domain';

type FilterKey = 'from' | 'to' | 'status' | 'plan_id' | 'mode' | 'month' | 'staff_id';

interface ReportDef {
  type: ReportType;
  label: string;
  description: string;
  filters: FilterKey[];
  dateLabel?: [string, string];
  statusOptions?: Array<{ value: string; label: string }>;
  core: boolean;
}

const MEMBER_STATUSES = [
  { value: 'enquiry', label: 'Enquiry' }, { value: 'active', label: 'Active' }, { value: 'expiring_soon', label: 'Expiring soon' },
  { value: 'expired', label: 'Expired' }, { value: 'on_hold', label: 'On hold' }, { value: 'cancelled', label: 'Cancelled' },
];
const INVOICE_STATUSES = [
  { value: 'draft', label: 'Draft' }, { value: 'finalised', label: 'Issued' }, { value: 'cancelled', label: 'Cancelled' }, { value: 'adjusted', label: 'Adjusted' },
];
const OUTBOX_STATUSES = [
  { value: 'scheduled', label: 'Scheduled' }, { value: 'sent', label: 'Sent' }, { value: 'delivered', label: 'Delivered' },
  { value: 'failed', label: 'Failed' }, { value: 'cancelled', label: 'Cancelled' }, { value: 'suppressed', label: 'Skipped' },
];

/** SOP 8 / PRD 6.6 reports first; the rest under "More reports". */
const REPORTS: ReportDef[] = [
  { type: 'member_register', label: 'Member register', description: 'All members with contact, plan and status.', filters: ['status', 'plan_id'], statusOptions: MEMBER_STATUSES, core: true },
  { type: 'expiring_members', label: 'Membership expiry list', description: 'Memberships ending in the chosen window.', filters: ['from', 'to', 'plan_id'], dateLabel: ['Expiring from', 'Expiring to'], core: true },
  { type: 'fee_collection', label: 'Fee collection', description: 'Payments received, by date and mode.', filters: ['from', 'to', 'mode'], dateLabel: ['Received from', 'Received to'], core: true },
  { type: 'outstanding_fees', label: 'Outstanding fees', description: 'Balances still pending.', filters: ['from', 'to'], dateLabel: ['Due from', 'Due to'], core: true },
  { type: 'invoice_register', label: 'Invoice register', description: 'Invoices and receipts by number.', filters: ['from', 'to', 'status'], dateLabel: ['Issued from', 'Issued to'], statusOptions: INVOICE_STATUSES, core: true },
  { type: 'refunds_adjustments', label: 'Refunds & adjustments', description: 'Credit and debit notes, cancelled invoices and reversed payments.', filters: ['from', 'to'], core: true },
  { type: 'payment_disputes', label: 'Payment disputes', description: 'Payments flagged for review, with the reason and how each was resolved.', filters: ['from', 'to'], dateLabel: ['Flagged from', 'Flagged to'], core: true },
  { type: 'staff_attendance', label: 'Staff attendance', description: 'Monthly attendance with late marks, leave and hours.', filters: ['month', 'staff_id'], core: true },
  { type: 'audit_logs', label: 'Audit log', description: 'Sensitive actions and changes.', filters: ['from', 'to'], core: true },
  { type: 'active_members', label: 'Active members', description: 'Members with a current membership.', filters: ['plan_id'], core: false },
  { type: 'expired_members', label: 'Expired members', description: 'Memberships that have ended.', filters: ['from', 'to', 'plan_id'], core: false },
  { type: 'plans', label: 'Membership plans', description: 'Plans and members on each.', filters: [], core: false },
  { type: 'payment_history', label: 'Payment history', description: 'All payment records including reversals.', filters: ['from', 'to', 'mode'], core: false },
  { type: 'notification_history', label: 'Message history', description: 'Reminders and receipts sent.', filters: ['from', 'to', 'status'], statusOptions: OUTBOX_STATUSES, core: false },
];

const PAYMENT_MODES = [
  { value: 'cash', label: 'Cash' }, { value: 'upi', label: 'UPI' }, { value: 'card', label: 'Card' }, { value: 'bank_transfer', label: 'Bank transfer' }, { value: 'other', label: 'Other' },
];

/** Rows rendered on screen. Undated registers run to tens of thousands of rows at 5,000 members. */
const REPORT_VIEW_LIMIT = 500;

function formatCell(column: ReportColumn, value: string | number | null | undefined) {
  if (value === null || value === undefined || value === '') return <span className="text-muted">—</span>;
  switch (column.format) {
    case 'money': return <span className="tabular">{formatINR(Number(value))}</span>;
    case 'date': return <span className="tabular">{formatDate(String(value))}</span>;
    case 'datetime': return <span className="tabular">{formatDateTime(String(value))}</span>;
    case 'status': return <StatusChip status={String(value)} />;
    default: return typeof value === 'number' ? <span className="tabular">{value}</span> : String(value);
  }
}

function download(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export default function AdminReports() {
  const { user } = useAuth();
  const online = useOnlineStatus();
  const [params, setParams] = useSearchParams();
  const typeParam = params.get('type') as ReportType | null;
  const def = REPORTS.find((r) => r.type === typeParam) ?? REPORTS[0]!;
  const [exporting, setExporting] = useState<'csv' | 'pdf' | null>(null);

  const filters: ReportFilters = {};
  for (const key of def.filters) {
    const value = params.get(key);
    if (value && value !== 'all') filters[key] = value;
  }
  if (def.filters.includes('month') && !filters.month) filters.month = monthKey(gymToday());

  const canView = can(user?.role, 'reports:view');
  const canExport = can(user?.role, 'reports:export') && user?.permissions.export_reports !== false;

  const report = useQuery({
    queryKey: ['report', def.type, filters],
    // The screen shows the first REPORT_VIEW_LIMIT rows; totals and exports cover every row.
    queryFn: () => api.reports.run(def.type, { ...filters, limit: REPORT_VIEW_LIMIT }),
    enabled: canView,
    placeholderData: keepPreviousData,
  });
  const plans = useQuery({ queryKey: ['plans', 'all'], queryFn: () => api.plans.list(true), enabled: canView && def.filters.includes('plan_id'), staleTime: 5 * 60_000 });
  const staff = useQuery({ queryKey: ['staff'], queryFn: () => api.staff.list(), enabled: canView && def.filters.includes('staff_id'), staleTime: 5 * 60_000 });

  const exportMutation = useMutation({
    mutationFn: async (format: 'csv' | 'pdf') => {
      setExporting(format);
      if (format === 'csv') {
        const res = await api.reports.exportCsv(def.type, filters);
        download(new Blob(['﻿', res.content], { type: 'text/csv;charset=utf-8' }), res.filename);
      } else {
        const res = await api.reports.exportPdf(def.type, filters);
        download(res.blob, res.filename);
      }
    },
    meta: { silentError: true },
    onSuccess: (_d, format) => toast.success(`${format.toUpperCase()} downloaded`, { description: 'This export has been recorded in the audit log.' }),
    onError: (error) => toast.error('Export failed', { description: userMessageForError(error) }),
    onSettled: () => setExporting(null),
  });

  if (!canView) return <PermissionDenied description="Reports are available to the gym owner and admins only." backTo="/admin" />;

  function setParam(key: string, value: string) {
    const next = new URLSearchParams(params);
    if (!value || value === 'all') next.delete(key); else next.set(key, value);
    setParams(next, { replace: true });
  }
  function chooseReport(type: string) {
    setParams(new URLSearchParams({ type }), { replace: true });
  }

  const result: ReportResult | undefined = report.data;
  const columns: DataTableColumn<Record<string, string | number | null>>[] = (result?.columns ?? []).map((c) => ({
    id: c.key,
    header: c.label,
    numeric: c.format === 'money',
    sortable: true,
    sortValue: (row) => row[c.key] ?? null,
    cell: (row) => formatCell(c, row[c.key]),
  }));

  const fromLabel = def.dateLabel?.[0] ?? 'From';
  const toLabel = def.dateLabel?.[1] ?? 'To';

  return (
    <div>
      <PageHeader title="Reports" description="Operational and financial reports with CSV and PDF export" />

      <Card className="mb-4">
        <div className="flex flex-col gap-3 lg:flex-row lg:flex-wrap lg:items-end">
          <Select label="Report" value={def.type} onChange={(e) => chooseReport(e.target.value)} containerClassName="lg:w-64">
            <optgroup label="Standard reports">{REPORTS.filter((r) => r.core).map((r) => <option key={r.type} value={r.type}>{r.label}</option>)}</optgroup>
            <optgroup label="More reports">{REPORTS.filter((r) => !r.core).map((r) => <option key={r.type} value={r.type}>{r.label}</option>)}</optgroup>
          </Select>
          {def.filters.includes('from') && <DateInput label={fromLabel} value={params.get('from') ?? ''} max={params.get('to') || undefined} onChange={(e) => setParam('from', e.target.value)} containerClassName="lg:w-44" />}
          {def.filters.includes('to') && <DateInput label={toLabel} value={params.get('to') ?? ''} min={params.get('from') || undefined} onChange={(e) => setParam('to', e.target.value)} containerClassName="lg:w-44" />}
          {def.filters.includes('month') && <DateInput type="month" label="Month" value={filters.month ?? ''} onChange={(e) => setParam('month', e.target.value)} containerClassName="lg:w-44" />}
          {def.filters.includes('status') && def.statusOptions && (
            <Select label="Status" value={params.get('status') ?? 'all'} onChange={(e) => setParam('status', e.target.value)} options={[{ value: 'all', label: 'All statuses' }, ...def.statusOptions]} containerClassName="lg:w-44" />
          )}
          {def.filters.includes('mode') && (
            <Select label="Payment mode" value={params.get('mode') ?? 'all'} onChange={(e) => setParam('mode', e.target.value)} options={[{ value: 'all', label: 'All modes' }, ...PAYMENT_MODES]} containerClassName="lg:w-44" />
          )}
          {def.filters.includes('plan_id') && (
            <Select label="Plan" value={params.get('plan_id') ?? 'all'} onChange={(e) => setParam('plan_id', e.target.value)} disabled={plans.isPending}
              options={[{ value: 'all', label: plans.isError ? 'Plans unavailable' : 'All plans' }, ...(plans.data ?? []).map((p) => ({ value: p.id, label: p.name }))]} containerClassName="lg:w-48" />
          )}
          {def.filters.includes('staff_id') && (
            <Select label="Staff member" value={params.get('staff_id') ?? 'all'} onChange={(e) => setParam('staff_id', e.target.value)} disabled={staff.isPending}
              options={[{ value: 'all', label: staff.isError ? 'Staff list unavailable' : 'All staff' }, ...(staff.data ?? []).map((s) => ({ value: s.id, label: `${s.full_name} (${s.staff_code})` }))]} containerClassName="lg:w-56" />
          )}
          <div className="flex flex-wrap gap-2 lg:ml-auto">
            <Button variant="ghost" onClick={() => void report.refetch()} loading={report.isFetching} leftIcon={<RefreshCw aria-hidden className="size-4" />}>Refresh</Button>
            <Button variant="secondary" disabled={!canExport || !online || exportMutation.isPending || !result?.rows.length} loading={exporting === 'csv'} onClick={() => exportMutation.mutate('csv')} leftIcon={<Download aria-hidden className="size-4" />}>Export CSV</Button>
            <Button variant="secondary" disabled={!canExport || !online || exportMutation.isPending || !result?.rows.length} loading={exporting === 'pdf'} onClick={() => exportMutation.mutate('pdf')} leftIcon={<FileText aria-hidden className="size-4" />}>Export PDF</Button>
          </div>
        </div>
        <p className="mt-3 text-sm text-muted">{def.description}</p>
      </Card>

      {canExport ? (
        <Notice tone="info" icon={<ShieldCheck />} className="mb-4">Every export is recorded in the audit log with your name, the report and the filters used. Store downloaded files securely and share them only with people who need them.</Notice>
      ) : (
        <Notice tone="warn" className="mb-4">You can view reports but your role does not include export permission.</Notice>
      )}

      {result && result.totals && result.totals.length > 0 && (
        <div className="mb-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {result.totals.map((t) => (
            <Card key={t.label} padding="sm">
              <p className="text-xs text-muted">{t.label}</p>
              <p className="tabular font-display text-xl font-bold text-fg">{t.value}</p>
            </Card>
          ))}
        </div>
      )}

      {result && typeof result.total_rows === 'number' && result.total_rows > result.rows.length && (
        <Notice tone="info" className="mb-4">
          Showing the first <span className="tabular">{result.rows.length.toLocaleString('en-IN')}</span> of{' '}
          <span className="tabular">{result.total_rows.toLocaleString('en-IN')}</span> rows. The totals above cover all of them;
          narrow the filters to see the rest here, or export CSV/PDF for every row.
        </Notice>
      )}

      <DataTable
        caption={result?.title ?? def.label}
        columns={columns}
        rows={result?.rows}
        getRowId={(row) => String(row.id ?? JSON.stringify(row))}
        loading={report.isPending}
        error={report.isError ? report.error : undefined}
        onRetry={() => void report.refetch()}
        emptyTitle="No records for these filters"
        emptyDescription="Try a wider date range or clear the filters."
        pageSize={50}
        maxHeight="65vh"
        dense
      />
      {result && <p className="mt-2 text-xs text-muted">Generated <span className="tabular">{formatDateTime(result.generated_at)}</span> · {result.total_rows !== undefined && result.total_rows > result.rows.length ? `${result.rows.length} of ${result.total_rows}` : result.rows.length} rows · times in IST</p>}
    </div>
  );
}
