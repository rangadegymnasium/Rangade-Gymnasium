import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Ban, CheckCircle2, Clock3, Copy, ExternalLink, FileText, Hourglass, QrCode, Smartphone, XCircle } from 'lucide-react';
import { api } from '@/lib/api/client';
import { userMessageForError } from '@/lib/api/errors';
import { formatDate, formatDateTime } from '@/lib/dates';
import { formatINR } from '@/lib/money';
import { buildUpiNote, buildUpiUri, canOpenUpiApps, formatCountdown, isValidUtr, normalizeUtr, secondsUntil } from '@/lib/upi';
import { T, translate, useT } from '@/lib/i18n';
import type { TKey } from '@/lib/i18n';
import { useOnlineStatus } from '@/hooks/useOnlineStatus';
import { useSingleFlight } from '@/hooks/useSingleFlight';
import { Button, ConfirmDialog, Input, Notice, StatusChip, Timeline, buttonStyles, cn, toast } from '@/components/ui';
import type { TimelineItem } from '@/components/ui';
import type { UpiOrder, UpiOrderStatus } from '@/types/upi';
import { UpiQr } from './upi-qr';

export const upiKeys = {
  all: ['upi'] as const,
  order: (id: string) => ['upi', 'order', id] as const,
  list: (filters: unknown) => ['upi', 'list', filters] as const,
  pending: ['upi', 'pending-count'] as const,
};

export const UPI_STATUS_LABEL: Record<UpiOrderStatus, string> = {
  pending: 'Awaiting payment',
  submitted: 'Awaiting verification',
  verified: 'Verified',
  rejected: 'Rejected',
  expired: 'Expired',
  cancelled: 'Cancelled',
};

const STATUS_CHIP: Record<UpiOrderStatus, string> = {
  pending: 'pending',
  submitted: 'in_review',
  verified: 'paid',
  rejected: 'rejected',
  expired: 'expired',
  cancelled: 'cancelled',
};

const UPI_STATUS_KEY = {
  pending: 'shared.upi.status.pending',
  submitted: 'shared.upi.status.submitted',
  verified: 'shared.upi.status.verified',
  rejected: 'shared.upi.status.rejected',
  expired: 'shared.upi.status.expired',
  cancelled: 'shared.upi.status.cancelled',
} as const satisfies Record<UpiOrderStatus, TKey>;

/** UPI order status in the current language (UPI_STATUS_LABEL stays English). */
export function upiStatusLabel(status: UpiOrderStatus): string {
  return translate(UPI_STATUS_KEY[status]);
}

export function UpiStatusChip({ status, size }: { status: UpiOrderStatus; size?: 'sm' | 'md' }) {
  return <StatusChip status={STATUS_CHIP[status]} kind="payment" label={upiStatusLabel(status)} size={size} />;
}

export function upiUriFor(order: Pick<UpiOrder, 'vpa' | 'payee_name' | 'amount_minor' | 'order_ref' | 'plan_name'>): string | null {
  try {
    return buildUpiUri({
      vpa: order.vpa,
      payeeName: order.payee_name,
      amountMinor: order.amount_minor,
      orderRef: order.order_ref,
      note: buildUpiNote(order.order_ref, order.plan_name),
    });
  } catch {
    return null;
  }
}

/** Seconds left on a pending order, ticking every second. */
export function useCountdown(expiresAt: string | null | undefined, active: boolean): number {
  const [seconds, setSeconds] = useState(() => secondsUntil(expiresAt));
  useEffect(() => {
    setSeconds(secondsUntil(expiresAt));
    if (!active) return undefined;
    const timer = window.setInterval(() => setSeconds(secondsUntil(expiresAt)), 1000);
    return () => window.clearInterval(timer);
  }, [expiresAt, active]);
  return seconds;
}

async function copyUpiId(text: string) {
  try {
    await navigator.clipboard.writeText(text);
    toast.success(translate('shared.upi.upiIdCopied'));
  } catch {
    toast.error(translate('shared.upi.upiIdCopyFailed'));
  }
}

