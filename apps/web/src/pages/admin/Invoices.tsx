import { useMemo, useState } from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { CheckCircle2, FileText, IndianRupee, Wallet } from 'lucide-react';
import { api } from '@/lib/api/client';
import { formatINR } from '@/lib/money';
import { formatDate, formatDateTime, financialYearFor, gymToday } from '@/lib/dates';
import {
  Button,
  Chip,
  DataTable,
  DateInput,
  FilterBar,
  ListItem,
  PageHeader,
  PermissionDenied,
  Select,
  StatusChip,
  Tabs,
  type DataTableColumn,
} from '@/components/ui';
import type { Invoice, InvoiceAdjustment, InvoiceAdjustmentType, InvoiceStatus } from '@/types/domain';
import { TotalsStrip, useDebouncedUrlSearch, usePermissions, useUrlFilters } from './finance/shared';
import {
  ADJUSTMENT_LABEL,
  AdjustmentDialog,
  CancelInvoiceDialog,
  InvoicePdfButtons,
  InvoiceSheet,
  netValue,
} from './finance/InvoiceDialogs';
import { T, translate, useT } from '@/lib/i18n';

const PAGE_SIZE = 25;
const statusOptions = (): Array<{ value: InvoiceStatus; label: string }> => [
  { value: 'finalised', label: translate('status.finalised') },
  { value: 'adjusted', label: translate('status.adjusted') },
  { value: 'cancelled', label: translate('status.cancelled') },
  { value: 'draft', label: translate('status.draft') },
];

/** "26-27" → { from: 2026-04-01, to: 2027-03-31 } */
function fyRange(fy: string): { from: string; to: string } | null {
  const m = /^(\d{2})-(\d{2})$/.exec(fy);
  if (!m) return null;
  const start = 2000 + Number(m[1]);
  return { from: `${start}-04-01`, to: `${start + 1}-03-31` };
}

function fyOptions(): Array<{ value: string; label: string }> {
  const current = financialYearFor(gymToday());
  const startYY = Number(current.slice(0, 2));
  return Array.from({ length: 4 }, (_, i) => {
    const a = String(startYY - i).padStart(2, '0');
    const b = String(startYY - i + 1).padStart(2, '0');
    return { value: `${a}-${b}`, label: translate('adminFinance.invoicesPage.fy', { years: `20${a}-${b}` }) };
  });
}

