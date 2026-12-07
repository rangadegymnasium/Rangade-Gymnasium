import { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useQuery, type UseQueryResult } from '@tanstack/react-query';
import { CircleDollarSign, Download, FileText, Receipt, Share2, Wallet } from 'lucide-react';
import { api } from '@/lib/api/client';
import { userMessageForError } from '@/lib/api/errors';
import { formatINR } from '@/lib/money';
import { formatDate, formatDateTime } from '@/lib/dates';
import { T, useT } from '@/lib/i18n';
import {
  Button,
  Chip,
  EmptyState,
  ErrorState,
  IconButton,
  ListItem,
  LoadingState,
  Notice,
  PageHeader,
  StatusChip,
  Tabs,
  cn,
  toast,
} from '@/components/ui';
import { ListRow } from '@/components/member-ui';
import type { Invoice, Payment } from '@/types/domain';
import { canSharePdf, downloadPdf, memberKeys, paymentModeLabel, sharePdf } from './shared';

type Tab = 'payments' | 'invoices';

export default function MemberPayments() {
  const t = useT();
  const [params, setParams] = useSearchParams();
  const tab: Tab = params.get('tab') === 'invoices' ? 'invoices' : 'payments';
  const payments = useQuery({ queryKey: memberKeys.payments, queryFn: () => api.memberPortal.payments() });
  const invoices = useQuery({ queryKey: memberKeys.invoices, queryFn: () => api.memberPortal.invoices() });

  const paidTotal = (payments.data ?? []).filter((p) => p.status === 'paid' || p.status === 'partially_paid').reduce((sum, p) => sum + p.amount_minor, 0);
  const balance = (invoices.data ?? []).filter((i) => i.status === 'finalised').reduce((sum, i) => sum + i.balance_minor, 0);
  const summaryLoading = payments.isPending || invoices.isPending;

  return (
    <div className="space-y-6">
      <PageHeader title={t('member.payments.title')} description={t('member.payments.description')} />

      <section aria-label={t('member.payments.summary')} className="grid grid-cols-2 gap-3">
        <div className="min-w-0 rounded-[24px] border border-white/5 bg-surface p-4">
          <p className="flex items-center gap-2 text-sm font-medium text-fg"><Wallet aria-hidden className="size-[1.125rem] shrink-0 text-glow-mint" /> <span className="min-w-0 truncate">{t('member.payments.totalPaid')}</span></p>
          {summaryLoading ? <div className="skeleton mt-3 h-8 w-24 rounded-lg" /> : <p className="mt-3 break-words font-display text-[1.6rem] font-semibold leading-none tabular">{formatINR(paidTotal)}</p>}
        </div>
        <div className={cn('min-w-0 rounded-[24px] p-4', balance > 0 ? 'bg-brand text-ink' : 'border border-white/5 bg-surface')}>
          <p className="flex items-center gap-2 text-sm font-medium"><CircleDollarSign aria-hidden className={cn('size-[1.125rem] shrink-0', balance > 0 ? 'text-ink' : 'text-brand')} /> <span className="min-w-0 truncate">{t('member.home.balanceDue')}</span></p>
          {summaryLoading ? <div className="skeleton mt-3 h-8 w-24 rounded-lg" /> : <p className="mt-3 break-words font-display text-[1.6rem] font-semibold leading-none tabular">{formatINR(balance)}</p>}
        </div>
      </section>

      <Tabs
        label={t('member.payments.records')}
        variant="pill"
        value={tab}
        onValueChange={(v) => setParams(v === 'invoices' ? { tab: 'invoices' } : {}, { replace: true })}
        items={[
          { value: 'payments', label: t('member.payments.tabPayments'), count: payments.data?.length },
          { value: 'invoices', label: t('member.payments.tabInvoices'), count: invoices.data?.length },
        ]}
      />

      {tab === 'payments' ? <PaymentTimeline query={payments} /> : <InvoiceList query={invoices} />}

      <Notice tone="info" title={t('member.payments.wrongTitle')}>
        <T k="member.payments.wrongBody" values={{ link: <Link to="/member/support" className="focus-ring inline-flex min-h-11 items-center rounded font-semibold text-info-fg underline-offset-4 hover:underline">{t('member.membership.contactGym')}</Link> }} />
      </Notice>
    </div>
  );
}

function PaymentTimeline({ query }: { query: UseQueryResult<Payment[]> }) {
  const t = useT();
  if (query.isPending) return <LoadingState label={t('member.payments.loadingPayments')} />;
  if (query.isError) return <ErrorState error={query.error} title={t('member.payments.loadPaymentsError')} onRetry={() => void query.refetch()} retrying={query.isRefetching} />;
  if (query.data.length === 0) return <EmptyState icon={<Receipt />} title={t('member.payments.noPayments')} description={t('member.payments.noPaymentsHint')} />;

  return (
    <ol aria-label={t('member.payments.history')} className="relative grid grid-cols-1 gap-3 lg:grid-cols-2 lg:items-start">
      {query.data.map((p) => <PaymentRow key={p.id} payment={p} />)}
    </ol>
  );
}

