import { useMemo, useState } from 'react';
import { useForm, useWatch } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { api } from '@/lib/api/client';
import { formatINR, parseRupeesToMinor, computeInvoiceTotals } from '@/lib/money';
import { addDaysToDate, addMonthsToDate, daysBetween, formatDate, gymToday } from '@/lib/dates';
import { computeMembershipEndDate, defaultRenewalStart } from '@/lib/membership';
import {
  Button,
  Checkbox,
  ConfirmDialog,
  DateInput,
  DescriptionList,
  Dialog,
  Input,
  Notice,
  Select,
  Sheet,
  StatusChip,
  Textarea,
  buttonStyles,
  notify,
} from '@/components/ui';
import type { MemberListItem, Membership, MembershipPlan } from '@/types/domain';
import { MemberPicker, errorText, formatBps, usePermissions } from './shared';
import { durationLabel } from './PlanCatalogue';
import { CouponField } from '@/components/coupon-field';
import type { CouponQuote } from '@/types/coupons';
import { T, translate, useT } from '@/lib/i18n';

const dateString = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, { error: () => translate('adminFinance.membership.chooseDate') });
const reason = (key: 'adminFinance.membership.reasonFreeze' | 'adminFinance.membership.reasonExtension') =>
  z.string().trim().min(5, { error: () => translate(key) }).max(500);

function invalidateMembershipData(qc: ReturnType<typeof useQueryClient>) {
  for (const key of ['memberships', 'member', 'members', 'payments', 'invoices', 'dashboard']) void qc.invalidateQueries({ queryKey: [key] });
}

// ---------------------------------------------------------------------------
// Create / renew
// ---------------------------------------------------------------------------

const periodSchema = z.object({
  plan_id: z.string().min(1, { error: () => translate('adminFinance.membership.choosePlan') }),
  start_date: dateString,
  due_date: z.string().refine((v) => v === '' || /^\d{4}-\d{2}-\d{2}$/.test(v), { error: () => translate('adminFinance.membership.validDate') }),
  discount: z.string().trim().refine((v) => v === '' || parseRupeesToMinor(v) !== null, { error: () => translate('adminFinance.membership.validDiscount') }),
  notes: z.string().trim().max(1000),
  create_invoice: z.boolean(),
  reason: z.string().trim().max(500),
});
type PeriodForm = z.infer<typeof periodSchema>;

export interface PeriodDialogProps {
  /** When set, renews this membership into a NEW period; the old one is kept as history. */
  renewFrom?: Membership | null;
  /** Prefill member (create from member detail / deep link). */
  member?: MemberListItem | null;
  onClose: () => void;
  onDone?: (m: Membership) => void;
}

