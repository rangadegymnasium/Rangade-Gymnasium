import { useEffect, useMemo, useRef, useState } from 'react';
import { useForm, useWatch } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CheckCircle2, Download, Share2, ShieldAlert } from 'lucide-react';
import { api } from '@/lib/api/client';
import { formatINR, parseRupeesToMinor } from '@/lib/money';
import { formatDate, formatDateTime, gymToday } from '@/lib/dates';
import {
  Button,
  ConfirmDialog,
  DateInput,
  DescriptionList,
  Dialog,
  Input,
  Notice,
  RadioGroup,
  Select,
  Textarea,
  notify,
} from '@/components/ui';
import type { MemberListItem, Payment, PaymentDisputeResolution, PaymentMode } from '@/types/domain';
import { MemberPicker, PAYMENT_MODE_LABEL, PAYMENT_MODE_OPTIONS, errorText, usePdfDelivery } from './shared';
import { ShareInvoiceWhatsappButton } from '@/components/whatsapp/share-invoice-whatsapp';

export function invalidatePaymentData(qc: ReturnType<typeof useQueryClient>) {
  for (const key of ['payments', 'payment-review', 'memberships', 'member', 'members', 'invoices', 'dashboard']) {
    void qc.invalidateQueries({ queryKey: [key] });
  }
}

/** Detects something that looks like a full card number (13–19 digits passing Luhn). We never store these. */
export function looksLikeCardNumber(value: string): boolean {
  const digits = value.replace(/[\s-]/g, '');
  if (!/^\d{13,19}$/.test(digits)) return false;
  let sum = 0;
  for (let i = 0; i < digits.length; i += 1) {
    let d = Number(digits[digits.length - 1 - i]);
    if (i % 2 === 1) { d *= 2; if (d > 9) d -= 9; }
    sum += d;
  }
  return sum % 10 === 0;
}

const REFERENCE_LABEL: Record<PaymentMode, string> = {
  cash: 'Reference',
  upi: 'UPI transaction ID (UTR)',
  card: 'Card slip / approval code',
  bank_transfer: 'Bank reference (UTR / IMPS / NEFT)',
  other: 'Reference',
};

const paymentSchema = z.object({
  membership_id: z.string().min(1, 'Choose the membership / billing cycle'),
  amount: z.string().trim().refine((v) => { const m = parseRupeesToMinor(v); return m !== null && m > 0; }, 'Enter a valid amount, for example 1500'),
  mode: z.enum(['cash', 'upi', 'card', 'bank_transfer', 'other']),
  reference: z.string().trim().max(120).refine((v) => !looksLikeCardNumber(v), 'This looks like a card number. Never enter card numbers — use the slip or approval code instead.'),
  received_at: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Choose the date the money was received').refine((v) => v <= gymToday(), 'The received date can’t be in the future'),
  notes: z.string().trim().max(500).refine((v) => !looksLikeCardNumber(v.replace(/\D/g, '')), 'Don’t write card numbers in notes'),
});
type PaymentForm = z.infer<typeof paymentSchema>;

export interface RecordPaymentDialogProps {
  onClose: () => void;
  /** Deep link: preselect this membership (and the member found by code). */
  membershipId?: string;
  memberCode?: string;
}

