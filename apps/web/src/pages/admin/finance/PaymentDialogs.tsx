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
import { translate, useT } from '@/lib/i18n';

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
  get cash() { return translate('adminFinance.payment.reference.cash'); },
  get upi() { return translate('adminFinance.payment.reference.upi'); },
  get card() { return translate('adminFinance.payment.reference.card'); },
  get bank_transfer() { return translate('adminFinance.payment.reference.bank_transfer'); },
  get other() { return translate('adminFinance.payment.reference.otherMode'); },
};

const paymentSchema = z.object({
  membership_id: z.string().min(1, { error: () => translate('adminFinance.payment.chooseCycle') }),
  amount: z.string().trim().refine((v) => { const m = parseRupeesToMinor(v); return m !== null && m > 0; }, { error: () => translate('adminFinance.payment.validAmount') }),
  mode: z.enum(['cash', 'upi', 'card', 'bank_transfer', 'other']),
  reference: z.string().trim().max(120).refine((v) => !looksLikeCardNumber(v), { error: () => translate('adminFinance.payment.cardNumber') }),
  received_at: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, { error: () => translate('adminFinance.payment.chooseReceived') }).refine((v) => v <= gymToday(), { error: () => translate('adminFinance.payment.receivedFuture') }),
  notes: z.string().trim().max(500).refine((v) => !looksLikeCardNumber(v.replace(/\D/g, '')), { error: () => translate('adminFinance.payment.noCardInNotes') }),
});
type PaymentForm = z.infer<typeof paymentSchema>;

export interface RecordPaymentDialogProps {
  onClose: () => void;
  /** Deep link: preselect this membership (and the member found by code). */
  membershipId?: string;
  memberCode?: string;
}