export function MembershipPeriodDialog({ renewFrom, member: initialMember, onClose, onDone }: PeriodDialogProps) {
  const t = useT();
  const qc = useQueryClient();
  const isRenewal = Boolean(renewFrom);
  const [member, setMember] = useState<MemberListItem | null>(initialMember ?? null);
  const [memberError, setMemberError] = useState<string | undefined>();
  const [coupon, setCoupon] = useState<CouponQuote | null>(null);
  const appliedCoupon = coupon?.valid ? coupon : null;
  const plans = useQuery({ queryKey: ['plans', 'active'], queryFn: () => api.plans.list(false) });
  const gym = useQuery({ queryKey: ['gym'], queryFn: () => api.settings.gym(), staleTime: 5 * 60_000 });
  const activePlans = (plans.data ?? []).filter((p) => p.is_active);
  const defaultPlan = renewFrom && activePlans.some((p) => p.id === renewFrom.plan_id) ? renewFrom.plan_id : '';

  const { register, handleSubmit, control, formState: { errors } } = useForm<PeriodForm>({
    resolver: zodResolver(periodSchema),
    values: {
      plan_id: defaultPlan,
      start_date: renewFrom ? defaultRenewalStart(renewFrom.end_date) : gymToday(),
      due_date: '',
      discount: '',
      notes: '',
      create_invoice: true,
      reason: '',
    },
    resetOptions: { keepDirtyValues: true },
    mode: 'onTouched',
  });
  const planId = useWatch({ control, name: 'plan_id' });
  const startDate = useWatch({ control, name: 'start_date' });
  const discountText = useWatch({ control, name: 'discount' });
  const plan: MembershipPlan | undefined = activePlans.find((p) => p.id === planId);

  const preview = useMemo(() => {
    if (!plan || !/^\d{4}-\d{2}-\d{2}$/.test(startDate ?? '')) return null;
    const discount = appliedCoupon ? appliedCoupon.discount_minor : parseRupeesToMinor(discountText ?? '') ?? 0;
    const taxBps = gym.data?.gst_enabled ? plan.tax_rate_bps : 0;
    const totals = computeInvoiceTotals({ priceMinor: plan.price_minor, discountMinor: discount, taxRateBps: taxBps, taxInclusive: plan.tax_inclusive });
    return { end: computeMembershipEndDate(startDate, plan), totals, discountTooBig: discount > plan.price_minor, taxBps };
  }, [plan, startDate, discountText, gym.data?.gst_enabled, appliedCoupon]);

  const overlap = renewFrom && startDate && startDate <= renewFrom.end_date;

  const save = useMutation({
    mutationFn: (v: PeriodForm) => {
      const base = {
        plan_id: v.plan_id,
        start_date: v.start_date,
        due_date: v.due_date || undefined,
        discount_minor: appliedCoupon ? 0 : v.discount ? parseRupeesToMinor(v.discount) ?? 0 : 0,
        ...(appliedCoupon ? { coupon_code: appliedCoupon.code } : {}),
        notes: [v.notes.trim(), isRenewal && v.reason.trim() ? `Renewal note: ${v.reason.trim()}` : ''].filter(Boolean).join('\n') || undefined,
        create_invoice: v.create_invoice,
      };
      if (renewFrom) return api.memberships.renew(renewFrom.id, base);
      return api.memberships.create({ ...base, member_id: member!.id });
    },
    meta: { silentError: true },
    onSuccess: (m) => {
      notify.success(translate(isRenewal ? 'adminFinance.membership.renewed' : 'adminFinance.membership.created'), `${m.plan_name}: ${formatDate(m.start_date)} – ${formatDate(m.end_date)}`);
      invalidateMembershipData(qc);
      onDone?.(m);
      onClose();
    },
  });

  const submit = handleSubmit((v) => {
    if (!renewFrom && !member) { setMemberError(t('adminFinance.labels.chooseMember')); return; }
    if (preview?.discountTooBig) return;
    save.mutate(v);
  });

  const title = t(isRenewal ? 'adminFinance.membership.renewTitle' : 'adminFinance.membership.newTitle');
  return (
    <Dialog
      open
      onOpenChange={(o) => { if (!o) onClose(); }}
      title={title}
      description={t(isRenewal ? 'adminFinance.membership.renewDescription' : 'adminFinance.membership.newDescription')}
      size="lg"
      dismissible={!save.isPending}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={save.isPending}>{t('common.cancel')}</Button>
          <Button type="submit" form="period-form" loading={save.isPending} loadingText={t('common.saving')} disabled={plans.isPending}>{t(isRenewal ? 'adminFinance.membership.renewTitle' : 'adminFinance.membership.create')}</Button>
        </>
      }
    >
      <form id="period-form" noValidate onSubmit={submit} className="space-y-4 pb-2">
        {renewFrom ? (
          <div className="rounded-2xl border border-line bg-surface-sunken p-3 text-sm">
            <div className="font-semibold text-fg">{renewFrom.member_name} <span className="font-normal text-muted tabular">{renewFrom.member_code}</span></div>
            <div className="mt-1 text-muted">
              <T k="adminFinance.membership.current" values={{ plan: renewFrom.plan_name, period: <span className="tabular">{formatDate(renewFrom.start_date)} – {formatDate(renewFrom.end_date)}</span> }} />
            </div>
            {renewFrom.outstanding_minor > 0 && (
              <p className="mt-2 text-warn-fg">{t('adminFinance.membership.outstandingWarn', { amount: formatINR(renewFrom.outstanding_minor) })}</p>
            )}
          </div>
        ) : (
          <MemberPicker required value={member} onChange={(m) => { setMember(m); setMemberError(undefined); }} error={memberError} autoFocus={!initialMember} />
        )}
        {plans.isError && <Notice tone="danger" title={t('adminFinance.membership.plansFailed')} action={<Button size="sm" variant="secondary" onClick={() => void plans.refetch()}>{t('common.retry')}</Button>}>{errorText(plans.error)}</Notice>}
        {plans.isSuccess && activePlans.length === 0 && <Notice tone="warn" title={t('adminFinance.membership.noActivePlans')}>{t('adminFinance.membership.createPlanFirst')}</Notice>}
        {renewFrom && !defaultPlan && plans.isSuccess && <Notice tone="info">{t('adminFinance.membership.previousInactive', { plan: renewFrom.plan_name })}</Notice>}
        <div className="grid gap-4 sm:grid-cols-2">
          <Select
            label={t('adminFinance.labels.plan')}
            required
            placeholder={t(plans.isPending ? 'adminFinance.membership.loadingPlans' : 'adminFinance.membership.choosePlanPlaceholder')}
            options={activePlans.map((p) => ({ value: p.id, label: `${p.name} · ${durationLabel(p)} · ${formatINR(p.price_minor)}` }))}
            {...register('plan_id')}
            error={errors.plan_id?.message}
          />
          <DateInput label={t('adminFinance.labels.startDate')} required {...register('start_date')} error={errors.start_date?.message} />
          <DateInput label={t('adminFinance.labels.feeDueDate')} optional {...register('due_date')} error={errors.due_date?.message} hint={t('adminFinance.membership.dueDefaults')} />
          <Input label={t('adminFinance.membership.discountRupees')} optional inputMode="decimal" disabled={Boolean(appliedCoupon)} hint={appliedCoupon ? t('adminFinance.membership.couponInstead') : undefined} {...register('discount')} error={errors.discount?.message ?? (preview?.discountTooBig ? t('adminFinance.membership.discountTooBig') : undefined)} />
        </div>
        <CouponField
          planId={planId}
          memberId={renewFrom?.member_id ?? member?.id ?? null}
          kind={isRenewal ? 'renewal' : 'new'}
          onQuote={setCoupon}
          disabled={!renewFrom && !member}
        />
        {overlap && <Notice tone="warn">{t('adminFinance.membership.overlap', { date: formatDate(renewFrom!.end_date) })}</Notice>}
        {preview && (
          <div className="rounded-2xl border border-line p-3">
            <DescriptionList
              columns={3}
              items={[
                { label: t('adminFinance.labels.period'), value: <span className="tabular">{formatDate(startDate)} – {formatDate(preview.end)}</span> },
                { label: t('adminFinance.membership.graceAfterExpiry'), value: <span className="tabular">{t('adminFinance.labels.days', { count: plan!.grace_days })}</span> },
                { label: t('adminFinance.membership.planPrice'), value: <span className="tabular">{formatINR(plan!.price_minor)}</span> },
                ...(preview.totals.discountMinor > 0 ? [{ label: appliedCoupon ? t('adminFinance.membership.discountCode', { code: appliedCoupon.code }) : t('adminFinance.labels.discount'), value: <span className="tabular">−{formatINR(preview.totals.discountMinor)}</span> }] : []),
                ...(preview.taxBps > 0 ? [{ label: t('adminFinance.labels.taxRate', { rate: formatBps(preview.taxBps) }), value: <span className="tabular">{formatINR(preview.totals.taxMinor)}</span> }] : []),
                { label: t('adminFinance.membership.totalPayable'), value: <span className="font-semibold tabular">{formatINR(preview.totals.totalMinor)}</span> },
              ]}
            />
            <p className="mt-2 text-xs text-muted">{t('adminFinance.membership.serverCalculates')}</p>
          </div>
        )}
        <Textarea label={t('adminFinance.labels.notes')} optional rows={2} {...register('notes')} />
        {isRenewal && <Input label={t('adminFinance.membership.renewalNote')} optional {...register('reason')} hint={t('adminFinance.membership.renewalNoteHint')} />}
        <Checkbox label={t('adminFinance.membership.createInvoice')} description={t('adminFinance.membership.createInvoiceHint')} {...register('create_invoice')} />
        {save.isError && <Notice tone="danger" title={t('adminFinance.membership.saveFailed')}>{errorText(save.error)}</Notice>}
      </form>
    </Dialog>
  );
}

