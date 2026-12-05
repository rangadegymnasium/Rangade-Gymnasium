import { useMemo, useState } from 'react';
import { useForm, useWatch } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { api } from '@/lib/api/client';
import { formatINR, parseRupeesToMinor, computeInvoiceTotals } from '@/lib/money';
import { addDaysToDate, daysBetween, formatDate, gymToday } from '@/lib/dates';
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

const dateString = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Choose a date');
const reason = (what: string) => z.string().trim().min(5, `Enter a reason for the ${what} (at least 5 characters)`).max(500);

function invalidateMembershipData(qc: ReturnType<typeof useQueryClient>) {
  for (const key of ['memberships', 'member', 'members', 'payments', 'invoices', 'dashboard']) void qc.invalidateQueries({ queryKey: [key] });
}

// ---------------------------------------------------------------------------
// Create / renew
// ---------------------------------------------------------------------------

const periodSchema = z.object({
  plan_id: z.string().min(1, 'Choose a membership plan'),
  start_date: dateString,
  due_date: z.string().refine((v) => v === '' || /^\d{4}-\d{2}-\d{2}$/.test(v), 'Choose a valid date'),
  discount: z.string().trim().refine((v) => v === '' || parseRupeesToMinor(v) !== null, 'Enter a valid discount amount'),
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
      notify.success(isRenewal ? 'Membership renewed' : 'Membership created', `${m.plan_name}: ${formatDate(m.start_date)} – ${formatDate(m.end_date)}`);
      invalidateMembershipData(qc);
      onDone?.(m);
      onClose();
    },
  });

  const submit = handleSubmit((v) => {
    if (!renewFrom && !member) { setMemberError('Choose a member'); return; }
    if (preview?.discountTooBig) return;
    save.mutate(v);
  });

  const title = isRenewal ? 'Renew membership' : 'New membership';
  return (
    <Dialog
      open
      onOpenChange={(o) => { if (!o) onClose(); }}
      title={title}
      description={isRenewal ? 'Creates a new membership period. The previous period, its payments and invoices stay in history.' : 'Assign a plan and dates. An invoice is created for the amount due.'}
      size="lg"
      dismissible={!save.isPending}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={save.isPending}>Cancel</Button>
          <Button type="submit" form="period-form" loading={save.isPending} loadingText="Saving…" disabled={plans.isPending}>{isRenewal ? 'Renew membership' : 'Create membership'}</Button>
        </>
      }
    >
      <form id="period-form" noValidate onSubmit={submit} className="space-y-4 pb-2">
        {renewFrom ? (
          <div className="rounded-xl border border-line bg-surface-sunken p-3 text-sm">
            <div className="font-semibold text-fg">{renewFrom.member_name} <span className="font-normal text-muted tabular">{renewFrom.member_code}</span></div>
            <div className="mt-1 text-muted">
              Current: {renewFrom.plan_name} · <span className="tabular">{formatDate(renewFrom.start_date)} – {formatDate(renewFrom.end_date)}</span>
            </div>
            {renewFrom.outstanding_minor > 0 && (
              <p className="mt-2 text-warn-fg">The current period still has {formatINR(renewFrom.outstanding_minor)} outstanding. It stays on that period’s invoice.</p>
            )}
          </div>
        ) : (
          <MemberPicker required value={member} onChange={(m) => { setMember(m); setMemberError(undefined); }} error={memberError} autoFocus={!initialMember} />
        )}
        {plans.isError && <Notice tone="danger" title="Couldn’t load plans" action={<Button size="sm" variant="secondary" onClick={() => void plans.refetch()}>Retry</Button>}>{errorText(plans.error)}</Notice>}
        {plans.isSuccess && activePlans.length === 0 && <Notice tone="warn" title="No active plans">Create a plan in the Plan catalogue tab first.</Notice>}
        {renewFrom && !defaultPlan && plans.isSuccess && <Notice tone="info">The previous plan ({renewFrom.plan_name}) is no longer active. Choose a current plan.</Notice>}
        <div className="grid gap-4 sm:grid-cols-2">
          <Select
            label="Plan"
            required
            placeholder={plans.isPending ? 'Loading plans…' : 'Choose a plan'}
            options={activePlans.map((p) => ({ value: p.id, label: `${p.name} · ${durationLabel(p)} · ${formatINR(p.price_minor)}` }))}
            {...register('plan_id')}
            error={errors.plan_id?.message}
          />
          <DateInput label="Start date" required {...register('start_date')} error={errors.start_date?.message} />
          <DateInput label="Fee due date" optional {...register('due_date')} error={errors.due_date?.message} hint="Defaults to the start date" />
          <Input label="Discount (₹)" optional inputMode="decimal" disabled={Boolean(appliedCoupon)} hint={appliedCoupon ? 'Coupon applied instead' : undefined} {...register('discount')} error={errors.discount?.message ?? (preview?.discountTooBig ? 'Discount can’t be more than the plan price' : undefined)} />
        </div>
        <CouponField
          planId={planId}
          memberId={renewFrom?.member_id ?? member?.id ?? null}
          kind={isRenewal ? 'renewal' : 'new'}
          onQuote={setCoupon}
          disabled={!renewFrom && !member}
        />
        {overlap && <Notice tone="warn">The new period starts before the current one ends ({formatDate(renewFrom!.end_date)}). Check the dates if this is not intended.</Notice>}
        {preview && (
          <div className="rounded-xl border border-line p-3">
            <DescriptionList
              columns={3}
              items={[
                { label: 'Period', value: <span className="tabular">{formatDate(startDate)} – {formatDate(preview.end)}</span> },
                { label: 'Grace after expiry', value: <span className="tabular">{plan!.grace_days} days</span> },
                { label: 'Plan price', value: <span className="tabular">{formatINR(plan!.price_minor)}</span> },
                ...(preview.totals.discountMinor > 0 ? [{ label: appliedCoupon ? `Discount (${appliedCoupon.code})` : 'Discount', value: <span className="tabular">−{formatINR(preview.totals.discountMinor)}</span> }] : []),
                ...(preview.taxBps > 0 ? [{ label: `Tax (${formatBps(preview.taxBps)})`, value: <span className="tabular">{formatINR(preview.totals.taxMinor)}</span> }] : []),
                { label: 'Total payable', value: <span className="font-semibold tabular">{formatINR(preview.totals.totalMinor)}</span> },
              ]}
            />
            <p className="mt-2 text-xs text-muted">Final amounts are calculated by the server and shown on the invoice.</p>
          </div>
        )}
        <Textarea label="Notes" optional rows={2} {...register('notes')} />
        {isRenewal && <Input label="Renewal note" optional {...register('reason')} hint="For example: renewed at the front desk, plan upgrade" />}
        <Checkbox label="Create invoice now" description="Recommended. The invoice gets the next financial-year number." {...register('create_invoice')} />
        {save.isError && <Notice tone="danger" title="Couldn’t save the membership">{errorText(save.error)}</Notice>}
      </form>
    </Dialog>
  );
}

