import { useForm, useWatch } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Download, Eye, FileMinus2, FilePlus2, FileX2, Share2 } from 'lucide-react';
import { api } from '@/lib/api/client';
import { formatINR, parseRupeesToMinor } from '@/lib/money';
import { formatDate, formatDateTime } from '@/lib/dates';
import {
  Button,
  ConfirmDialog,
  DescriptionList,
  Dialog,
  Input,
  Notice,
  Sheet,
  StatusChip,
  Textarea,
  Timeline,
  notify,
} from '@/components/ui';
import type { Invoice, InvoiceAdjustment, InvoiceAdjustmentType } from '@/types/domain';
import { errorText, formatBps, usePdfDelivery } from './shared';
import { ShareInvoiceWhatsappButton } from '@/components/whatsapp/share-invoice-whatsapp';
import { T, translate, useT } from '@/lib/i18n';

export const ADJUSTMENT_LABEL: Record<InvoiceAdjustmentType, string> = {
  get credit_note() { return translate('adminFinance.invoice.adjustment.credit_note'); },
  get debit_note() { return translate('adminFinance.invoice.adjustment.debit_note'); },
  get cancellation() { return translate('adminFinance.invoice.adjustment.cancellation'); },
};

export function invalidateInvoiceData(qc: ReturnType<typeof useQueryClient>) {
  for (const key of ['invoices', 'invoice-adjustments', 'payments', 'payment-review', 'memberships', 'member', 'members', 'dashboard']) {
    void qc.invalidateQueries({ queryKey: [key] });
  }
}

/** Net invoice value after credit/debit notes. */
export function netValue(inv: Invoice): number {
  return inv.total_minor + (inv.debit_minor ?? 0) - (inv.credit_minor ?? 0);
}

export function InvoicePdfButtons({ invoice, compact }: { invoice: Invoice; compact?: boolean }) {
  const t = useT();
  const pdf = usePdfDelivery();
  const load = () => api.invoices.pdf(invoice.id);
  const title = t('adminFinance.invoice.pdfTitle', { no: invoice.invoice_no });
  return (
    <div className="flex flex-wrap gap-1" onClick={(e) => e.stopPropagation()}>
      <Button size="sm" variant={compact ? 'ghost' : 'secondary'} aria-label={t('adminFinance.invoice.previewOf', { title })} loading={pdf.pendingKey === 'pv'} leftIcon={compact ? undefined : <Eye aria-hidden className="size-4" />}
        onClick={() => void pdf.run('pv', load, 'preview', title)}>{compact ? <Eye aria-hidden className="size-4" /> : t('adminFinance.invoice.preview')}</Button>
      <Button size="sm" variant={compact ? 'ghost' : 'secondary'} aria-label={t('adminFinance.invoice.downloadOf', { title })} loading={pdf.pendingKey === 'dl'} leftIcon={compact ? undefined : <Download aria-hidden className="size-4" />}
        onClick={() => void pdf.run('dl', load, 'download', title)}>{compact ? <Download aria-hidden className="size-4" /> : t('adminFinance.invoice.download')}</Button>
      <Button size="sm" variant={compact ? 'ghost' : 'secondary'} aria-label={t('adminFinance.invoice.shareOf', { title })} loading={pdf.pendingKey === 'sh'} leftIcon={compact ? undefined : <Share2 aria-hidden className="size-4" />}
        onClick={() => void pdf.run('sh', load, 'share', title)}>{compact ? <Share2 aria-hidden className="size-4" /> : t('adminFinance.invoice.share')}</Button>
      <ShareInvoiceWhatsappButton invoiceId={invoice.id} invoiceNo={invoice.invoice_no} status={invoice.status} compact={compact} />
    </div>
  );
}

// ---------------------------------------------------------------------------
// Detail sheet with adjustment history
// ---------------------------------------------------------------------------

