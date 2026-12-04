import type React from 'react';
import { useState } from 'react';
import { useParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { Download, ExternalLink, FileWarning, Share2 } from 'lucide-react';
import { api } from '@/lib/api/client';
import { isApiError, userMessageForError } from '@/lib/api/errors';
import { formatINR } from '@/lib/money';
import { formatDate } from '@/lib/dates';
import { Button, EmptyState, ErrorState, Notice, PageHeader, PermissionDenied, Skeleton, StatusChip, cn, toast } from '@/components/ui';
import type { Invoice } from '@/types/domain';
import { canSharePdf, downloadPdf, memberKeys, openPdf, sharePdf } from './shared';

type PdfAction = 'open' | 'download' | 'share';

export default function MemberInvoiceViewer() {
  const { id = '' } = useParams();
  const invoice = useQuery({ queryKey: memberKeys.invoice(id), queryFn: () => api.invoices.get(id), enabled: Boolean(id), retry: (count, error) => !(isApiError(error) && ['NOT_FOUND', 'FORBIDDEN'].includes(error.code)) && count < 2 });
  const [busy, setBusy] = useState<PdfAction | null>(null);
  const [pdfFailed, setPdfFailed] = useState<string | null>(null);

  const header = <PageHeader title="Invoice" backTo="/member/payments?tab=invoices" backLabel="Payments" />;

  if (invoice.isPending) {
    return (
      <>
        {header}
        <div role="status" aria-label="Loading invoice" className="space-y-4">
          <Skeleton className="h-80 rounded-[28px]" />
          <Skeleton className="h-14 rounded-2xl" />
        </div>
      </>
    );
  }
  if (invoice.isError) {
    const code = isApiError(invoice.error) ? invoice.error.code : null;
    return (
      <>
        {header}
        {code === 'FORBIDDEN' ? (
          <PermissionDenied title="This invoice isn’t available" description="You can only view invoices issued to you." backTo="/member/payments" backLabel="Back to payments" />
        ) : code === 'NOT_FOUND' ? (
          <EmptyState icon={<FileWarning />} title="Invoice not found" description="It may have been replaced by the gym. Check your payments list." />
        ) : (
          <ErrorState error={invoice.error} title="Couldn’t load the invoice" onRetry={() => void invoice.refetch()} retrying={invoice.isRefetching} />
        )}
      </>
    );
  }

  const inv = invoice.data;

  const run = async (action: PdfAction) => {
    setBusy(action);
    setPdfFailed(null);
    // Open a tab synchronously (inside the tap) so pop-up blockers allow it; fill it once the PDF is ready.
    const target = action === 'open' ? window.open('', '_blank') : null;
    try {
      const pdf = await api.invoices.pdf(inv.id);
      if (action === 'open') openPdf(pdf, target);
      else if (action === 'download') {
        downloadPdf(pdf);
        toast.success('Invoice downloaded');
      } else {
        const result = await sharePdf(pdf, `Invoice ${inv.invoice_no}`);
        if (result === 'downloaded') toast.success('Invoice downloaded');
      }
    } catch (error) {
      target?.close();
      setPdfFailed(userMessageForError(error));
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="mx-auto w-full max-w-2xl space-y-5">
      {header}
      {inv.status === 'cancelled' && (
        <Notice tone="danger" title="This invoice was cancelled">
          {inv.cancelled_at ? <>Cancelled on <span className="tabular">{formatDate(inv.cancelled_at)}</span>. </> : null}
          It is kept for your records only.
        </Notice>
      )}
      {inv.status === 'adjusted' && <Notice tone="info" title="This invoice was adjusted">The gym issued a correction for this invoice. Check your payments list for the latest version.</Notice>}

      <InvoiceDocument invoice={inv} />

      {pdfFailed && (
        <Notice tone="warn" title="We couldn’t prepare the PDF" action={<Button size="sm" variant="secondary" onClick={() => void run('download')}>Try again</Button>}>
          Your invoice details are safe. {pdfFailed}
        </Notice>
      )}

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <Button size="lg" fullWidth loading={busy === 'download'} disabled={busy !== null} leftIcon={<Download aria-hidden className="size-5" />} onClick={() => void run('download')}>
          Download PDF
        </Button>
        <Button size="lg" variant="secondary" fullWidth loading={busy === 'open'} disabled={busy !== null} leftIcon={<ExternalLink aria-hidden className="size-5" />} onClick={() => void run('open')}>
          Open
        </Button>
        {canSharePdf() && (
          <Button size="lg" variant="secondary" fullWidth loading={busy === 'share'} disabled={busy !== null} leftIcon={<Share2 aria-hidden className="size-5" />} onClick={() => void run('share')}>
            Share
          </Button>
        )}
      </div>
      <p className="text-center text-xs text-muted">Invoices are issued by the gym and can’t be edited in the app.</p>
    </div>
  );
}

function InvoiceDocument({ invoice: inv }: { invoice: Invoice }) {
  const lines: Array<{ label: string; value: React.ReactNode; tone?: 'positive' | 'strong' | 'muted' }> = [];
  if (inv.discount_minor > 0) lines.push({ label: 'Discount applied', value: `− ${formatINR(inv.discount_minor)}`, tone: 'positive' });
  lines.push({ label: inv.tax_minor > 0 ? 'Taxable value' : 'Fee', value: formatINR(inv.taxable_minor) });
  if (inv.tax_minor > 0) lines.push({ label: `Tax (${(inv.tax_rate_bps / 100).toFixed(inv.tax_rate_bps % 100 ? 2 : 0)}%)`, value: formatINR(inv.tax_minor) });
  lines.push({ label: 'Total', value: formatINR(inv.total_minor), tone: 'strong' });
  lines.push({ label: 'Paid', value: formatINR(inv.amount_paid_minor), tone: 'muted' });

  const due = inv.status === 'finalised' && inv.balance_minor > 0;

  return (
    <article aria-label={`Invoice ${inv.invoice_no}`} className="overflow-hidden rounded-[28px] border border-white/5 bg-surface">
      <div className="flex items-start justify-between gap-3 p-5 pb-4">
        <div className="min-w-0">
          <p className="text-xs font-medium uppercase tracking-[0.12em] text-muted">Invoice</p>
          <p className="mt-0.5 break-all font-display text-xl font-bold tabular">{inv.invoice_no}</p>
          <p className="mt-1 text-sm text-muted">Issued <span className="tabular">{formatDate(inv.invoice_date)}</span></p>
        </div>
        <StatusChip status={inv.status} kind="invoice" size="md" />
      </div>

      <div className="mx-5 grid grid-cols-2 gap-3 rounded-2xl bg-surface-sunken p-4 text-sm">
        <div className="min-w-0">
          <p className="text-xs text-muted">Billed to</p>
          <p className="truncate font-semibold">{inv.member_name_snapshot}</p>
          {inv.member_code && <p className="text-xs text-muted tabular">{inv.member_code}</p>}
        </div>
        <div className="min-w-0">
          <p className="text-xs text-muted">Plan</p>
          <p className="truncate font-semibold">{inv.plan_name_snapshot}</p>
          <p className="text-xs text-muted tabular">{formatDate(inv.service_period_start)} – {formatDate(inv.service_period_end)}</p>
        </div>
      </div>

      <dl className="mx-5 mt-2 divide-y divide-line">
        {lines.map((l) => (
          <div key={l.label} className="flex items-center justify-between py-3 text-sm">
            <dt className={cn(l.tone === 'strong' ? 'font-semibold text-fg' : 'text-muted')}>{l.label}</dt>
            <dd className={cn('tabular', l.tone === 'strong' && 'font-display text-lg font-bold', l.tone === 'positive' && 'text-positive-fg', l.tone === 'muted' && 'text-muted')}>{l.value}</dd>
          </div>
        ))}
      </dl>

      <div className={cn('mt-2 flex items-center justify-between px-5 py-4', due ? 'bg-brand text-ink' : 'bg-mint/15')}>
        <div>
          <p className={cn('text-xs font-semibold', due ? 'text-ink/70' : 'text-muted')}>{due ? 'Balance due' : 'Balance'}</p>
          {due && <p className="text-xs font-medium text-ink/80">by <span className="tabular">{formatDate(inv.due_date)}</span></p>}
        </div>
        <p className={cn('font-display text-2xl font-bold tabular', !due && 'text-positive-fg')}>{formatINR(inv.balance_minor)}</p>
      </div>
    </article>
  );
}
