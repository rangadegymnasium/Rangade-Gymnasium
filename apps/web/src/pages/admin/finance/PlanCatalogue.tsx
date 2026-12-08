import { useEffect, useMemo, useState } from 'react';
import { useForm, useWatch } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Pencil, Plus, Power, Tag } from 'lucide-react';
import { api } from '@/lib/api/client';
import { formatINR, parseRupeesToMinor, formatINRPlain, computeInvoiceTotals } from '@/lib/money';
import { formatDate } from '@/lib/dates';
import {
  Button,
  Checkbox,
  Chip,
  ConfirmDialog,
  DataTable,
  Dialog,
  Input,
  Notice,
  Select,
  StatusChip,
  Switch,
  Textarea,
  notify,
  type DataTableColumn,
} from '@/components/ui';
import type { MembershipPlan, PlanInput, PlanType } from '@/types/domain';
import { PLAN_TYPE_LABEL, PLAN_TYPE_MONTHS, errorText, formatBps } from './shared';
import { translate, useT } from '@/lib/i18n';

const intString = (labelKey: 'adminFinance.plans.maxFreezeDays' | 'adminFinance.plans.graceDays', min: number, max: number) =>
  z.string().trim().refine((v) => /^\d+$/.test(v) && Number(v) >= min && Number(v) <= max, {
    error: () => translate('adminFinance.plans.wholeNumber', { label: translate(labelKey), min, max }),
  });

const planSchema = z
  .object({
    name: z.string().trim().min(2, { error: () => translate('adminFinance.plans.nameRequired') }).max(80),
    description: z.string().trim().max(500),
    plan_type: z.enum(['monthly', 'quarterly', 'half_yearly', 'yearly', 'custom']),
    duration_months: z.string().trim(),
    duration_days: z.string().trim(),
    price: z.string().trim().refine((v) => { const m = parseRupeesToMinor(v); return m !== null && m > 0; }, { error: () => translate('adminFinance.plans.validPrice') }),
    tax_rate_percent: z.string().trim().refine((v) => /^\d{1,2}(\.\d{1,2})?$/.test(v) && Number(v) <= 28, { error: () => translate('adminFinance.plans.taxRange') }),
    tax_inclusive: z.boolean(),
    freeze_allowed: z.boolean(),
    max_freeze_days: intString('adminFinance.plans.maxFreezeDays', 0, 180),
    grace_days: intString('adminFinance.plans.graceDays', 0, 60),
    is_active: z.boolean(),
  })
  .superRefine((v, ctx) => {
    if (v.plan_type === 'custom') {
      const days = Number(v.duration_days);
      const months = Number(v.duration_months || '0');
      const daysOk = /^\d+$/.test(v.duration_days) && days >= 1 && days <= 730;
      const monthsOk = /^\d+$/.test(v.duration_months) && months >= 1 && months <= 60;
      if (!daysOk && !monthsOk) ctx.addIssue({ code: 'custom', path: ['duration_days'], message: translate('adminFinance.plans.durationRequired') });
    }
    if (v.freeze_allowed && Number(v.max_freeze_days) < 1) {
      ctx.addIssue({ code: 'custom', path: ['max_freeze_days'], message: translate('adminFinance.plans.freezeMin') });
    }
  });
type PlanForm = z.infer<typeof planSchema>;

function toForm(plan?: MembershipPlan | null): PlanForm {
  return {
    name: plan?.name ?? '',
    description: plan?.description ?? '',
    plan_type: plan?.plan_type ?? 'monthly',
    duration_months: String(plan?.duration_months ?? 1),
    duration_days: plan?.duration_days ? String(plan.duration_days) : '',
    price: plan ? formatINRPlain(plan.price_minor).replace(/\.00$/, '') : '',
    tax_rate_percent: String((plan?.tax_rate_bps ?? 0) / 100),
    tax_inclusive: plan?.tax_inclusive ?? true,
    freeze_allowed: plan?.freeze_allowed ?? false,
    max_freeze_days: String(plan?.max_freeze_days ?? 0),
    grace_days: String(plan?.grace_days ?? 0),
    is_active: plan?.is_active ?? true,
  };
}