export function OrderSummary({ order, className }: { order: UpiOrder; className?: string }) {
  const t = useT();
  const rate = (order.tax_rate_bps / 100).toFixed(order.tax_rate_bps % 100 ? 2 : 0);
  const rows: Array<{ label: React.ReactNode; value: React.ReactNode; strong?: boolean }> = [
    { label: t('shared.upi.summary.plan'), value: <span>{order.plan_name} · {order.kind === 'renewal' ? t('shared.upi.summary.renewal') : t('shared.upi.summary.newMembership')}</span> },
    { label: t('shared.upi.summary.starts'), value: <span className="tabular">{formatDate(order.start_date)}{order.end_date ? ` – ${formatDate(order.end_date)}` : ''}</span> },
    { label: t('shared.upi.summary.planFee'), value: <span className="tabular">{formatINR(order.base_minor)}</span> },
  ];
  if (order.discount_minor > 0) {
    rows.push({
      label: <>{t('shared.upi.summary.discount')}{order.coupon_code ? <> (<span className="font-medium">{order.coupon_code}</span>)</> : null}</>,
      value: <span className="tabular text-positive-fg">− {formatINR(order.discount_minor)}</span>,
    });
  }
  if (order.tax_minor > 0) {
    rows.push({
      label: order.tax_inclusive ? t('shared.upi.summary.taxIncluded', { rate }) : t('shared.upi.summary.tax', { rate }),
      value: <span className="tabular">{formatINR(order.tax_minor)}</span>,
    });
  }
  rows.push({ label: t('shared.upi.summary.amountToPay'), value: <span className="tabular">{formatINR(order.amount_minor, { showPaise: true })}</span>, strong: true });
  return (
    <dl className={cn('divide-y divide-line', className)}>
      {rows.map((row, index) => (
        <div key={index} className="flex items-center justify-between gap-3 py-2 text-sm">
          <dt className={row.strong ? 'font-semibold text-fg' : 'text-muted'}>{row.label}</dt>
          <dd className={row.strong ? 'font-display text-lg font-bold text-fg' : 'break-anywhere min-w-0 text-right text-fg'}>{row.value}</dd>
        </div>
      ))}
    </dl>
  );
}

export function OrderTimeline({ order, invoiceHref }: { order: UpiOrder; invoiceHref?: string | null }) {
  const t = useT();
  const items: TimelineItem[] = [
    {
      id: 'created',
      title: t('shared.upi.timeline.created'),
      time: formatDateTime(order.created_at),
      description: order.created_via === 'desk'
        ? (order.created_by_name ? t('shared.upi.timeline.atDeskBy', { name: order.created_by_name }) : t('shared.upi.timeline.atDesk'))
        : t('shared.upi.timeline.inApp'),
      icon: <QrCode />,
      tone: 'default',
    },
  ];
  if (order.submitted_at) {
    items.push({
      id: 'submitted',
      title: t('shared.upi.timeline.submitted'),
      time: formatDateTime(order.submitted_at),
      description: <T k="shared.upi.timeline.submittedBody" values={{ utr: <span className="tabular">{order.utr}</span> }} />,
      icon: <Hourglass />,
      tone: order.status === 'submitted' ? 'warn' : 'info',
    });
  }
  if (order.status === 'verified') {
    items.push({
      id: 'verified',
      title: t('shared.upi.timeline.verified'),
      time: order.verified_at ? formatDateTime(order.verified_at) : undefined,
      description: (
        <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
          {order.receipt_no && <span><T k="shared.upi.timeline.receipt" values={{ no: <span className="tabular">{order.receipt_no}</span> }} /></span>}
          {order.invoice_no && invoiceHref ? (
            <Link to={invoiceHref} className="focus-ring inline-flex min-h-11 items-center gap-1 rounded font-medium text-info-fg underline-offset-2 hover:underline">
              <FileText aria-hidden className="size-4" /> {t('shared.upi.timeline.invoice', { no: order.invoice_no })}
            </Link>
          ) : order.invoice_no ? <span><T k="shared.upi.timeline.invoice" values={{ no: <span className="tabular">{order.invoice_no}</span> }} /></span> : null}
        </span>
      ),
      icon: <CheckCircle2 />,
      tone: 'positive',
    });
  }
  if (order.status === 'rejected') {
    items.push({
      id: 'rejected',
      title: t('shared.upi.timeline.notVerified'),
      time: order.rejected_at ? formatDateTime(order.rejected_at) : undefined,
      description: order.rejected_reason,
      icon: <XCircle />,
      tone: 'danger',
    });
  }
  if (order.status === 'expired') {
    items.push({ id: 'expired', title: t('shared.upi.timeline.expired'), time: order.expired_at ? formatDateTime(order.expired_at) : undefined, icon: <Clock3 />, tone: 'warn' });
  }
  if (order.status === 'cancelled') {
    items.push({ id: 'cancelled', title: t('shared.upi.timeline.cancelled'), time: order.cancelled_at ? formatDateTime(order.cancelled_at) : undefined, icon: <Ban />, tone: 'default' });
  }
  return <Timeline label={t('shared.upi.timeline.label', { ref: order.order_ref })} items={items} />;
}

const utrSchema = z.object({
  utr: z.string().trim().refine((value) => isValidUtr(value), { error: () => translate('shared.upi.utr.invalid') }),
});