// ---------------------------------------------------------------------------
// Freeze
// ---------------------------------------------------------------------------

const freezeSchema = z.object({ freeze_start: dateString, freeze_end: dateString, reason: reason('adminFinance.membership.reasonFreeze') })
  .refine((v) => v.freeze_end >= v.freeze_start, { path: ['freeze_end'], error: () => translate('adminFinance.membership.endAfterStart') });
type FreezeForm = z.infer<typeof freezeSchema>;

export function FreezeDialog({ membership, plan, onClose }: { membership: Membership; plan?: MembershipPlan; onClose: () => void }) {
  const t = useT();
  const qc = useQueryClient();
  const today = gymToday();
  const { register, handleSubmit, control, formState: { errors } } = useForm<FreezeForm>({
    resolver: zodResolver(freezeSchema),
    defaultValues: { freeze_start: today > membership.start_date ? today : membership.start_date, freeze_end: '', reason: '' },
    mode: 'onTouched',
  });
  const start = useWatch({ control, name: 'freeze_start' });
  const end = useWatch({ control, name: 'freeze_end' });
  const days = start && end && end >= start ? daysBetween(start, end) + 1 : 0;
  const tooLong = plan && days > plan.max_freeze_days;
  const alreadyFrozen = Boolean(membership.freeze_start && membership.freeze_end);
  const notAllowed = plan ? !plan.freeze_allowed : false;

  const save = useMutation({
    mutationFn: (v: FreezeForm) => api.memberships.freeze(membership.id, v.freeze_start, v.freeze_end, v.reason.trim()),
    meta: { silentError: true },
    onSuccess: (m) => { notify.success(translate('adminFinance.membership.frozen'), translate('adminFinance.membership.newEndDate', { date: formatDate(m.end_date) })); invalidateMembershipData(qc); onClose(); },
  });
  const blocked = alreadyFrozen || notAllowed;
  return (
    <Dialog
      open
      onOpenChange={(o) => { if (!o) onClose(); }}
      title={t('adminFinance.membership.freezeTitle')}
      description={`${membership.member_name ?? ''} · ${membership.plan_name}`}
      dismissible={!save.isPending}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={save.isPending}>{t('common.cancel')}</Button>
          <Button type="submit" form="freeze-form" loading={save.isPending} disabled={blocked || Boolean(tooLong)}>{t('adminFinance.membership.freezeTitle')}</Button>
        </>
      }
    >
      <form id="freeze-form" noValidate onSubmit={handleSubmit((v) => save.mutate(v))} className="space-y-4 pb-2">
        {notAllowed && <Notice tone="warn">{t('adminFinance.membership.noFreezes', { plan: plan?.name ?? '' })}</Notice>}
        {alreadyFrozen && <Notice tone="warn">{t('adminFinance.membership.alreadyFrozen', { start: formatDate(membership.freeze_start), end: formatDate(membership.freeze_end) })}</Notice>}
        <div className="grid gap-4 sm:grid-cols-2">
          <DateInput label={t('adminFinance.membership.freezeFrom')} required {...register('freeze_start')} error={errors.freeze_start?.message} disabled={blocked} />
          <DateInput label={t('adminFinance.membership.freezeUntil')} required {...register('freeze_end')} error={errors.freeze_end?.message} disabled={blocked} />
        </div>
        {days > 0 && (
          <p className={tooLong ? 'text-sm text-danger-fg' : 'text-sm text-muted'}>
            {plan
              ? <T k="adminFinance.membership.freezeDaysOf" values={{ count: days, max: plan.max_freeze_days, date: <span className="font-semibold tabular text-fg">{formatDate(addDaysToDate(membership.end_date, days))}</span> }} />
              : <T k="adminFinance.membership.freezeDays" values={{ count: days, date: <span className="font-semibold tabular text-fg">{formatDate(addDaysToDate(membership.end_date, days))}</span> }} />}
          </p>
        )}
        <Textarea label={t('common.reason')} required {...register('reason')} error={errors.reason?.message} placeholder={t('adminFinance.labels.auditPlaceholder')} disabled={blocked} />
        {save.isError && <Notice tone="danger" title={t('adminFinance.membership.freezeFailed')}>{errorText(save.error)}</Notice>}
      </form>
    </Dialog>
  );
}

