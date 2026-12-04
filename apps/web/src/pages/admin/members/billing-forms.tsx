import type React from 'react';
import { useMemo, useState } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { computeMembershipEndDate } from '@/lib/membership';
import { computeInvoiceTotals, formatINR, parseRupeesToMinor } from '@/lib/money';
import { formatDate, gymToday } from '@/lib/dates';
import { Button, DateInput, DescriptionList, Input, RadioGroup, Select, Textarea } from '@/components/ui';
import type { MembershipPlan, PaymentMode } from '@/types/domain';
import { PAYMENT_MODE_OPTIONS } from './shared';
import { CouponField } from '@/components/coupon-field';
import type { CouponPurchaseKind, CouponQuote } from '@/types/coupons';

const dateString = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Choose a valid date');

/* ------------------------------------------------------------------ */
/* Membership plan selection (registration step 5 + renew dialog)      */
/* ------------------------------------------------------------------ */

const planSchema = z.object({
  plan_id: z.string().min(1, 'Choose a membership plan'),
  start_date: dateString,
  due_date: dateString,
  discount_rupees: z.string().trim().refine((v) => v === '' || parseRupeesToMinor(v) !== null, 'Enter a valid discount amount'),
  notes: z.string().trim().max(500),
});
export type PlanFormValues = z.infer<typeof planSchema>;

export interface PlanSubmit {
  plan_id: string;
  start_date: string;
  due_date: string;
  discount_minor: number;
  notes?: string;
  /** Server-validated coupon (discount_minor is then 0; the server applies the coupon). */
  coupon_code?: string;
}

