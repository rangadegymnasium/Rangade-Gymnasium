import { useMemo, useState } from 'react';
import { useForm, useWatch } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { History, Pencil, Plus, Power, TicketPercent } from 'lucide-react';
import { api } from '@/lib/api/client';
import { COUPON_CODE_PATTERN, couponDiscountMinor, describeCouponValue, normaliseCouponCode } from '@/lib/coupons';
import { formatDate, formatDateTime } from '@/lib/dates';
import { formatINR, formatINRPlain, parseRupeesToMinor } from '@/lib/money';
import { useDebouncedValue } from '@/hooks/useDebouncedValue';
import {
  Button,
  Checkbox,
  Chip,
  ConfirmDialog,
  DataTable,
  DateInput,
  Dialog,
  FilterBar,
  Input,
  Notice,
  PageHeader,
  PermissionDenied,
  RadioGroup,
  Select,
  StatusChip,
  Switch,
  Textarea,
  notify,
  type DataTableColumn,
} from '@/components/ui';
import type { MembershipPlan } from '@/types/domain';
import type { Coupon, CouponAppliesTo, CouponInput, CouponRedemption, CouponStatus } from '@/types/coupons';
import { errorText, usePermissions } from '../finance/shared';
import { T, translate, useT } from '@/lib/i18n';

const PAGE_SIZE = 25;

const STATUS_VALUES: Array<CouponStatus | 'all'> = ['all', 'active', 'scheduled', 'expired', 'exhausted', 'inactive'];

const STATUS_CHIP: Record<CouponStatus, string> = {
  active: 'active',
  scheduled: 'scheduled',
  expired: 'expired',
  exhausted: 'completed',
  inactive: 'deactivated',
};

const APPLIES_VALUES: CouponAppliesTo[] = ['new', 'renewal', 'both'];

/** Optional rupee amount: blank, or a positive amount. */
const optionalMoney = () =>
  z.string().trim().refine((v) => {
    if (!v) return true;
    const m = parseRupeesToMinor(v);
    return m !== null && m > 0;
  }, { error: () => translate('adminFinance.coupons.maxDiscountInvalid') });

const optionalCount = (key: 'adminFinance.coupons.maxRedemptionsInvalid' | 'adminFinance.coupons.perMemberInvalid') =>
  z.string().trim().refine((v) => !v || (/^\d+$/.test(v) && Number(v) >= 1 && Number(v) <= 100000), { error: () => translate(key) });

const couponSchema = z
  .object({
    code: z.string().trim().transform(normaliseCouponCode).refine((v) => COUPON_CODE_PATTERN.test(v), { error: () => translate('adminFinance.coupons.codePattern') }),
    description: z.string().trim().max(300, { error: () => translate('adminFinance.coupons.descriptionMax') }),
    kind: z.enum(['percent', 'flat']),
    percent: z.string().trim(),
    amount: z.string().trim(),
    max_discount: optionalMoney(),
    min_amount: z.string().trim().refine((v) => !v || parseRupeesToMinor(v) !== null, { error: () => translate('adminFinance.coupons.minAmountInvalid') }),
    valid_from: z.string(),
    valid_to: z.string(),
    max_redemptions: optionalCount('adminFinance.coupons.maxRedemptionsInvalid'),
    per_member_limit: optionalCount('adminFinance.coupons.perMemberInvalid'),
    applies_to: z.enum(['new', 'renewal', 'both']),
    all_plans: z.boolean(),
    plan_ids: z.array(z.string()),
    active: z.boolean(),
  })
  .superRefine((v, ctx) => {
    if (v.kind === 'percent') {
      const n = Number(v.percent);
      if (!/^\d{1,3}(\.\d{1,2})?$/.test(v.percent) || n <= 0 || n > 100) {
        ctx.addIssue({ code: 'custom', path: ['percent'], message: translate('adminFinance.coupons.percentRange') });
      }
    } else {
      const m = parseRupeesToMinor(v.amount);
      if (m === null || m <= 0) ctx.addIssue({ code: 'custom', path: ['amount'], message: translate('adminFinance.coupons.flatRequired') });
    }
    if (v.valid_from && v.valid_to && v.valid_to < v.valid_from) {
      ctx.addIssue({ code: 'custom', path: ['valid_to'], message: translate('adminFinance.coupons.endAfterStart') });
    }
    if (!v.all_plans && v.plan_ids.length === 0) {
      ctx.addIssue({ code: 'custom', path: ['plan_ids'], message: translate('adminFinance.coupons.planRequired') });
    }
  });