// ---------------------------------------------------------------------------
// Extend
// ---------------------------------------------------------------------------

const extendSchema = z
  .object({
    days: z.string().trim().refine((v) => /^\d+$/.test(v) && Number(v) >= 1 && Number(v) <= 365, { error: () => translate('adminFinance.membership.daysRange') }),
    amount: z.string().trim().refine((v) => { const m = parseRupeesToMinor(v); return m !== null && m > 0; }, { error: () => translate('validation.amount', { label: translate('validation.paymentAmount') }) }),
    discount: z.string().trim().refine((v) => v === '' || parseRupeesToMinor(v) !== null, { error: () => translate('adminFinance.membership.validDiscount') }),
    reason: reason('adminFinance.membership.reasonExtension'),
  })
  .refine((values) => {
    const amount = parseRupeesToMinor(values.amount);
    const discount = values.discount ? parseRupeesToMinor(values.discount) : 0;
    return amount !== null && discount !== null && discount <= amount;
  }, { path: ['discount'], message: translate('adminFinance.membership.discountTooHigh') });
type ExtendForm = z.infer<typeof extendSchema>;

export function ExtendDialog({ membership, onClose }: { membership: Membership; onClose: () => void }) {
  const t = useT();
  const qc = useQueryClient();
  const { register, handleSubmit, control, setValue, getValues, formState: { errors } } = useForm<ExtendForm>({ resolver: zodResolver(extendSchema), defaultValues: { days: '', amount: '', discount: '', reason: '' }, mode: 'onTouched' });
  const days = Number(useWatch({ control, name: 'days' }) || 0);
  const oneMonthDays = daysBetween(membership.end_date, addMonthsToDate(membership.end_date, 1));
  const twoMonthsDays = daysBetween(membership.end_date, addMonthsToDate(membership.end_date, 2));
  const presets = [
    { label: t('adminMembers.memberships.addOnOneMonth'), days: oneMonthDays, reason: t('adminMembers.memberships.addOnOneMonthReason') },
    { label: t('adminMembers.memberships.addOnTwoMonths'), days: twoMonthsDays, reason: t('adminMembers.memberships.addOnTwoMonthsReason') },
  ];
  const applyPreset = (presetDays: number, presetReason: string) => {
    setValue('days', String(presetDays), { shouldValidate: true, shouldDirty: true });
    const currentReason = getValues('reason').trim();
    if (!currentReason || presets.some((p) => p.reason === currentReason)) {
      setValue('reason', presetReason, { shouldValidate: true, shouldDirty: true });
    }
  };
  const save = useMutation({
    mutationFn: (v: ExtendForm) => api.memberships.extend(
      membership.id,
      Number(v.days),
      v.reason.trim(),
      parseRupeesToMinor(v.amount)!,
      v.discount ? parseRupeesToMinor(v.discount) ?? 0 : 0,
    ),
    meta: { silentError: true },
    onSuccess: (m) => { notify.success(translate('adminFinance.membership.extended'), translate('adminFinance.membership.newEndDate', { date: formatDate(m.end_date) })); invalidateMembershipData(qc); onClose(); },
  });
  return (
    <Dialog
      open
      onOpenChange={(o) => { if (!o) onClose(); }}
      title={t('adminFinance.membership.extendTitle')}
      description={t('adminFinance.membership.endsOn', { name: membership.member_name ?? '', date: formatDate(membership.end_date) })}
      dismissible={!save.isPending}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={save.isPending}>{t('common.cancel')}</Button>
          <Button type="submit" form="extend-form" loading={save.isPending}>{t('adminFinance.membership.extend')}</Button>
        </>
      }
    >
      <form id="extend-form" noValidate onSubmit={handleSubmit((v) => save.mutate(v))} className="space-y-4 pb-2">
        <div className="space-y-1.5">
          <span className="block text-xs font-medium text-muted">{t('adminMembers.memberships.addOnPresets')}</span>
          <div className="flex flex-wrap gap-2">
            {presets.map((p) => (
              <Button
                key={p.label}
                type="button"
                size="sm"
                variant={days === p.days ? 'primary' : 'secondary'}
                onClick={() => applyPreset(p.days, p.reason)}
              >
                {p.label} ({p.days}d)
              </Button>
            ))}
          </div>
        </div>
        <Input label={t('adminFinance.membership.extraDays')} required inputMode="numeric" {...register('days')} error={errors.days?.message} />
        {days >= 1 && days <= 365 && (
          <p className="text-sm text-muted"><T k="adminFinance.membership.extendPreview" values={{ date: <span className="font-semibold tabular text-fg">{formatDate(addDaysToDate(membership.end_date, days))}</span> }} /></p>
        )}
        <Input
          label={t('adminFinance.labels.amountRupees')}
          required
          inputMode="decimal"
          {...register('amount')}
          error={errors.amount?.message}
          hint={t('adminFinance.membership.addOnInvoiceHint')}
        />
        <Input
          label={t('adminFinance.membership.discountRupees')}
          optional
          inputMode="decimal"
          {...register('discount')}
          error={errors.discount?.message}
        />
        <Textarea label={t('common.reason')} required {...register('reason')} error={errors.reason?.message} placeholder={t('adminFinance.membership.extendPlaceholder')} />
        {save.isError && <Notice tone="danger" title={t('adminFinance.membership.extendFailed')}>{errorText(save.error)}</Notice>}
      </form>
    </Dialog>
  );
}