export function RecordPaymentDialog({ onClose, membershipId, memberCode }: RecordPaymentDialogProps) {
  const t = useT();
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
  const linkedApplied = useRef(false);
  useEffect(() => {
    if (linkedApplied.current) return;
    const exact = linked.data?.rows.find((m) => m.member_code === memberCode);
    if (exact && !member) {
      linkedApplied.current = true;
      setMember(exact);
    }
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
      notify.success(translate('adminFinance.payment.recorded'), p.receipt_no ? translate('adminFinance.payment.receiptNo', { no: p.receipt_no }) : undefined);
      const before = outstandingAtSubmit.current;
      setDone({ payment: p, balanceAfter: before !== null && v.membership_id ? Math.max(0, before - p.amount_minor) : null });
      invalidatePaymentData(qc);
    },
  });

  const submit = handleSubmit((v) => {
    if (!member) { setMemberError(t('adminFinance.labels.chooseMember')); return; }
    const minor = parseRupeesToMinor(v.amount)!;
    if (selected && minor > selected.outstanding_minor) {
      setError('amount', { message: t('adminFinance.payment.moreThanOutstanding', { amount: formatINR(selected.outstanding_minor) }) });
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
        title={t('adminFinance.payment.recorded')}
        footer={<Button onClick={onClose}>{t('adminFinance.payment.done')}</Button>}
      >
        <div className="space-y-4 pb-2">
          <div className="flex items-center gap-3 text-positive-fg">
            <CheckCircle2 aria-hidden className="size-6" />
            <span className="font-display text-2xl font-bold tabular">{formatINR(paid.amount_minor)}</span>
          </div>
          <DescriptionList
            columns={2}
            items={[
              { label: t('adminFinance.labels.member'), value: member?.full_name },
              { label: t('adminFinance.payment.receiptNoLabel'), value: <span className="tabular">{paid.receipt_no ?? '—'}</span> },
              { label: t('adminFinance.payment.mode'), value: PAYMENT_MODE_LABEL[paid.mode] },
              { label: t('adminFinance.payment.balanceAfter'), value: balanceAfter === null ? '—' : <span className="tabular">{formatINR(balanceAfter)}</span> },
            ]}
          />
          <p className="text-sm text-muted">{t('adminFinance.payment.remindersCancelled')}</p>
          <div className="flex flex-wrap gap-2">
            <Button variant="secondary" leftIcon={<Download aria-hidden className="size-4" />} loading={pdf.pendingKey === 'dl'} onClick={() => void pdf.run('dl', () => api.payments.receiptPdf(paid.id), 'download')}>{t('adminFinance.payment.downloadReceipt')}</Button>
            <Button variant="secondary" leftIcon={<Share2 aria-hidden className="size-4" />} loading={pdf.pendingKey === 'share'} onClick={() => void pdf.run('share', () => api.payments.receiptPdf(paid.id), 'share', t('adminFinance.payment.receiptTitle'))}>{t('adminFinance.payment.shareReceipt')}</Button>
            {paid.invoice_id && <ShareInvoiceWhatsappButton invoiceId={paid.invoice_id} invoiceNo={paid.invoice_no ?? t('adminFinance.payment.forThisPayment')} />}
          </div>
        </div>
      </Dialog>
    );
  }

  return (
    <Dialog
      open
      onOpenChange={(o) => { if (!o) onClose(); }}
      title={t('adminFinance.labels.recordPayment')}
      description={t('adminFinance.payment.recordDescription')}
      size="lg"
      dismissible={!record.isPending}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={record.isPending}>{t('common.cancel')}</Button>
          <Button type="submit" form="payment-form" loading={record.isPending} loadingText={t('adminFinance.payment.recording')} disabled={!member || payable.length === 0}>{t('adminFinance.labels.recordPayment')}</Button>
        </>
      }
    >
      <form id="payment-form" noValidate onSubmit={submit} className="space-y-4 pb-2">
        <MemberPicker required value={member} onChange={(m) => { setMember(m); setMemberError(undefined); }} error={memberError} autoFocus={!memberCode} />
        {member && memberships.isPending && <p className="text-sm text-muted">{t('adminFinance.payment.loadingCycles')}</p>}
        {memberships.isError && <Notice tone="danger" action={<Button size="sm" variant="secondary" onClick={() => void memberships.refetch()}>{t('common.retry')}</Button>}>{errorText(memberships.error)}</Notice>}
        {member && memberships.isSuccess && payable.length === 0 && (
          <Notice tone="positive" title={t('adminFinance.payment.nothingOutstanding')}>{t('adminFinance.payment.nothingOutstandingBody')}</Notice>
        )}
        {payable.length > 0 && (
          <Select
            label={t('adminFinance.payment.cycle')}
            required
            placeholder={t('adminFinance.payment.cyclePlaceholder')}
            options={payable.map((m) => ({
              value: m.id,
              label: t('adminFinance.payment.cycleOption', { plan: m.plan_name, start: formatDate(m.start_date), end: formatDate(m.end_date), amount: formatINR(m.outstanding_minor) }),
            }))}
            {...register('membership_id')}
            error={errors.membership_id?.message}
          />
        )}
        {selected && (
          <div className="grid grid-cols-3 gap-2 rounded-2xl bg-surface-sunken p-3 text-center text-sm">
            <div><div className="text-xs text-muted">{t('adminFinance.labels.total')}</div><div className="font-semibold tabular">{formatINR(selected.total_minor)}</div></div>
            <div><div className="text-xs text-muted">{t('adminFinance.labels.paid')}</div><div className="font-semibold tabular text-positive-fg">{formatINR(selected.paid_minor)}</div></div>
            <div><div className="text-xs text-muted">{t('adminFinance.payment.outstanding')}</div><div className="font-semibold tabular text-warn-fg">{formatINR(selected.outstanding_minor)}</div></div>
          </div>
        )}
        <div className="grid gap-4 sm:grid-cols-2">
          <Input
            label={t('adminFinance.payment.amountReceived')}
            required
            inputMode="decimal"
            {...register('amount')}
            error={errors.amount?.message ?? (selected && amountMinor !== null && amountMinor > selected.outstanding_minor ? t('adminFinance.payment.moreThanOutstandingShort', { amount: formatINR(selected.outstanding_minor) }) : undefined)}
            hint={selected ? (amountMinor !== null && amountMinor < selected.outstanding_minor ? t('adminFinance.payment.partPayment', { amount: formatINR(selected.outstanding_minor - amountMinor) }) : undefined) : undefined}
          />
          <DateInput label={t('adminFinance.payment.receivedOn')} required max={gymToday()} {...register('received_at')} error={errors.received_at?.message} />
        </div>
        {selected && (
          <Button type="button" size="sm" variant="link" onClick={() => setValue('amount', (selected.outstanding_minor / 100).toFixed(2).replace(/\.00$/, ''), { shouldValidate: true })}>
            {t('adminFinance.payment.fillFull', { amount: formatINR(selected.outstanding_minor) })}
          </Button>
        )}
        <RadioGroup name="mode" label={t('adminFinance.payment.paymentMode')} required options={modeOptions} inputProps={register('mode')} error={errors.mode?.message} />
        <Input label={REFERENCE_LABEL[mode]} optional autoComplete="off" {...register('reference')} error={errors.reference?.message}
          hint={t(mode === 'cash' ? 'adminFinance.payment.optionalCash' : 'adminFinance.payment.referenceOnly')} />
        <Notice tone="info" icon={<ShieldAlert aria-hidden className="size-5" />}>
          {t('adminFinance.payment.neverEnter')}
        </Notice>
        <Textarea label={t('adminFinance.labels.notes')} optional rows={2} {...register('notes')} error={errors.notes?.message} />
        {record.isError && <Notice tone="danger" title={t('adminFinance.payment.notRecorded')}>{errorText(record.error)} {t('adminFinance.payment.nothingSaved')}</Notice>}
      </form>
    </Dialog>
  );
}

