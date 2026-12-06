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
import { T, useT } from '@/lib/i18n';

type FilterKey = 'from' | 'to' | 'status' | 'plan_id' | 'mode' | 'month' | 'staff_id';

type ReportDateKey = keyof typeof import('@/lib/i18n/locales/en/adminOps').adminOps.reports.dates;
type ReportStatusKey = 'enquiry' | 'active' | 'expiring_soon' | 'expired' | 'on_hold' | 'cancelled' | 'draft' | 'finalised' | 'adjusted'
  | 'scheduled' | 'sent' | 'delivered' | 'failed' | 'skipped';

interface ReportDef {
  type: ReportType;
  filters: FilterKey[];
  dateLabel?: [ReportDateKey, ReportDateKey];
  /** Filter value and the status label (status.*) shown for it. */
  statusOptions?: Array<{ value: string; label: ReportStatusKey }>;
  core: boolean;
}

const MEMBER_STATUSES: ReportDef['statusOptions'] = [
  { value: 'enquiry', label: 'enquiry' }, { value: 'active', label: 'active' }, { value: 'expiring_soon', label: 'expiring_soon' },
  { value: 'expired', label: 'expired' }, { value: 'on_hold', label: 'on_hold' }, { value: 'cancelled', label: 'cancelled' },
];
const INVOICE_STATUSES: ReportDef['statusOptions'] = [
  { value: 'draft', label: 'draft' }, { value: 'finalised', label: 'finalised' }, { value: 'cancelled', label: 'cancelled' }, { value: 'adjusted', label: 'adjusted' },
];
const OUTBOX_STATUSES: ReportDef['statusOptions'] = [
  { value: 'scheduled', label: 'scheduled' }, { value: 'sent', label: 'sent' }, { value: 'delivered', label: 'delivered' },
  { value: 'failed', label: 'failed' }, { value: 'cancelled', label: 'cancelled' }, { value: 'suppressed', label: 'skipped' },
];

/** SOP 8 / PRD 6.6 reports first; the rest under "More reports". Labels: adminOps.reports.defs.<type>. */
const REPORTS: ReportDef[] = [
  { type: 'member_register', filters: ['status', 'plan_id'], statusOptions: MEMBER_STATUSES, core: true },
  { type: 'expiring_members', filters: ['from', 'to', 'plan_id'], dateLabel: ['expiringFrom', 'expiringTo'], core: true },
  { type: 'fee_collection', filters: ['from', 'to', 'mode'], dateLabel: ['receivedFrom', 'receivedTo'], core: true },
  { type: 'outstanding_fees', filters: ['from', 'to'], dateLabel: ['dueFrom', 'dueTo'], core: true },
  { type: 'invoice_register', filters: ['from', 'to', 'status'], dateLabel: ['issuedFrom', 'issuedTo'], statusOptions: INVOICE_STATUSES, core: true },
  { type: 'refunds_adjustments', filters: ['from', 'to'], core: true },
  { type: 'payment_disputes', filters: ['from', 'to'], dateLabel: ['flaggedFrom', 'flaggedTo'], core: true },
  { type: 'staff_attendance', filters: ['month', 'staff_id'], core: true },
  { type: 'audit_logs', filters: ['from', 'to'], core: true },
  { type: 'active_members', filters: ['plan_id'], core: false },
  { type: 'expired_members', filters: ['from', 'to', 'plan_id'], core: false },
  { type: 'plans', filters: [], core: false },
  { type: 'payment_history', filters: ['from', 'to', 'mode'], core: false },
  { type: 'notification_history', filters: ['from', 'to', 'status'], statusOptions: OUTBOX_STATUSES, core: false },
];