export function RecordPaymentDialog({ onClose, membershipId, memberCode }: RecordPaymentDialogProps) {
  const qc = useQueryClient();
  const [member, setMember] = useState<MemberListItem | null>(null);
  const [memberError, setMemberError] = useState<string | undefined>();
  // Balance is computed at success time: after invalidation the refetched cycle already includes this payment,
  // so subtracting the amount again from the live value showed a too-low "balance after payment".
  const [done, setDone] = useState<{ payment: Payment; balanceAfter: number | null } | null>(null);
  const outstandingAtSubmit = useRef<number | null>(null);
  const pdf = usePdfDelivery();

  // Resolve the deep-linked member by code (exact match only).
  const linked = useQuery({
    queryKey: ['member-picker', 'code', memberCode],
    queryFn: () => api.members.list({ search: memberCode, page_size: 5 }),
    enabled: Boolean(memberCode),
  });
  useEffect(() => {
    const exact = linked.data?.rows.find((m) => m.member_code === memberCode);
    if (exact && !member) setMember(exact);
  }, [linked.data, memberCode, member]);

  const memberships = useQuery({
    queryKey: ['memberships', 'member', member?.id],
    queryFn: () => api.memberships.forMember(member!.id),
    enabled: Boolean(member),
  });
  const payable = useMemo(() => (memberships.data ?? []).filter((m) => m.outstanding_minor > 0 && m.status !== 'cancelled'), [memberships.data]);
  // Only offer the modes the gym accepts (payments.record rejects others when the list is set).
  const gym = useQuery({ queryKey: ['gym'], queryFn: () => api.settings.gym(), staleTime: 5 * 60_000 });
  const allowedModes = gym.data?.settings.payment_modes;
  const modeOptions = useMemo(
    () => (allowedModes?.length ? PAYMENT_MODE_OPTIONS.filter((o) => allowedModes.includes(o.value)) : PAYMENT_MODE_OPTIONS),
    [allowedModes],
  );

  const { register, handleSubmit, control, setValue, setError, formState: { errors } } = useForm<PaymentForm>({
    resolver: zodResolver(paymentSchema),
    defaultValues: { membership_id: membershipId ?? '', amount: '', mode: 'cash', reference: '', received_at: gymToday(), notes: '' },
    mode: 'onTouched',
  });
  const selectedId = useWatch({ control, name: 'membership_id' });
  const mode = useWatch({ control, name: 'mode' });
  const amountText = useWatch({ control, name: 'amount' });
  const selected = payable.find((m) => m.id === selectedId);
  useEffect(() => {
    if (modeOptions.length && !modeOptions.some((o) => o.value === mode)) setValue('mode', modeOptions[0]!.value);
  }, [modeOptions, mode, setValue]);
  const amountMinor = parseRupeesToMinor(amountText ?? '');

  // Auto-select when exactly one billing cycle is open; prefill full balance.
  useEffect(() => {
    if (!memberships.data) return;
    const current = payable.find((m) => m.id === selectedId);
    if (!current && payable.length === 1) setValue('membership_id', payable[0]!.id);
    else if (!current && selectedId) setValue('membership_id', '');
  }, [memberships.data, payable, selectedId, setValue]);

  const record = useMutation({
    mutationFn: (v: PaymentForm) => api.payments.record({
      member_id: member!.id,
      membership_id: v.membership_id,
      invoice_id: selected?.invoice?.id,
      amount_minor: parseRupeesToMinor(v.amount)!,
      mode: v.mode,
      reference: v.reference || undefined,
      // Business date in IST; store midday IST to avoid date drift across time zones.
      received_at: new Date(`${v.received_at}T12:00:00+05:30`).toISOString(),
      notes: v.notes || undefined,
    }),
    meta: { silentError: true },
    onSuccess: (p, v) => {
      notify.success('Payment recorded', p.receipt_no ? `Receipt ${p.receipt_no}` : undefined);
      const before = outstandingAtSubmit.current;
      setDone({ payment: p, balanceAfter: before !== null && v.membership_id ? Math.max(0, before - p.amount_minor) : null });
      invalidatePaymentData(qc);
    },
  });

  const submit = handleSubmit((v) => {
    if (!member) { setMemberError('Choose a member'); return; }
    const minor = parseRupeesToMinor(v.amount)!;
    if (selected && minor > selected.outstanding_minor) {
      setError('amount', { message: `This is more than the outstanding balance of ${formatINR(selected.outstanding_minor)}` });
      return;
    }
    outstandingAtSubmit.current = selected ? selected.outstanding_minor : null;
    record.mutate(v);
  });

  if (done) {
    const { payment: paid, balanceAfter } = done;
    return (
      <Dialog
        open
        onOpenChange={(o) => { if (!o) onClose(); }}
        title="Payment recorded"
        footer={<Button onClick={onClose}>Done</Button>}
      >
        <div className="space-y-4 pb-2">
          <div className="flex items-center gap-3 text-positive-fg">
            <CheckCircle2 aria-hidden className="size-6" />
            <span className="font-display text-2xl font-bold tabular">{formatINR(paid.amount_minor)}</span>
          </div>
          <DescriptionList
            columns={2}
            items={[
              { label: 'Member', value: member?.full_name },
              { label: 'Receipt no.', value: <span className="tabular">{paid.receipt_no ?? '—'}</span> },
              { label: 'Mode', value: PAYMENT_MODE_LABEL[paid.mode] },
              { label: 'Balance after payment', value: balanceAfter === null ? '—' : <span className="tabular">{formatINR(balanceAfter)}</span> },
            ]}
          />
          <p className="text-sm text-muted">Pending fee reminders for this billing cycle are cancelled when the balance is cleared.</p>
          <div className="flex flex-wrap gap-2">
            <Button variant="secondary" leftIcon={<Download aria-hidden className="size-4" />} loading={pdf.pendingKey === 'dl'} onClick={() => void pdf.run('dl', () => api.payments.receiptPdf(paid.id), 'download')}>Download receipt</Button>
            <Button variant="secondary" leftIcon={<Share2 aria-hidden className="size-4" />} loading={pdf.pendingKey === 'share'} onClick={() => void pdf.run('share', () => api.payments.receiptPdf(paid.id), 'share', 'Payment receipt')}>Share receipt</Button>
            {paid.invoice_id && <ShareInvoiceWhatsappButton invoiceId={paid.invoice_id} invoiceNo={paid.invoice_no ?? 'for this payment'} />}
          </div>
        </div>
      </Dialog>
    );
  }

  return (
    <Dialog
      open
      onOpenChange={(o) => { if (!o) onClose(); }}
      title="Record payment"
      description="Record money received outside the app. A receipt is generated automatically."
      size="lg"
      dismissible={!record.isPending}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={record.isPending}>Cancel</Button>
          <Button type="submit" form="payment-form" loading={record.isPending} loadingText="Recording…" disabled={!member || payable.length === 0}>Record payment</Button>
        </>
      }
    >
      <form id="payment-form" noValidate onSubmit={submit} className="space-y-4 pb-2">
        <MemberPicker required value={member} onChange={(m) => { setMember(m); setMemberError(undefined); }} error={memberError} autoFocus={!memberCode} />
        {member && memberships.isPending && <p className="text-sm text-muted">Loading billing cycles…</p>}
        {memberships.isError && <Notice tone="danger" action={<Button size="sm" variant="secondary" onClick={() => void memberships.refetch()}>Retry</Button>}>{errorText(memberships.error)}</Notice>}
        {member && memberships.isSuccess && payable.length === 0 && (
          <Notice tone="positive" title="Nothing outstanding">This member has no unpaid membership periods. Create or renew a membership first if they are paying for a new period.</Notice>
        )}
        {payable.length > 0 && (
          <Select
            label="Membership / billing cycle"
            required
            placeholder="Choose a billing cycle"
            options={payable.map((m) => ({
              value: m.id,
              label: `${m.plan_name} · ${formatDate(m.start_date)}–${formatDate(m.end_date)} · balance ${formatINR(m.outstanding_minor)}`,
            }))}
            {...register('membership_id')}
            error={errors.membership_id?.message}
          />
        )}
        {selected && (
          <div className="grid grid-cols-3 gap-2 rounded-xl bg-surface-sunken p-3 text-center text-sm">
            <div><div className="text-xs text-muted">Total</div><div className="font-semibold tabular">{formatINR(selected.total_minor)}</div></div>
            <div><div className="text-xs text-muted">Paid</div><div className="font-semibold tabular text-positive-fg">{formatINR(selected.paid_minor)}</div></div>
            <div><div className="text-xs text-muted">Outstanding</div><div className="font-semibold tabular text-warn-fg">{formatINR(selected.outstanding_minor)}</div></div>
          </div>
        )}
        <div className="grid gap-4 sm:grid-cols-2">
          <Input
            label="Amount received (₹)"
            required
            inputMode="decimal"
            {...register('amount')}
            error={errors.amount?.message ?? (selected && amountMinor !== null && amountMinor > selected.outstanding_minor ? `More than the outstanding ${formatINR(selected.outstanding_minor)}` : undefined)}
            hint={selected ? (amountMinor !== null && amountMinor < selected.outstanding_minor ? `Part payment — ${formatINR(selected.outstanding_minor - amountMinor)} will remain due` : undefined) : undefined}
          />
          <DateInput label="Received on" required max={gymToday()} {...register('received_at')} error={errors.received_at?.message} />
        </div>
        {selected && (
          <Button type="button" size="sm" variant="link" onClick={() => setValue('amount', (selected.outstanding_minor / 100).toFixed(2).replace(/\.00$/, ''), { shouldValidate: true })}>
            Fill full balance ({formatINR(selected.outstanding_minor)})
          </Button>
        )}
        <RadioGroup name="mode" label="Payment mode" required options={modeOptions} inputProps={register('mode')} error={errors.mode?.message} />
        <Input label={REFERENCE_LABEL[mode]} optional autoComplete="off" {...register('reference')} error={errors.reference?.message}
          hint={mode === 'cash' ? 'Optional for cash' : 'Transaction / reference ID only'} />
        <Notice tone="info" icon={<ShieldAlert aria-hidden className="size-5" />}>
          Never enter card numbers, CVV, UPI PIN or bank passwords. Only the transaction or slip reference is stored.
        </Notice>
        <Textarea label="Notes" optional rows={2} {...register('notes')} error={errors.notes?.message} />
        {record.isError && <Notice tone="danger" title="Payment not recorded">{errorText(record.error)} Nothing was saved — you can try again.</Notice>}
      </form>
    </Dialog>
  );
}

