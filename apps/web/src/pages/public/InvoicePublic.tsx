import { useEffect, useState } from 'react';
import { useParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { Download, FileWarning, Share2 } from 'lucide-react';
import { api } from '@/lib/api/client';
import { isApiError, userMessageForError } from '@/lib/api/errors';
import { formatDate } from '@/lib/dates';
import { formatINR } from '@/lib/money';
import { useDocumentTheme } from '@/hooks/useDocumentTheme';
import { Button, EmptyState, ErrorState, LoadingState, Notice, StatusChip, cn, toast } from '@/components/ui';
import type { PdfResult } from '@/lib/api/types';
import type { Gym, Invoice, Payment } from '@/types/domain';
import type { PublicInvoice } from '@/types/whatsapp';
import { canSharePdf, downloadPdf, sharePdf } from '@/pages/member/shared';
import { BrandLogo } from '@/components/brand-logo';

const MODE_LABEL: Record<string, string> = { cash: 'Cash', upi: 'UPI', card: 'Card', bank_transfer: 'Bank transfer', other: 'Other' };

/** Maps the public payload to the shapes the existing PDF builder (lib/pdf) expects. No phone/address is included. */
export function publicInvoiceToPdfInput(data: PublicInvoice): { gym: Gym; invoice: Invoice; payments: Payment[] } {
  const g = data.gym;
  const i = data.invoice;
  const gym = {
    id: '', legal_name: g.legal_name, display_name: g.display_name, address_line1: g.address_line1, address_line2: g.address_line2,
    city: g.city, state: g.state, postal_code: g.postal_code, country: g.country, phone: g.phone, email: g.email,
    logo_url: g.logo_url ?? null, timezone: 'Asia/Kolkata', currency: 'INR', gst_enabled: g.gst_enabled, gstin: g.gstin, gst_rate_bps: i.tax_rate_bps,
    invoice_prefix: '', settings: {} as Gym['settings'],
  } satisfies Gym;
  const invoice: Invoice = {
    id: '', gym_id: '', member_id: '', membership_id: '', invoice_no: i.invoice_no, financial_year: i.financial_year,
    invoice_date: i.invoice_date, status: i.status, member_name_snapshot: data.member.full_name, member_phone_snapshot: '',
    member_address_snapshot: null, plan_name_snapshot: i.plan_name_snapshot, service_period_start: i.service_period_start,
    service_period_end: i.service_period_end, taxable_minor: i.taxable_minor, discount_minor: i.discount_minor,
    tax_rate_bps: i.tax_rate_bps, tax_minor: i.tax_minor, total_minor: i.total_minor, amount_paid_minor: i.amount_paid_minor,
    balance_minor: i.balance_minor, due_date: i.due_date, pdf_path: null, finalised_at: null, cancelled_at: i.cancelled_at,
    cancellation_reason: i.cancellation_reason, created_at: i.invoice_date, member_code: data.member.member_code ?? undefined,
  };
  const payments = data.payments.map((p, index) => ({
    id: String(index), gym_id: '', member_id: '', membership_id: null, invoice_id: null, receipt_no: p.receipt_no,
    amount_minor: p.amount_minor, mode: p.mode, reference: null, status: p.status as Payment['status'], received_at: p.received_at,
    notes: null, recorded_by: '', reversed_at: null, reversal_reason: null, created_at: p.received_at,
  }) satisfies Payment);
  return { gym, invoice, payments };
}

/**
 * Public invoice page for links shared on WhatsApp (/i/:token). Works without signing in, outside
 * the role guards, in the PWA and the browser. Shows only invoice fields, the member's name and ID.
 */
export default function InvoicePublicPage() {
  useDocumentTheme('light');
  const { token = '' } = useParams();
  // Invoice links are private: never index them (robots.txt also disallows /i/).
  useEffect(() => {
    const meta = document.createElement('meta');
    meta.name = 'robots';
    meta.content = 'noindex, nofollow';
    document.head.appendChild(meta);
    return () => meta.remove();
  }, []);
  const [busy, setBusy] = useState<'download' | 'share' | null>(null);
  const query = useQuery({
    queryKey: ['public-invoice', token],
    queryFn: () => api.invoiceShare.publicGet(token),
    enabled: Boolean(token),
    retry: (count, error) => !(isApiError(error) && ['NOT_FOUND', 'RATE_LIMITED'].includes(error.code)) && count < 2,
    staleTime: 10 * 60_000,
    refetchOnWindowFocus: false,
  });

  const pdf = async (): Promise<PdfResult> => {
    const { buildInvoicePdf } = await import('@/lib/pdf/invoice-pdf');
    const bytes = await buildInvoicePdf(publicInvoiceToPdfInput(query.data!));
    return { blob: new Blob([bytes as unknown as BlobPart], { type: 'application/pdf' }), filename: `${query.data!.invoice.invoice_no.replaceAll('/', '-')}.pdf` };
  };
  const run = async (action: 'download' | 'share') => {
    setBusy(action);
    try {
      const file = await pdf();
      if (action === 'download') downloadPdf(file);
      else await sharePdf(file, `Invoice ${query.data!.invoice.invoice_no}`);
    } catch (error) {
      toast.error('Couldn’t prepare the PDF', { description: userMessageForError(error) });
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="theme-light min-h-dvh bg-canvas px-4 pb-[max(2rem,env(safe-area-inset-bottom))] pt-[max(1.5rem,env(safe-area-inset-top))] text-fg">
      <main className="mx-auto max-w-xl space-y-4">
        {query.isPending ? (
          <LoadingState variant="detail" label="Loading invoice" />
        ) : query.isError ? (
          isApiError(query.error) && query.error.code === 'NOT_FOUND' ? (
            <EmptyState icon={<FileWarning />} title="This invoice link isn’t available" description="It may have expired or been withdrawn. Ask the gym to send a new link." />
          ) : isApiError(query.error) && query.error.code === 'RATE_LIMITED' ? (
            <EmptyState icon={<FileWarning />} title="Please try again later" description={query.error.message} />
          ) : (
            <ErrorState error={query.error} onRetry={() => void query.refetch()} retrying={query.isRefetching} title="Couldn’t load the invoice" />
          )
        ) : (
          <InvoiceSummary data={query.data} busy={busy} onRun={(a) => void run(a)} />
        )}
      </main>
    </div>
  );
}

function InvoiceSummary({ data, busy, onRun }: { data: PublicInvoice; busy: 'download' | 'share' | null; onRun: (action: 'download' | 'share') => void }) {
  const { gym, invoice: inv, member, payments } = data;
  const due = inv.status === 'finalised' && inv.balance_minor > 0;
  const rows: Array<[string, string, boolean?]> = [];
  if (inv.discount_minor > 0) rows.push(['Discount', `− ${formatINR(inv.discount_minor)}`]);
  rows.push([inv.tax_minor > 0 ? 'Taxable value' : 'Fee', formatINR(inv.taxable_minor)]);
  if (inv.tax_minor > 0) rows.push([`GST (${(inv.tax_rate_bps / 100).toFixed(2)}%)`, formatINR(inv.tax_minor)]);
  rows.push(['Total', formatINR(inv.total_minor), true]);
  rows.push(['Paid', formatINR(inv.amount_paid_minor)]);
  return (
    <>
      <header className="text-center">
        <BrandLogo eager src={gym.logo_url} className="mx-auto mb-2 size-16" />
        <h1 className="font-display text-2xl font-bold">{gym.display_name}</h1>
        <p className="text-xs text-muted">{[gym.address_line1, gym.address_line2, gym.city, gym.state, gym.postal_code].filter(Boolean).join(', ')}</p>
        <p className="break-anywhere text-xs text-muted tabular">{gym.phone} · {gym.email}{gym.gst_enabled && gym.gstin ? ` · GSTIN ${gym.gstin}` : ''}</p>
      </header>
      {inv.status === 'cancelled' && (
        <Notice tone="danger" title="This invoice was cancelled">{inv.cancellation_reason ?? 'It is kept for your records only.'}</Notice>
      )}
      <article aria-label={`Invoice ${inv.invoice_no}`} className="overflow-hidden rounded-card border border-line bg-surface shadow-card">
        <div className="flex items-start justify-between gap-3 p-5">
          <div className="min-w-0">
            <p className="text-xs font-medium uppercase tracking-wider text-muted">{gym.gst_enabled ? 'Tax invoice' : 'Invoice'}</p>
            <p className="break-all font-display text-xl font-bold tabular">{inv.invoice_no}</p>
            <p className="text-sm text-muted">Issued <span className="tabular">{formatDate(inv.invoice_date)}</span></p>
          </div>
          <StatusChip status={inv.status} kind="invoice" size="md" />
        </div>
        <div className="mx-5 grid grid-cols-2 gap-3 rounded-xl bg-surface-sunken p-4 text-sm">
          <div className="min-w-0">
            <p className="text-xs text-muted">Billed to</p>
            <p className="truncate font-semibold">{member.full_name}</p>
            {member.member_code && <p className="text-xs text-muted tabular">{member.member_code}</p>}
          </div>
          <div className="min-w-0">
            <p className="text-xs text-muted">Plan</p>
            <p className="truncate font-semibold">{inv.plan_name_snapshot}</p>
            <p className="text-xs text-muted tabular">{formatDate(inv.service_period_start)} – {formatDate(inv.service_period_end)}</p>
          </div>
        </div>
        <dl className="mx-5 mt-2 divide-y divide-line">
          {rows.map(([label, value, strong]) => (
            <div key={label} className="flex items-center justify-between py-3 text-sm">
              <dt className={strong ? 'font-semibold' : 'text-muted'}>{label}</dt>
              <dd className={cn('tabular', strong && 'font-display text-lg font-bold')}>{value}</dd>
            </div>
          ))}
        </dl>
        <div className={cn('mt-2 flex items-center justify-between px-5 py-4', due ? 'bg-brand text-ink' : 'bg-mint/15')}>
          <div>
            <p className="text-xs font-semibold">{due ? 'Balance due' : 'Balance'}</p>
            {due && <p className="text-xs">by <span className="tabular">{formatDate(inv.due_date)}</span></p>}
          </div>
          <p className="font-display text-2xl font-bold tabular">{formatINR(inv.balance_minor)}</p>
        </div>
      </article>
      {payments.length > 0 && (
        <section aria-label="Payments" className="rounded-card border border-line bg-surface p-4">
          <h2 className="mb-2 font-display text-base font-semibold">Payments</h2>
          <ul className="divide-y divide-line text-sm">
            {payments.map((p, i) => (
              <li key={`${p.receipt_no ?? ''}-${i}`} className="flex items-center justify-between gap-2 py-2">
                <span><span className="tabular">{formatDate(p.received_at)}</span> · {MODE_LABEL[p.mode] ?? p.mode}{p.receipt_no ? <span className="text-muted tabular"> · {p.receipt_no}</span> : null}{p.status !== 'paid' ? <span className="text-muted"> · {p.status}</span> : null}</span>
                <span className="font-semibold tabular">{formatINR(p.amount_minor)}</span>
              </li>
            ))}
          </ul>
        </section>
      )}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Button size="lg" fullWidth loading={busy === 'download'} disabled={busy !== null} leftIcon={<Download aria-hidden className="size-5" />} onClick={() => onRun('download')}>Download PDF</Button>
        {canSharePdf() && (
          <Button size="lg" variant="secondary" fullWidth loading={busy === 'share'} disabled={busy !== null} leftIcon={<Share2 aria-hidden className="size-5" />} onClick={() => onRun('share')}>Share PDF</Button>
        )}
      </div>
      <p className="text-center text-xs text-muted">
        Shared securely by {gym.display_name}. This link works until <span className="tabular">{formatDate(data.link.expires_at)}</span>.
      </p>
    </>
  );
}