export function durationLabel(plan: Pick<MembershipPlan, 'duration_months' | 'duration_days'>): string {
  if (plan.duration_days && plan.duration_days > 0) return translate('adminFinance.labels.days', { count: plan.duration_days });
  return translate('adminFinance.plans.months', { count: plan.duration_months });
}

export function PlanCatalogue({ canManage }: { canManage: boolean }) {
  const t = useT();
  const qc = useQueryClient();
  const [showInactive, setShowInactive] = useState(true);
  const [editing, setEditing] = useState<MembershipPlan | 'new' | null>(null);
  const [deactivating, setDeactivating] = useState<MembershipPlan | null>(null);
  const plans = useQuery({ queryKey: ['plans', 'catalogue', showInactive], queryFn: () => api.plans.list(showInactive) });
  const gym = useQuery({ queryKey: ['gym'], queryFn: () => api.settings.gym(), staleTime: 5 * 60_000 });
  const taxEnabled = Boolean(gym.data?.gst_enabled);

  const deactivate = useMutation({
    mutationFn: (id: string) => api.plans.deactivate(id),
    meta: { silentError: true },
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ['plans'] }); },
  });
  const reactivate = useMutation({
    mutationFn: (plan: MembershipPlan) => api.plans.save({ ...planToInput(plan), is_active: true }, plan.id),
    onSuccess: () => { notify.success(translate('adminFinance.plans.reactivated')); void qc.invalidateQueries({ queryKey: ['plans'] }); },
  });

  const columns: DataTableColumn<MembershipPlan>[] = [
    {
      id: 'name', header: t('adminFinance.labels.plan'), sortable: true, sortValue: (p) => p.name,
      cell: (p) => (
        <div className="min-w-0">
          <div className="font-medium text-fg">{p.name}</div>
          {p.description && <div className="max-w-xs truncate text-xs text-muted">{p.description}</div>}
        </div>
      ),
    },
    { id: 'type', header: t('adminFinance.labels.type'), cell: (p) => <Chip tone="info">{PLAN_TYPE_LABEL[p.plan_type]}</Chip> },
    { id: 'duration', header: t('adminFinance.plans.duration'), sortable: true, sortValue: (p) => p.duration_days ?? p.duration_months * 30, cell: (p) => <span className="tabular">{durationLabel(p)}</span> },
    { id: 'price', header: t('adminFinance.plans.price'), numeric: true, sortable: true, sortValue: (p) => p.price_minor, cell: (p) => <span className="tabular font-semibold">{formatINR(p.price_minor)}</span> },
    ...(taxEnabled
      ? [{ id: 'tax', header: t('adminFinance.labels.tax'), hideBelow: 'md' as const, cell: (p: MembershipPlan) => (p.tax_rate_bps > 0 ? <span className="tabular">{t(p.tax_inclusive ? 'adminFinance.plans.taxIncluded' : 'adminFinance.plans.taxExtra', { rate: formatBps(p.tax_rate_bps) })}</span> : <span className="text-muted">{t('adminFinance.plans.none')}</span>) }]
      : []),
    { id: 'freeze', header: t('adminFinance.plans.freeze'), hideBelow: 'lg', cell: (p) => (p.freeze_allowed ? <span className="tabular">{t('adminFinance.plans.upToDays', { count: p.max_freeze_days })}</span> : <span className="text-muted">{t('adminFinance.plans.notAllowed')}</span>) },
    { id: 'grace', header: t('adminFinance.plans.grace'), hideBelow: 'lg', cell: (p) => <span className="tabular">{t('adminFinance.labels.days', { count: p.grace_days })}</span> },
    { id: 'status', header: t('adminFinance.labels.status'), cell: (p) => <StatusChip status={p.is_active ? 'active' : 'deactivated'} kind="generic" label={t(p.is_active ? 'adminFinance.labels.active' : 'adminFinance.labels.inactive')} /> },
    { id: 'updated', header: t('adminFinance.plans.updated'), hideBelow: 'xl', cell: (p) => <span className="tabular text-muted">{formatDate(p.updated_at)}</span> },
    ...(canManage
      ? [{
          id: 'actions', header: <span className="sr-only">{t('common.actions')}</span>, align: 'right' as const,
          cell: (p: MembershipPlan) => (
            <div className="flex justify-end gap-1">
              <Button size="sm" variant="ghost" leftIcon={<Pencil aria-hidden className="size-4" />} onClick={() => setEditing(p)} aria-label={t('adminFinance.labels.editOf', { name: p.name })}>{t('adminFinance.labels.edit')}</Button>
              {p.is_active ? (
                <Button size="sm" variant="ghost" leftIcon={<Power aria-hidden className="size-4" />} onClick={() => setDeactivating(p)} aria-label={t('adminFinance.plans.deactivateOf', { name: p.name })}>{t('adminFinance.plans.deactivate')}</Button>
              ) : (
                <Button size="sm" variant="ghost" loading={reactivate.isPending && reactivate.variables?.id === p.id} onClick={() => reactivate.mutate(p)} aria-label={t('adminFinance.plans.reactivateOf', { name: p.name })}>{t('adminFinance.plans.reactivate')}</Button>
              )}
            </div>
          ),
        }]
      : []),
  ];

  return (
    <div className="space-y-4">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <Switch label={t('adminFinance.plans.showInactive')} checked={showInactive} onChange={(e) => setShowInactive(e.target.checked)} />
        {canManage && <Button leftIcon={<Plus aria-hidden className="size-4" />} onClick={() => setEditing('new')}>{t('adminFinance.plans.newPlan')}</Button>}
      </div>
      {!taxEnabled && gym.isSuccess && (
        <Notice tone="info" title={t('adminFinance.plans.taxHiddenTitle')}>{t('adminFinance.plans.taxHiddenBody')}</Notice>
      )}
      <DataTable
        caption={t('adminFinance.plans.caption')}
        columns={columns}
        rows={plans.data}
        getRowId={(p) => p.id}
        loading={plans.isPending}
        error={plans.error}
        onRetry={() => void plans.refetch()}
        defaultSort={{ id: 'duration', direction: 'asc' }}
        emptyTitle={t('adminFinance.plans.emptyTitle')}
        emptyDescription={t('adminFinance.plans.emptyDescription')}
        emptyAction={canManage ? <Button onClick={() => setEditing('new')}>{t('adminFinance.plans.newPlan')}</Button> : undefined}
        pageSize={25}
        dense
      />
      {editing && (
        <PlanDialog
          plan={editing === 'new' ? null : editing}
          taxEnabled={taxEnabled}
          onClose={() => setEditing(null)}
        />
      )}
      <ConfirmDialog
        open={Boolean(deactivating)}
        onOpenChange={(o) => { if (!o) setDeactivating(null); }}
        title={t('adminFinance.plans.deactivateTitle', { name: deactivating?.name ?? '' })}
        description={t('adminFinance.plans.deactivateDescription')}
        confirmLabel={t('adminFinance.plans.deactivatePlan')}
        destructive
        requireReason={false}
        onConfirm={async () => {
          if (!deactivating) return;
          try {
            await deactivate.mutateAsync(deactivating.id);
            notify.success(translate('adminFinance.plans.deactivated'));
          } catch (error) {
            notify.error(translate('adminFinance.plans.deactivateFailed'), errorText(error));
            throw error;
          }
        }}
      />
    </div>
  );
}