type CouponForm = z.input<typeof couponSchema>;
type CouponFormOut = z.output<typeof couponSchema>;

const rupees = (minor: number | null | undefined) => (minor == null ? '' : formatINRPlain(minor).replace(/,/g, '').replace(/\.00$/, ''));

function toForm(coupon: Coupon | null): CouponForm {
  return {
    code: coupon?.code ?? '',
    description: coupon?.description ?? '',
    kind: coupon?.kind ?? 'percent',
    percent: coupon?.percent_bps != null ? String(coupon.percent_bps / 100) : '',
    amount: rupees(coupon?.amount_minor),
    max_discount: rupees(coupon?.max_discount_minor),
    min_amount: coupon?.min_amount_minor ? rupees(coupon.min_amount_minor) : '',
    valid_from: coupon?.valid_from ?? '',
    valid_to: coupon?.valid_to ?? '',
    max_redemptions: coupon?.max_redemptions != null ? String(coupon.max_redemptions) : '',
    per_member_limit: coupon?.per_member_limit != null ? String(coupon.per_member_limit) : coupon ? '' : '1',
    applies_to: coupon?.applies_to ?? 'both',
    all_plans: !coupon?.plan_ids?.length,
    plan_ids: coupon?.plan_ids ?? [],
    active: coupon?.active ?? true,
  };
}

function toInput(v: CouponFormOut): CouponInput {
  return {
    code: v.code,
    description: v.description || null,
    kind: v.kind,
    percent_bps: v.kind === 'percent' ? Math.round(Number(v.percent) * 100) : null,
    amount_minor: v.kind === 'flat' ? parseRupeesToMinor(v.amount) : null,
    max_discount_minor: v.kind === 'percent' && v.max_discount ? parseRupeesToMinor(v.max_discount) : null,
    min_amount_minor: v.min_amount ? parseRupeesToMinor(v.min_amount) ?? 0 : 0,
    valid_from: v.valid_from || null,
    valid_to: v.valid_to || null,
    max_redemptions: v.max_redemptions ? Number(v.max_redemptions) : null,
    per_member_limit: v.per_member_limit ? Number(v.per_member_limit) : null,
    applies_to: v.applies_to,
    plan_ids: v.all_plans ? null : v.plan_ids,
    active: v.active,
  };
}

function validityLabel(c: Pick<Coupon, 'valid_from' | 'valid_to'>): string {
  if (c.valid_from && c.valid_to) return `${formatDate(c.valid_from)} – ${formatDate(c.valid_to)}`;
  if (c.valid_from) return translate('adminFinance.coupons.validFromDate', { date: formatDate(c.valid_from) });
  if (c.valid_to) return translate('adminFinance.coupons.validUntilDate', { date: formatDate(c.valid_to) });
  return translate('adminFinance.coupons.noEndDate');
}

