import { useState } from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { AlertTriangle, Download, Flag, Hash, IndianRupee, Plus, RotateCcw, Scale, Share2, Undo2 } from 'lucide-react';
import { GradientButton } from '@/components/member-ui';
import { api } from '@/lib/api/client';
import { formatINR } from '@/lib/money';
import { formatDateTime, formatDate } from '@/lib/dates';
import {
  Button,
  Card,
  Chip,
  DataTable,
  DateInput,
  FilterBar,
  ListItem,
  PageHeader,
  PermissionDenied,
  SectionHeader,
  Select,
  StatusChip,
  buttonStyles,
  type DataTableColumn,
} from '@/components/ui';
import type { Payment, PaymentFilters, PaymentMode, PaymentReviewItem, PaymentStatus } from '@/types/domain';
import { PAYMENT_MODE_LABEL, PAYMENT_MODE_OPTIONS, TotalsStrip, useDebouncedUrlSearch, usePdfDelivery, usePermissions, useUrlFilters } from './finance/shared';
import { FlagDisputeDialog, RecordPaymentDialog, ResolveDisputeDialog, ReversePaymentDialog } from './finance/PaymentDialogs';
import { translate, useT } from '@/lib/i18n';

const PAGE_SIZE = 25;
const STATUS_VALUES: Array<PaymentStatus & ('paid' | 'partially_paid' | 'pending' | 'disputed' | 'reversed' | 'adjusted')> = ['paid', 'partially_paid', 'pending', 'disputed', 'reversed', 'adjusted'];
const statusOptions = () => STATUS_VALUES.map((value) => ({ value, label: translate(`status.${value}`) }));

const REVIEW_VALUES: ReviewFilter[] = ['all', 'under_review', 'clear'];
const reviewOptions = () => REVIEW_VALUES.map((value) => ({ value, label: translate(`adminFinance.paymentsPage.review.${value}`) }));
type ReviewFilter = NonNullable<PaymentFilters['review_status']>;

/** Accepts the dashboard's deep-link spellings (`?review=1`, `?review=under_review`, `?review=clear`). */
function normaliseReview(value: string): ReviewFilter {
  if (value === 'under_review' || value === '1' || value === 'true' || value === 'open') return 'under_review';
  if (value === 'clear') return 'clear';
  return 'all';
}

type Dialog =
  | { kind: 'reverse' | 'flag' | 'resolve'; payment: Payment }
  | null;