function planToInput(plan: MembershipPlan): PlanInput {
  return {
    name: plan.name,
    description: plan.description ?? undefined,
    plan_type: plan.plan_type,
    duration_months: plan.duration_months,
    duration_days: plan.duration_days,
    price_minor: plan.price_minor,
    tax_rate_bps: plan.tax_rate_bps,
    tax_inclusive: plan.tax_inclusive,
    freeze_allowed: plan.freeze_allowed,
    max_freeze_days: plan.max_freeze_days,
    grace_days: plan.grace_days,
    is_active: plan.is_active,
  };
}

function PlanDialog({ plan, taxEnabled, onClose }: { plan: MembershipPlan | null; taxEnabled: boolean; onClose: () => void }) {
  const t = useT();
  const qc = useQueryClient();
  const form = useForm<PlanForm>({ resolver: zodResolver(planSchema), defaultValues: toForm(plan), mode: 'onTouched' });
  const { register, handleSubmit, formState: { errors }, setValue, control } = form;
  const planType = useWatch({ control, name: 'plan_type' });
  const freezeAllowed = useWatch({ control, name: 'freeze_allowed' });
  const priceText = useWatch({ control, name: 'price' });
  const taxPct = useWatch({ control, name: 'tax_rate_percent' });
  const taxInclusive = useWatch({ control, name: 'tax_inclusive' });

  useEffect(() => {
    if (planType !== 'custom') {
      setValue('duration_months', String(PLAN_TYPE_MONTHS[planType]));
      setValue('duration_days', '');
    }
  }, [planType, setValue]);

  const priceMinor = parseRupeesToMinor(priceText ?? '');
  const priceChanged = plan !== null && priceMinor !== null && priceMinor !== plan.price_minor;
  const preview = useMemo(() => {
    if (priceMinor === null || !taxEnabled) return null;
    const bps = Math.round(Number(taxPct || '0') * 100);
    if (!Number.isFinite(bps) || bps <= 0) return null;
    return computeInvoiceTotals({ priceMinor, discountMinor: 0, taxRateBps: bps, taxInclusive });
  }, [priceMinor, taxPct, taxInclusive, taxEnabled]);

  const save = useMutation({
    mutationFn: (values: PlanForm) => {
      const custom = values.plan_type === 'custom';
      const days = custom && values.duration_days ? Number(values.duration_days) : null;
      const input: PlanInput = {
        name: values.name.trim(),
        description: values.description.trim() || undefined,
        plan_type: values.plan_type,
        duration_months: custom ? (days ? 0 : Number(values.duration_months || '0')) : PLAN_TYPE_MONTHS[values.plan_type as Exclude<PlanType, 'custom'>],
        duration_days: days,
        price_minor: parseRupeesToMinor(values.price) ?? 0,
        // Tax is only editable when GST is enabled; otherwise keep whatever was stored.
        tax_rate_bps: taxEnabled ? Math.round(Number(values.tax_rate_percent) * 100) : (plan?.tax_rate_bps ?? 0),
        tax_inclusive: taxEnabled ? values.tax_inclusive : (plan?.tax_inclusive ?? true),
        freeze_allowed: values.freeze_allowed,
        max_freeze_days: values.freeze_allowed ? Number(values.max_freeze_days) : 0,
        grace_days: Number(values.grace_days),
        is_active: values.is_active,
      };
      return api.plans.save(input, plan?.id);
    },
    meta: { silentError: true },
    onSuccess: () => {
      notify.saved(translate(plan ? 'adminFinance.plans.savedPlan' : 'adminFinance.plans.newPlan'));
      void qc.invalidateQueries({ queryKey: ['plans'] });
      onClose();
    },
  });

  return (
    <Dialog
      open
      onOpenChange={(o) => { if (!o) onClose(); }}
      title={plan ? t('adminFinance.labels.editOf', { name: plan.name }) : t('adminFinance.plans.newTitle')}
      description={t('adminFinance.plans.dialogDescription')}
      size="lg"
      dismissible={!save.isPending}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={save.isPending}>{t('common.cancel')}</Button>
          <Button type="submit" form="plan-form" loading={save.isPending} loadingText={t('common.saving')}>{t(plan ? 'adminFinance.labels.saveChanges' : 'adminFinance.plans.createPlan')}</Button>
        </>
      }
    >
      <form id="plan-form" noValidate onSubmit={handleSubmit((v) => save.mutate(v))} className="space-y-4 pb-2">
        <div className="grid gap-4 sm:grid-cols-2">
          <Input label={t('adminFinance.plans.planName')} required {...register('name')} error={errors.name?.message} placeholder={t('adminFinance.plans.planNamePlaceholder')} />
          <Select label={t('adminFinance.plans.planType')} required {...register('plan_type')} error={errors.plan_type?.message}
            options={(Object.keys(PLAN_TYPE_LABEL) as PlanType[]).map((t) => ({ value: t, label: PLAN_TYPE_LABEL[t] }))} />
          {planType === 'custom' ? (
            <>
              <Input label={t('adminFinance.plans.durationDays')} inputMode="numeric" {...register('duration_days')} error={errors.duration_days?.message} hint={t('adminFinance.plans.durationDaysHint')} />
              <Input label={t('adminFinance.plans.durationMonths')} inputMode="numeric" {...register('duration_months')} error={errors.duration_months?.message} hint={t('adminFinance.plans.durationMonthsHint')} />
            </>
          ) : (
            <Input label={t('adminFinance.plans.durationMonths')} value={String(PLAN_TYPE_MONTHS[planType])} readOnly disabled hint={t('adminFinance.plans.setByType')} />
          )}
          <Input label={t('adminFinance.plans.priceRupees')} required inputMode="decimal" {...register('price')} error={errors.price?.message} leftAdornment={<span className="text-sm text-muted">₹</span>} />
        </div>
        {priceChanged && (
          <Notice tone="warn" title={t('adminFinance.plans.priceChangeTitle')}>
            {t('adminFinance.plans.priceChangeBody', { amount: formatINR(plan.price_minor) })}
          </Notice>
        )}
        <Textarea label={t('adminFinance.labels.description')} optional rows={2} {...register('description')} error={errors.description?.message} />

        {taxEnabled ? (
          <fieldset className="rounded-2xl border border-line p-3">
            <legend className="px-1 text-sm font-semibold text-fg">{t('adminFinance.labels.tax')}</legend>
            <div className="grid gap-4 sm:grid-cols-2">
              <Input label={t('adminFinance.plans.taxRatePercent')} inputMode="decimal" {...register('tax_rate_percent')} error={errors.tax_rate_percent?.message} hint={t('adminFinance.plans.taxRateHint')} />
              <Checkbox label={t('adminFinance.plans.priceIncludesTax')} description={t('adminFinance.plans.priceIncludesTaxHint')} {...register('tax_inclusive')} />
            </div>
            {preview && (
              <p className="mt-2 text-xs text-muted tabular">
                {t('adminFinance.plans.taxPreview', { taxable: formatINR(preview.taxableMinor), tax: formatINR(preview.taxMinor), total: formatINR(preview.totalMinor) })}
              </p>
            )}
          </fieldset>
        ) : (
          <p className="flex items-center gap-2 text-xs text-muted"><Tag aria-hidden className="size-4" /> {t('adminFinance.plans.taxFieldsHidden')}</p>
        )}

        <fieldset className="rounded-2xl border border-line p-3">
          <legend className="px-1 text-sm font-semibold text-fg">{t('adminFinance.plans.freezeAndGrace')}</legend>
          <div className="grid gap-4 sm:grid-cols-2">
            <Checkbox label={t('adminFinance.plans.allowFreezes')} description={t('adminFinance.plans.allowFreezesHint')} {...register('freeze_allowed')} />
            <Input label={t('adminFinance.plans.maxFreezeDays')} inputMode="numeric" disabled={!freezeAllowed} {...register('max_freeze_days')} error={errors.max_freeze_days?.message} />
            <Input label={t('adminFinance.plans.graceAfterExpiry')} inputMode="numeric" {...register('grace_days')} error={errors.grace_days?.message} hint={t('adminFinance.plans.graceHint')} />
            <Checkbox label={t('adminFinance.plans.isActive')} description={t('adminFinance.plans.isActiveHint')} {...register('is_active')} />
          </div>
        </fieldset>
        {save.isError && <Notice tone="danger" title={t('adminFinance.plans.saveFailed')}>{errorText(save.error)}</Notice>}
      </form>
    </Dialog>
  );
}