// ---------------------------------------------------------------------------
// Freeze
// ---------------------------------------------------------------------------

const freezeSchema = z.object({ freeze_start: dateString, freeze_end: dateString, reason: reason('freeze') })
  .refine((v) => v.freeze_end >= v.freeze_start, { path: ['freeze_end'], message: 'End must be on or after the start date' });
type FreezeForm = z.infer<typeof freezeSchema>;

export function FreezeDialog({ membership, plan, onClose }: { membership: Membership; plan?: MembershipPlan; onClose: () => void }) {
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
    onSuccess: (m) => { notify.success('Membership frozen', `New end date ${formatDate(m.end_date)}`); invalidateMembershipData(qc); onClose(); },
  });
  const blocked = alreadyFrozen || notAllowed;
  return (
    <Dialog
      open
      onOpenChange={(o) => { if (!o) onClose(); }}
      title="Freeze membership"
      description={`${membership.member_name ?? ''} · ${membership.plan_name}`}
      dismissible={!save.isPending}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={save.isPending}>Cancel</Button>
          <Button type="submit" form="freeze-form" loading={save.isPending} disabled={blocked || Boolean(tooLong)}>Freeze membership</Button>
        </>
      }
    >
      <form id="freeze-form" noValidate onSubmit={handleSubmit((v) => save.mutate(v))} className="space-y-4 pb-2">
        {notAllowed && <Notice tone="warn">The {plan?.name} plan does not allow freezes.</Notice>}
        {alreadyFrozen && <Notice tone="warn">A freeze is already recorded ({formatDate(membership.freeze_start)} – {formatDate(membership.freeze_end)}). Use an extension instead.</Notice>}
        <div className="grid gap-4 sm:grid-cols-2">
          <DateInput label="Freeze from" required {...register('freeze_start')} error={errors.freeze_start?.message} disabled={blocked} />
          <DateInput label="Freeze until" required {...register('freeze_end')} error={errors.freeze_end?.message} disabled={blocked} />
        </div>
        {days > 0 && (
          <p className={tooLong ? 'text-sm text-danger-fg' : 'text-sm text-muted'}>
            <span className="tabular">{days}</span> day(s){plan ? ` of ${plan.max_freeze_days} allowed` : ''}. New end date: <span className="font-semibold tabular text-fg">{formatDate(addDaysToDate(membership.end_date, days))}</span>
          </p>
        )}
        <Textarea label="Reason" required {...register('reason')} error={errors.reason?.message} placeholder="Saved to the audit log" disabled={blocked} />
        {save.isError && <Notice tone="danger" title="Couldn’t freeze the membership">{errorText(save.error)}</Notice>}
      </form>
    </Dialog>
  );
}