const PAYMENT_MODES = ['cash', 'upi', 'card', 'bank_transfer', 'other'] as const;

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
  const t = useT();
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
    onSuccess: (_d, format) => toast.success(t('adminOps.reports.downloaded', { format: format.toUpperCase() }), { description: t('adminOps.reports.downloadedHint') }),
    onError: (error) => toast.error(t('adminOps.exportFailed'), { description: userMessageForError(error) }),
    onSettled: () => setExporting(null),
  });

  if (!canView) return <PermissionDenied description={t('adminOps.reports.denied')} backTo="/admin" />;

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

  const reportLabel = (type: ReportType) => t(`adminOps.reports.defs.${type}.label`);
  const fromLabel = t(`adminOps.reports.dates.${def.dateLabel?.[0] ?? 'from'}`);
  const toLabel = t(`adminOps.reports.dates.${def.dateLabel?.[1] ?? 'to'}`);

  return (
    <div>
      <PageHeader title={t('adminOps.reports.title')} description={t('adminOps.reports.description')} />

      <Card className="mb-4">
        <div className="flex flex-col gap-3 lg:flex-row lg:flex-wrap lg:items-end">
          <Select label={t('adminOps.reports.report')} value={def.type} onChange={(e) => chooseReport(e.target.value)} containerClassName="lg:w-64">
            <optgroup label={t('adminOps.reports.standardReports')}>{REPORTS.filter((r) => r.core).map((r) => <option key={r.type} value={r.type}>{reportLabel(r.type)}</option>)}</optgroup>
            <optgroup label={t('adminOps.reports.moreReports')}>{REPORTS.filter((r) => !r.core).map((r) => <option key={r.type} value={r.type}>{reportLabel(r.type)}</option>)}</optgroup>
          </Select>
          {def.filters.includes('from') && <DateInput label={fromLabel} value={params.get('from') ?? ''} max={params.get('to') || undefined} onChange={(e) => setParam('from', e.target.value)} containerClassName="lg:w-44" />}
          {def.filters.includes('to') && <DateInput label={toLabel} value={params.get('to') ?? ''} min={params.get('from') || undefined} onChange={(e) => setParam('to', e.target.value)} containerClassName="lg:w-44" />}
          {def.filters.includes('month') && <DateInput type="month" label={t('adminOps.month')} value={filters.month ?? ''} onChange={(e) => setParam('month', e.target.value)} containerClassName="lg:w-44" />}
          {def.filters.includes('status') && def.statusOptions && (
            <Select label={t('adminOps.status')} value={params.get('status') ?? 'all'} onChange={(e) => setParam('status', e.target.value)} options={[{ value: 'all', label: t('adminOps.allStatuses') }, ...def.statusOptions.map((o) => ({ value: o.value, label: t(`status.${o.label}`) }))]} containerClassName="lg:w-44" />
          )}
          {def.filters.includes('mode') && (
            <Select label={t('adminOps.reports.paymentMode')} value={params.get('mode') ?? 'all'} onChange={(e) => setParam('mode', e.target.value)} options={[{ value: 'all', label: t('adminOps.reports.allModes') }, ...PAYMENT_MODES.map((m) => ({ value: m, label: t(`adminOps.reports.modes.${m === 'other' ? 'otherMode' : m}`) }))]} containerClassName="lg:w-44" />
          )}
          {def.filters.includes('plan_id') && (
            <Select label={t('adminOps.reports.plan')} value={params.get('plan_id') ?? 'all'} onChange={(e) => setParam('plan_id', e.target.value)} disabled={plans.isPending}
              options={[{ value: 'all', label: plans.isError ? t('adminOps.reports.plansUnavailable') : t('adminOps.reports.allPlans') }, ...(plans.data ?? []).map((p) => ({ value: p.id, label: p.name }))]} containerClassName="lg:w-48" />
          )}
          {def.filters.includes('staff_id') && (
            <Select label={t('adminOps.staffMember')} value={params.get('staff_id') ?? 'all'} onChange={(e) => setParam('staff_id', e.target.value)} disabled={staff.isPending}
              options={[{ value: 'all', label: staff.isError ? t('adminOps.reports.staffUnavailable') : t('adminOps.allStaff') }, ...(staff.data ?? []).map((s) => ({ value: s.id, label: `${s.full_name} (${s.staff_code})` }))]} containerClassName="lg:w-56" />
          )}
          <div className="flex flex-wrap gap-2 lg:ml-auto">
            <Button variant="ghost" onClick={() => void report.refetch()} loading={report.isFetching} leftIcon={<RefreshCw aria-hidden className="size-4" />}>{t('adminOps.reports.refresh')}</Button>
            <Button variant="secondary" disabled={!canExport || !online || exportMutation.isPending || !result?.rows.length} loading={exporting === 'csv'} onClick={() => exportMutation.mutate('csv')} leftIcon={<Download aria-hidden className="size-4" />}>{t('adminOps.exportCsv')}</Button>
            <Button variant="secondary" disabled={!canExport || !online || exportMutation.isPending || !result?.rows.length} loading={exporting === 'pdf'} onClick={() => exportMutation.mutate('pdf')} leftIcon={<FileText aria-hidden className="size-4" />}>{t('adminOps.exportPdf')}</Button>
          </div>
        </div>
        <p className="mt-3 text-sm text-muted">{t(`adminOps.reports.defs.${def.type}.description`)}</p>
      </Card>

      {canExport ? (
        <Notice tone="info" icon={<ShieldCheck />} className="mb-4">{t('adminOps.reports.exportNotice')}</Notice>
      ) : (
        <Notice tone="warn" className="mb-4">{t('adminOps.reports.noExport')}</Notice>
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
          <T k="adminOps.reports.showingFirst" values={{ shown: <span className="tabular">{result.rows.length.toLocaleString('en-IN')}</span>, total: <span className="tabular">{result.total_rows.toLocaleString('en-IN')}</span> }} />
        </Notice>
      )}

      <DataTable
        caption={result?.title ?? reportLabel(def.type)}
        columns={columns}
        rows={result?.rows}
        getRowId={(row) => String(row.id ?? JSON.stringify(row))}
        loading={report.isPending}
        error={report.isError ? report.error : undefined}
        onRetry={() => void report.refetch()}
        emptyTitle={t('adminOps.reports.noRecords')}
        emptyDescription={t('adminOps.tryWider')}
        pageSize={50}
        maxHeight="65vh"
        dense
      />
      {result && (
        <p className="mt-2 text-xs text-muted">
          {result.total_rows !== undefined && result.total_rows > result.rows.length
            ? <T k="adminOps.reports.generatedPartial" values={{ time: <span className="tabular">{formatDateTime(result.generated_at)}</span>, shown: result.rows.length, total: result.total_rows }} />
            : <T k="adminOps.reports.generated" values={{ time: <span className="tabular">{formatDateTime(result.generated_at)}</span>, count: result.rows.length }} />}
        </p>
      )}
    </div>
  );
}