export default function CouponsPage() {
  const t = useT();
  const perms = usePermissions();
  const qc = useQueryClient();
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState<CouponStatus | 'all'>('all');
  const [page, setPage] = useState(1);
  const debouncedSearch = useDebouncedValue(search.trim(), 300);
  const [editing, setEditing] = useState<Coupon | 'new' | null>(null);
  const [toggling, setToggling] = useState<Coupon | null>(null);
  const [history, setHistory] = useState<Coupon | null>(null);

  const coupons = useQuery({
    queryKey: ['coupons', 'list', debouncedSearch, status, page],
    queryFn: () => api.coupons.list({ search: debouncedSearch || undefined, status, page, page_size: PAGE_SIZE }),
    enabled: perms.manage_coupons,
    placeholderData: keepPreviousData,
  });
  const plans = useQuery({ queryKey: ['plans', 'catalogue', true], queryFn: () => api.plans.list(true), enabled: perms.manage_coupons });

  const setActive = useMutation({
    mutationFn: ({ coupon, reason }: { coupon: Coupon; reason: string }) => api.coupons.setActive(coupon.id, !coupon.active, reason),
    meta: { silentError: true },
    onSuccess: (coupon) => {
      notify.success(translate(coupon.active ? 'adminFinance.coupons.activated' : 'adminFinance.coupons.deactivated', { code: coupon.code }));
      void qc.invalidateQueries({ queryKey: ['coupons'] });
    },
  });

  if (!perms.manage_coupons) {
    return <PermissionDenied description={t('adminFinance.coupons.denied')} backTo="/admin" />;
  }

  const planNames = new Map((plans.data ?? []).map((p) => [p.id, p.name]));
  const columns: DataTableColumn<Coupon>[] = [
    {
      id: 'code', header: t('adminFinance.coupons.coupon'),
      cell: (c) => (
        <div className="min-w-0">
          <div className="font-semibold tabular text-fg">{c.code}</div>
          {c.description && <div className="max-w-xs truncate text-xs text-muted">{c.description}</div>}
        </div>
      ),
    },
    { id: 'value', header: t('adminFinance.labels.discount'), cell: (c) => <span className="tabular">{describeCouponValue(c)}</span> },
    {
      id: 'applies', header: t('adminFinance.coupons.appliesTo'), hideBelow: 'md',
      cell: (c) => (
        <div className="space-y-1">
          <Chip tone="info">{t(`adminFinance.coupons.applies.${c.applies_to}`)}</Chip>
          <div className="text-xs text-muted">
            {c.plan_ids?.length ? c.plan_ids.map((id) => planNames.get(id) ?? t('adminFinance.coupons.removedPlan')).join(', ') : t('adminFinance.labels.allPlans')}
            {c.min_amount_minor > 0 && ` · ${t('adminFinance.coupons.minAmount', { amount: formatINR(c.min_amount_minor) })}`}
          </div>
        </div>
      ),
    },
    { id: 'validity', header: t('adminFinance.coupons.valid'), hideBelow: 'lg', cell: (c) => <span className="tabular text-sm">{validityLabel(c)}</span> },
    {
      id: 'usage', header: t('adminFinance.coupons.used'), numeric: true,
      cell: (c) => (
        <div className="tabular">
          <div>{c.redemption_count}{c.max_redemptions != null ? ` / ${c.max_redemptions}` : ''}</div>
          {c.discount_given_minor > 0 && <div className="text-xs text-muted">{t('adminFinance.coupons.given', { amount: formatINR(c.discount_given_minor) })}</div>}
        </div>
      ),
    },
    { id: 'status', header: t('adminFinance.labels.status'), cell: (c) => <StatusChip status={STATUS_CHIP[c.status]} kind="generic" label={t(`adminFinance.coupons.status.${c.status}`)} /> },
    { id: 'actions', header: <span className="sr-only">{t('common.actions')}</span>, align: 'right', cell: (c) => couponActions(c) },
  ];
  function couponActions(c: Coupon) {
    return (
        <div className="flex flex-wrap justify-end gap-1">
          <Button size="sm" variant="ghost" leftIcon={<History aria-hidden className="size-4" />} onClick={() => setHistory(c)} aria-label={t('adminFinance.coupons.historyOf', { code: c.code })}>{t('adminFinance.coupons.history')}</Button>
          <Button size="sm" variant="ghost" leftIcon={<Pencil aria-hidden className="size-4" />} onClick={() => setEditing(c)} aria-label={t('adminFinance.labels.editOf', { name: c.code })}>{t('adminFinance.labels.edit')}</Button>
          <Button size="sm" variant="ghost" leftIcon={<Power aria-hidden className="size-4" />} onClick={() => setToggling(c)} aria-label={t(c.active ? 'adminFinance.coupons.deactivateOf' : 'adminFinance.coupons.activateOf', { code: c.code })}>
            {t(c.active ? 'adminFinance.coupons.deactivate' : 'adminFinance.coupons.activate')}
          </Button>
        </div>
    );
  }

  const activeFilters = (search ? 1 : 0) + (status !== 'all' ? 1 : 0);

  return (
    <div className="space-y-5">
      <PageHeader
        title={t('adminFinance.coupons.title')}
        description={t('adminFinance.coupons.description')}
        actions={<Button leftIcon={<Plus aria-hidden className="size-4" />} onClick={() => setEditing('new')}>{t('adminFinance.coupons.newCoupon')}</Button>}
      />
      <FilterBar
        search={{ value: search, onChange: (v) => { setSearch(v); setPage(1); }, placeholder: t('adminFinance.coupons.searchPlaceholder'), label: t('adminFinance.coupons.searchLabel') }}
        activeCount={activeFilters}
        onClear={() => { setSearch(''); setStatus('all'); setPage(1); }}
      >
        <Select aria-label={t('adminFinance.labels.status')} value={status} onChange={(e) => { setStatus(e.target.value as CouponStatus | 'all'); setPage(1); }} options={STATUS_VALUES.map((value) => ({ value, label: t(`adminFinance.coupons.status.${value}`) }))} className="sm:w-44" />
      </FilterBar>
      <DataTable
        caption={t('adminFinance.coupons.title')}
        columns={columns}
        rows={coupons.data?.rows}
        getRowId={(c) => c.id}
        loading={coupons.isPending}
        error={coupons.error}
        onRetry={() => void coupons.refetch()}
        emptyTitle={t(activeFilters ? 'adminFinance.coupons.emptyFiltered' : 'adminFinance.coupons.emptyTitle')}
        emptyDescription={t(activeFilters ? 'adminFinance.labels.tryClearing' : 'adminFinance.coupons.emptyHint')}
        emptyAction={activeFilters ? undefined : <Button onClick={() => setEditing('new')}>{t('adminFinance.coupons.newCoupon')}</Button>}
        pagination={{ page, pageSize: PAGE_SIZE, total: coupons.data?.total ?? 0, onPageChange: setPage }}
        dense
      />
      {editing && <CouponDialog coupon={editing === 'new' ? null : editing} plans={plans.data ?? []} onClose={() => setEditing(null)} />}
      <ConfirmDialog
        open={Boolean(toggling)}
        onOpenChange={(o) => { if (!o) setToggling(null); }}
        title={t(toggling?.active ? 'adminFinance.coupons.deactivateTitle' : 'adminFinance.coupons.activateTitle', { code: toggling?.code ?? '' })}
        description={t(toggling?.active ? 'adminFinance.coupons.deactivateBody' : 'adminFinance.coupons.activateBody')}
        confirmLabel={t(toggling?.active ? 'adminFinance.coupons.deactivateCoupon' : 'adminFinance.coupons.activateCoupon')}
        destructive={Boolean(toggling?.active)}
        requireReason
        minReasonLength={3}
        reasonLabel={t('adminFinance.coupons.reasonLabel')}
        onConfirm={async (reason) => {
          if (!toggling) return;
          try {
            await setActive.mutateAsync({ coupon: toggling, reason });
          } catch (error) {
            notify.error(translate('adminFinance.coupons.updateFailed'), errorText(error));
            throw error;
          }
        }}
      />
      {history && <RedemptionHistory coupon={history} onClose={() => setHistory(null)} />}
    </div>
  );
}

