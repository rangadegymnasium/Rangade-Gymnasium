import { useEffect, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { userMessageForError } from '@/lib/api/errors';
import { api } from '@/lib/api/client';
import { formatDateTime } from '@/lib/dates';
import { formatINR } from '@/lib/money';
import { Button, Checkbox, ConfirmDialog, DescriptionList, Dialog, Notice, Textarea, toast } from '@/components/ui';
import type { UpiOrder } from '@/types/upi';
import { upiKeys } from './upi-order-panel';

function OrderFacts({ order }: { order: UpiOrder }) {
  return (
    <DescriptionList
      columns={2}
      items={[
        { label: 'Amount', value: <span className="font-display text-lg font-bold tabular">{formatINR(order.amount_minor, { showPaise: true })}</span> },
        { label: 'UTR', value: <span className="font-display text-lg font-bold tracking-wider tabular">{order.utr ?? '—'}</span> },
        { label: 'Member', value: <span>{order.member_name} <span className="text-muted tabular">({order.member_code})</span></span> },
        { label: 'Order', value: <span className="tabular">{order.order_ref}</span> },
        { label: 'Plan', value: `${order.plan_name} · ${order.kind === 'renewal' ? 'Renewal' : 'New'}` },
        { label: 'UTR entered', value: order.submitted_at ? formatDateTime(order.submitted_at) : '—' },
      ]}
    />
  );
}

/** Verify: checklist (amount + UTR seen in the gym's UPI app / bank), optional note. */
export function VerifyUpiDialog({ order, onOpenChange }: { order: UpiOrder | null; onOpenChange: (open: boolean) => void }) {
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
      toast.success(`Payment verified: ${formatINR(next.amount_minor)}`, {
        description: [next.invoice_no && `Invoice ${next.invoice_no}`, next.receipt_no && `Receipt ${next.receipt_no}`].filter(Boolean).join(' · ') || undefined,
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
      title="Verify UPI payment"
      description="Open the gym’s UPI app or bank statement and find this payment before you confirm."
      footer={
        <>
          <Button variant="secondary" onClick={() => onOpenChange(false)} disabled={verify.isPending}>Cancel</Button>
          <Button onClick={() => order && verify.mutate(order)} loading={verify.isPending} loadingText="Verifying…" disabled={!amountOk || !utrOk}>
            Verify and record payment
          </Button>
        </>
      }
    >
      {order && (
        <div className="space-y-4">
          <OrderFacts order={order} />
          <fieldset className="space-y-2">
            <legend className="mb-1 text-sm font-medium text-fg">Checklist</legend>
            <Checkbox
              label={<>The amount received is exactly <span className="tabular font-semibold">{formatINR(order.amount_minor, { showPaise: true })}</span></>}
              checked={amountOk}
              onChange={(event) => setAmountOk(event.currentTarget.checked)}
            />
            <Checkbox
              label={<>UTR <span className="tabular font-semibold">{order.utr}</span> matches a credit in our UPI app / bank statement</>}
              description="A screenshot from the member is not enough; check the gym’s own account."
              checked={utrOk}
              onChange={(event) => setUtrOk(event.currentTarget.checked)}
            />
          </fieldset>
          <Textarea label="Note" optional rows={2} maxLength={300} value={note} onChange={(event) => setNote(event.target.value)} placeholder="e.g. Seen in PhonePe Business at 10:42" />
          <Notice tone="info">
            Verifying records the payment (mode UPI, reference = UTR), {order.kind === 'renewal' ? 'renews' : 'creates'} the membership, issues the invoice and receipt{order.coupon_code ? `, redeems coupon ${order.coupon_code}` : ''} and sends the payment message. It cannot be undone here; use payment reversal if needed.
          </Notice>
          {verify.error ? <Notice tone="danger">{userMessageForError(verify.error)}</Notice> : null}
        </div>
      )}
    </Dialog>
  );
}

/** Reject with a reason the member will see. */
export function RejectUpiDialog({ order, onOpenChange }: { order: UpiOrder | null; onOpenChange: (open: boolean) => void }) {
  const qc = useQueryClient();
  const reject = useMutation({
    mutationFn: ({ id, reason }: { id: string; reason: string }) => api.upi.reject(id, reason),
    meta: { silentError: true },
    onSuccess: (next) => {
      qc.setQueryData(upiKeys.order(next.id), next);
      void qc.invalidateQueries({ queryKey: upiKeys.all });
      void qc.invalidateQueries({ queryKey: ['tasks'] });
      toast.success(`Order ${next.order_ref} rejected`);
    },
  });
  return (
    <ConfirmDialog
      open={Boolean(order)}
      onOpenChange={onOpenChange}
      destructive
      title="Reject this UPI payment?"
      description="Use this when the payment is not in the gym’s account or the amount is wrong. Nothing is recorded and any coupon stays unused."
      confirmLabel="Reject payment"
      reasonLabel="Reason (the member sees this)"
      reasonPlaceholder="e.g. No credit with this UTR in our bank statement"
      minReasonLength={5}
      onConfirm={async (reason) => {
        if (!order) return;
        try {
          await reject.mutateAsync({ id: order.id, reason });
        } catch (error) {
          toast.error('Couldn’t reject the payment', { description: userMessageForError(error) });
          throw error;
        }
      }}
    >
      {order && <OrderFacts order={order} />}
    </ConfirmDialog>
  );
}