export default function AdminInvoices() {
  const t = useT();
  const perms = usePermissions();
  const { values, set } = useUrlFilters({ tab: 'register', q: '', status: 'all', fy: '', from: '', to: '', type: 'all', page: '1' });
  const [search, setSearch] = useDebouncedUrlSearch(values.q, (q) => set({ q }));
  const page = Math.max(1, Number(values.page) || 1);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [action, setAction] = useState<{ type: InvoiceAdjustmentType; invoice: Invoice } | null>(null);
  const fys = useMemo(fyOptions, []);

  const range = values.fy ? fyRange(values.fy) : null;
  const from = values.from || range?.from || undefined;
  const to = values.to || range?.to || undefined;
  const activeCount = [values.q, values.fy, values.from, values.to].filter(Boolean).length + (values.status !== 'all' ? 1 : 0) + (values.type !== 'all' ? 1 : 0);
  const clear = () => { set({ q: '', status: 'all', fy: '', from: '', to: '', type: 'all' }); setSearch(''); };

  const filters = { search: values.q || undefined, status: values.status as InvoiceStatus | 'all', from, to };
  const list = useQuery({
    queryKey: ['invoices', 'list', filters, page],
    queryFn: () => api.invoices.list({ ...filters, page, page_size: PAGE_SIZE }),
    placeholderData: keepPreviousData,
    enabled: values.tab === 'register' && perms.isAdmin,
  });
  const selected = list.data?.rows.find((i) => i.id === selectedId) ?? null;
  const gym = useQuery({ queryKey: ['gym'], queryFn: () => api.settings.gym(), staleTime: 5 * 60_000, enabled: perms.isAdmin });

  const adjustments = useQuery({
    queryKey: ['invoice-adjustments', 'list', values.type, from, to],
    queryFn: () => api.invoices.adjustmentsList({ type: values.type as InvoiceAdjustmentType | 'all', from, to }),
    enabled: values.tab === 'adjustments' && perms.isAdmin,
  });

  if (!perms.isAdmin) return <PermissionDenied description={t('adminFinance.invoicesPage.denied')} backTo="/" />;

  const showTax = Boolean(gym.data?.gst_enabled) || (list.data?.rows.some((i) => i.tax_minor > 0) ?? false);
  // Filter-wide totals (all pages; cancelled invoices excluded from the sums) come from the server.
  const totals = list.data?.totals;

  const columns: DataTableColumn<Invoice>[] = [
    { id: 'no', header: t('adminFinance.invoicesPage.invoiceNo'), cell: (i) => <span className="whitespace-nowrap font-medium tabular">{i.invoice_no}</span> },
    { id: 'date', header: t('adminFinance.labels.date'), hideBelow: 'md', cell: (i) => <span className="tabular">{formatDate(i.invoice_date)}</span> },
    {
      id: 'member', header: t('adminFinance.labels.member'),
      cell: (i) => (
        <div className="min-w-0">
          <Link to={`/admin/members/${i.member_id}`} onClick={(e) => e.stopPropagation()} className="font-medium text-fg hover:underline">{i.member_name_snapshot}</Link>
          <div className="text-xs text-muted tabular">{i.member_code}</div>
        </div>
      ),
    },
    { id: 'period', header: t('adminFinance.invoice.servicePeriod'), hideBelow: 'lg', cell: (i) => <span className="whitespace-nowrap tabular">{formatDate(i.service_period_start)} – {formatDate(i.service_period_end)}</span> },
    { id: 'status', header: t('adminFinance.labels.status'), cell: (i) => <StatusChip status={i.status} kind="invoice" /> },
    ...(showTax ? [{ id: 'tax', header: t('adminFinance.labels.tax'), numeric: true, hideBelow: 'xl' as const, cell: (i: Invoice) => (i.tax_minor > 0 ? formatINR(i.tax_minor) : '—') }] : []),
    {
      id: 'total', header: t('adminFinance.labels.total'), numeric: true,
      cell: (i) => (
        <div>
          <div className="tabular">{formatINR(i.total_minor)}</div>
          {netValue(i) !== i.total_minor && <div className="text-xs text-muted tabular">{t('adminFinance.invoicesPage.adjustedShort', { amount: formatINR(netValue(i)) })}</div>}
        </div>
      ),
    },
    { id: 'paid', header: t('adminFinance.labels.paid'), numeric: true, hideBelow: 'lg', cell: (i) => formatINR(i.amount_paid_minor) },
    { id: 'balance', header: t('adminFinance.labels.balance'), numeric: true, cell: (i) => <span className={i.balance_minor > 0 && i.status !== 'cancelled' ? 'font-semibold text-warn-fg' : ''}>{formatINR(i.balance_minor)}</span> },
    { id: 'pdf', header: <span className="sr-only">{t('adminFinance.invoicesPage.pdf')}</span>, align: 'right', mobile: 'actions', cell: (i) => <InvoicePdfButtons invoice={i} compact /> },
  ];

  const adjColumns: DataTableColumn<InvoiceAdjustment>[] = [
    { id: 'date', header: t('adminFinance.labels.date'), cell: (a) => <span className="whitespace-nowrap tabular">{formatDateTime(a.created_at)}</span> },
    { id: 'type', header: t('adminFinance.labels.type'), cell: (a) => <StatusChip status={a.adjustment_type} kind="invoice" label={ADJUSTMENT_LABEL[a.adjustment_type]} /> },
    { id: 'no', header: t('adminFinance.invoicesPage.documentNo'), cell: (a) => <span className="tabular">{a.adjustment_no ?? '—'}</span> },
    { id: 'invoice', header: t('adminFinance.invoicesPage.invoice'), cell: (a) => <span className="tabular">{a.invoice_no ?? '—'}</span> },
    { id: 'member', header: t('adminFinance.labels.member'), hideBelow: 'md', cell: (a) => a.member_name ?? '—' },
    { id: 'reason', header: t('common.reason'), hideBelow: 'lg', cell: (a) => <span className="line-clamp-2 text-muted">{a.reason}</span> },
    { id: 'by', header: t('adminFinance.invoicesPage.by'), hideBelow: 'xl', cell: (a) => a.created_by_name ?? '—' },
    { id: 'amount', header: t('adminFinance.labels.amount'), numeric: true, cell: (a) => (a.adjustment_type === 'cancellation' ? '—' : `${a.adjustment_type === 'credit_note' ? '−' : '+'}${formatINR(a.amount_minor)}`) },
  ];

  return (
    <div className="space-y-5">
      <PageHeader
        title={t('adminFinance.invoicesPage.title')}
        description={<T k="adminFinance.invoicesPage.description" values={{ example: <span className="tabular">{gym.data?.invoice_prefix ?? 'RG'}/{financialYearFor(gymToday())}/00001</span> }} />}
      />
      <Tabs label={t('adminFinance.invoicesPage.sections')} value={values.tab} onValueChange={(tab) => set({ tab })} variant="pill" listClassName="sm:max-w-sm"
        items={[{ value: 'register', label: t('adminFinance.invoicesPage.register') }, { value: 'adjustments', label: t('adminFinance.invoicesPage.adjustments') }]} />

      <FilterBar
        search={values.tab === 'register' ? { value: search, onChange: setSearch, placeholder: t('adminFinance.invoicesPage.searchPlaceholder'), label: t('adminFinance.invoicesPage.searchLabel') } : undefined}
        activeCount={activeCount}
        onClear={clear}
      >
        <Select aria-label={t('adminFinance.invoicesPage.financialYear')} value={values.fy} onChange={(e) => set({ fy: e.target.value, from: '', to: '' })} className="sm:w-36"
          options={[{ value: '', label: t('adminFinance.invoicesPage.allYears') }, ...fys]} />
        {values.tab === 'register' ? (
          <Select aria-label={t('adminFinance.invoicesPage.statusLabel')} value={values.status} onChange={(e) => set({ status: e.target.value })} className="sm:w-40"
            options={[{ value: 'all', label: t('adminFinance.labels.allStatuses') }, ...statusOptions()]} />
        ) : (
          <Select aria-label={t('adminFinance.invoicesPage.typeLabel')} value={values.type} onChange={(e) => set({ type: e.target.value })} className="sm:w-44"
            options={[{ value: 'all', label: t('adminFinance.invoicesPage.allTypes') }, ...(Object.keys(ADJUSTMENT_LABEL) as InvoiceAdjustmentType[]).map((t) => ({ value: t, label: ADJUSTMENT_LABEL[t] }))]} />
        )}
        <DateInput aria-label={t('adminFinance.invoicesPage.fromDate')} value={values.from} onChange={(e) => set({ from: e.target.value })} className="sm:w-40" />
        <DateInput aria-label={t('adminFinance.invoicesPage.toDate')} value={values.to} onChange={(e) => set({ to: e.target.value })} className="sm:w-40" />
      </FilterBar>

      {values.tab === 'register' ? (
        <>
          {totals && totals.count > 0 && (
            <TotalsStrip
              items={[
                { label: t('adminFinance.invoicesPage.invoices'), value: totals.cancelled_count > 0 ? t('adminFinance.invoicesPage.countWithCancelled', { count: totals.count, cancelled: totals.cancelled_count }) : String(totals.count), icon: <FileText /> },
                { label: t('adminFinance.invoicesPage.billed'), value: formatINR(totals.total_minor), icon: <IndianRupee /> },
                { label: t('adminFinance.labels.paid'), value: formatINR(totals.paid_minor), tone: 'positive', icon: <CheckCircle2 /> },
                { label: t('adminFinance.labels.balance'), value: formatINR(totals.balance_minor), tone: totals.balance_minor > 0 ? 'warn' : 'default', icon: <Wallet /> },
              ]}
            />
          )}
          {totals && totals.credit_minor > 0 && (
            <p className="text-xs text-muted"><T k="adminFinance.invoicesPage.creditNotesNote" values={{ amount: <span className="tabular">{formatINR(totals.credit_minor)}</span> }} /></p>
          )}
          <DataTable
            caption={t('adminFinance.invoicesPage.register')}
            columns={columns}
            rows={list.data?.rows}
            getRowId={(i) => i.id}
            loading={list.isPending}
            error={list.error}
            onRetry={() => void list.refetch()}
            onRowClick={(i) => setSelectedId(i.id)}
            emptyTitle={t(activeCount ? 'adminFinance.invoicesPage.emptyFiltered' : 'adminFinance.invoicesPage.emptyTitle')}
            emptyDescription={t(activeCount ? 'adminFinance.invoicesPage.emptyFilteredHint' : 'adminFinance.invoicesPage.emptyHint')}
            emptyAction={activeCount ? <Button variant="secondary" onClick={clear}>{t('common.clearFilters')}</Button> : undefined}
            pagination={{ page, pageSize: PAGE_SIZE, total: list.data?.total ?? 0, onPageChange: (p) => set({ page: String(p) }) }}
            renderMobileRow={(i) => (
              <ListItem
                title={<span className="tabular">{i.invoice_no}</span>}
                subtitle={<span className="tabular">{t('adminFinance.invoicesPage.mobileSubtitle', { member: i.member_name_snapshot, date: formatDate(i.invoice_date), amount: formatINR(i.balance_minor) })}</span>}
                trailing={<div className="flex flex-col items-end gap-1"><span className="tabular font-semibold">{formatINR(i.total_minor)}</span><StatusChip status={i.status} kind="invoice" /></div>}
                onClick={() => setSelectedId(i.id)}
              />
            )}
          />
        </>
      ) : (
        <DataTable
          caption={t('adminFinance.invoicesPage.adjustmentsCaption')}
          columns={adjColumns}
          rows={adjustments.data}
          getRowId={(a) => a.id}
          loading={adjustments.isPending}
          error={adjustments.error}
          onRetry={() => void adjustments.refetch()}
          emptyTitle={t('adminFinance.invoicesPage.noAdjustments')}
          emptyDescription={t('adminFinance.invoicesPage.noAdjustmentsHint')}
          pageSize={PAGE_SIZE}
          renderMobileRow={(a) => (
            <ListItem
              title={`${ADJUSTMENT_LABEL[a.adjustment_type]} ${a.adjustment_no ?? ''}`}
              subtitle={<span className="tabular">{a.invoice_no} · {formatDate(a.created_at)} · {a.reason}</span>}
              trailing={a.adjustment_type === 'cancellation' ? <Chip tone="danger">{t('status.cancelled')}</Chip> : <span className="tabular font-semibold">{formatINR(a.amount_minor)}</span>}
            />
          )}
        />
      )}

      {selected && !action && (
        <InvoiceSheet
          invoice={selected}
          canAdjust={perms.manage_payments}
          onClose={() => setSelectedId(null)}
          onAdjust={(type) => setAction({ type, invoice: selected })}
        />
      )}
      {action && action.type !== 'cancellation' && (
        <AdjustmentDialog invoice={action.invoice} type={action.type} onClose={() => setAction(null)} />
      )}
      {action?.type === 'cancellation' && <CancelInvoiceDialog invoice={action.invoice} onClose={() => setAction(null)} />}
    </div>
  );
}