function CouponDialog({ coupon, plans, onClose }: { coupon: Coupon | null; plans: MembershipPlan[]; onClose: () => void }) {
  const t = useT();
  const qc = useQueryClient();
  const form = useForm<CouponForm, unknown, CouponFormOut>({ resolver: zodResolver(couponSchema), defaultValues: toForm(coupon), mode: 'onTouched' });
  const { register, handleSubmit, control, setValue, formState: { errors } } = form;
  const values = useWatch({ control });
  const activePlans = plans.filter((p) => p.is_active || coupon?.plan_ids?.includes(p.id));
  const [examplePlanId, setExamplePlanId] = useState<string>('');

  const example = useMemo(() => {
    const terms = {
      kind: values.kind ?? 'percent',
      percent_bps: values.kind === 'percent' && values.percent && Number(values.percent) > 0 ? Math.round(Number(values.percent) * 100) : null,
      amount_minor: values.kind === 'flat' ? parseRupeesToMinor(values.amount ?? '') : null,
      max_discount_minor: values.max_discount ? parseRupeesToMinor(values.max_discount) : null,
    } as const;
    if (terms.kind === 'percent' ? !terms.percent_bps : !terms.amount_minor) return null;
    const plan = activePlans.find((p) => p.id === examplePlanId) ?? activePlans[0];
    const base = plan?.price_minor ?? 100000;
    const discount = couponDiscountMinor(terms, base);
    const minAmount = values.min_amount ? parseRupeesToMinor(values.min_amount) ?? 0 : 0;
    return { planName: plan?.name ?? translate('adminFinance.coupons.examplePlanFallback'), base, discount, belowMin: base < minAmount };
  }, [values.kind, values.percent, values.amount, values.max_discount, values.min_amount, examplePlanId, activePlans]);

  const save = useMutation({
    mutationFn: (v: CouponFormOut) => api.coupons.save(toInput(v), coupon?.id),
    meta: { silentError: true },
    onSuccess: (saved) => {
      notify.saved(translate('adminFinance.coupons.savedWhat', { code: saved.code }));
      void qc.invalidateQueries({ queryKey: ['coupons'] });
      onClose();
    },
  });

  const selectedPlans = values.plan_ids ?? [];
  const togglePlan = (id: string, on: boolean) =>
    setValue('plan_ids', on ? [...selectedPlans, id] : selectedPlans.filter((p) => p !== id), { shouldValidate: true });

  return (
    <Dialog
      open
      onOpenChange={(o) => { if (!o) onClose(); }}
      title={coupon ? t('adminFinance.labels.editOf', { name: coupon.code }) : t('adminFinance.coupons.newCoupon')}
      description={t('adminFinance.coupons.dialogDescription')}
      size="lg"
      dismissible={!save.isPending}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={save.isPending}>{t('common.cancel')}</Button>
          <Button type="submit" form="coupon-form" loading={save.isPending} loadingText={t('common.saving')}>{t(coupon ? 'adminFinance.labels.saveChanges' : 'adminFinance.coupons.createCoupon')}</Button>
        </>
      }
    >
      <form id="coupon-form" noValidate onSubmit={handleSubmit((v) => save.mutate(v))} className="space-y-4 pb-2">
        {coupon && coupon.redemption_count > 0 && (
          <Notice tone="info" title={t('adminFinance.coupons.usedTimes', { count: coupon.redemption_count })}>
            {t('adminFinance.coupons.futureOnly')}
          </Notice>
        )}
        <div className="grid gap-4 sm:grid-cols-2">
          <Input label={t('adminFinance.coupons.code')} required {...register('code')} error={errors.code?.message} placeholder="WELCOME10" autoCapitalize="characters" spellCheck={false} maxLength={32} hint={t('adminFinance.coupons.codeHint')} />
          <Select label={t('adminFinance.coupons.appliesTo')} required {...register('applies_to')} options={APPLIES_VALUES.map((k) => ({ value: k, label: t(`adminFinance.coupons.applies.${k}`) }))} />
        </div>
        <Textarea label={t('adminFinance.labels.description')} optional rows={2} {...register('description')} error={errors.description?.message} hint={t('adminFinance.coupons.descriptionHint')} />
        <RadioGroup name="kind" label={t('adminFinance.coupons.discountType')} required inputProps={register('kind')}
          options={[{ value: 'percent', label: t('adminFinance.coupons.percentage') }, { value: 'flat', label: t('adminFinance.coupons.flat') }]} />
        <div className="grid gap-4 sm:grid-cols-2">
          {values.kind === 'flat' ? (
            <Input label={t('adminFinance.coupons.discountRupees')} required inputMode="decimal" {...register('amount')} error={errors.amount?.message} leftAdornment={<span className="text-sm text-muted">₹</span>} />
          ) : (
            <>
              <Input label={t('adminFinance.coupons.discountPercent')} required inputMode="decimal" {...register('percent')} error={errors.percent?.message} hint={t('adminFinance.coupons.percentHint')} />
              <Input label={t('adminFinance.coupons.maxDiscount')} optional inputMode="decimal" {...register('max_discount')} error={errors.max_discount?.message} leftAdornment={<span className="text-sm text-muted">₹</span>} />
            </>
          )}
          <Input label={t('adminFinance.coupons.minPrice')} optional inputMode="decimal" {...register('min_amount')} error={errors.min_amount?.message} leftAdornment={<span className="text-sm text-muted">₹</span>} />
        </div>

        {example && (
          <div className="rounded-2xl border border-line bg-surface-sunken p-3 text-sm" aria-live="polite">
            <div className="mb-2 flex flex-wrap items-center gap-2">
              <TicketPercent aria-hidden className="size-4 text-muted" />
              <span className="font-medium text-fg">{t('adminFinance.coupons.example')}</span>
              {activePlans.length > 1 && (
                <Select aria-label={t('adminFinance.coupons.examplePlan')} value={examplePlanId || activePlans[0]?.id} onChange={(e) => setExamplePlanId(e.target.value)}
                  options={activePlans.map((p) => ({ value: p.id, label: p.name }))} className="h-9 sm:w-52" />
              )}
            </div>
            {example.belowMin ? (
              <p className="text-warn-fg">{t('adminFinance.coupons.belowMin', { plan: example.planName, amount: formatINR(example.base) })}</p>
            ) : (
              <p className="tabular text-fg">
                <T k="adminFinance.coupons.exampleCalc" values={{ plan: example.planName, base: formatINR(example.base), discount: formatINR(example.discount), result: <span className="font-semibold">{formatINR(example.base - example.discount)}</span> }} />
              </p>
            )}
          </div>
        )}

        <fieldset className="rounded-2xl border border-line p-3">
          <legend className="px-1 text-sm font-semibold text-fg">{t('adminFinance.coupons.validityAndLimits')}</legend>
          <div className="grid gap-4 sm:grid-cols-2">
            <DateInput label={t('adminFinance.coupons.validFrom')} optional {...register('valid_from')} error={errors.valid_from?.message} />
            <DateInput label={t('adminFinance.coupons.validUntil')} optional {...register('valid_to')} error={errors.valid_to?.message} hint={t('adminFinance.coupons.validUntilHint')} />
            <Input label={t('adminFinance.coupons.maxRedemptions')} optional inputMode="numeric" {...register('max_redemptions')} error={errors.max_redemptions?.message} hint={t('adminFinance.coupons.blankUnlimited')} />
            <Input label={t('adminFinance.coupons.usesPerMember')} optional inputMode="numeric" {...register('per_member_limit')} error={errors.per_member_limit?.message} hint={t('adminFinance.coupons.blankUnlimited')} />
          </div>
        </fieldset>

        <fieldset className="rounded-2xl border border-line p-3">
          <legend className="px-1 text-sm font-semibold text-fg">{t('adminFinance.coupons.plans')}</legend>
          <Checkbox label={t('adminFinance.labels.allPlans')} description={t('adminFinance.coupons.allPlansHint')} {...register('all_plans')} />
          {!values.all_plans && (
            <div className="mt-3 grid gap-2 sm:grid-cols-2">
              {activePlans.length === 0 && <p className="text-sm text-muted">{t('adminFinance.coupons.noActivePlans')}</p>}
              {activePlans.map((p) => (
                <Checkbox key={p.id} label={p.name} description={formatINR(p.price_minor)} checked={selectedPlans.includes(p.id)}
                  onChange={(e) => togglePlan(p.id, e.target.checked)} />
              ))}
              {errors.plan_ids?.message && <p role="alert" className="text-sm text-danger-fg sm:col-span-2">{errors.plan_ids.message}</p>}
            </div>
          )}
        </fieldset>
        <Switch label={t('adminFinance.coupons.isActive')} description={t('adminFinance.coupons.isActiveHint')} {...register('active')} />
        {save.isError && <Notice tone="danger" title={t('adminFinance.coupons.saveFailed')}>{errorText(save.error)}</Notice>}
      </form>
    </Dialog>
  );
}

