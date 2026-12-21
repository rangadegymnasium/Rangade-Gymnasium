import { useState } from 'react';
import { Link } from 'react-router-dom';
import { keepPreviousData, useMutation, useQuery } from '@tanstack/react-query';
import { Download, Flag, Plus, Receipt, RotateCcw, Share2 } from 'lucide-react';
import { api } from '@/lib/api/client';
import { useAuth } from '@/app/auth-context';
import { userMessageForError } from '@/lib/api/errors';
import { formatINR } from '@/lib/money';
import { formatDate, formatDateTime } from '@/lib/dates';
import { T, useT } from '@/lib/i18n';
import { GradientButton } from '@/components/member-ui';
import {
  Button,
  ConfirmDialog,
  DataTable,
  DescriptionList,
  Dialog,
  IconButton,
  MetricCard,
  Notice,
  StatusChip,
  toast,
  type DataTableColumn,
} from '@/components/ui';
import type { Invoice, MemberDetail, Payment } from '@/types/domain';
import { PaymentForm, type PaymentSubmit } from './billing-forms';
import { useInvalidateMember } from './detail-memberships';
import { PAYMENT_MODE_KEY, downloadBlob, paymentModeLabel, shareOrDownload } from './shared';
import { ShareInvoiceWhatsappButton } from '@/components/whatsapp/share-invoice-whatsapp';

const PAGE_SIZE = 20;