function UtrForm({ order, onSaved, audience }: { order: UpiOrder; onSaved: (order: UpiOrder) => void; audience: 'member' | 'desk' }) {
  const t = useT();
  const online = useOnlineStatus();
  const qc = useQueryClient();
  const once = useSingleFlight();
  const { register, handleSubmit, formState: { errors } } = useForm<{ utr: string }>({ resolver: zodResolver(utrSchema), defaultValues: { utr: '' } });
  const submit = useMutation({
    mutationFn: (utr: string) => api.upi.submitUtr(order.id, normalizeUtr(utr)),
    meta: { silentError: true },
    onSuccess: (next) => {
      qc.setQueryData(upiKeys.order(next.id), next);
      void qc.invalidateQueries({ queryKey: upiKeys.all });
      if (audience === 'desk') toast.success(t('shared.upi.utr.savedDesk'), { description: t('shared.upi.utr.savedDeskBody') });
      else toast.success(t('shared.upi.utr.sentMember'), { description: t('shared.upi.utr.sentMemberBody') });
      onSaved(next);
    },
  });
  const formId = `utr-form-${order.id}`;
  return (
    <form id={formId} noValidate onSubmit={handleSubmit((values) => once(() => submit.mutateAsync(values.utr)))} className="space-y-3">
      <Input
        label={t('shared.upi.utr.label')}
        required
        inputMode="numeric"
        autoComplete="off"
        maxLength={16}
        placeholder={t('shared.upi.utr.placeholder')}
        className="tabular tracking-wider"
        {...register('utr')}
        error={errors.utr?.message}
        hint={audience === 'member'
          ? t('shared.upi.utr.hintMember')
          : t('shared.upi.utr.hintDesk')}
      />
      {submit.error ? <Notice tone="danger">{userMessageForError(submit.error)}</Notice> : null}
      <Button type="submit" fullWidth loading={submit.isPending} loadingText={t('shared.upi.utr.sending')} disabled={!online}>
        {audience === 'member' ? t('shared.upi.utr.submitMember') : t('shared.upi.utr.submitDesk')}
      </Button>
      {!online && <p className="text-xs text-muted">{t('shared.upi.utr.offline')}</p>}
    </form>
  );
}

export interface UpiOrderPanelProps {
  order: UpiOrder;
  audience: 'member' | 'desk';
  /** Called with the updated order after UTR submission or cancellation. */
  onChanged?: (order: UpiOrder) => void;
  /** Called once when a pending order's countdown reaches zero (refetch to pick up the server state). */
  onExpired?: () => void;
  /** Link to the invoice once verified. */
  invoiceHref?: string | null;
  /** Larger QR for showing a customer at the desk. */
  bigQr?: boolean;
}