/** Plan picker with computed end date, due date, fee, discount and tax (tax only shown when the plan has tax configured). */
export function MembershipPlanForm({
  formId,
  plans,
  defaultStart,
  onSubmit,
  submitLabel,
  saving,
  footerStart,
  couponKind,
  memberId,
}: {
  formId: string;
  plans: MembershipPlan[];
  defaultStart: string;
  onSubmit: (values: PlanSubmit) => void;
  /** Omit to render without buttons (e.g. inside a Dialog whose footer submits `formId`). */
  submitLabel?: string;
  saving?: boolean;
  footerStart?: React.ReactNode;
  /** Shows the coupon field (new membership or renewal). Omit to hide coupons. */
  couponKind?: CouponPurchaseKind;
  /** Member the plan is for (coupon per-member limits). */
  memberId?: string;
}) {
  const active = plans.filter((p) => p.is_active);
  const [coupon, setCoupon] = useState<CouponQuote | null>(null);
  const {
    register,
    handleSubmit,
    watch,
    setError,
    setValue,
    formState: { errors },
  } = useForm<PlanFormValues>({
    resolver: zodResolver(planSchema),
    defaultValues: { plan_id: active[0]?.id ?? '', start_date: defaultStart, due_date: defaultStart, discount_rupees: '', notes: '' },
  });

  const planId = watch('plan_id');
  const start = watch('start_date');
  const due = watch('due_date');
  const discountText = watch('discount_rupees');
  const plan = active.find((p) => p.id === planId);
  const appliedCoupon = coupon?.valid ? coupon : null;
  const validStart = /^\d{4}-\d{2}-\d{2}$/.test(start);
  const endDate = plan && validStart ? computeMembershipEndDate(start, plan) : null;
  const discountMinor = appliedCoupon ? appliedCoupon.discount_minor : parseRupeesToMinor(discountText || '0') ?? 0;
  const totals = useMemo(
    () => (plan ? computeInvoiceTotals({ priceMinor: plan.price_minor, discountMinor, taxRateBps: plan.tax_rate_bps, taxInclusive: plan.tax_inclusive }) : null),
    [plan, discountMinor],
  );

  function submit(values: PlanFormValues) {
    const selected = active.find((p) => p.id === values.plan_id);
    if (!selected) return;
    const discount = appliedCoupon ? 0 : parseRupeesToMinor(values.discount_rupees || '0') ?? 0;
    if (discount > selected.price_minor) {
      setError('discount_rupees', { message: 'Discount cannot be more than the plan fee' });
      return;
    }
    const end = computeMembershipEndDate(values.start_date, selected);
    if (values.due_date < values.start_date || values.due_date > end) {
      setError('due_date', { message: 'The due date must fall within the membership period' });
      return;
    }
    onSubmit({
      plan_id: values.plan_id,
      start_date: values.start_date,
      due_date: values.due_date,
      discount_minor: discount,
      notes: values.notes || undefined,
      ...(appliedCoupon ? { coupon_code: appliedCoupon.code } : {}),
    });
  }

  const taxConfigured = Boolean(plan && plan.tax_rate_bps > 0);

  return (
    <form id={formId} noValidate onSubmit={handleSubmit(submit)} className="space-y-4">
      <RadioGroup
        name={`${formId}-plan`}
        label="Membership plan"
        required
        value={planId}
        onChange={(v) => setValue('plan_id', v, { shouldValidate: true })}
        options={active.map((p) => ({
          value: p.id,
          label: `${p.name} · ${formatINR(p.price_minor)}`,
          description: p.description ?? (p.duration_days ? `${p.duration_days} days` : `${p.duration_months} month${p.duration_months === 1 ? '' : 's'}`),
        }))}
        error={errors.plan_id?.message}
      />
      <div className="grid gap-4 sm:grid-cols-3">
        <DateInput
          label="Start date"
          required
          {...register('start_date', { onChange: (e: React.ChangeEvent<HTMLInputElement>) => setValue('due_date', e.target.value) })}
          error={errors.start_date?.message}
        />
        <Field label="End date (calculated)">
          <p className="flex min-h-11 items-center rounded-xl border border-dashed border-line px-3 text-sm tabular">{endDate ? formatDate(endDate) : '—'}</p>
        </Field>
        <DateInput label="Fee due date" required min={start} max={endDate ?? undefined} hint="Usually the start date" {...register('due_date')} error={errors.due_date?.message} />
        <Input label="Discount (₹)" optional inputMode="decimal" className="tabular" placeholder="0" disabled={Boolean(appliedCoupon)} hint={appliedCoupon ? 'Coupon applied instead' : undefined} {...register('discount_rupees')} error={errors.discount_rupees?.message} />
        <Textarea label="Note" optional rows={1} containerClassName="sm:col-span-2" {...register('notes')} error={errors.notes?.message} />
      </div>
      {couponKind && (
        <CouponField planId={planId} memberId={memberId} kind={couponKind} onQuote={setCoupon} />
      )}

      {plan && totals && (
        <div className="rounded-2xl bg-surface-sunken p-4">
          <DescriptionList
            columns={3}
            items={[
              { label: 'Period', value: <span className="tabular">{formatDate(start)} – {endDate ? formatDate(endDate) : '—'}</span> },
              { label: 'Plan fee', value: <span className="tabular">{formatINR(plan.price_minor)}</span> },
              { label: appliedCoupon ? `Discount (${appliedCoupon.code})` : 'Discount', value: <span className="tabular">{totals.discountMinor ? `− ${formatINR(totals.discountMinor)}` : '—'}</span> },
              ...(taxConfigured
                ? [
                    { label: 'Taxable value', value: <span className="tabular">{formatINR(totals.taxableMinor)}</span> },
                    { label: `Tax ${(plan.tax_rate_bps / 100).toFixed(2).replace(/\.00$/, '')}%${plan.tax_inclusive ? ' (included)' : ''}`, value: <span className="tabular">{formatINR(totals.taxMinor)}</span> },
                  ]
                : []),
              { label: 'Total payable', value: <span className="font-display text-lg font-bold tabular">{formatINR(totals.totalMinor)}</span> },
              { label: 'Due on', value: <span className="tabular">{formatDate(due)}</span> },
            ]}
          />
        </div>
      )}

      {submitLabel && (
        <div className="flex flex-wrap justify-between gap-3">
          {footerStart ?? <span />}
          <Button type="submit" loading={saving} loadingText="Saving…" disabled={!active.length}>{submitLabel}</Button>
        </div>
      )}
    </form>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <p className="mb-1.5 text-sm font-medium text-fg">{label}</p>
      {children}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Payment form (registration step 6 + member detail)                  */
/* ------------------------------------------------------------------ */

export interface PaymentSubmit {
  amount_minor: number;
  mode: PaymentMode;
  reference?: string;
  received_at: string;
  notes?: string;
}

/** Converts a business date (IST) to an ISO timestamp: now if today, otherwise midday IST. */
export function receivedAtIso(date: string): string {
  if (date === gymToday()) return new Date().toISOString();
  return new Date(`${date}T12:00:00+05:30`).toISOString();
}

export function PaymentForm({
  formId,
  balanceMinor,
  onSubmit,
}: {
  formId: string;
  balanceMinor: number;
  onSubmit: (values: PaymentSubmit) => void;
}) {
  const schema = useMemo(
    () =>
      z
        .object({
          amount_rupees: z.string().trim().refine((v) => (parseRupeesToMinor(v) ?? 0) > 0, 'Enter the amount received'),
          mode: z.enum(['cash', 'upi', 'card', 'bank_transfer', 'other']),
          reference: z.string().trim().max(120),
          received_at: dateString.refine((v) => v <= gymToday(), 'Payment date cannot be in the future'),
          notes: z.string().trim().max(500),
        })
        .superRefine((v, ctx) => {
          const minor = parseRupeesToMinor(v.amount_rupees);
          if (minor !== null && minor > balanceMinor) {
            ctx.addIssue({ code: 'custom', path: ['amount_rupees'], message: `Amount cannot be more than the balance of ${formatINR(balanceMinor)}` });
          }
          if (v.mode !== 'cash' && !v.reference) {
            ctx.addIssue({ code: 'custom', path: ['reference'], message: 'Enter the transaction or reference ID for this payment mode' });
          }
        }),
    [balanceMinor],
  );
  type Values = z.infer<typeof schema>;
  const {
    register,
    handleSubmit,
    watch,
    formState: { errors },
  } = useForm<Values>({
    resolver: zodResolver(schema),
    defaultValues: { amount_rupees: (balanceMinor / 100).toFixed(2).replace(/\.00$/, ''), mode: 'cash', reference: '', received_at: gymToday(), notes: '' },
  });
  const mode = watch('mode');

  return (
    <form
      id={formId}
      noValidate
      className="grid gap-4 sm:grid-cols-2"
      onSubmit={handleSubmit((v) =>
        onSubmit({
          amount_minor: parseRupeesToMinor(v.amount_rupees) ?? 0,
          mode: v.mode,
          reference: v.reference || undefined,
          received_at: receivedAtIso(v.received_at),
          notes: v.notes || undefined,
        }),
      )}
    >
      <Input label="Amount received (₹)" required inputMode="decimal" className="tabular" hint={`Balance ${formatINR(balanceMinor)}`} {...register('amount_rupees')} error={errors.amount_rupees?.message} />
      <Select label="Payment mode" required options={PAYMENT_MODE_OPTIONS} {...register('mode')} error={errors.mode?.message} />
      <Input label="Transaction / reference ID" required={mode !== 'cash'} optional={mode === 'cash'} autoComplete="off" {...register('reference')} error={errors.reference?.message} />
      <DateInput label="Date received" required max={gymToday()} {...register('received_at')} error={errors.received_at?.message} />
      <Textarea label="Note" optional rows={2} containerClassName="sm:col-span-2" {...register('notes')} error={errors.notes?.message} />
    </form>
  );
}