function PaymentRow({ payment: p }: { payment: Payment }) {
  const t = useT();
  const [busy, setBusy] = useState<'download' | 'share' | null>(null);
  const reversed = p.status === 'reversed' || p.status === 'adjusted';
  const shareable = canSharePdf();

  const run = async (action: 'download' | 'share') => {
    setBusy(action);
    try {
      const pdf = await api.payments.receiptPdf(p.id);
      if (action === 'share') {
        const outcome = await sharePdf(pdf, t('member.home.receiptNo', { no: p.receipt_no ?? '' }).trim());
        if (outcome === 'downloaded') toast.success(t('member.payments.receiptDownloaded'));
      } else {
        downloadPdf(pdf);
        toast.success(t('member.payments.receiptDownloaded'));
      }
    } catch (error) {
      toast.error(t('member.payments.receiptError'), { description: t('member.payments.receiptErrorHint', { error: userMessageForError(error) }) });
    } finally {
      setBusy(null);
    }
  };

  return (
    <li>
      <ListRow
        icon={<Receipt className={reversed ? 'text-muted' : 'text-glow-mint'} />}
        title={<span className={cn('tabular', reversed && 'text-muted line-through')}>{formatINR(p.amount_minor)}</span>}
        meta={<span className="tabular">{formatDateTime(p.received_at)}</span>}
        action={<span className="shrink-0 self-start"><StatusChip status={p.status} kind="payment" /></span>}
      >
        <div className="mt-3 px-1">
          <div className="flex flex-wrap gap-1.5">
            <Chip tone="info">{paymentModeLabel(p.mode)}</Chip>
            {p.membership_plan_name && <Chip>{p.membership_plan_name}</Chip>}
          </div>
          <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-1 text-xs">
            <dt className="text-muted">{t('member.payments.receiptNoLabel')}</dt>
            <dd className="text-right font-medium tabular text-fg">{p.receipt_no ?? '—'}</dd>
            <dt className="text-muted">{t('member.payments.reference')}</dt>
            <dd className="truncate text-right font-medium tabular text-fg">{p.reference ?? '—'}</dd>
          </dl>
          {reversed && p.reversal_reason && <p className="mt-2 text-xs text-muted"><T k="member.payments.reversedOn" values={{ date: <span className="tabular">{formatDate(p.reversed_at)}</span> }} /></p>}
          {p.receipt_no && !reversed && (
            <div className="mt-3 flex flex-wrap gap-2">
              <Button size="sm" variant="secondary" className="flex-1 rounded-full border-white/10" loading={busy === 'download'} disabled={busy !== null} leftIcon={<Download aria-hidden className="size-4" />} onClick={() => void run('download')}>
                {t('member.payments.receiptPdf')}
              </Button>
              {shareable && (
                <IconButton label={t('member.payments.shareReceipt')} variant="primary" className="rounded-full" loading={busy === 'share'} disabled={busy !== null} icon={<Share2 aria-hidden className="size-4" />} onClick={() => void run('share')} />
              )}
            </div>
          )}
        </div>
      </ListRow>
    </li>
  );
}

function InvoiceList({ query }: { query: UseQueryResult<Invoice[]> }) {
  const t = useT();
  if (query.isPending) return <LoadingState label={t('member.payments.loadingInvoices')} />;
  if (query.isError) return <ErrorState error={query.error} title={t('member.payments.loadInvoicesError')} onRetry={() => void query.refetch()} retrying={query.isRefetching} />;
  const issued = query.data.filter((i) => i.status !== 'draft');
  if (issued.length === 0) return <EmptyState icon={<FileText />} title={t('member.payments.noInvoices')} description={t('member.payments.noInvoicesHint')} />;
  return (
    <ul className="divide-y divide-line overflow-hidden rounded-[24px] border border-white/5 bg-surface">
      {issued.map((inv) => (
        <li key={inv.id}>
          <ListItem
            to={`/member/invoices/${inv.id}`}
            className="min-h-[4.5rem]"
            leading={<span aria-hidden className={cn('flex size-12 items-center justify-center rounded-2xl bg-surface-raised [&>svg]:size-5', inv.balance_minor > 0 && inv.status === 'finalised' ? 'text-brand' : 'text-teal')}><FileText /></span>}
            title={<span className="tabular">{inv.invoice_no}</span>}
            subtitle={<>{inv.plan_name_snapshot} · <span className="tabular">{formatDate(inv.invoice_date)}</span></>}
            trailing={
              <span className="flex flex-col items-end gap-1">
                <span className="font-display text-[17px] font-semibold tabular">{formatINR(inv.total_minor)}</span>
                {inv.status === 'finalised' && inv.balance_minor > 0 ? (
                  <StatusChip status="due" kind="invoice" label={t('member.membership.amountDue', { amount: formatINR(inv.balance_minor) })} />
                ) : (
                  <StatusChip status={inv.status === 'finalised' ? 'paid' : inv.status} kind="invoice" />
                )}
              </span>
            }
          />
        </li>
      ))}
    </ul>
  );
}