// ---------------------------------------------------------------------------
// Hold / release
// ---------------------------------------------------------------------------

export function HoldDialog({ membership, onClose }: { membership: Membership; onClose: () => void }) {
  const t = useT();
  const qc = useQueryClient();
  const onHold = membership.status === 'on_hold' || membership.effective_status === 'on_hold';
  return (
    <ConfirmDialog
      open
      onOpenChange={(o) => { if (!o) onClose(); }}
      title={t(onHold ? 'adminFinance.membership.releaseTitle' : 'adminFinance.membership.holdTitle')}
      description={t(onHold ? 'adminFinance.membership.releaseDescription' : 'adminFinance.membership.holdDescription')}
      confirmLabel={t(onHold ? 'adminFinance.membership.releaseHold' : 'adminFinance.membership.putOnHold')}
      requireReason
      reasonLabel={t('common.reason')}
      onConfirm={async (r) => {
        try {
          await api.memberships.setHold(membership.id, !onHold, r);
          notify.success(translate(onHold ? 'adminFinance.membership.holdReleased' : 'adminFinance.membership.onHold'));
          invalidateMembershipData(qc);
        } catch (error) {
          notify.error(translate('adminFinance.membership.updateFailed'), errorText(error));
          throw error;
        }
      }}
    >
      <p className="text-sm text-muted">{membership.member_name} · {membership.plan_name}</p>
    </ConfirmDialog>
  );
}