export function InvoiceSheet({ invoice, canAdjust, onClose, onAdjust }: {
  invoice: Invoice;
  canAdjust: boolean;
  onClose: () => void;
  onAdjust: (type: InvoiceAdjustmentType) => void;
}) {
  const t = useT();
  const adjustments = useQuery({ queryKey: ['invoice-adjustments', invoice.id], queryFn: () => api.invoices.adjustments(invoice.id) });
  const finalised = invoice.status === 'finalised';
  const hasTax = invoice.tax_rate_bps > 0 || invoice.tax_minor > 0;
  const credit = invoice.credit_minor ?? 0;
  const debit = invoice.debit_minor ?? 0;
  return (
    <Sheet
      open
      onOpenChange={(o) => { if (!o) onClose(); }}
      title={<span className="tabular">{invoice.invoice_no}</span>}
      description={t('adminFinance.invoice.sheetDescription', { member: invoice.member_name_snapshot, fy: invoice.financial_year })}
      footer={canAdjust && finalised ? (
        <div className="flex w-full flex-wrap gap-2">
          <Button variant="secondary" leftIcon={<FileMinus2 aria-hidden className="size-4" />} onClick={() => onAdjust('credit_note')}>{t('adminFinance.invoice.adjustment.credit_note')}</Button>
          <Button variant="secondary" leftIcon={<FilePlus2 aria-hidden className="size-4" />} onClick={() => onAdjust('debit_note')}>{t('adminFinance.invoice.adjustment.debit_note')}</Button>
          <Button variant="danger" leftIcon={<FileX2 aria-hidden className="size-4" />} onClick={() => onAdjust('cancellation')}>{t('adminFinance.invoice.cancelInvoice')}</Button>
        </div>
      ) : undefined}
    >
      <div className="space-y-5">
        <div className="flex flex-wrap items-center gap-2">
          <StatusChip status={invoice.status} kind="invoice" size="md" />
          {(invoice.refund_due_minor ?? 0) > 0 && <StatusChip status="refund_due" kind="generic" label={t('adminFinance.invoice.refundDue', { amount: formatINR(invoice.refund_due_minor ?? 0) })} tone="warn" />}
        </div>
        <Notice tone="info">{t('adminFinance.invoice.neverEdited')}</Notice>
        <InvoicePdfButtons invoice={invoice} />
        <DescriptionList
          columns={2}
          items={[
            { label: t('adminFinance.invoice.invoiceDate'), value: <span className="tabular">{formatDate(invoice.invoice_date)}</span> },
            { label: t('adminFinance.invoice.dueDate'), value: <span className="tabular">{formatDate(invoice.due_date)}</span> },
            { label: t('adminFinance.labels.member'), value: <>{invoice.member_name_snapshot} <span className="text-muted tabular">{invoice.member_code}</span></> },
            { label: t('adminFinance.invoice.mobile'), value: <span className="tabular">{invoice.member_phone_snapshot}</span> },
            { label: t('adminFinance.invoice.planService'), value: invoice.plan_name_snapshot },
            { label: t('adminFinance.invoice.servicePeriod'), value: <span className="tabular">{formatDate(invoice.service_period_start)} – {formatDate(invoice.service_period_end)}</span> },
          ]}
        />
        <table className="w-full text-sm">
          <caption className="sr-only">{t('adminFinance.invoice.amountsCaption')}</caption>
          <tbody className="divide-y divide-line">
            <AmountRow label={t('adminFinance.invoice.taxableValue')} minor={invoice.taxable_minor} />
            {invoice.discount_minor > 0 && <AmountRow label={t('adminFinance.labels.discount')} minor={-invoice.discount_minor} />}
            {hasTax && <AmountRow label={t('adminFinance.labels.taxRate', { rate: formatBps(invoice.tax_rate_bps) })} minor={invoice.tax_minor} />}
            <AmountRow label={t('adminFinance.invoice.invoiceTotal')} minor={invoice.total_minor} strong />
            {credit > 0 && <AmountRow label={t('adminFinance.invoice.creditNotes')} minor={-credit} />}
            {debit > 0 && <AmountRow label={t('adminFinance.invoice.debitNotes')} minor={debit} />}
            {(credit > 0 || debit > 0) && <AmountRow label={t('adminFinance.invoice.adjustedValue')} minor={netValue(invoice)} strong />}
            <AmountRow label={t('adminFinance.invoice.amountPaid')} minor={invoice.amount_paid_minor} />
            <AmountRow label={t('adminFinance.labels.balance')} minor={invoice.balance_minor} strong tone={invoice.balance_minor > 0 ? 'warn' : undefined} />
          </tbody>
        </table>
        {invoice.status === 'cancelled' && (
          <Notice tone="warn" title={t('adminFinance.invoice.cancelledAt', { date: formatDateTime(invoice.cancelled_at) })}>{invoice.cancellation_reason}</Notice>
        )}
        <section aria-labelledby="adj-history">
          <h3 id="adj-history" className="mb-2 font-display text-base font-semibold text-fg">{t('adminFinance.invoice.adjustmentHistory')}</h3>
          {adjustments.isPending && <p className="text-sm text-muted">{t('adminFinance.labels.loadingDots')}</p>}
          {adjustments.isError && <Notice tone="danger" action={<Button size="sm" variant="secondary" onClick={() => void adjustments.refetch()}>{t('common.retry')}</Button>}>{errorText(adjustments.error)}</Notice>}
          {adjustments.data && adjustments.data.length === 0 && <p className="text-sm text-muted">{t('adminFinance.invoice.noAdjustments')}</p>}
          {adjustments.data && adjustments.data.length > 0 && <AdjustmentTimeline items={adjustments.data} />}
        </section>
      </div>
    </Sheet>
  );
}

