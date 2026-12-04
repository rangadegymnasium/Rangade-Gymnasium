import { useState } from 'react';
import { Link } from 'react-router-dom';
import { keepPreviousData, useMutation, useQuery } from '@tanstack/react-query';
import { Download, Flag, Plus, Receipt, RotateCcw, Share2 } from 'lucide-react';
import { api } from '@/lib/api/client';
import { useAuth } from '@/app/auth-context';
import { userMessageForError } from '@/lib/api/errors';
import { formatINR } from '@/lib/money';
import { formatDate, formatDateTime } from '@/lib/dates';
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
import { downloadBlob, paymentModeLabel, shareOrDownload } from './shared';
import { ShareInvoiceWhatsappButton } from '@/components/whatsapp/share-invoice-whatsapp';

const PAGE_SIZE = 20;

export function PaymentsTab({ member }: { member: MemberDetail }) {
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
  const canRecord = Boolean(user?.permissions.manage_payments);
  const canReverse = Boolean(user?.permissions.reverse_payments);

  // Payable invoice: the newest issued invoice with a balance.
  const payable = member.invoices.find((inv) => inv.balance_minor > 0 && inv.status === 'finalised') ?? null;

  const receipt = useMutation({
    meta: { silentError: true },
    mutationFn: async (p: Payment) => {
      const file = await api.payments.receiptPdf(p.id);
      downloadBlob(file.blob, file.filename);
    },
    onError: (e) => toast.error('Couldn’t create the receipt', { description: userMessageForError(e) }),
  });

  const record = useMutation({
    meta: { silentError: true },
    mutationFn: (v: PaymentSubmit) => api.payments.record({ member_id: member.id, membership_id: payable!.membership_id, invoice_id: payable!.id, ...v }),
    onSuccess: (p) => {
      invalidate();
      toast.success('Payment recorded', p.receipt_no ? { description: `Receipt ${p.receipt_no}` } : undefined);
      setRecordOpen(false);
    },
  });

  const columns: DataTableColumn<Payment>[] = [
    { id: 'date', header: 'Received', sortable: true, sortValue: (p) => p.received_at, cell: (p) => <span className="tabular whitespace-nowrap">{formatDateTime(p.received_at)}</span> },
    { id: 'receipt', header: 'Receipt', hideBelow: 'md', cell: (p) => <span className="tabular">{p.receipt_no ?? '—'}</span> },
    { id: 'mode', header: 'Mode', cell: (p) => <span>{paymentModeLabel(p.mode)}{p.reference ? <span className="block text-xs tabular text-muted">{p.reference}</span> : null}</span> },
    { id: 'amount', header: 'Amount', numeric: true, sortable: true, sortValue: (p) => p.amount_minor, cell: (p) => <span className="font-semibold">{formatINR(p.amount_minor)}</span> },
    { id: 'status', header: 'Status', cell: (p) => (
      <span className="flex flex-col items-start gap-1">
        <StatusChip status={p.status} kind="payment" />
        {p.dispute_status === 'open' && <StatusChip status="in_review" kind="generic" label="Under review" tone="danger" />}
        {p.reversal_reason && <span className="max-w-[14rem] truncate text-xs text-muted" title={p.reversal_reason}>{p.reversal_reason}</span>}
      </span>
    ) },
    {
      id: 'actions',
      header: <span className="sr-only">Actions</span>,
      align: 'right',
      cell: (p) => (
        <span className="inline-flex gap-1">
          {p.receipt_no && <IconButton size="sm" label={`Download receipt ${p.receipt_no}`} icon={<Receipt aria-hidden className="size-4" />} loading={receipt.isPending && receipt.variables?.id === p.id} onClick={() => receipt.mutate(p)} />}
          {canReverse && p.status === 'paid' && (
            <>
              {p.dispute_status !== 'open' && <IconButton size="sm" label="Flag as disputed" icon={<Flag aria-hidden className="size-4" />} onClick={() => setDisputeTarget(p)} />}
              <IconButton size="sm" label="Reverse payment" icon={<RotateCcw aria-hidden className="size-4" />} onClick={() => setReverseTarget(p)} />
            </>
          )}
        </span>
      ),
    },
  ];

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <MetricCard label="Total paid" value={formatINR(totals?.paid_minor ?? member.total_paid_minor)} tone="positive" hint={totals ? `${totals.count} payment records` : undefined} loading={payments.isPending} />
        <MetricCard label="Outstanding" value={formatINR(member.outstanding_minor)} tone={member.outstanding_minor > 0 ? 'danger' : 'default'} />
        <MetricCard
          label="Reversed / under review"
          value={formatINR(totals?.reversed_minor ?? 0)}
          tone={(totals?.under_review_count ?? 0) > 0 ? 'danger' : 'default'}
          hint={totals ? (totals.under_review_count > 0 ? `${totals.under_review_count} under review` : 'None under review') : undefined}
          loading={payments.isPending}
        />
        <div className="col-span-2 flex items-center justify-center rounded-card border border-dashed border-line p-4 lg:col-span-1">
          {canRecord ? (
            <Button leftIcon={<Plus aria-hidden className="size-4" />} disabled={!payable} onClick={() => setRecordOpen(true)}>
              {payable ? 'Record payment' : 'Nothing to pay'}
            </Button>
          ) : (
            <p className="text-center text-sm text-muted">Your role cannot record payments.</p>
          )}
        </div>
      </div>

      <DataTable
        caption="Payment history"
        columns={columns}
        rows={payments.data?.rows}
        getRowId={(p) => p.id}
        loading={payments.isPending}
        error={payments.error}
        onRetry={() => void payments.refetch()}
        defaultSort={{ id: 'date', direction: 'desc' }}
        pagination={{ page, pageSize: PAGE_SIZE, total: payments.data?.total ?? 0, onPageChange: setPage }}
        emptyTitle="No payments yet"
        dense
      />

      <Dialog
        open={recordOpen}
        onOpenChange={setRecordOpen}
        dismissible={!record.isPending}
        title="Record payment"
        description={payable ? `Invoice ${payable.invoice_no} · balance ${formatINR(payable.balance_minor)}` : undefined}
        footer={
          <>
            <Button variant="secondary" onClick={() => setRecordOpen(false)} disabled={record.isPending}>Cancel</Button>
            <Button type="submit" form="member-pay" loading={record.isPending} loadingText="Recording…">Record payment</Button>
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
        title="Reverse this payment?"
        description="The original payment stays in the record and audit log. The invoice balance is restored; membership status is not changed automatically."
        confirmLabel="Reverse payment"
        reasonLabel="Reason for reversal"
        onConfirm={async (reason) => {
          try {
            await api.payments.reverse(reverseTarget!.id, reason);
            invalidate();
            toast.success('Payment reversed');
          } catch (e) {
            toast.error('Couldn’t reverse the payment', { description: userMessageForError(e) });
            throw e;
          }
        }}
      >
        {reverseTarget && (
          <DescriptionList columns={2} items={[{ label: 'Amount', value: <span className="tabular">{formatINR(reverseTarget.amount_minor)}</span> }, { label: 'Receipt', value: reverseTarget.receipt_no ?? '—' }]} />
        )}
      </ConfirmDialog>

      <ConfirmDialog
        open={Boolean(disputeTarget)}
        onOpenChange={(o) => !o && setDisputeTarget(null)}
        title="Flag payment as disputed?"
        description="The payment is sent to the admin review queue. Nothing else changes until it is resolved."
        confirmLabel="Flag as disputed"
        requireReason
        onConfirm={async (reason) => {
          try {
            await api.payments.flagDispute(disputeTarget!.id, reason);
            invalidate();
            toast.success('Payment flagged for review');
          } catch (e) {
            toast.error('Couldn’t flag the payment', { description: userMessageForError(e) });
            throw e;
          }
        }}
      />
    </div>
  );
}