// ---------------------------------------------------------------------------
// Reverse / dispute / resolve
// ---------------------------------------------------------------------------

function PaymentSummary({ payment }: { payment: Payment }) {
  const t = useT();
  return (
    <DescriptionList
      columns={2}
      items={[
        { label: t('adminFinance.labels.member'), value: payment.member_name },
        { label: t('adminFinance.labels.amount'), value: <span className="tabular font-semibold">{formatINR(payment.amount_minor)}</span> },
        { label: t('adminFinance.payment.receipt'), value: <span className="tabular">{payment.receipt_no ?? '—'}</span> },
        { label: t('adminFinance.payment.received'), value: <span className="tabular">{formatDateTime(payment.received_at)}</span> },
      ]}
    />
  );
}

export function ReversePaymentDialog({ payment, onClose }: { payment: Payment; onClose: () => void }) {
  const t = useT();
  const qc = useQueryClient();
  return (
    <ConfirmDialog
      open
      onOpenChange={(o) => { if (!o) onClose(); }}
      destructive
      title={t('adminFinance.payment.reverseTitle')}
      description={t('adminFinance.payment.reverseDescription')}
      confirmLabel={t('adminFinance.payment.reversePayment')}
      reasonLabel={t('adminFinance.payment.reverseReason')}
      onConfirm={async (reason) => {
        try {
          await api.payments.reverse(payment.id, reason);
          notify.success(translate('adminFinance.payment.reversed'));
          invalidatePaymentData(qc);
        } catch (error) {
          notify.error(translate('adminFinance.payment.reverseFailed'), errorText(error));
          throw error;
        }
      }}
    >
      <PaymentSummary payment={payment} />
    </ConfirmDialog>
  );
}

export function FlagDisputeDialog({ payment, onClose }: { payment: Payment; onClose: () => void }) {
  const t = useT();
  const qc = useQueryClient();
  return (
    <ConfirmDialog
      open
      onOpenChange={(o) => { if (!o) onClose(); }}
      title={t('adminFinance.payment.flagTitle')}
      description={t('adminFinance.payment.flagDescription')}
      confirmLabel={t('adminFinance.payment.flagForReview')}
      requireReason
      reasonLabel={t('adminFinance.payment.flagReason')}
      onConfirm={async (reason) => {
        try {
          await api.payments.flagDispute(payment.id, reason);
          notify.success(translate('adminFinance.payment.flagged'));
          invalidatePaymentData(qc);
        } catch (error) {
          notify.error(translate('adminFinance.payment.flagFailed'), errorText(error));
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
  note: z.string().trim().min(5, { error: () => translate('adminFinance.payment.resolutionMin') }).max(500),
});

export function ResolveDisputeDialog({ payment, canReverse, onClose }: { payment: Payment; canReverse: boolean; onClose: () => void }) {
  const t = useT();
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
      notify.success(translate(v.resolution === 'upheld' ? 'adminFinance.payment.disputeKept' : 'adminFinance.payment.disputeReversed'));
      invalidatePaymentData(qc);
      onClose();
    },
  });
  return (
    <Dialog
      open
      onOpenChange={(o) => { if (!o) onClose(); }}
      title={t('adminFinance.payment.resolveTitle')}
      dismissible={!save.isPending}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={save.isPending}>{t('common.cancel')}</Button>
          <Button type="submit" form="resolve-form" variant={resolution === 'reversed' ? 'danger' : 'primary'} loading={save.isPending}>
            {t(resolution === 'reversed' ? 'adminFinance.payment.reversePayment' : 'adminFinance.payment.keepPayment')}
          </Button>
        </>
      }
    >
      <form id="resolve-form" noValidate onSubmit={handleSubmit((v) => save.mutate(v))} className="space-y-4 pb-2">
        <PaymentSummary payment={payment} />
        {payment.dispute_reason && <Notice tone="warn" title={t('adminFinance.payment.reportedIssue')}>{payment.dispute_reason}</Notice>}
        <RadioGroup
          name="resolution"
          label={t('adminFinance.payment.outcome')}
          required
          inputProps={register('resolution')}
          options={[
            { value: 'upheld', label: t('adminFinance.payment.upheld'), description: t('adminFinance.payment.upheldHint') },
            { value: 'reversed', label: t('adminFinance.payment.failedReverse'), description: t('adminFinance.payment.failedReverseHint'), disabled: !canReverse },
          ]}
        />
        {!canReverse && <p className="text-xs text-muted">{t('adminFinance.payment.needsReversePermission')}</p>}
        <Textarea label={t('adminFinance.payment.resolutionNote')} required {...register('note')} error={errors.note?.message} placeholder={t('adminFinance.labels.auditPlaceholder')} />
        {save.isError && <Notice tone="danger" title={t('adminFinance.payment.resolveFailed')}>{errorText(save.error)}</Notice>}
      </form>
    </Dialog>
  );
}