function AmountRow({ label, minor, strong, tone }: { label: string; minor: number; strong?: boolean; tone?: 'warn' }) {
  return (
    <tr>
      <th scope="row" className={strong ? 'py-1.5 text-left font-semibold text-fg' : 'py-1.5 text-left font-normal text-muted'}>{label}</th>
      <td className={`py-1.5 text-right tabular ${strong ? 'font-semibold' : ''} ${tone === 'warn' ? 'text-warn-fg' : 'text-fg'}`}>
        {minor < 0 ? `−${formatINR(-minor)}` : formatINR(minor)}
      </td>
    </tr>
  );
}

export function AdjustmentTimeline({ items }: { items: InvoiceAdjustment[] }) {
  const t = useT();
  return (
    <Timeline
      label={t('adminFinance.invoice.adjustmentHistory')}
      items={items.map((a) => ({
        id: a.id,
        title: `${ADJUSTMENT_LABEL[a.adjustment_type]}${a.adjustment_no ? ` ${a.adjustment_no}` : ''}`,
        time: formatDateTime(a.created_at),
        description: `${a.reason}${a.created_by_name ? ` — ${a.created_by_name}` : ''}${a.balance_before_minor !== null && a.balance_after_minor !== null ? ` · ${t('adminFinance.invoice.balanceChange', { before: formatINR(a.balance_before_minor), after: formatINR(a.balance_after_minor) })}` : ''}`,
        tone: a.adjustment_type === 'cancellation' ? 'danger' : a.adjustment_type === 'credit_note' ? 'info' : 'positive',
        trailing: a.adjustment_type === 'cancellation' ? undefined : (
          <span className="tabular font-semibold">{a.adjustment_type === 'credit_note' ? '−' : '+'}{formatINR(a.amount_minor)}</span>
        ),
      }))}
    />
  );
}

// ---------------------------------------------------------------------------
// Credit / debit note
// ---------------------------------------------------------------------------

const noteSchema = z.object({
  amount: z.string().trim().refine((v) => { const m = parseRupeesToMinor(v); return m !== null && m > 0; }, { error: () => translate('adminFinance.invoice.validAmount') }),
  reason: z.string().trim().min(5, { error: () => translate('adminFinance.invoice.reasonMin') }).max(500),
});

