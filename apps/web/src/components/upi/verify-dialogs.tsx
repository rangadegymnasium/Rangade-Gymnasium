import { useEffect, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { userMessageForError } from '@/lib/api/errors';
import { api } from '@/lib/api/client';
import { formatDateTime } from '@/lib/dates';
import { formatINR } from '@/lib/money';
import { Button, Checkbox, ConfirmDialog, DescriptionList, Dialog, Notice, Textarea, toast } from '@/components/ui';
import type { UpiOrder } from '@/types/upi';
import { T, useT } from '@/lib/i18n';
import { upiKeys } from './upi-order-panel';

function OrderFacts({ order }: { order: UpiOrder }) {
  const t = useT();
  return (
    <DescriptionList
      columns={2}
      items={[
        { label: t('shared.upi.verify.amount'), value: <span className="font-display text-lg font-bold tabular">{formatINR(order.amount_minor, { showPaise: true })}</span> },
        { label: t('shared.upi.verify.utr'), value: <span className="font-display text-lg font-bold tracking-wider tabular">{order.utr ?? '—'}</span> },
        { label: t('shared.upi.verify.member'), value: <span>{order.member_name} <span className="text-muted tabular">({order.member_code})</span></span> },
        { label: t('shared.upi.verify.order'), value: <span className="tabular">{order.order_ref}</span> },
        { label: t('shared.upi.verify.plan'), value: `${order.plan_name} · ${order.kind === 'renewal' ? t('shared.upi.verify.renewal') : t('shared.upi.verify.new')}` },
        { label: t('shared.upi.verify.utrEntered'), value: order.submitted_at ? formatDateTime(order.submitted_at) : '—' },
      ]}
    />
  );
}

/** Verify: checklist (amount + UTR seen in the gym's UPI app / bank), optional note. */
export function VerifyUpiDialog({ order, onOpenChange }: { order: UpiOrder | null; onOpenChange: (open: boolean) => void }) {
  const t = useT();
  const qc = useQueryClient();
  const [amountOk, setAmountOk] = useState(false);
  const [utrOk, setUtrOk] = useState(false);
  const [note, setNote] = useState('');
  const verify = useMutation({
    mutationFn: (current: UpiOrder) => api.upi.verify(current.id, note.trim() || undefined),
    meta: { silentError: true },
    onSuccess: (next) => {
      qc.setQueryData(upiKeys.order(next.id), next);
      void qc.invalidateQueries({ queryKey: upiKeys.all });
      for (const key of [['payments'], ['payment-review'], ['invoices'], ['memberships'], ['member'], ['members'], ['dashboard'], ['tasks']]) void qc.invalidateQueries({ queryKey: key });
      toast.success(t('shared.upi.verify.verified', { amount: formatINR(next.amount_minor) }), {
        description: [next.invoice_no && t('shared.upi.verify.invoice', { no: next.invoice_no }), next.receipt_no && t('shared.upi.verify.receipt', { no: next.receipt_no })].filter(Boolean).join(' · ') || undefined,
      });
      onOpenChange(false);
    },
    // Another admin may have verified/rejected it, or it expired: refresh the queue so the list isn't stale.
    onError: () => { void qc.invalidateQueries({ queryKey: upiKeys.all }); },
  });
  // New order: clear the checklist and any error left over from a previous order's failed attempt.
  const resetVerify = verify.reset;
  useEffect(() => { setAmountOk(false); setUtrOk(false); setNote(''); resetVerify(); }, [order?.id, resetVerify]);

  return (
    <Dialog
      open={Boolean(order)}
      onOpenChange={onOpenChange}
      dismissible={!verify.isPending}
      title={t('shared.upi.verify.title')}
      description={t('shared.upi.verify.description')}
      footer={
        <>
          <Button variant="secondary" onClick={() => onOpenChange(false)} disabled={verify.isPending}>{t('shared.upi.verify.cancel')}</Button>
          <Button onClick={() => order && verify.mutate(order)} loading={verify.isPending} loadingText={t('shared.upi.verify.verifying')} disabled={!amountOk || !utrOk}>
            {t('shared.upi.verify.confirm')}
          </Button>
        </>
      }
    >
      {order && (
        <div className="space-y-4">
          <OrderFacts order={order} />
          <fieldset className="space-y-2">
            <legend className="mb-1 text-sm font-medium text-fg">{t('shared.upi.verify.checklist')}</legend>
            <Checkbox
              label={<T k="shared.upi.verify.amountOk" values={{ amount: <span className="tabular font-semibold">{formatINR(order.amount_minor, { showPaise: true })}</span> }} />}
              checked={amountOk}
              onChange={(event) => setAmountOk(event.currentTarget.checked)}
            />
            <Checkbox
              label={<T k="shared.upi.verify.utrOk" values={{ utr: <span className="tabular font-semibold">{order.utr}</span> }} />}
              description={t('shared.upi.verify.utrOkHint')}
              checked={utrOk}
              onChange={(event) => setUtrOk(event.currentTarget.checked)}
            />
          </fieldset>
          <Textarea label={t('shared.upi.verify.note')} optional rows={2} maxLength={300} value={note} onChange={(event) => setNote(event.target.value)} placeholder={t('shared.upi.verify.notePlaceholder')} />
          <Notice tone="info">
            {order.coupon_code
              ? t(order.kind === 'renewal' ? 'shared.upi.verify.effectRenewsCoupon' : 'shared.upi.verify.effectCreatesCoupon', { code: order.coupon_code })
              : t(order.kind === 'renewal' ? 'shared.upi.verify.effectRenews' : 'shared.upi.verify.effectCreates')}
          </Notice>
          {verify.error ? <Notice tone="danger">{userMessageForError(verify.error)}</Notice> : null}
        </div>
      )}
    </Dialog>
  );
}

/** Reject with a reason the member will see. */
export function RejectUpiDialog({ order, onOpenChange }: { order: UpiOrder | null; onOpenChange: (open: boolean) => void }) {
  const t = useT();
  const qc = useQueryClient();
  const reject = useMutation({
    mutationFn: ({ id, reason }: { id: string; reason: string }) => api.upi.reject(id, reason),
    meta: { silentError: true },
    onSuccess: (next) => {
      qc.setQueryData(upiKeys.order(next.id), next);
      void qc.invalidateQueries({ queryKey: upiKeys.all });
      void qc.invalidateQueries({ queryKey: ['tasks'] });
      toast.success(t('shared.upi.verify.rejected', { ref: next.order_ref }));
    },
  });
  return (
    <ConfirmDialog
      open={Boolean(order)}
      onOpenChange={onOpenChange}
      destructive
      title={t('shared.upi.verify.rejectTitle')}
      description={t('shared.upi.verify.rejectDescription')}
      confirmLabel={t('shared.upi.verify.rejectConfirm')}
      reasonLabel={t('shared.upi.verify.rejectReason')}
      reasonPlaceholder={t('shared.upi.verify.rejectPlaceholder')}
      minReasonLength={5}
      onConfirm={async (reason) => {
        if (!order) return;
        try {
          await reject.mutateAsync({ id: order.id, reason });
        } catch (error) {
          toast.error(t('shared.upi.verify.rejectFailed'), { description: userMessageForError(error) });
          throw error;
        }
      }}
    >
      {order && <OrderFacts order={order} />}
    </ConfirmDialog>
  );
}