function RedemptionHistory({ coupon, onClose }: { coupon: Coupon; onClose: () => void }) {
  const t = useT();
  const rows = useQuery({ queryKey: ['coupons', 'redemptions', coupon.id], queryFn: () => api.coupons.redemptions(coupon.id) });
  const columns: DataTableColumn<CouponRedemption>[] = [
    { id: 'when', header: t('adminFinance.coupons.used'), cell: (r) => <span className="tabular text-sm">{formatDateTime(r.redeemed_at)}</span> },
    { id: 'member', header: t('adminFinance.labels.member'), cell: (r) => <div><div className="font-medium">{r.member_name}</div><div className="tabular text-xs text-muted">{r.member_code}</div></div> },
    { id: 'plan', header: t('adminFinance.labels.plan'), hideBelow: 'md', cell: (r) => <span>{r.plan_name ?? '—'} <span className="text-xs text-muted">({t(r.kind === 'new' ? 'adminFinance.coupons.kindNew' : 'adminFinance.coupons.kindRenewal')})</span></span> },
    { id: 'discount', header: t('adminFinance.labels.discount'), numeric: true, cell: (r) => <span className="tabular">{formatINR(r.discount_minor)}</span> },
    {
      id: 'state', header: t('adminFinance.labels.status'),
      cell: (r) => r.reversed_at
        ? <span title={r.reversal_reason ?? undefined}><StatusChip status="reversed" kind="payment" /></span>
        : <StatusChip status="completed" kind="generic" label={t('adminFinance.coupons.applied')} />,
    },
  ];
  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }} title={t('adminFinance.coupons.historyTitle', { code: coupon.code })}
      description={t('adminFinance.coupons.historyDescription', { count: coupon.redemption_count, amount: formatINR(coupon.discount_given_minor) })} size="xl"
      footer={<Button variant="secondary" onClick={onClose}>{t('common.close')}</Button>}>
      <DataTable caption={t('adminFinance.coupons.historyCaption', { code: coupon.code })} columns={columns} rows={rows.data} getRowId={(r) => r.id}
        loading={rows.isPending} error={rows.error} onRetry={() => void rows.refetch()}
        emptyTitle={t('adminFinance.coupons.notUsedYet')} emptyDescription={t('adminFinance.coupons.notUsedHint')}
        pageSize={20} dense />
    </Dialog>
  );
}