export function AdjustmentDialog({ invoice, type, onClose }: { invoice: Invoice; type: 'credit_note' | 'debit_note'; onClose: () => void }) {
  const t = useT();
  const qc = useQueryClient();
  const net = netValue(invoice);
  const { register, handleSubmit, control, setError, formState: { errors } } = useForm<z.infer<typeof noteSchema>>({ resolver: zodResolver(noteSchema), defaultValues: { amount: '', reason: '' } });
  const amount = parseRupeesToMinor(useWatch({ control, name: 'amount' }) ?? '') ?? 0;
  const isCredit = type === 'credit_note';
  const newNet = isCredit ? net - amount : net + amount;
  const newBalance = newNet - invoice.amount_paid_minor;
  const save = useMutation({
    mutationFn: (v: z.infer<typeof noteSchema>) => api.invoices.createAdjustment({ invoice_id: invoice.id, adjustment_type: type, amount_minor: parseRupeesToMinor(v.amount)!, reason: v.reason.trim() }),
    meta: { silentError: true },
    onSuccess: (a) => {
      notify.success(translate(`adminFinance.invoice.issued.${type}`), a.adjustment_no ?? undefined);
      invalidateInvoiceData(qc);
      onClose();
    },
  });
  return (
    <Dialog
      open
      onOpenChange={(o) => { if (!o) onClose(); }}
      title={t(`adminFinance.invoice.issueTitle.${type}`)}
      description={<T k={isCredit ? 'adminFinance.invoice.againstCredit' : 'adminFinance.invoice.againstDebit'} values={{ invoiceNo: <span className="tabular">{invoice.invoice_no}</span> }} />}
      dismissible={!save.isPending}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={save.isPending}>{t('common.cancel')}</Button>
          <Button type="submit" form="adjust-form" loading={save.isPending}>{t(`adminFinance.invoice.issueTitle.${type}`)}</Button>
        </>
      }
    >
      <form id="adjust-form" noValidate className="space-y-4 pb-2" onSubmit={handleSubmit((v) => {
        const m = parseRupeesToMinor(v.amount)!;
        if (isCredit && m > net) { setError('amount', { message: t('adminFinance.invoice.exceedsValue', { amount: formatINR(net) }) }); return; }
        save.mutate(v);
      })}>
        <Input label={t('adminFinance.labels.amountRupees')} required inputMode="decimal" {...register('amount')} error={errors.amount?.message} hint={isCredit ? t('adminFinance.invoice.upTo', { amount: formatINR(net) }) : undefined} />
        {amount > 0 && (
          <p className="text-sm text-muted tabular">
            {t('adminFinance.invoice.valueChange', { from: formatINR(net), to: formatINR(Math.max(0, newNet)) })} {newBalance >= 0 ? t('adminFinance.invoice.balanceAfter', { amount: formatINR(newBalance) }) : t('adminFinance.invoice.refundToMember', { amount: formatINR(-newBalance) })}
          </p>
        )}
        <Textarea label={t('common.reason')} required {...register('reason')} error={errors.reason?.message} placeholder={t('adminFinance.invoice.notePlaceholder')} />
        {save.isError && <Notice tone="danger" title={t('adminFinance.invoice.notIssued')}>{errorText(save.error)}</Notice>}
      </form>
    </Dialog>
  );
}

export function CancelInvoiceDialog({ invoice, onClose }: { invoice: Invoice; onClose: () => void }) {
  const t = useT();
  const qc = useQueryClient();
  const hasPayments = invoice.amount_paid_minor > 0;
  return (
    <ConfirmDialog
      open
      onOpenChange={(o) => { if (!o) onClose(); }}
      destructive
      title={t('adminFinance.invoice.cancelTitle', { no: invoice.invoice_no })}
      description={t('adminFinance.invoice.cancelDescription')}
      confirmLabel={t('adminFinance.invoice.cancelInvoice')}
      reasonLabel={t('adminFinance.invoice.cancelReason')}
      onConfirm={async (reason) => {
        try {
          await api.invoices.createAdjustment({ invoice_id: invoice.id, adjustment_type: 'cancellation', amount_minor: 0, reason });
          notify.success(translate('adminFinance.invoice.cancelled'));
          invalidateInvoiceData(qc);
        } catch (error) {
          notify.error(translate('adminFinance.invoice.cancelFailed'), errorText(error));
          throw error;
        }
      }}
    >
      {hasPayments && (
        <Notice tone="warn">{t('adminFinance.invoice.paidWarning', { amount: formatINR(invoice.amount_paid_minor) })}</Notice>
      )}
    </ConfirmDialog>
  );
}