// ---------------------------------------------------------------------------
// Extend
// ---------------------------------------------------------------------------

const extendSchema = z.object({
  days: z.string().trim().refine((v) => /^\d+$/.test(v) && Number(v) >= 1 && Number(v) <= 365, 'Enter 1 to 365 days'),
  reason: reason('extension'),
});
type ExtendForm = z.infer<typeof extendSchema>;

export function ExtendDialog({ membership, onClose }: { membership: Membership; onClose: () => void }) {
  const qc = useQueryClient();
  const { register, handleSubmit, control, formState: { errors } } = useForm<ExtendForm>({ resolver: zodResolver(extendSchema), defaultValues: { days: '', reason: '' }, mode: 'onTouched' });
  const days = Number(useWatch({ control, name: 'days' }) || 0);
  const save = useMutation({
    mutationFn: (v: ExtendForm) => api.memberships.extend(membership.id, Number(v.days), v.reason.trim()),
    meta: { silentError: true },
    onSuccess: (m) => { notify.success('Membership extended', `New end date ${formatDate(m.end_date)}`); invalidateMembershipData(qc); onClose(); },
  });
  return (
    <Dialog
      open
      onOpenChange={(o) => { if (!o) onClose(); }}
      title="Extend membership"
      description={`${membership.member_name ?? ''} · ends ${formatDate(membership.end_date)}`}
      dismissible={!save.isPending}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={save.isPending}>Cancel</Button>
          <Button type="submit" form="extend-form" loading={save.isPending}>Extend</Button>
        </>
      }
    >
      <form id="extend-form" noValidate onSubmit={handleSubmit((v) => save.mutate(v))} className="space-y-4 pb-2">
        <Input label="Extra days" required inputMode="numeric" {...register('days')} error={errors.days?.message} />
        {days >= 1 && days <= 365 && (
          <p className="text-sm text-muted">New end date: <span className="font-semibold tabular text-fg">{formatDate(addDaysToDate(membership.end_date, days))}</span>. No extra fee is charged.</p>
        )}
        <Textarea label="Reason" required {...register('reason')} error={errors.reason?.message} placeholder="e.g. Gym closed for maintenance – saved to the audit log" />
        {save.isError && <Notice tone="danger" title="Couldn’t extend the membership">{errorText(save.error)}</Notice>}
      </form>
    </Dialog>
  );
}

// ---------------------------------------------------------------------------
// Hold / release
// ---------------------------------------------------------------------------