export function PaymentsTab({ member }: { member: MemberDetail }) {
  const t = useT();
  const { user } = useAuth();
  const [page, setPage] = useState(1);
  const payments = useQuery({
    queryKey: ['payments', { member_id: member.id, page, page_size: PAGE_SIZE }],
    queryFn: () => api.payments.list({ member_id: member.id, status: 'all', page, page_size: PAGE_SIZE }),
    placeholderData: keepPreviousData,
  });
  const totals = payments.data?.totals;
  const invalidate = useInvalidateMember(member.id);
  const [recordOpen, setRecordOpen] = useState(false);
  const [reverseTarget, setReverseTarget] = useState<Payment | null>(null);
  const [disputeTarget, setDisputeTarget] = useState<Payment | null>(null);
  const canRecord = Boolean(user) && user?.permissions.manage_payments !== false;
  const canReverse = Boolean(user) && user?.permissions.reverse_payments !== false;

  // Payable invoice: the newest issued invoice with a balance.
  const payable = member.invoices.find((inv) => inv.balance_minor > 0 && inv.status === 'finalised') ?? null;

  const receipt = useMutation({
    meta: { silentError: true },
    mutationFn: async (p: Payment) => {
      const file = await api.payments.receiptPdf(p.id);
      downloadBlob(file.blob, file.filename);
    },
    onError: (e) => toast.error(t('adminMembers.payments.receiptFailed'), { description: userMessageForError(e) }),
  });

  const record = useMutation({
    meta: { silentError: true },
    mutationFn: (v: PaymentSubmit) => api.payments.record({ member_id: member.id, membership_id: payable!.membership_id, invoice_id: payable!.id, ...v }),
    onSuccess: (p) => {
      invalidate();
      toast.success(t('adminMembers.payments.recorded'), p.receipt_no ? { description: t('adminMembers.payments.receiptNo', { number: p.receipt_no }) } : undefined);
      setRecordOpen(false);
    },
  });

  const columns: DataTableColumn<Payment>[] = [
    { id: 'date', header: t('adminMembers.payments.columns.received'), sortable: true, sortValue: (p) => p.received_at, cell: (p) => <span className="tabular whitespace-nowrap">{formatDateTime(p.received_at)}</span> },
    { id: 'receipt', header: t('adminMembers.payments.columns.receipt'), hideBelow: 'md', cell: (p) => <span className="tabular">{p.receipt_no ?? '—'}</span> },
    { id: 'mode', header: t('adminMembers.payments.columns.mode'), cell: (p) => <span>{p.mode in PAYMENT_MODE_KEY ? t(PAYMENT_MODE_KEY[p.mode]) : paymentModeLabel(p.mode)}{p.reference ? <span className="block text-xs tabular text-muted">{p.reference}</span> : null}</span> },
    { id: 'amount', header: t('adminMembers.payments.columns.amount'), numeric: true, sortable: true, sortValue: (p) => p.amount_minor, cell: (p) => <span className="font-semibold">{formatINR(p.amount_minor)}</span> },
    { id: 'status', header: t('adminMembers.payments.columns.status'), cell: (p) => (
      <span className="flex flex-col items-start gap-1">
        <StatusChip status={p.status} kind="payment" />
        {p.dispute_status === 'open' && <StatusChip status="in_review" kind="generic" label={t('adminMembers.payments.underReview')} tone="danger" />}
        {p.reversal_reason && <span className="max-w-[14rem] truncate text-xs text-muted" title={p.reversal_reason}>{p.reversal_reason}</span>}
      </span>
    ) },
    {
      id: 'actions',
      header: <span className="sr-only">{t('adminMembers.payments.columns.actions')}</span>,
      align: 'right',
      cell: (p) => (
        <span className="inline-flex gap-1">
          {p.receipt_no && <IconButton size="sm" label={t('adminMembers.payments.downloadReceipt', { number: p.receipt_no })} icon={<Receipt aria-hidden className="size-4" />} loading={receipt.isPending && receipt.variables?.id === p.id} onClick={() => receipt.mutate(p)} />}
          {canReverse && p.status === 'paid' && (
            <>
              {p.dispute_status !== 'open' && <IconButton size="sm" label={t('adminMembers.payments.flagDisputed')} icon={<Flag aria-hidden className="size-4" />} onClick={() => setDisputeTarget(p)} />}
              <IconButton size="sm" label={t('adminMembers.payments.reverse')} icon={<RotateCcw aria-hidden className="size-4" />} onClick={() => setReverseTarget(p)} />
            </>
          )}
        </span>
      ),
    },
  ];

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <MetricCard label={t('adminMembers.payments.totalPaid')} value={formatINR(totals?.paid_minor ?? member.total_paid_minor)} tone="positive" hint={totals ? t('adminMembers.payments.recordCount', { count: totals.count }) : undefined} loading={payments.isPending} />
        <MetricCard label={t('adminMembers.payments.outstanding')} value={formatINR(member.outstanding_minor)} tone={member.outstanding_minor > 0 ? 'danger' : 'default'} />
        <MetricCard
          label={t('adminMembers.payments.reversedOrReview')}
          value={formatINR(totals?.reversed_minor ?? 0)}
          tone={(totals?.under_review_count ?? 0) > 0 ? 'danger' : 'default'}
          hint={totals ? (totals.under_review_count > 0 ? t('adminMembers.payments.underReviewCount', { count: totals.under_review_count }) : t('adminMembers.payments.noneUnderReview')) : undefined}
          loading={payments.isPending}
        />
        <div className="col-span-2 flex items-center justify-center rounded-card border border-dashed border-line p-4 lg:col-span-1">
          {canRecord ? (
            <GradientButton disabled={!payable} onClick={() => setRecordOpen(true)} className="min-h-11 w-auto px-5 text-sm [&>svg]:size-4">
              <Plus aria-hidden /> {payable ? t('adminMembers.payments.record') : t('adminMembers.payments.nothingToPay')}
            </GradientButton>
          ) : (
            <p className="text-center text-sm text-muted">{t('adminMembers.payments.cannotRecord')}</p>
          )}
        </div>
      </div>

      <DataTable
        caption={t('adminMembers.payments.caption')}
        columns={columns}
        rows={payments.data?.rows}
        getRowId={(p) => p.id}
        loading={payments.isPending}
        error={payments.error}
        onRetry={() => void payments.refetch()}
        defaultSort={{ id: 'date', direction: 'desc' }}
        pagination={{ page, pageSize: PAGE_SIZE, total: payments.data?.total ?? 0, onPageChange: setPage }}
        emptyTitle={t('adminMembers.payments.empty')}
        dense
      />

      <Dialog
        open={recordOpen}
        onOpenChange={setRecordOpen}
        dismissible={!record.isPending}
        title={t('adminMembers.payments.record')}
        description={payable ? t('adminMembers.payments.invoiceBalance', { number: payable.invoice_no, amount: formatINR(payable.balance_minor) }) : undefined}
        footer={
          <>
            <Button variant="secondary" onClick={() => setRecordOpen(false)} disabled={record.isPending}>{t('common.cancel')}</Button>
            <Button type="submit" form="member-pay" loading={record.isPending} loadingText={t('adminMembers.payments.recording')}>{t('adminMembers.payments.record')}</Button>
          </>
        }
      >
        {payable && (
          <div className="space-y-3 pb-2">
            <PaymentForm formId="member-pay" balanceMinor={payable.balance_minor} onSubmit={(v) => record.mutate(v)} />
            {record.isError && <Notice tone="danger">{userMessageForError(record.error)}</Notice>}
          </div>
        )}
      </Dialog>

      <ConfirmDialog
        open={Boolean(reverseTarget)}
        onOpenChange={(o) => !o && setReverseTarget(null)}
        destructive
        title={t('adminMembers.payments.reverseTitle')}
        description={t('adminMembers.payments.reverseDescription')}
        confirmLabel={t('adminMembers.payments.reverse')}
        reasonLabel={t('adminMembers.payments.reverseReason')}
        onConfirm={async (reason) => {
          try {
            await api.payments.reverse(reverseTarget!.id, reason);
            invalidate();
            toast.success(t('adminMembers.payments.reversed'));
          } catch (e) {
            toast.error(t('adminMembers.payments.reverseFailed'), { description: userMessageForError(e) });
            throw e;
          }
        }}
      >
        {reverseTarget && (
          <DescriptionList columns={2} items={[{ label: t('adminMembers.payments.amount'), value: <span className="tabular">{formatINR(reverseTarget.amount_minor)}</span> }, { label: t('adminMembers.payments.receipt'), value: reverseTarget.receipt_no ?? '—' }]} />
        )}
      </ConfirmDialog>

      <ConfirmDialog
        open={Boolean(disputeTarget)}
        onOpenChange={(o) => !o && setDisputeTarget(null)}
        title={t('adminMembers.payments.disputeTitle')}
        description={t('adminMembers.payments.disputeDescription')}
        confirmLabel={t('adminMembers.payments.flagDisputed')}
        requireReason
        onConfirm={async (reason) => {
          try {
            await api.payments.flagDispute(disputeTarget!.id, reason);
            invalidate();
            toast.success(t('adminMembers.payments.flagged'));
          } catch (e) {
            toast.error(t('adminMembers.payments.flagFailed'), { description: userMessageForError(e) });
            throw e;
          }
        }}
      />
    </div>
  );
}

