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

const intString = (label: string, min: number, max: number) =>
  z.string().trim().refine((v) => /^\d+$/.test(v) && Number(v) >= min && Number(v) <= max, `${label} must be a whole number from ${min} to ${max}`);

const planSchema = z
  .object({
    name: z.string().trim().min(2, 'Enter a plan name').max(80),
    description: z.string().trim().max(500),
    plan_type: z.enum(['monthly', 'quarterly', 'half_yearly', 'yearly', 'custom']),
    duration_months: z.string().trim(),
    duration_days: z.string().trim(),
    price: z.string().trim().refine((v) => { const m = parseRupeesToMinor(v); return m !== null && m > 0; }, 'Enter a valid price, for example 1500'),
    tax_rate_percent: z.string().trim().refine((v) => /^\d{1,2}(\.\d{1,2})?$/.test(v) && Number(v) <= 28, 'Enter a rate from 0 to 28'),
    tax_inclusive: z.boolean(),
    freeze_allowed: z.boolean(),
    max_freeze_days: intString('Maximum freeze days', 0, 180),
    grace_days: intString('Grace days', 0, 60),
    is_active: z.boolean(),
  })
  .superRefine((v, ctx) => {
    if (v.plan_type === 'custom') {
      const days = Number(v.duration_days);
      const months = Number(v.duration_months || '0');
      const daysOk = /^\d+$/.test(v.duration_days) && days >= 1 && days <= 730;
      const monthsOk = /^\d+$/.test(v.duration_months) && months >= 1 && months <= 60;
      if (!daysOk && !monthsOk) ctx.addIssue({ code: 'custom', path: ['duration_days'], message: 'Enter the duration in days (1–730) or months' });
    }
    if (v.freeze_allowed && Number(v.max_freeze_days) < 1) {
      ctx.addIssue({ code: 'custom', path: ['max_freeze_days'], message: 'Allow at least one freeze day, or turn freezes off' });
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
  if (plan.duration_days && plan.duration_days > 0) return plan.duration_days === 1 ? '1 day' : `${plan.duration_days} days`;
  return plan.duration_months === 1 ? '1 month' : `${plan.duration_months} months`;
}

export function PlanCatalogue({ canManage }: { canManage: boolean }) {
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
    onSuccess: () => { notify.success('Plan reactivated'); void qc.invalidateQueries({ queryKey: ['plans'] }); },
  });

  const columns: DataTableColumn<MembershipPlan>[] = [
    {
      id: 'name', header: 'Plan', sortable: true, sortValue: (p) => p.name,
      cell: (p) => (
        <div className="min-w-0">
          <div className="font-medium text-fg">{p.name}</div>
          {p.description && <div className="max-w-xs truncate text-xs text-muted">{p.description}</div>}
        </div>
      ),
    },
    { id: 'type', header: 'Type', cell: (p) => <Chip tone="info">{PLAN_TYPE_LABEL[p.plan_type]}</Chip> },
    { id: 'duration', header: 'Duration', sortable: true, sortValue: (p) => p.duration_days ?? p.duration_months * 30, cell: (p) => <span className="tabular">{durationLabel(p)}</span> },
    { id: 'price', header: 'Price', numeric: true, sortable: true, sortValue: (p) => p.price_minor, cell: (p) => <span className="tabular font-semibold">{formatINR(p.price_minor)}</span> },
    ...(taxEnabled
      ? [{ id: 'tax', header: 'Tax', hideBelow: 'md' as const, cell: (p: MembershipPlan) => (p.tax_rate_bps > 0 ? <span className="tabular">{formatBps(p.tax_rate_bps)} {p.tax_inclusive ? 'incl.' : 'extra'}</span> : <span className="text-muted">None</span>) }]
      : []),
    { id: 'freeze', header: 'Freeze', hideBelow: 'lg', cell: (p) => (p.freeze_allowed ? <span className="tabular">Up to {p.max_freeze_days} days</span> : <span className="text-muted">Not allowed</span>) },
    { id: 'grace', header: 'Grace', hideBelow: 'lg', cell: (p) => <span className="tabular">{p.grace_days} days</span> },
    { id: 'status', header: 'Status', cell: (p) => <StatusChip status={p.is_active ? 'active' : 'deactivated'} kind="generic" label={p.is_active ? 'Active' : 'Inactive'} /> },
    { id: 'updated', header: 'Updated', hideBelow: 'xl', cell: (p) => <span className="tabular text-muted">{formatDate(p.updated_at)}</span> },
    ...(canManage
      ? [{
          id: 'actions', header: <span className="sr-only">Actions</span>, align: 'right' as const,
          cell: (p: MembershipPlan) => (
            <div className="flex justify-end gap-1">
              <Button size="sm" variant="ghost" leftIcon={<Pencil aria-hidden className="size-4" />} onClick={() => setEditing(p)} aria-label={`Edit ${p.name}`}>Edit</Button>
              {p.is_active ? (
                <Button size="sm" variant="ghost" leftIcon={<Power aria-hidden className="size-4" />} onClick={() => setDeactivating(p)} aria-label={`Deactivate ${p.name}`}>Deactivate</Button>
              ) : (
                <Button size="sm" variant="ghost" loading={reactivate.isPending && reactivate.variables?.id === p.id} onClick={() => reactivate.mutate(p)} aria-label={`Reactivate ${p.name}`}>Reactivate</Button>
              )}
            </div>
          ),
        }]
      : []),
  ];

  return (
    <div className="space-y-4">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <Switch label="Show inactive plans" checked={showInactive} onChange={(e) => setShowInactive(e.target.checked)} />
        {canManage && <Button leftIcon={<Plus aria-hidden className="size-4" />} onClick={() => setEditing('new')}>New plan</Button>}
      </div>
      {!taxEnabled && gym.isSuccess && (
        <Notice tone="info" title="Tax is not shown">GST/tax fields stay hidden until tax is enabled in Settings after your accountant confirms the gym’s tax position.</Notice>
      )}
      <DataTable
        caption="Membership plan catalogue"
        columns={columns}
        rows={plans.data}
        getRowId={(p) => p.id}
        loading={plans.isPending}
        error={plans.error}
        onRetry={() => void plans.refetch()}
        defaultSort={{ id: 'duration', direction: 'asc' }}
        emptyTitle="No plans yet"
        emptyDescription="Create your first plan (for example a monthly plan) so memberships can be assigned."
        emptyAction={canManage ? <Button onClick={() => setEditing('new')}>New plan</Button> : undefined}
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
        title={`Deactivate ${deactivating?.name ?? 'plan'}?`}
        description="The plan will no longer be offered for new memberships or renewals. Existing memberships and their history are not changed."
        confirmLabel="Deactivate plan"
        destructive
        requireReason={false}
        onConfirm={async () => {
          if (!deactivating) return;
          try {
            await deactivate.mutateAsync(deactivating.id);
            notify.success('Plan deactivated');
          } catch (error) {
            notify.error('Couldn’t deactivate the plan', errorText(error));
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
      notify.saved(plan ? 'Plan' : 'New plan');
      void qc.invalidateQueries({ queryKey: ['plans'] });
      onClose();
    },
  });

  return (
    <Dialog
      open
      onOpenChange={(o) => { if (!o) onClose(); }}
      title={plan ? `Edit ${plan.name}` : 'New membership plan'}
      description="Plans are reusable when assigning or renewing memberships."
      size="lg"
      dismissible={!save.isPending}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={save.isPending}>Cancel</Button>
          <Button type="submit" form="plan-form" loading={save.isPending} loadingText="Saving…">{plan ? 'Save changes' : 'Create plan'}</Button>
        </>
      }
    >
      <form id="plan-form" noValidate onSubmit={handleSubmit((v) => save.mutate(v))} className="space-y-4 pb-2">
        <div className="grid gap-4 sm:grid-cols-2">
          <Input label="Plan name" required {...register('name')} error={errors.name?.message} placeholder="e.g. Monthly – General" />
          <Select label="Plan type" required {...register('plan_type')} error={errors.plan_type?.message}
            options={(Object.keys(PLAN_TYPE_LABEL) as PlanType[]).map((t) => ({ value: t, label: PLAN_TYPE_LABEL[t] }))} />
          {planType === 'custom' ? (
            <>
              <Input label="Duration (days)" inputMode="numeric" {...register('duration_days')} error={errors.duration_days?.message} hint="Leave blank to use months instead" />
              <Input label="Duration (months)" inputMode="numeric" {...register('duration_months')} error={errors.duration_months?.message} hint="Used only when days is blank" />
            </>
          ) : (
            <Input label="Duration (months)" value={String(PLAN_TYPE_MONTHS[planType])} readOnly disabled hint="Set by the plan type" />
          )}
          <Input label="Price (₹)" required inputMode="decimal" {...register('price')} error={errors.price?.message} leftAdornment={<span className="text-sm text-muted">₹</span>} />
        </div>
        {priceChanged && (
          <Notice tone="warn" title="Price change applies to new memberships only">
            Existing memberships and issued invoices keep the price they were sold at ({formatINR(plan.price_minor)}). History is never rewritten.
          </Notice>
        )}
        <Textarea label="Description" optional rows={2} {...register('description')} error={errors.description?.message} />

        {taxEnabled ? (
          <fieldset className="rounded-xl border border-line p-3">
            <legend className="px-1 text-sm font-semibold text-fg">Tax</legend>
            <div className="grid gap-4 sm:grid-cols-2">
              <Input label="Tax rate (%)" inputMode="decimal" {...register('tax_rate_percent')} error={errors.tax_rate_percent?.message} hint="Use the rate confirmed by your accountant; 0 for none" />
              <Checkbox label="Price includes tax" description="Off = tax is added on top of the price" {...register('tax_inclusive')} />
            </div>
            {preview && (
              <p className="mt-2 text-xs text-muted tabular">
                Taxable {formatINR(preview.taxableMinor)} + tax {formatINR(preview.taxMinor)} = total {formatINR(preview.totalMinor)}
              </p>
            )}
          </fieldset>
        ) : (
          <p className="flex items-center gap-2 text-xs text-muted"><Tag aria-hidden className="size-4" /> Tax fields are hidden because tax is not enabled for this gym.</p>
        )}

        <fieldset className="rounded-xl border border-line p-3">
          <legend className="px-1 text-sm font-semibold text-fg">Freeze and grace</legend>
          <div className="grid gap-4 sm:grid-cols-2">
            <Checkbox label="Allow freezes" description="Members can pause the plan; the end date moves by the frozen days" {...register('freeze_allowed')} />
            <Input label="Maximum freeze days" inputMode="numeric" disabled={!freezeAllowed} {...register('max_freeze_days')} error={errors.max_freeze_days?.message} />
            <Input label="Grace days after expiry" inputMode="numeric" {...register('grace_days')} error={errors.grace_days?.message} hint="Days before the membership is treated as expired" />
            <Checkbox label="Plan is active" description="Inactive plans can’t be chosen for new memberships" {...register('is_active')} />
          </div>
        </fieldset>
        {save.isError && <Notice tone="danger" title="Couldn’t save the plan">{errorText(save.error)}</Notice>}
      </form>
    </Dialog>
  );
}