// ---------------------------------------------------------------------------
// Detail sheet
// ---------------------------------------------------------------------------

export type MembershipAction = 'renew' | 'freeze' | 'extend' | 'dates' | 'hold';

export function MembershipSheet({ membership, onClose, onAction }: { membership: Membership; onClose: () => void; onAction: (a: MembershipAction) => void }) {
  const t = useT();
  const { manage_payments } = usePermissions();
  const status = membership.effective_status ?? membership.status;
  const history = useQuery({
    queryKey: ['memberships', 'member', membership.member_id],
    queryFn: () => api.memberships.forMember(membership.member_id),
  });
  const closed = status === 'cancelled';
  return (
    <Sheet
      open
      onOpenChange={(o) => { if (!o) onClose(); }}
      title={membership.member_name ?? t('adminFinance.membership.sheetFallback')}
      description={<span className="tabular">{membership.member_code} · {membership.plan_name}</span>}
      footer={
        <div className="flex w-full flex-wrap gap-2">
          {!closed && <Button onClick={() => onAction('renew')}>{t('adminFinance.membership.renew')}</Button>}
          {status === 'active' && <Button variant="secondary" onClick={() => onAction('freeze')}>{t('adminFinance.membership.freeze')}</Button>}
          {(status === 'active' || status === 'frozen' || status === 'on_hold') && <Button variant="secondary" onClick={() => onAction('extend')}>{t('adminFinance.membership.extend')}</Button>}
          {!closed && <Button variant="secondary" onClick={() => onAction('dates')}>{t('adminFinance.membership.changeDates')}</Button>}
          {(status === 'active' || status === 'on_hold') && <Button variant="secondary" onClick={() => onAction('hold')}>{t(status === 'on_hold' ? 'adminFinance.membership.releaseHold' : 'adminFinance.membership.hold')}</Button>}
        </div>
      }
    >
      <div className="space-y-5">
        <div className="flex flex-wrap items-center gap-2">
          <StatusChip status={status} kind="membership" size="md" />
          {membership.days_remaining !== null && status !== 'expired' && (
            <span className="text-sm text-muted tabular">{t('adminFinance.labels.daysLeft', { count: membership.days_remaining })}</span>
          )}
        </div>
        <DescriptionList
          columns={2}
          items={[
            { label: t('adminFinance.membership.start'), value: <span className="tabular">{formatDate(membership.start_date)}</span> },
            { label: t('adminFinance.membership.expiry'), value: <span className="tabular">{formatDate(membership.end_date)}</span> },
            { label: t('adminFinance.membership.feeDue'), value: <span className="tabular">{formatDate(membership.due_date)}</span> },
            { label: t('adminFinance.membership.grace'), value: <span className="tabular">{t('adminFinance.membership.graceUntil', { count: membership.grace_days, date: formatDate(addDaysToDate(membership.end_date, membership.grace_days)) })}</span> },
            { label: t('adminFinance.membership.freeze'), value: membership.freeze_start ? <span className="tabular">{formatDate(membership.freeze_start)} – {formatDate(membership.freeze_end)}</span> : t('adminFinance.membership.none') },
            { label: t('adminFinance.membership.extension'), value: <span className="tabular">{t('adminFinance.labels.days', { count: membership.extension_days })}</span> },
            { label: t('adminFinance.membership.price'), value: <span className="tabular">{formatINR(membership.price_minor)}</span> },
            { label: t('adminFinance.labels.discount'), value: <span className="tabular">{formatINR(membership.discount_minor)}</span> },
            ...(membership.tax_minor > 0 ? [{ label: t('adminFinance.labels.tax'), value: <span className="tabular">{formatINR(membership.tax_minor)}</span> }] : []),
            { label: t('adminFinance.labels.total'), value: <span className="font-semibold tabular">{formatINR(membership.total_minor)}</span> },
            { label: t('adminFinance.labels.paid'), value: <span className="tabular text-positive-fg">{formatINR(membership.paid_minor)}</span> },
            { label: t('adminFinance.labels.balance'), value: <span className={membership.outstanding_minor > 0 ? 'font-semibold tabular text-warn-fg' : 'tabular'}>{formatINR(membership.outstanding_minor)}</span> },
            { label: t('adminFinance.membership.invoice'), value: membership.invoice ? <span className="tabular">{membership.invoice.invoice_no}</span> : t('adminFinance.membership.notIssued') },
          ]}
        />
        {membership.notes && <p className="whitespace-pre-line rounded-xl bg-surface-sunken p-3 text-sm text-muted">{membership.notes}</p>}
        <div className="flex flex-wrap gap-2">
          {manage_payments && membership.outstanding_minor > 0 && (
            <Link to={`/admin/payments?record=${membership.id}&member=${encodeURIComponent(membership.member_code ?? "")}`} className={buttonStyles({ variant: 'primary', size: 'sm' })}>{t('adminFinance.labels.recordPayment')}</Link>
          )}
          <Link to={`/admin/members/${membership.member_id}`} className={buttonStyles({ variant: 'outline', size: 'sm' })}>{t('adminFinance.labels.openMember')}</Link>
        </div>
        <section aria-labelledby="period-history">
          <h3 id="period-history" className="mb-2 font-display text-base font-semibold text-fg">{t('adminFinance.membership.history')}</h3>
          {history.isPending && <p className="text-sm text-muted">{t('adminFinance.membership.loadingHistory')}</p>}
          {history.isError && <Notice tone="danger" action={<Button size="sm" variant="secondary" onClick={() => void history.refetch()}>{t('common.retry')}</Button>}>{errorText(history.error)}</Notice>}
          {history.data && (
            <ol className="divide-y divide-line rounded-2xl border border-line">
              {history.data.map((m) => (
                <li key={m.id} className="flex items-center justify-between gap-3 px-3 py-2 text-sm">
                  <div className="min-w-0">
                    <div className="truncate font-medium text-fg">{m.plan_name}{m.id === membership.id && <span className="ml-1 text-xs text-muted">{t('adminFinance.membership.thisPeriod')}</span>}</div>
                    <div className="text-xs text-muted tabular">{formatDate(m.start_date)} – {formatDate(m.end_date)} · {formatINR(m.total_minor)}</div>
                  </div>
                  <StatusChip status={m.effective_status ?? m.status} kind="membership" />
                </li>
              ))}
            </ol>
          )}
        </section>
      </div>
    </Sheet>
  );
}