export function InvoicesTab({ member }: { member: MemberDetail }) {
  const t = useT();
  const [page, setPage] = useState(1);
  const invoices = useQuery({
    queryKey: ['invoices', { member_id: member.id, page, page_size: PAGE_SIZE }],
    queryFn: () => api.invoices.list({ member_id: member.id, status: 'all', page, page_size: PAGE_SIZE }),
    placeholderData: keepPreviousData,
  });
  const totals = invoices.data?.totals;
  const pdf = useMutation({
    meta: { silentError: true },
    mutationFn: async ({ invoice, share }: { invoice: Invoice; share: boolean }) => {
      const file = await api.invoices.pdf(invoice.id);
      if (share) return shareOrDownload(file.blob, file.filename, t('adminMembers.invoices.pdfTitle', { number: invoice.invoice_no }));
      downloadBlob(file.blob, file.filename);
      return 'downloaded' as const;
    },
    onError: (e) => toast.error(t('adminMembers.invoices.pdfFailed'), { description: userMessageForError(e) }),
  });

  const columns: DataTableColumn<Invoice>[] = [
    { id: 'no', header: t('adminMembers.invoices.columns.invoice'), cell: (i) => <span className="font-semibold tabular">{i.invoice_no}</span> },
    { id: 'date', header: t('adminMembers.invoices.columns.date'), sortable: true, sortValue: (i) => i.invoice_date, cell: (i) => <span className="tabular">{formatDate(i.invoice_date)}</span> },
    { id: 'period', header: t('adminMembers.invoices.columns.period'), hideBelow: 'lg', cell: (i) => <span className="tabular whitespace-nowrap">{formatDate(i.service_period_start)} – {formatDate(i.service_period_end)}</span> },
    { id: 'total', header: t('adminMembers.invoices.columns.total'), numeric: true, cell: (i) => formatINR(i.total_minor) },
    { id: 'balance', header: t('adminMembers.invoices.columns.balance'), numeric: true, hideBelow: 'md', cell: (i) => <span className={i.balance_minor > 0 ? 'font-semibold text-danger-fg' : 'text-muted'}>{formatINR(i.balance_minor)}</span> },
    { id: 'status', header: t('adminMembers.invoices.columns.status'), cell: (i) => <StatusChip status={i.status} kind="invoice" /> },
    {
      id: 'actions',
      header: <span className="sr-only">{t('adminMembers.invoices.columns.actions')}</span>,
      align: 'right',
      cell: (i) => (
        <span className="inline-flex gap-1">
          <IconButton size="sm" label={t('adminMembers.invoices.download', { number: i.invoice_no })} icon={<Download aria-hidden className="size-4" />} loading={pdf.isPending && pdf.variables?.invoice.id === i.id && !pdf.variables.share} onClick={() => pdf.mutate({ invoice: i, share: false })} />
          <IconButton size="sm" label={t('adminMembers.invoices.share', { number: i.invoice_no })} icon={<Share2 aria-hidden className="size-4" />} loading={pdf.isPending && pdf.variables?.invoice.id === i.id && pdf.variables.share} onClick={() => pdf.mutate({ invoice: i, share: true })} />
          <ShareInvoiceWhatsappButton invoiceId={i.id} invoiceNo={i.invoice_no} status={i.status} compact />
        </span>
      ),
    },
  ];

  return (
    <div className="space-y-3">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <MetricCard label={t('adminMembers.invoices.billed')} value={formatINR(totals?.total_minor ?? 0)} hint={totals ? `${t('adminMembers.invoices.invoiceCount', { count: totals.count })}${totals.cancelled_count ? ` · ${t('adminMembers.invoices.cancelledCount', { count: totals.cancelled_count })}` : ''}` : undefined} loading={invoices.isPending} />
        <MetricCard label={t('adminMembers.invoices.paid')} value={formatINR(totals?.paid_minor ?? 0)} tone="positive" loading={invoices.isPending} />
        <MetricCard label={t('adminMembers.invoices.balance')} value={formatINR(totals?.balance_minor ?? 0)} tone={(totals?.balance_minor ?? 0) > 0 ? 'danger' : 'default'} loading={invoices.isPending} />
        <MetricCard label={t('adminMembers.invoices.creditNotes')} value={formatINR(totals?.credit_minor ?? 0)} tone="info" loading={invoices.isPending} />
      </div>
      <p className="text-sm text-muted">
        <T k="adminMembers.invoices.neverEdited" values={{ link: <Link className="font-semibold text-info-fg hover:underline" to={`/admin/invoices?q=${encodeURIComponent(member.member_code)}`}>{t('adminMembers.invoices.register')}</Link> }} />
      </p>
      <DataTable
        caption={t('adminMembers.invoices.caption')}
        columns={columns}
        rows={invoices.data?.rows}
        getRowId={(i) => i.id}
        loading={invoices.isPending}
        error={invoices.error}
        onRetry={() => void invoices.refetch()}
        defaultSort={{ id: 'date', direction: 'desc' }}
        pagination={{ page, pageSize: PAGE_SIZE, total: invoices.data?.total ?? 0, onPageChange: setPage }}
        emptyTitle={t('adminMembers.invoices.empty')}
        dense
      />
    </div>
  );
}
