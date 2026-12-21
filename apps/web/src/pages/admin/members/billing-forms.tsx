import type React from 'react';
import { useMemo, useState } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { useAuth } from '@/app/auth-context';
import { computeMembershipEndDate } from '@/lib/membership';
import { computeInvoiceTotals, formatINR, parseRupeesToMinor } from '@/lib/money';
import { formatDate, gymToday } from '@/lib/dates';
import { translate, useT } from '@/lib/i18n';
import { Button, DateInput, DescriptionList, Input, RadioGroup, Select, Textarea } from '@/components/ui';
import type { MembershipPlan, PaymentMode } from '@/types/domain';
import { PAYMENT_MODE_KEY, PAYMENT_MODE_OPTIONS } from './shared';
import { CouponField } from '@/components/coupon-field';
import type { CouponPurchaseKind, CouponQuote } from '@/types/coupons';

const dateString = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, { error: () => translate('adminMembers.billing.chooseDate') });

/* ------------------------------------------------------------------ */
/* Membership plan selection (registration step 5 + renew dialog)      */
/* ------------------------------------------------------------------ */

const planSchema = z.object({
  plan_id: z.string().min(1, { error: () => translate('adminMembers.billing.choosePlan') }),
  start_date: dateString,
  due_date: dateString,
  discount_rupees: z.string().trim().refine((v) => v === '' || parseRupeesToMinor(v) !== null, { error: () => translate('adminMembers.billing.validDiscount') }),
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
  const t = useT();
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
  const { gym } = useAuth();
  const totals = useMemo(
    () => (plan ? computeInvoiceTotals({ priceMinor: plan.price_minor, discountMinor, taxRateBps: gym?.gst_enabled ? plan.tax_rate_bps : 0, taxInclusive: plan.tax_inclusive }) : null),
    [plan, discountMinor, gym?.gst_enabled],
  );

  function submit(values: PlanFormValues) {
    const selected = active.find((p) => p.id === values.plan_id);
    if (!selected) return;
    const discount = appliedCoupon ? 0 : parseRupeesToMinor(values.discount_rupees || '0') ?? 0;
    if (discount > selected.price_minor) {
      setError('discount_rupees', { message: t('adminMembers.billing.discountTooHigh') });
      return;
    }
    const end = computeMembershipEndDate(values.start_date, selected);
    if (values.due_date < values.start_date || values.due_date > end) {
      setError('due_date', { message: t('adminMembers.billing.dueOutsidePeriod') });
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
        label={t('adminMembers.billing.plan')}
        required
        value={planId}
        onChange={(v) => setValue('plan_id', v, { shouldValidate: true })}
        options={active.map((p) => ({
          value: p.id,
          label: `${p.name} · ${formatINR(p.price_minor)}`,
          description: p.description ?? (p.duration_days ? t('adminMembers.billing.durationDays', { count: p.duration_days }) : t('adminMembers.billing.durationMonths', { count: p.duration_months })),
        }))}
        error={errors.plan_id?.message}
      />
      <div className="grid gap-4 sm:grid-cols-3">
        <DateInput
          label={t('adminMembers.billing.startDate')}
          required
          {...register('start_date', { onChange: (e: React.ChangeEvent<HTMLInputElement>) => setValue('due_date', e.target.value) })}
          error={errors.start_date?.message}
        />
        <Field label={t('adminMembers.billing.endDateCalculated')}>
          <p className="flex min-h-11 items-center rounded-xl border border-dashed border-line px-3 text-sm tabular">{endDate ? formatDate(endDate) : '—'}</p>
        </Field>
        <DateInput label={t('adminMembers.billing.feeDueDate')} required min={start} max={endDate ?? undefined} hint={t('adminMembers.billing.feeDueHint')} {...register('due_date')} error={errors.due_date?.message} />
        <Input label={t('adminMembers.billing.discount')} optional inputMode="decimal" className="tabular" placeholder="0" disabled={Boolean(appliedCoupon)} hint={appliedCoupon ? t('adminMembers.billing.couponApplied') : undefined} {...register('discount_rupees')} error={errors.discount_rupees?.message} />
        <Textarea label={t('adminMembers.billing.note')} optional rows={1} containerClassName="sm:col-span-2" {...register('notes')} error={errors.notes?.message} />
      </div>
      {couponKind && (
        <CouponField planId={planId} memberId={memberId} kind={couponKind} onQuote={setCoupon} />
      )}

      {plan && totals && (
        <div className="rounded-2xl bg-surface-sunken p-4">
          <DescriptionList
            columns={3}
            items={[
              { label: t('adminMembers.billing.period'), value: <span className="tabular">{formatDate(start)} – {endDate ? formatDate(endDate) : '—'}</span> },
              { label: t('adminMembers.billing.planFee'), value: <span className="tabular">{formatINR(plan.price_minor)}</span> },
              { label: appliedCoupon ? t('adminMembers.billing.discountWithCode', { code: appliedCoupon.code }) : t('adminMembers.billing.discountLabel'), value: <span className="tabular">{totals.discountMinor ? `− ${formatINR(totals.discountMinor)}` : '—'}</span> },
              ...(taxConfigured
                ? [
                    { label: t('adminMembers.billing.taxableValue'), value: <span className="tabular">{formatINR(totals.taxableMinor)}</span> },
                    { label: t(plan.tax_inclusive ? 'adminMembers.billing.taxIncluded' : 'adminMembers.billing.tax', { rate: (plan.tax_rate_bps / 100).toFixed(2).replace(/\.00$/, '') }), value: <span className="tabular">{formatINR(totals.taxMinor)}</span> },
                  ]
                : []),
              { label: t('adminMembers.billing.totalPayable'), value: <span className="font-display text-lg font-bold tabular">{formatINR(totals.totalMinor)}</span> },
              { label: t('adminMembers.billing.dueOn'), value: <span className="tabular">{formatDate(due)}</span> },
            ]}
          />
        </div>
      )}

      {submitLabel && (
        <div className="flex flex-wrap justify-between gap-3">
          {footerStart ?? <span />}
          <Button type="submit" loading={saving} loadingText={t('common.saving')} disabled={!active.length}>{submitLabel}</Button>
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
  const t = useT();
  const { gym } = useAuth();
  const allowedModes = gym?.settings.payment_modes;
  const modeOptions = useMemo(
    () => (allowedModes?.length ? PAYMENT_MODE_OPTIONS.filter((o) => allowedModes.includes(o.value)) : PAYMENT_MODE_OPTIONS),
    [allowedModes],
  );
  const schema = useMemo(
    () =>
      z
        .object({
          amount_rupees: z.string().trim().refine((v) => (parseRupeesToMinor(v) ?? 0) > 0, { error: () => translate('adminMembers.billing.amountRequired') }),
          mode: z.enum(['cash', 'upi', 'card', 'bank_transfer', 'other']),
          reference: z.string().trim().max(120),
          received_at: dateString.refine((v) => v <= gymToday(), { error: () => translate('adminMembers.billing.futureDate') }),
          notes: z.string().trim().max(500),
        })
        .superRefine((v, ctx) => {
          const minor = parseRupeesToMinor(v.amount_rupees);
          if (minor !== null && minor > balanceMinor) {
            ctx.addIssue({ code: 'custom', path: ['amount_rupees'], message: translate('adminMembers.billing.amountOverBalance', { amount: formatINR(balanceMinor) }) });
          }
          if (v.mode !== 'cash' && !v.reference) {
            ctx.addIssue({ code: 'custom', path: ['reference'], message: translate('adminMembers.billing.referenceRequired') });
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
    defaultValues: { amount_rupees: (balanceMinor / 100).toFixed(2).replace(/\.00$/, ''), mode: modeOptions[0]?.value ?? 'cash', reference: '', received_at: gymToday(), notes: '' },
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
      <Input label={t('adminMembers.billing.amountReceived')} required inputMode="decimal" className="tabular" hint={t('adminMembers.billing.balanceHint', { amount: formatINR(balanceMinor) })} {...register('amount_rupees')} error={errors.amount_rupees?.message} />
      <Select label={t('adminMembers.billing.paymentMode')} required options={modeOptions.map((o) => ({ value: o.value, label: t(PAYMENT_MODE_KEY[o.value]) }))} {...register('mode')} error={errors.mode?.message} />
      <Input label={t('adminMembers.billing.reference')} required={mode !== 'cash'} optional={mode === 'cash'} autoComplete="off" {...register('reference')} error={errors.reference?.message} />
      <DateInput label={t('adminMembers.billing.dateReceived')} required max={gymToday()} {...register('received_at')} error={errors.received_at?.message} />
      <Textarea label={t('adminMembers.billing.note')} optional rows={2} containerClassName="sm:col-span-2" {...register('notes')} error={errors.notes?.message} />
    </form>
  );
}