/** QR + pay button + countdown + UTR entry + status timeline for one order. */
export function UpiOrderPanel({ order, audience, onChanged, onExpired, invoiceHref, bigQr }: UpiOrderPanelProps) {
  const t = useT();
  const qc = useQueryClient();
  const online = useOnlineStatus();
  const pending = order.status === 'pending';
  const seconds = useCountdown(order.expires_at, pending);
  const expiredLocally = pending && seconds <= 0;
  const uri = useMemo(() => upiUriFor(order), [order]);
  const mobile = canOpenUpiApps();
  const [confirmCancel, setConfirmCancel] = useState(false);

  useEffect(() => {
    if (expiredLocally) onExpired?.();
  }, [expiredLocally]); // eslint-disable-line react-hooks/exhaustive-deps

  const cancel = useMutation({
    mutationFn: () => api.upi.cancel(order.id),
    meta: { silentError: true },
    onSuccess: (next) => {
      qc.setQueryData(upiKeys.order(next.id), next);
      void qc.invalidateQueries({ queryKey: upiKeys.all });
      toast.success(t('shared.upi.panel.cancelled'));
      onChanged?.(next);
    },
  });

  const amount = formatINR(order.amount_minor, { showPaise: true });

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <p className="text-xs text-muted">{t('shared.upi.panel.order')}</p>
          <p className="font-display text-lg font-bold tabular">{order.order_ref}</p>
        </div>
        <UpiStatusChip status={expiredLocally ? 'expired' : order.status} size="md" />
      </div>

      {pending && !expiredLocally && (
        <section aria-label={t('shared.upi.panel.payByUpi')} className="space-y-4">
          <div className="text-center">
            <p className="text-sm text-muted">{t('shared.upi.panel.payExactly')}</p>
            <p className="font-display text-4xl font-bold tabular">{amount}</p>
            <p className="mt-1 text-sm text-muted"><T k="shared.upi.panel.to" values={{ name: <span className="font-medium text-fg">{order.payee_name}</span> }} /></p>
            <p className="mt-2 inline-flex items-center gap-1.5 rounded-full bg-surface-sunken px-3 py-1 text-sm" aria-live="off">
              <Clock3 aria-hidden className="size-4 text-warn-fg" />
              <span><T k="shared.upi.panel.expiresIn" values={{ time: <span className="tabular font-semibold" role="timer" aria-label={t('shared.upi.panel.minutesLeft', { n: String(Math.ceil(seconds / 60)) })}>{formatCountdown(seconds)}</span> }} /></span>
            </p>
          </div>

          {uri ? (
            <>
              {mobile && (
                <a href={uri} className={buttonStyles({ variant: 'primary', size: 'lg', fullWidth: true })}>
                  <Smartphone aria-hidden className="size-5" /> {t('shared.upi.panel.payWithApp')}
                </a>
              )}
              <UpiQr uri={uri} size={bigQr ? 320 : 220} orderRef={order.order_ref}
                label={t('shared.upi.panel.qrLabel', { amount, name: order.payee_name, ref: order.order_ref })} />
              <p className="text-center text-sm text-muted">
                {mobile
                  ? t('shared.upi.panel.scanOther')
                  : t('shared.upi.panel.scanAny')}
              </p>
            </>
          ) : (
            <Notice tone="warn">{t('shared.upi.panel.qrFailed', { amount, ref: order.order_ref })}</Notice>
          )}

          <div className="flex flex-wrap items-center justify-center gap-2 text-sm">
            <span className="text-muted">{t('shared.upi.upiId')}</span>
            <span className="font-medium tabular">{order.vpa}</span>
            <Button size="sm" variant="ghost" className="min-w-11" aria-label={t('shared.upi.panel.copyUpiId')} onClick={() => void copyUpiId(order.vpa)}><Copy aria-hidden className="size-4" /></Button>
          </div>

          <Notice tone="info" title={t('shared.upi.panel.afterPayTitle')}>
            {t('shared.upi.panel.afterPay')}
          </Notice>

          <UtrForm order={order} audience={audience} onSaved={(next) => onChanged?.(next)} />

          <div className="text-center">
            <Button variant="ghost" size="sm" disabled={!online} onClick={() => setConfirmCancel(true)}>{t('shared.upi.panel.cancelOrder')}</Button>
          </div>
          <ConfirmDialog
            open={confirmCancel}
            onOpenChange={setConfirmCancel}
            title={t('shared.upi.panel.cancelTitle')}
            description={t('shared.upi.panel.cancelDescription')}
            confirmLabel={t('shared.upi.panel.cancelConfirm')}
            requireReason={false}
            onConfirm={async () => {
              try {
                await cancel.mutateAsync();
              } catch (error) {
                toast.error(t('shared.upi.panel.cancelFailed'), { description: userMessageForError(error) });
                throw error;
              }
            }}
          />
        </section>
      )}

      {(expiredLocally || order.status === 'expired') && (
        <Notice tone="warn" icon={<Clock3 />} title={t('shared.upi.panel.expiredTitle')}>
          {audience === 'member' ? t('shared.upi.panel.expiredMember') : t('shared.upi.panel.expiredDesk')}
        </Notice>
      )}
      {order.status === 'submitted' && (
        <Notice tone="warn" icon={<Hourglass />} title={t('shared.upi.panel.awaitingTitle')}>
          <T k="shared.upi.panel.awaiting" values={{ utr: <span className="tabular font-medium">{order.utr}</span> }} />
        </Notice>
      )}
      {order.status === 'verified' && (
        <Notice tone="positive" icon={<CheckCircle2 />} title={t('shared.upi.panel.verifiedTitle')}>
          {order.end_date ? (
            <T
              k={audience === 'member' ? 'shared.upi.panel.verifiedMemberRuns' : 'shared.upi.panel.verifiedDeskRuns'}
              values={{ amount, period: <span className="tabular">{formatDate(order.start_date)} – {formatDate(order.end_date)}</span> }}
            />
          ) : audience === 'member' ? t('shared.upi.panel.verifiedMember', { amount }) : t('shared.upi.panel.verifiedDesk', { amount })}
          {invoiceHref && (
            <Link to={invoiceHref} className="focus-ring ml-1 inline-flex min-h-11 items-center gap-1 rounded font-medium underline-offset-2 hover:underline">
              {t('shared.upi.panel.viewInvoice')} <ExternalLink aria-hidden className="size-3.5" />
            </Link>
          )}
        </Notice>
      )}
      {order.status === 'rejected' && (
        <Notice tone="danger" icon={<XCircle />} title={t('shared.upi.panel.rejectedTitle')}>
          {order.rejected_reason} {audience === 'member' ? t('shared.upi.panel.rejectedContact') : null}
        </Notice>
      )}

      <OrderSummary order={order} />
      <OrderTimeline order={order} invoiceHref={invoiceHref} />
    </div>
  );
}
