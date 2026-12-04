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

export function UpiStatusChip({ status, size }: { status: UpiOrderStatus; size?: 'sm' | 'md' }) {
  return <StatusChip status={STATUS_CHIP[status]} kind="payment" label={UPI_STATUS_LABEL[status]} size={size} />;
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

async function copyText(text: string, what: string) {
  try {
    await navigator.clipboard.writeText(text);
    toast.success(`${what} copied`);
  } catch {
    toast.error(`Couldn’t copy the ${what.toLowerCase()}`);
  }
}

export function OrderSummary({ order, className }: { order: UpiOrder; className?: string }) {
  const rows: Array<{ label: React.ReactNode; value: React.ReactNode; strong?: boolean }> = [
    { label: 'Plan', value: <span>{order.plan_name} · {order.kind === 'renewal' ? 'Renewal' : 'New membership'}</span> },
    { label: 'Starts', value: <span className="tabular">{formatDate(order.start_date)}{order.end_date ? ` – ${formatDate(order.end_date)}` : ''}</span> },
    { label: 'Plan fee', value: <span className="tabular">{formatINR(order.base_minor)}</span> },
  ];
  if (order.discount_minor > 0) {
    rows.push({
      label: <>Discount{order.coupon_code ? <> (<span className="font-medium">{order.coupon_code}</span>)</> : null}</>,
      value: <span className="tabular text-positive-fg">− {formatINR(order.discount_minor)}</span>,
    });
  }
  if (order.tax_minor > 0) {
    rows.push({
      label: `Tax ${(order.tax_rate_bps / 100).toFixed(order.tax_rate_bps % 100 ? 2 : 0)}%${order.tax_inclusive ? ' (included)' : ''}`,
      value: <span className="tabular">{formatINR(order.tax_minor)}</span>,
    });
  }
  rows.push({ label: 'Amount to pay', value: <span className="tabular">{formatINR(order.amount_minor, { showPaise: true })}</span>, strong: true });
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
  const items: TimelineItem[] = [
    {
      id: 'created',
      title: 'Order created',
      time: formatDateTime(order.created_at),
      description: order.created_via === 'desk' ? `At the front desk${order.created_by_name ? ` by ${order.created_by_name}` : ''}` : 'In the member app',
      icon: <QrCode />,
      tone: 'default',
    },
  ];
  if (order.submitted_at) {
    items.push({
      id: 'submitted',
      title: 'UTR entered: awaiting verification',
      time: formatDateTime(order.submitted_at),
      description: <>UTR <span className="tabular">{order.utr}</span>. The gym checks this in its UPI app or bank statement.</>,
      icon: <Hourglass />,
      tone: order.status === 'submitted' ? 'warn' : 'info',
    });
  }
  if (order.status === 'verified') {
    items.push({
      id: 'verified',
      title: 'Payment verified',
      time: order.verified_at ? formatDateTime(order.verified_at) : undefined,
      description: (
        <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
          {order.receipt_no && <span>Receipt <span className="tabular">{order.receipt_no}</span></span>}
          {order.invoice_no && invoiceHref ? (
            <Link to={invoiceHref} className="focus-ring inline-flex min-h-11 items-center gap-1 rounded font-medium text-info-fg underline-offset-2 hover:underline">
              <FileText aria-hidden className="size-4" /> Invoice {order.invoice_no}
            </Link>
          ) : order.invoice_no ? <span>Invoice <span className="tabular">{order.invoice_no}</span></span> : null}
        </span>
      ),
      icon: <CheckCircle2 />,
      tone: 'positive',
    });
  }
  if (order.status === 'rejected') {
    items.push({
      id: 'rejected',
      title: 'Payment not verified',
      time: order.rejected_at ? formatDateTime(order.rejected_at) : undefined,
      description: order.rejected_reason,
      icon: <XCircle />,
      tone: 'danger',
    });
  }
  if (order.status === 'expired') {
    items.push({ id: 'expired', title: 'Order expired before a UTR was entered', time: order.expired_at ? formatDateTime(order.expired_at) : undefined, icon: <Clock3 />, tone: 'warn' });
  }
  if (order.status === 'cancelled') {
    items.push({ id: 'cancelled', title: 'Order cancelled', time: order.cancelled_at ? formatDateTime(order.cancelled_at) : undefined, icon: <Ban />, tone: 'default' });
  }
  return <Timeline label={`Status of order ${order.order_ref}`} items={items} />;
}

const utrSchema = z.object({
  utr: z.string().trim().refine((value) => isValidUtr(value), 'Enter the 12-digit UTR exactly as shown in your UPI app'),
});

function UtrForm({ order, onSaved, audience }: { order: UpiOrder; onSaved: (order: UpiOrder) => void; audience: 'member' | 'desk' }) {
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
      if (audience === 'desk') toast.success('UTR saved', { description: 'Not paid yet: the admin verifies it against the gym’s UPI account before the payment is recorded.' });
      else toast.success('UTR sent to the gym', { description: 'Your payment will be confirmed after the gym verifies it.' });
      onSaved(next);
    },
  });
  const formId = `utr-form-${order.id}`;
  return (
    <form id={formId} noValidate onSubmit={handleSubmit((values) => once(() => submit.mutateAsync(values.utr)))} className="space-y-3">
      <Input
        label="UTR / UPI reference number"
        required
        inputMode="numeric"
        autoComplete="off"
        maxLength={16}
        placeholder="12 digits"
        className="tabular tracking-wider"
        {...register('utr')}
        error={errors.utr?.message}
        hint={audience === 'member'
          ? 'After paying, open the payment in your UPI app (PhonePe, Google Pay, Paytm, BHIM or your bank app) and copy the 12-digit “UTR”, “UPI Ref No.” or “Transaction ID”.'
          : 'Ask the customer to show the completed payment in their UPI app and type its 12-digit UTR / UPI Ref No.'}
      />
      {submit.error ? <Notice tone="danger">{userMessageForError(submit.error)}</Notice> : null}
      <Button type="submit" fullWidth loading={submit.isPending} loadingText="Sending…" disabled={!online}>
        {audience === 'member' ? 'I have paid: submit UTR' : 'Save UTR for verification'}
      </Button>
      {!online && <p className="text-xs text-muted">You’re offline. Nothing has been sent.</p>}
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
      toast.success('Order cancelled');
      onChanged?.(next);
    },
  });

  const amount = formatINR(order.amount_minor, { showPaise: true });

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <p className="text-xs text-muted">Order</p>
          <p className="font-display text-lg font-bold tabular">{order.order_ref}</p>
        </div>
        <UpiStatusChip status={expiredLocally ? 'expired' : order.status} size="md" />
      </div>

      {pending && !expiredLocally && (
        <section aria-label="Pay by UPI" className="space-y-4">
          <div className="text-center">
            <p className="text-sm text-muted">Pay exactly</p>
            <p className="font-display text-4xl font-bold tabular">{amount}</p>
            <p className="mt-1 text-sm text-muted">to <span className="font-medium text-fg">{order.payee_name}</span></p>
            <p className="mt-2 inline-flex items-center gap-1.5 rounded-full bg-surface-sunken px-3 py-1 text-sm" aria-live="off">
              <Clock3 aria-hidden className="size-4 text-warn-fg" />
              <span>Expires in <span className="tabular font-semibold" role="timer" aria-label={`${Math.ceil(seconds / 60)} minutes left`}>{formatCountdown(seconds)}</span></span>
            </p>
          </div>

          {uri ? (
            <>
              {mobile && (
                <a href={uri} className={buttonStyles({ variant: 'primary', size: 'lg', fullWidth: true })}>
                  <Smartphone aria-hidden className="size-5" /> Pay with UPI app
                </a>
              )}
              <UpiQr uri={uri} size={bigQr ? 320 : 220} orderRef={order.order_ref}
                label={`UPI QR code to pay ${amount} to ${order.payee_name} for order ${order.order_ref}`} />
              <p className="text-center text-sm text-muted">
                {mobile
                  ? 'Or scan this QR from another phone. The amount and order number are filled in for you.'
                  : 'Scan with any UPI app (PhonePe, Google Pay, Paytm, BHIM or a bank app). The amount and order number are filled in for you.'}
              </p>
            </>
          ) : (
            <Notice tone="warn">The QR could not be prepared. Pay {amount} to the UPI ID below and mention {order.order_ref}.</Notice>
          )}

          <div className="flex flex-wrap items-center justify-center gap-2 text-sm">
            <span className="text-muted">UPI ID</span>
            <span className="font-medium tabular">{order.vpa}</span>
            <Button size="sm" variant="ghost" className="min-w-11" aria-label="Copy UPI ID" onClick={() => void copyText(order.vpa, 'UPI ID')}><Copy aria-hidden className="size-4" /></Button>
          </div>

          <Notice tone="info" title="After you pay">
            Enter the UTR below. Your membership is renewed once the gym checks the payment; this usually happens during desk hours. Do not pay twice for the same order.
          </Notice>

          <UtrForm order={order} audience={audience} onSaved={(next) => onChanged?.(next)} />

          <div className="text-center">
            <Button variant="ghost" size="sm" disabled={!online} onClick={() => setConfirmCancel(true)}>Cancel this order</Button>
          </div>
          <ConfirmDialog
            open={confirmCancel}
            onOpenChange={setConfirmCancel}
            title="Cancel this order?"
            description="Only cancel if you have NOT paid. If money has left your account, enter the UTR instead."
            confirmLabel="Cancel order"
            requireReason={false}
            onConfirm={async () => {
              try {
                await cancel.mutateAsync();
              } catch (error) {
                toast.error('Couldn’t cancel the order', { description: userMessageForError(error) });
                throw error;
              }
            }}
          />
        </section>
      )}

      {(expiredLocally || order.status === 'expired') && (
        <Notice tone="warn" icon={<Clock3 />} title="This order has expired">
          {audience === 'member'
            ? 'No UTR was entered in time. If you already paid, show the UTR at the front desk; otherwise start a new order.'
            : 'No UTR was entered in time. If the customer already paid, create a new desk order and enter their UTR.'}
        </Notice>
      )}
      {order.status === 'submitted' && (
        <Notice tone="warn" icon={<Hourglass />} title="Awaiting verification">
          The gym has your UTR <span className="tabular font-medium">{order.utr}</span> and will check it against its UPI account. Your payment is not confirmed until then.
        </Notice>
      )}
      {order.status === 'verified' && (
        <Notice tone="positive" icon={<CheckCircle2 />} title="Payment verified">
          {amount} received. {audience === 'member' ? 'Your' : 'The'} membership{order.end_date ? <> runs <span className="tabular">{formatDate(order.start_date)} – {formatDate(order.end_date)}</span></> : ' is updated'}.
          {invoiceHref && (
            <Link to={invoiceHref} className="focus-ring ml-1 inline-flex min-h-11 items-center gap-1 rounded font-medium underline-offset-2 hover:underline">
              View invoice <ExternalLink aria-hidden className="size-3.5" />
            </Link>
          )}
        </Notice>
      )}
      {order.status === 'rejected' && (
        <Notice tone="danger" icon={<XCircle />} title="Payment could not be verified">
          {order.rejected_reason} {audience === 'member' ? 'Contact the gym if money has left your account.' : null}
        </Notice>
      )}

      <OrderSummary order={order} />
      <OrderTimeline order={order} invoiceHref={invoiceHref} />
    </div>
  );
}