// ---------------------------------------------------------------------------
// Reverse / dispute / resolve
// ---------------------------------------------------------------------------

function PaymentSummary({ payment }: { payment: Payment }) {
  return (
    <DescriptionList
      columns={2}
      items={[
        { label: 'Member', value: payment.member_name },
        { label: 'Amount', value: <span className="tabular font-semibold">{formatINR(payment.amount_minor)}</span> },
        { label: 'Receipt', value: <span className="tabular">{payment.receipt_no ?? '—'}</span> },
        { label: 'Received', value: <span className="tabular">{formatDateTime(payment.received_at)}</span> },
      ]}
    />
  );
}

export function ReversePaymentDialog({ payment, onClose }: { payment: Payment; onClose: () => void }) {
  const qc = useQueryClient();
  return (
    <ConfirmDialog
      open
      onOpenChange={(o) => { if (!o) onClose(); }}
      destructive
      title="Reverse this payment?"
      description="The amount becomes outstanding again on the invoice. The original payment and receipt stay in history and the audit log. Membership status is not changed automatically — it is flagged for your review."
      confirmLabel="Reverse payment"
      reasonLabel="Reason for reversal"
      onConfirm={async (reason) => {
        try {
          await api.payments.reverse(payment.id, reason);
          notify.success('Payment reversed');
          invalidatePaymentData(qc);
        } catch (error) {
          notify.error('Couldn’t reverse the payment', errorText(error));
          throw error;
        }
      }}
    >
      <PaymentSummary payment={payment} />
    </ConfirmDialog>
  );
}