export function HoldDialog({ membership, onClose }: { membership: Membership; onClose: () => void }) {
  const qc = useQueryClient();
  const onHold = membership.status === 'on_hold' || membership.effective_status === 'on_hold';
  return (
    <ConfirmDialog
      open
      onOpenChange={(o) => { if (!o) onClose(); }}
      title={onHold ? 'Release hold?' : 'Put membership on hold?'}
      description={onHold
        ? 'The membership becomes active again based on its dates.'
        : 'Holding a membership pauses its active status for review (for example a disputed payment). Dates are not changed.'}
      confirmLabel={onHold ? 'Release hold' : 'Put on hold'}
      requireReason
      reasonLabel="Reason"
      onConfirm={async (r) => {
        try {
          await api.memberships.setHold(membership.id, !onHold, r);
          notify.success(onHold ? 'Hold released' : 'Membership on hold');
          invalidateMembershipData(qc);
        } catch (error) {
          notify.error('Couldn’t update the membership', errorText(error));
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
      title={membership.member_name ?? 'Membership'}
      description={<span className="tabular">{membership.member_code} · {membership.plan_name}</span>}
      footer={
        <div className="flex w-full flex-wrap gap-2">
          {!closed && <Button onClick={() => onAction('renew')}>Renew</Button>}
          {!closed && <Button variant="secondary" onClick={() => onAction('freeze')}>Freeze</Button>}
          {!closed && <Button variant="secondary" onClick={() => onAction('extend')}>Extend</Button>}
          {!closed && <Button variant="secondary" onClick={() => onAction('dates')}>Change dates</Button>}
          {!closed && <Button variant="secondary" onClick={() => onAction('hold')}>{status === 'on_hold' ? 'Release hold' : 'Hold'}</Button>}
        </div>
      }
    >
      <div className="space-y-5">
        <div className="flex flex-wrap items-center gap-2">
          <StatusChip status={status} kind="membership" size="md" />
          {membership.days_remaining !== null && status !== 'expired' && (
            <span className="text-sm text-muted tabular">{membership.days_remaining} day(s) left</span>
          )}
        </div>
        <DescriptionList
          columns={2}
          items={[
            { label: 'Start', value: <span className="tabular">{formatDate(membership.start_date)}</span> },
            { label: 'Expiry', value: <span className="tabular">{formatDate(membership.end_date)}</span> },
            { label: 'Fee due', value: <span className="tabular">{formatDate(membership.due_date)}</span> },
            { label: 'Grace', value: <span className="tabular">{membership.grace_days} days (until {formatDate(addDaysToDate(membership.end_date, membership.grace_days))})</span> },
            { label: 'Freeze', value: membership.freeze_start ? <span className="tabular">{formatDate(membership.freeze_start)} – {formatDate(membership.freeze_end)}</span> : 'None' },
            { label: 'Extension', value: <span className="tabular">{membership.extension_days} days</span> },
            { label: 'Price', value: <span className="tabular">{formatINR(membership.price_minor)}</span> },
            { label: 'Discount', value: <span className="tabular">{formatINR(membership.discount_minor)}</span> },
            ...(membership.tax_minor > 0 ? [{ label: 'Tax', value: <span className="tabular">{formatINR(membership.tax_minor)}</span> }] : []),
            { label: 'Total', value: <span className="font-semibold tabular">{formatINR(membership.total_minor)}</span> },
            { label: 'Paid', value: <span className="tabular text-positive-fg">{formatINR(membership.paid_minor)}</span> },
            { label: 'Balance', value: <span className={membership.outstanding_minor > 0 ? 'font-semibold tabular text-warn-fg' : 'tabular'}>{formatINR(membership.outstanding_minor)}</span> },
            { label: 'Invoice', value: membership.invoice ? <span className="tabular">{membership.invoice.invoice_no}</span> : 'Not issued' },
          ]}
        />
        {membership.notes && <p className="whitespace-pre-line rounded-xl bg-surface-sunken p-3 text-sm text-muted">{membership.notes}</p>}
        <div className="flex flex-wrap gap-2">
          {manage_payments && membership.outstanding_minor > 0 && (
            <Link to={`/admin/payments?record=${membership.id}&member=${encodeURIComponent(membership.member_code ?? "")}`} className={buttonStyles({ variant: 'primary', size: 'sm' })}>Record payment</Link>
          )}
          <Link to={`/admin/members/${membership.member_id}`} className={buttonStyles({ variant: 'outline', size: 'sm' })}>Open member</Link>
        </div>
        <section aria-labelledby="period-history">
          <h3 id="period-history" className="mb-2 font-display text-base font-semibold text-fg">Membership history</h3>
          {history.isPending && <p className="text-sm text-muted">Loading history…</p>}
          {history.isError && <Notice tone="danger" action={<Button size="sm" variant="secondary" onClick={() => void history.refetch()}>Retry</Button>}>{errorText(history.error)}</Notice>}
          {history.data && (
            <ol className="divide-y divide-line rounded-xl border border-line">
              {history.data.map((m) => (
                <li key={m.id} className="flex items-center justify-between gap-3 px-3 py-2 text-sm">
                  <div className="min-w-0">
                    <div className="truncate font-medium text-fg">{m.plan_name}{m.id === membership.id && <span className="ml-1 text-xs text-muted">(this period)</span>}</div>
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
