import { useState } from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { Download, Flag, Plus, RotateCcw, Scale, Share2 } from 'lucide-react';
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

const PAGE_SIZE = 25;
const STATUS_OPTIONS: Array<{ value: PaymentStatus; label: string }> = [
  { value: 'paid', label: 'Paid' },
  { value: 'partially_paid', label: 'Part paid' },
  { value: 'pending', label: 'Pending' },
  { value: 'disputed', label: 'Disputed' },
  { value: 'reversed', label: 'Reversed' },
  { value: 'adjusted', label: 'Adjusted' },
];

const REVIEW_OPTIONS: Array<{ value: ReviewFilter; label: string }> = [
  { value: 'all', label: 'Any review state' },
  { value: 'under_review', label: 'Under review' },
  { value: 'clear', label: 'Not under review' },
];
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
    return <PermissionDenied description="Payments are managed by the gym administrator." backTo="/" />;
  }

  const showRecord = recording || Boolean(values.record) || values.action === 'record';
  const closeRecord = () => { setRecording(false); if (values.record || values.action) set({ record: '', member: '', action: '' }); };

  const rowActions = (p: Payment) => {
    const underReview = p.dispute_status === 'open' || p.status === 'disputed';
    return (
      <div className="flex flex-wrap justify-end gap-1" onClick={(e) => e.stopPropagation()}>
        {p.receipt_no && (
          <>
            <Button size="sm" variant="ghost" aria-label={`Download receipt ${p.receipt_no}`} loading={pdf.pendingKey === `dl-${p.id}`}
              onClick={() => void pdf.run(`dl-${p.id}`, () => api.payments.receiptPdf(p.id), 'download')}><Download aria-hidden className="size-4" /></Button>
            <Button size="sm" variant="ghost" aria-label={`Share receipt ${p.receipt_no}`} loading={pdf.pendingKey === `sh-${p.id}`}
              onClick={() => void pdf.run(`sh-${p.id}`, () => api.payments.receiptPdf(p.id), 'share', 'Payment receipt')}><Share2 aria-hidden className="size-4" /></Button>
          </>
        )}
        {underReview ? (
          <Button size="sm" variant="outline" leftIcon={<Scale aria-hidden className="size-4" />} onClick={() => setDialog({ kind: 'resolve', payment: p })}>Resolve</Button>
        ) : p.status === 'paid' ? (
          <>
            <Button size="sm" variant="ghost" aria-label="Flag for review" onClick={() => setDialog({ kind: 'flag', payment: p })}><Flag aria-hidden className="size-4" /></Button>
            {perms.reverse_payments && (
              <Button size="sm" variant="ghost" aria-label="Reverse payment" onClick={() => setDialog({ kind: 'reverse', payment: p })}><RotateCcw aria-hidden className="size-4" /></Button>
            )}
          </>
        ) : null}
      </div>
    );
  };

  const statusCell = (p: Payment) => (
    <div className="flex flex-col items-start gap-1">
      <StatusChip status={p.status} kind="payment" />
      {p.dispute_status === 'open' && <StatusChip status="in_review" kind="generic" label="Under review" tone="danger" />}
      {p.dispute_status === 'resolved_upheld' && <span className="text-xs text-muted">Review closed · kept</span>}
    </div>
  );

  const columns: DataTableColumn<Payment>[] = [
    { id: 'received', header: 'Received', cell: (p) => <span className="whitespace-nowrap tabular">{formatDateTime(p.received_at)}</span> },
    {
      id: 'member', header: 'Member',
      cell: (p) => (
        <div className="min-w-0">
          <Link to={`/admin/members/${p.member_id}`} onClick={(e) => e.stopPropagation()} className="font-medium text-fg hover:underline">{p.member_name ?? '—'}</Link>
          <div className="text-xs text-muted tabular">{p.member_code}{p.membership_plan_name ? ` · ${p.membership_plan_name}` : ''}</div>
        </div>
      ),
    },
    { id: 'mode', header: 'Mode', hideBelow: 'md', cell: (p) => <Chip tone="neutral">{PAYMENT_MODE_LABEL[p.mode]}</Chip> },
    { id: 'reference', header: 'Reference', hideBelow: 'xl', cell: (p) => <span className="tabular text-muted">{p.reference ?? '—'}</span> },
    { id: 'receipt', header: 'Receipt', hideBelow: 'lg', cell: (p) => <span className="tabular">{p.receipt_no ?? '—'}</span> },
    { id: 'by', header: 'Recorded by', hideBelow: 'xl', cell: (p) => <span className="text-muted">{p.recorded_by_name ?? '—'}</span> },
    { id: 'status', header: 'Status', cell: statusCell },
    { id: 'amount', header: 'Amount', numeric: true, cell: (p) => <span className={p.status === 'reversed' ? 'tabular text-muted line-through' : 'tabular font-semibold'}>{formatINR(p.amount_minor)}</span> },
    { id: 'actions', header: <span className="sr-only">Actions</span>, align: 'right', cell: rowActions },
  ];

  const reviewItems: PaymentReviewItem[] = reviewQueue.data ?? [];
  const collected = totals?.paid_minor ?? 0;
  const reversed = totals?.reversed_minor ?? 0;
  const underReview = totals?.under_review_count ?? 0;
  const pending = (v: string) => (totalsLoading ? '…' : v);

  return (
    <div className="space-y-5">
      <PageHeader
        title="Payments"
        description="Record payments received at the desk, share receipts and review disputes"
        actions={<div className="flex flex-wrap gap-2"><Link to="/admin/payments/upi" className={buttonStyles({ variant: 'secondary' })}>UPI verification</Link><Button leftIcon={<Plus aria-hidden className="size-4" />} onClick={() => setRecording(true)}>Record payment</Button></div>}
      />

      <TotalsStrip
        items={[
          { label: 'Collected', value: pending(formatINR(collected)), tone: 'positive' },
          { label: 'Payments', value: pending(String(totals?.count ?? list.data?.total ?? 0)) },
          { label: 'Reversed', value: pending(formatINR(reversed)), tone: reversed > 0 ? 'warn' : 'default' },
          {
            label: 'Under review',
            value: underReview > 0 && review !== 'under_review' ? (
              <button type="button" className="focus-ring inline-flex min-h-11 min-w-11 items-center rounded hover:underline" onClick={() => set({ review: 'under_review' })} aria-label={`Show ${underReview} payments under review`}>{underReview}</button>
            ) : pending(String(underReview)),
            tone: underReview > 0 ? 'danger' : 'default',
          },
        ]}
      />

      {reviewItems.length > 0 && (
        <Card as="section" aria-labelledby="review-heading">
          <SectionHeader as="h2" title={<span id="review-heading">Needs your review</span>} description="Disputed payments and recent reversals that left a balance. Membership status is never changed automatically." />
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
                    {p.receipt_no ?? '—'} · {formatDate(p.received_at)} · balance now {formatINR(p.invoice_balance_minor)}
                  </p>
                  {(p.dispute_reason || p.reversal_reason) && <p className="mt-1 text-sm text-muted">{p.dispute_reason ?? p.reversal_reason}</p>}
                </div>
                <div className="flex shrink-0 gap-2">
                  {p.review_kind === 'disputed' ? (
                    <Button size="sm" onClick={() => setDialog({ kind: 'resolve', payment: p })}>Resolve</Button>
                  ) : (
                    <Link to={`/admin/members/${p.member_id}`} className="text-sm font-semibold text-info-fg hover:underline">Open member</Link>
                  )}
                </div>
              </li>
            ))}
          </ul>
        </Card>
      )}

      <FilterBar
        search={{ value: search, onChange: setSearch, placeholder: 'Member, mobile, receipt or reference', label: 'Search payments' }}
        activeCount={activeCount}
        onClear={clear}
      >
        <Select aria-label="Payment mode" value={values.mode} onChange={(e) => set({ mode: e.target.value })} className="sm:w-40"
          options={[{ value: 'all', label: 'All modes' }, ...PAYMENT_MODE_OPTIONS]} />
        <Select aria-label="Payment status" value={values.status} onChange={(e) => set({ status: e.target.value })} className="sm:w-40"
          options={[{ value: 'all', label: 'All statuses' }, ...STATUS_OPTIONS]} />
        <Select aria-label="Review state" value={review} onChange={(e) => set({ review: e.target.value })} className="sm:w-44"
          options={REVIEW_OPTIONS} />
        <DateInput aria-label="Received from" value={values.from} max={values.to || undefined} onChange={(e) => set({ from: e.target.value })} className="sm:w-40" />
        <DateInput aria-label="Received to" value={values.to} min={values.from || undefined} onChange={(e) => set({ to: e.target.value })} className="sm:w-40" />
      </FilterBar>

      <DataTable
        caption="Payment history"
        columns={columns}
        rows={list.data?.rows}
        getRowId={(p) => p.id}
        loading={list.isPending}
        error={list.error}
        onRetry={() => void list.refetch()}
        emptyTitle={activeCount ? 'No payments match these filters' : 'No payments recorded yet'}
        emptyDescription={activeCount ? 'Try clearing the filters or widening the dates.' : 'Payments you record appear here with their receipts.'}
        emptyAction={activeCount ? <Button variant="secondary" onClick={clear}>Clear filters</Button> : <Button onClick={() => setRecording(true)}>Record payment</Button>}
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