export function FlagDisputeDialog({ payment, onClose }: { payment: Payment; onClose: () => void }) {
  const qc = useQueryClient();
  return (
    <ConfirmDialog
      open
      onOpenChange={(o) => { if (!o) onClose(); }}
      title="Flag payment for review?"
      description="Use this when a payment is disputed (for example a bounced transfer or a member query). The payment and membership are not changed until you resolve it. A follow-up task is created."
      confirmLabel="Flag for review"
      requireReason
      reasonLabel="What is disputed?"
      onConfirm={async (reason) => {
        try {
          await api.payments.flagDispute(payment.id, reason);
          notify.success('Payment flagged for review');
          invalidatePaymentData(qc);
        } catch (error) {
          notify.error('Couldn’t flag the payment', errorText(error));
          throw error;
        }
      }}
    >
      <PaymentSummary payment={payment} />
    </ConfirmDialog>
  );
}

const resolveSchema = z.object({
  resolution: z.enum(['upheld', 'reversed']),
  note: z.string().trim().min(5, 'Enter a resolution note (at least 5 characters)').max(500),
});

export function ResolveDisputeDialog({ payment, canReverse, onClose }: { payment: Payment; canReverse: boolean; onClose: () => void }) {
  const qc = useQueryClient();
  const { register, handleSubmit, control, formState: { errors } } = useForm<z.infer<typeof resolveSchema>>({
    resolver: zodResolver(resolveSchema),
    defaultValues: { resolution: 'upheld', note: '' },
  });
  const resolution = useWatch({ control, name: 'resolution' });
  const save = useMutation({
    mutationFn: (v: { resolution: PaymentDisputeResolution; note: string }) => api.payments.resolveDispute(payment.id, v.resolution, v.note.trim()),
    meta: { silentError: true },
    onSuccess: (_p, v) => {
      notify.success(v.resolution === 'upheld' ? 'Dispute closed — payment kept' : 'Dispute closed — payment reversed');
      invalidatePaymentData(qc);
      onClose();
    },
  });
  return (
    <Dialog
      open
      onOpenChange={(o) => { if (!o) onClose(); }}
      title="Resolve payment review"
      dismissible={!save.isPending}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={save.isPending}>Cancel</Button>
          <Button type="submit" form="resolve-form" variant={resolution === 'reversed' ? 'danger' : 'primary'} loading={save.isPending}>
            {resolution === 'reversed' ? 'Reverse payment' : 'Keep payment'}
          </Button>
        </>
      }
    >
      <form id="resolve-form" noValidate onSubmit={handleSubmit((v) => save.mutate(v))} className="space-y-4 pb-2">
        <PaymentSummary payment={payment} />
        {payment.dispute_reason && <Notice tone="warn" title="Reported issue">{payment.dispute_reason}</Notice>}
        <RadioGroup
          name="resolution"
          label="Outcome"
          required
          inputProps={register('resolution')}
          options={[
            { value: 'upheld', label: 'Payment is valid — keep it', description: 'The payment stays recorded as paid.' },
            { value: 'reversed', label: 'Payment failed — reverse it', description: 'The amount becomes outstanding again.', disabled: !canReverse },
          ]}
        />
        {!canReverse && <p className="text-xs text-muted">Reversing payments needs the “reverse payments” permission.</p>}
        <Textarea label="Resolution note" required {...register('note')} error={errors.note?.message} placeholder="Saved to the audit log" />
        {save.isError && <Notice tone="danger" title="Couldn’t resolve">{errorText(save.error)}</Notice>}
      </form>
    </Dialog>
  );
}