export function InvoicesTab({ member }: { member: MemberDetail }) {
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
      if (share) return shareOrDownload(file.blob, file.filename, `Invoice ${invoice.invoice_no}`);
      downloadBlob(file.blob, file.filename);
      return 'downloaded' as const;
    },
    onError: (e) => toast.error('Couldn’t create the invoice PDF', { description: userMessageForError(e) }),
  });

  const columns: DataTableColumn<Invoice>[] = [
    { id: 'no', header: 'Invoice', cell: (i) => <span className="font-semibold tabular">{i.invoice_no}</span> },
    { id: 'date', header: 'Date', sortable: true, sortValue: (i) => i.invoice_date, cell: (i) => <span className="tabular">{formatDate(i.invoice_date)}</span> },
    { id: 'period', header: 'Service period', hideBelow: 'lg', cell: (i) => <span className="tabular whitespace-nowrap">{formatDate(i.service_period_start)} – {formatDate(i.service_period_end)}</span> },
    { id: 'total', header: 'Total', numeric: true, cell: (i) => formatINR(i.total_minor) },
    { id: 'balance', header: 'Balance', numeric: true, hideBelow: 'md', cell: (i) => <span className={i.balance_minor > 0 ? 'font-semibold text-danger-fg' : 'text-muted'}>{formatINR(i.balance_minor)}</span> },
    { id: 'status', header: 'Status', cell: (i) => <StatusChip status={i.status} kind="invoice" /> },
    {
      id: 'actions',
      header: <span className="sr-only">Actions</span>,
      align: 'right',
      cell: (i) => (
        <span className="inline-flex gap-1">
          <IconButton size="sm" label={`Download invoice ${i.invoice_no}`} icon={<Download aria-hidden className="size-4" />} loading={pdf.isPending && pdf.variables?.invoice.id === i.id && !pdf.variables.share} onClick={() => pdf.mutate({ invoice: i, share: false })} />
          <IconButton size="sm" label={`Share invoice ${i.invoice_no}`} icon={<Share2 aria-hidden className="size-4" />} loading={pdf.isPending && pdf.variables?.invoice.id === i.id && pdf.variables.share} onClick={() => pdf.mutate({ invoice: i, share: true })} />
          <ShareInvoiceWhatsappButton invoiceId={i.id} invoiceNo={i.invoice_no} status={i.status} compact />
        </span>
      ),
    },
  ];

  return (
    <div className="space-y-3">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <MetricCard label="Billed" value={formatINR(totals?.total_minor ?? 0)} hint={totals ? `${totals.count} invoices${totals.cancelled_count ? ` · ${totals.cancelled_count} cancelled` : ''}` : undefined} loading={invoices.isPending} />
        <MetricCard label="Paid" value={formatINR(totals?.paid_minor ?? 0)} tone="positive" loading={invoices.isPending} />
        <MetricCard label="Balance" value={formatINR(totals?.balance_minor ?? 0)} tone={(totals?.balance_minor ?? 0) > 0 ? 'danger' : 'default'} loading={invoices.isPending} />
        <MetricCard label="Credit notes" value={formatINR(totals?.credit_minor ?? 0)} tone="info" loading={invoices.isPending} />
      </div>
      <p className="text-sm text-muted">
        Issued invoices are never edited. Use cancellation or an adjustment from the <Link className="font-semibold text-info-fg hover:underline" to={`/admin/invoices?q=${encodeURIComponent(member.member_code)}`}>Invoices register</Link>.
      </p>
      <DataTable
        caption="Invoices"
        columns={columns}
        rows={invoices.data?.rows}
        getRowId={(i) => i.id}
        loading={invoices.isPending}
        error={invoices.error}
        onRetry={() => void invoices.refetch()}
        defaultSort={{ id: 'date', direction: 'desc' }}
        pagination={{ page, pageSize: PAGE_SIZE, total: invoices.data?.total ?? 0, onPageChange: setPage }}
        emptyTitle="No invoices yet"
        dense
      />
    </div>
  );
}