export default function AdminPayments() {
  const t = useT();
  const perms = usePermissions();
  const { values, set } = useUrlFilters({ q: '', mode: 'all', status: 'all', review: 'all', from: '', to: '', page: '1', record: '', member: '', action: '' });
  const [search, setSearch] = useDebouncedUrlSearch(values.q, (q) => set({ q }));
  const page = Math.max(1, Number(values.page) || 1);
  const review = normaliseReview(values.review);
  const activeCount = [values.q, values.from, values.to].filter(Boolean).length + (values.mode !== 'all' ? 1 : 0) + (values.status !== 'all' ? 1 : 0) + (review !== 'all' ? 1 : 0);
  const clear = () => { set({ q: '', mode: 'all', status: 'all', review: 'all', from: '', to: '' }); setSearch(''); };
  const [recording, setRecording] = useState(false);
  const [dialog, setDialog] = useState<Dialog>(null);
  const pdf = usePdfDelivery();

  const filters: PaymentFilters = {
    search: values.q || undefined,
    mode: values.mode as PaymentMode | 'all',
    status: values.status as PaymentStatus | 'all',
    review_status: review,
    from: values.from || undefined,
    to: values.to || undefined,
  };
  const list = useQuery({
    queryKey: ['payments', 'list', filters, page],
    queryFn: () => api.payments.list({ ...filters, page, page_size: PAGE_SIZE }),
    placeholderData: keepPreviousData,
    enabled: perms.isAdmin,
  });
  const reviewQueue = useQuery({ queryKey: ['payment-review'], queryFn: () => api.payments.reviewQueue(), enabled: perms.isAdmin });
  // Filter-wide totals come from the server with the list (all pages, not just the visible one).
  const totals = list.data?.totals;
  const totalsLoading = list.isPending;

  if (!perms.isAdmin || !perms.manage_payments) {
    return <PermissionDenied description={t('adminFinance.paymentsPage.denied')} backTo="/" />;
  }

  const showRecord = recording || Boolean(values.record) || values.action === 'record';
  const closeRecord = () => { setRecording(false); if (values.record || values.action) set({ record: '', member: '', action: '' }); };

  const rowActions = (p: Payment) => {
    const underReview = p.dispute_status === 'open' || p.status === 'disputed';
    return (
      <div className="flex flex-wrap justify-end gap-1" onClick={(e) => e.stopPropagation()}>
        {p.receipt_no && (
          <>
            <Button size="sm" variant="ghost" aria-label={t('adminFinance.paymentsPage.downloadReceiptOf', { no: p.receipt_no })} loading={pdf.pendingKey === `dl-${p.id}`}
              onClick={() => void pdf.run(`dl-${p.id}`, () => api.payments.receiptPdf(p.id), 'download')}><Download aria-hidden className="size-4" /></Button>
            <Button size="sm" variant="ghost" aria-label={t('adminFinance.paymentsPage.shareReceiptOf', { no: p.receipt_no })} loading={pdf.pendingKey === `sh-${p.id}`}
              onClick={() => void pdf.run(`sh-${p.id}`, () => api.payments.receiptPdf(p.id), 'share', t('adminFinance.payment.receiptTitle'))}><Share2 aria-hidden className="size-4" /></Button>
          </>
        )}
        {underReview ? (
          <Button size="sm" variant="outline" leftIcon={<Scale aria-hidden className="size-4" />} onClick={() => setDialog({ kind: 'resolve', payment: p })}>{t('adminFinance.paymentsPage.resolve')}</Button>
        ) : p.status === 'paid' ? (
          <>
            <Button size="sm" variant="ghost" aria-label={t('adminFinance.payment.flagForReview')} onClick={() => setDialog({ kind: 'flag', payment: p })}><Flag aria-hidden className="size-4" /></Button>
            {perms.reverse_payments && (
              <Button size="sm" variant="ghost" aria-label={t('adminFinance.payment.reversePayment')} onClick={() => setDialog({ kind: 'reverse', payment: p })}><RotateCcw aria-hidden className="size-4" /></Button>
            )}
          </>
        ) : null}
      </div>
    );
  };

  const statusCell = (p: Payment) => (
    <div className="flex flex-col items-start gap-1">
      <StatusChip status={p.status} kind="payment" />
      {p.dispute_status === 'open' && <StatusChip status="in_review" kind="generic" label={t('adminFinance.paymentsPage.underReview')} tone="danger" />}
      {p.dispute_status === 'resolved_upheld' && <span className="text-xs text-muted">{t('adminFinance.paymentsPage.reviewClosedKept')}</span>}
    </div>
  );

  const columns: DataTableColumn<Payment>[] = [
    { id: 'received', header: t('adminFinance.paymentsPage.received'), cell: (p) => <span className="whitespace-nowrap tabular">{formatDateTime(p.received_at)}</span> },
    {
      id: 'member', header: t('adminFinance.labels.member'),
      cell: (p) => (
        <div className="min-w-0">
          <Link to={`/admin/members/${p.member_id}`} onClick={(e) => e.stopPropagation()} className="font-medium text-fg hover:underline">{p.member_name ?? '—'}</Link>
          <div className="text-xs text-muted tabular">{p.member_code}{p.membership_plan_name ? ` · ${p.membership_plan_name}` : ''}</div>
        </div>
      ),
    },
    { id: 'mode', header: t('adminFinance.payment.mode'), hideBelow: 'md', cell: (p) => <Chip tone="neutral">{PAYMENT_MODE_LABEL[p.mode]}</Chip> },
    { id: 'reference', header: t('adminFinance.paymentsPage.reference'), hideBelow: 'xl', cell: (p) => <span className="tabular text-muted">{p.reference ?? '—'}</span> },
    { id: 'receipt', header: t('adminFinance.paymentsPage.receipt'), hideBelow: 'lg', cell: (p) => <span className="tabular">{p.receipt_no ?? '—'}</span> },
    { id: 'by', header: t('adminFinance.paymentsPage.recordedBy'), hideBelow: 'xl', cell: (p) => <span className="text-muted">{p.recorded_by_name ?? '—'}</span> },
    { id: 'status', header: t('adminFinance.labels.status'), cell: statusCell },
    { id: 'amount', header: t('adminFinance.labels.amount'), numeric: true, cell: (p) => <span className={p.status === 'reversed' ? 'tabular text-muted line-through' : 'tabular font-semibold'}>{formatINR(p.amount_minor)}</span> },
    { id: 'actions', header: <span className="sr-only">{t('common.actions')}</span>, align: 'right', cell: rowActions },
  ];

  const reviewItems: PaymentReviewItem[] = reviewQueue.data ?? [];
  const collected = totals?.paid_minor ?? 0;
  const reversed = totals?.reversed_minor ?? 0;
  const underReview = totals?.under_review_count ?? 0;
  const pending = (v: string) => (totalsLoading ? '…' : v);

  return (
    <div className="space-y-5">
      <PageHeader
        title={t('adminFinance.paymentsPage.title')}
        description={t('adminFinance.paymentsPage.description')}
        actions={<div className="flex flex-wrap gap-2"><Link to="/admin/payments/upi" className={buttonStyles({ variant: 'secondary' })}>{t('adminFinance.paymentsPage.upiVerification')}</Link><GradientButton onClick={() => setRecording(true)} className="min-h-11 w-auto px-5 text-sm [&>svg]:size-4"><Plus aria-hidden /> {t('adminFinance.labels.recordPayment')}</GradientButton></div>}
      />

      <TotalsStrip
        items={[
          { label: t('adminFinance.paymentsPage.collected'), value: pending(formatINR(collected)), tone: 'positive', icon: <IndianRupee /> },
          { label: t('adminFinance.paymentsPage.payments'), value: pending(String(totals?.count ?? list.data?.total ?? 0)), icon: <Hash /> },
          { label: t('adminFinance.paymentsPage.reversed'), value: pending(formatINR(reversed)), tone: reversed > 0 ? 'warn' : 'default', icon: <Undo2 /> },
          {
            label: t('adminFinance.paymentsPage.underReview'),
            value: underReview > 0 && review !== 'under_review' ? (
              <button type="button" className="focus-ring inline-flex min-h-11 min-w-11 items-center rounded hover:underline" onClick={() => set({ review: 'under_review' })} aria-label={t('adminFinance.paymentsPage.showUnderReview', { count: underReview })}>{underReview}</button>
            ) : pending(String(underReview)),
            tone: underReview > 0 ? 'danger' : 'default',
            icon: <AlertTriangle />,
          },
        ]}
      />

      {reviewItems.length > 0 && (
        <Card as="section" aria-labelledby="review-heading">
          <SectionHeader as="h2" title={<span id="review-heading">{t('adminFinance.paymentsPage.needsReview')}</span>} description={t('adminFinance.paymentsPage.needsReviewHint')} />
          <ul className="divide-y divide-line">
            {reviewItems.map((p) => (
              <li key={p.id} className="flex flex-col gap-2 py-3 sm:flex-row sm:items-center sm:justify-between">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-medium text-fg">{p.member_name}</span>
                    <StatusChip status={p.review_kind} kind="payment" />
                    <span className="tabular font-semibold">{formatINR(p.amount_minor)}</span>
                  </div>
                  <p className="mt-0.5 text-xs text-muted tabular">
                    {p.receipt_no ?? '—'} · {formatDate(p.received_at)} · {t('adminFinance.paymentsPage.balanceNow', { amount: formatINR(p.invoice_balance_minor) })}
                  </p>
                  {(p.dispute_reason || p.reversal_reason) && <p className="mt-1 text-sm text-muted">{p.dispute_reason ?? p.reversal_reason}</p>}
                </div>
                <div className="flex shrink-0 gap-2">
                  {p.review_kind === 'disputed' ? (
                    <Button size="sm" onClick={() => setDialog({ kind: 'resolve', payment: p })}>{t('adminFinance.paymentsPage.resolve')}</Button>
                  ) : (
                    <Link to={`/admin/members/${p.member_id}`} className="focus-ring inline-flex min-h-11 items-center rounded-full px-2 text-sm font-semibold text-info-fg hover:underline">{t('adminFinance.labels.openMember')}</Link>
                  )}
                </div>
              </li>
            ))}
          </ul>
        </Card>
      )}

      <FilterBar
        search={{ value: search, onChange: setSearch, placeholder: t('adminFinance.paymentsPage.searchPlaceholder'), label: t('adminFinance.paymentsPage.searchLabel') }}
        activeCount={activeCount}
        onClear={clear}
      >
        <Select aria-label={t('adminFinance.payment.paymentMode')} value={values.mode} onChange={(e) => set({ mode: e.target.value })} className="sm:w-40"
          options={[{ value: 'all', label: t('adminFinance.paymentsPage.allModes') }, ...PAYMENT_MODE_OPTIONS]} />
        <Select aria-label={t('adminFinance.paymentsPage.statusLabel')} value={values.status} onChange={(e) => set({ status: e.target.value })} className="sm:w-40"
          options={[{ value: 'all', label: t('adminFinance.labels.allStatuses') }, ...statusOptions()]} />
        <Select aria-label={t('adminFinance.paymentsPage.reviewLabel')} value={review} onChange={(e) => set({ review: e.target.value })} className="sm:w-44"
          options={reviewOptions()} />
        <DateInput aria-label={t('adminFinance.paymentsPage.receivedFrom')} value={values.from} max={values.to || undefined} onChange={(e) => set({ from: e.target.value })} className="sm:w-40" />
        <DateInput aria-label={t('adminFinance.paymentsPage.receivedTo')} value={values.to} min={values.from || undefined} onChange={(e) => set({ to: e.target.value })} className="sm:w-40" />
      </FilterBar>

      <DataTable
        caption={t('adminFinance.paymentsPage.caption')}
        columns={columns}
        rows={list.data?.rows}
        getRowId={(p) => p.id}
        loading={list.isPending}
        error={list.error}
        onRetry={() => void list.refetch()}
        emptyTitle={t(activeCount ? 'adminFinance.paymentsPage.emptyFiltered' : 'adminFinance.paymentsPage.emptyTitle')}
        emptyDescription={t(activeCount ? 'adminFinance.paymentsPage.emptyFilteredHint' : 'adminFinance.paymentsPage.emptyHint')}
        emptyAction={activeCount ? <Button variant="secondary" onClick={clear}>{t('common.clearFilters')}</Button> : <Button onClick={() => setRecording(true)}>{t('adminFinance.labels.recordPayment')}</Button>}
        pagination={{ page, pageSize: PAGE_SIZE, total: list.data?.total ?? 0, onPageChange: (p) => set({ page: String(p) }) }}
        renderMobileRow={(p) => (
          <div className="py-1">
            <ListItem
              title={p.member_name ?? '—'}
              subtitle={<span className="tabular">{formatDate(p.received_at)} · {PAYMENT_MODE_LABEL[p.mode]} · {p.receipt_no ?? '—'}</span>}
              trailing={<div className="flex flex-col items-end gap-1"><span className="tabular font-semibold">{formatINR(p.amount_minor)}</span>{statusCell(p)}</div>}
            />
            {rowActions(p)}
          </div>
        )}
      />

      {showRecord && <RecordPaymentDialog onClose={closeRecord} membershipId={values.record || undefined} memberCode={values.member || undefined} />}
      {dialog?.kind === 'reverse' && <ReversePaymentDialog payment={dialog.payment} onClose={() => setDialog(null)} />}
      {dialog?.kind === 'flag' && <FlagDisputeDialog payment={dialog.payment} onClose={() => setDialog(null)} />}
      {dialog?.kind === 'resolve' && <ResolveDisputeDialog payment={dialog.payment} canReverse={perms.reverse_payments} onClose={() => setDialog(null)} />}
    </div>
  );
}
