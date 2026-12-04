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

const PAGE_SIZE = 25;

const STATUS_OPTIONS: Array<{ value: CouponStatus | 'all'; label: string }> = [
  { value: 'all', label: 'All coupons' },
  { value: 'active', label: 'Active' },
  { value: 'scheduled', label: 'Scheduled' },
  { value: 'expired', label: 'Expired' },
  { value: 'exhausted', label: 'Fully used' },
  { value: 'inactive', label: 'Inactive' },
];

const STATUS_TONE: Record<CouponStatus, { status: string; label: string }> = {
  active: { status: 'active', label: 'Active' },
  scheduled: { status: 'scheduled', label: 'Scheduled' },
  expired: { status: 'expired', label: 'Expired' },
  exhausted: { status: 'completed', label: 'Fully used' },
  inactive: { status: 'deactivated', label: 'Inactive' },
};

const APPLIES_LABEL: Record<CouponAppliesTo, string> = {
  new: 'New memberships',
  renewal: 'Renewals',
  both: 'New and renewals',
};

const money = (label: string, required: boolean) =>
  z.string().trim().refine((v) => {
    if (!v) return !required;
    const m = parseRupeesToMinor(v);
    return m !== null && m > 0;
  }, required ? `Enter ${label}, for example 500` : `Enter a valid ${label} or leave it blank`);

const optionalCount = (label: string) =>
  z.string().trim().refine((v) => !v || (/^\d+$/.test(v) && Number(v) >= 1 && Number(v) <= 100000), `${label} must be a whole number of at least 1, or blank`);

const couponSchema = z
  .object({
    code: z.string().trim().transform(normaliseCouponCode).refine((v) => COUPON_CODE_PATTERN.test(v), '3–32 letters, digits, - or _ (e.g. WELCOME10)'),
    description: z.string().trim().max(300, 'Keep the description under 300 characters'),
    kind: z.enum(['percent', 'flat']),
    percent: z.string().trim(),
    amount: z.string().trim(),
    max_discount: money('a maximum discount', false),
    min_amount: z.string().trim().refine((v) => !v || parseRupeesToMinor(v) !== null, 'Enter a valid amount or leave it blank'),
    valid_from: z.string(),
    valid_to: z.string(),
    max_redemptions: optionalCount('Maximum redemptions'),
    per_member_limit: optionalCount('Per-member limit'),
    applies_to: z.enum(['new', 'renewal', 'both']),
    all_plans: z.boolean(),
    plan_ids: z.array(z.string()),
    active: z.boolean(),
  })
  .superRefine((v, ctx) => {
    if (v.kind === 'percent') {
      const n = Number(v.percent);
      if (!/^\d{1,3}(\.\d{1,2})?$/.test(v.percent) || n <= 0 || n > 100) {
        ctx.addIssue({ code: 'custom', path: ['percent'], message: 'Enter a percentage from 0.01 to 100' });
      }
    } else {
      const m = parseRupeesToMinor(v.amount);
      if (m === null || m <= 0) ctx.addIssue({ code: 'custom', path: ['amount'], message: 'Enter the discount in rupees, for example 500' });
    }
    if (v.valid_from && v.valid_to && v.valid_to < v.valid_from) {
      ctx.addIssue({ code: 'custom', path: ['valid_to'], message: 'The end date must be on or after the start date' });
    }
    if (!v.all_plans && v.plan_ids.length === 0) {
      ctx.addIssue({ code: 'custom', path: ['plan_ids'], message: 'Choose at least one plan, or allow all plans' });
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
    max_discount_minor: v.max_discount ? parseRupeesToMinor(v.max_discount) : null,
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
  if (c.valid_from) return `From ${formatDate(c.valid_from)}`;
  if (c.valid_to) return `Until ${formatDate(c.valid_to)}`;
  return 'No end date';
}

export default function CouponsPage() {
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
      notify.success(coupon.active ? `${coupon.code} activated` : `${coupon.code} deactivated`);
      void qc.invalidateQueries({ queryKey: ['coupons'] });
    },
  });

  if (!perms.manage_coupons) {
    return <PermissionDenied description="Discount coupons are managed by admins with the “Manage discount coupons” permission." backTo="/admin" />;
  }

  const planNames = new Map((plans.data ?? []).map((p) => [p.id, p.name]));
  const columns: DataTableColumn<Coupon>[] = [
    {
      id: 'code', header: 'Coupon',
      cell: (c) => (
        <div className="min-w-0">
          <div className="font-semibold tabular text-fg">{c.code}</div>
          {c.description && <div className="max-w-xs truncate text-xs text-muted">{c.description}</div>}
        </div>
      ),
    },
    { id: 'value', header: 'Discount', cell: (c) => <span className="tabular">{describeCouponValue(c)}</span> },
    {
      id: 'applies', header: 'Applies to', hideBelow: 'md',
      cell: (c) => (
        <div className="space-y-1">
          <Chip tone="info">{APPLIES_LABEL[c.applies_to]}</Chip>
          <div className="text-xs text-muted">
            {c.plan_ids?.length ? c.plan_ids.map((id) => planNames.get(id) ?? 'Removed plan').join(', ') : 'All plans'}
            {c.min_amount_minor > 0 && ` · min ${formatINR(c.min_amount_minor)}`}
          </div>
        </div>
      ),
    },
    { id: 'validity', header: 'Valid', hideBelow: 'lg', cell: (c) => <span className="tabular text-sm">{validityLabel(c)}</span> },
    {
      id: 'usage', header: 'Used', numeric: true,
      cell: (c) => (
        <div className="tabular">
          <div>{c.redemption_count}{c.max_redemptions != null ? ` / ${c.max_redemptions}` : ''}</div>
          {c.discount_given_minor > 0 && <div className="text-xs text-muted">{formatINR(c.discount_given_minor)} given</div>}
        </div>
      ),
    },
    { id: 'status', header: 'Status', cell: (c) => <StatusChip status={STATUS_TONE[c.status].status} kind="generic" label={STATUS_TONE[c.status].label} /> },
    { id: 'actions', header: <span className="sr-only">Actions</span>, align: 'right', cell: (c) => couponActions(c) },
  ];
  function couponActions(c: Coupon) {
    return (
        <div className="flex flex-wrap justify-end gap-1">
          <Button size="sm" variant="ghost" leftIcon={<History aria-hidden className="size-4" />} onClick={() => setHistory(c)} aria-label={`Redemption history for ${c.code}`}>History</Button>
          <Button size="sm" variant="ghost" leftIcon={<Pencil aria-hidden className="size-4" />} onClick={() => setEditing(c)} aria-label={`Edit ${c.code}`}>Edit</Button>
          <Button size="sm" variant="ghost" leftIcon={<Power aria-hidden className="size-4" />} onClick={() => setToggling(c)} aria-label={`${c.active ? 'Deactivate' : 'Activate'} ${c.code}`}>
            {c.active ? 'Deactivate' : 'Activate'}
          </Button>
        </div>
    );
  }

  const activeFilters = (search ? 1 : 0) + (status !== 'all' ? 1 : 0);

  return (
    <div className="space-y-5">
      <PageHeader
        title="Discount coupons"
        description="Issue coupons for new memberships and renewals. The server checks every rule when a coupon is used."
        actions={<Button leftIcon={<Plus aria-hidden className="size-4" />} onClick={() => setEditing('new')}>New coupon</Button>}
      />
      <FilterBar
        search={{ value: search, onChange: (v) => { setSearch(v); setPage(1); }, placeholder: 'Code or description', label: 'Search coupons' }}
        activeCount={activeFilters}
        onClear={() => { setSearch(''); setStatus('all'); setPage(1); }}
      >
        <Select aria-label="Status" value={status} onChange={(e) => { setStatus(e.target.value as CouponStatus | 'all'); setPage(1); }} options={STATUS_OPTIONS} className="sm:w-44" />
      </FilterBar>
      <DataTable
        caption="Discount coupons"
        columns={columns}
        rows={coupons.data?.rows}
        getRowId={(c) => c.id}
        loading={coupons.isPending}
        error={coupons.error}
        onRetry={() => void coupons.refetch()}
        emptyTitle={activeFilters ? 'No coupons match these filters' : 'No coupons yet'}
        emptyDescription={activeFilters ? 'Try clearing the filters.' : 'Create a coupon such as WELCOME10 for new joiners.'}
        emptyAction={activeFilters ? undefined : <Button onClick={() => setEditing('new')}>New coupon</Button>}
        pagination={{ page, pageSize: PAGE_SIZE, total: coupons.data?.total ?? 0, onPageChange: setPage }}
        dense
      />
      {editing && <CouponDialog coupon={editing === 'new' ? null : editing} plans={plans.data ?? []} onClose={() => setEditing(null)} />}
      <ConfirmDialog
        open={Boolean(toggling)}
        onOpenChange={(o) => { if (!o) setToggling(null); }}
        title={toggling?.active ? `Deactivate ${toggling.code}?` : `Activate ${toggling?.code ?? 'coupon'}?`}
        description={toggling?.active
          ? 'The coupon stops working immediately. Discounts already given are not changed.'
          : 'The coupon can be used again within its validity window and limits.'}
        confirmLabel={toggling?.active ? 'Deactivate coupon' : 'Activate coupon'}
        destructive={Boolean(toggling?.active)}
        requireReason
        minReasonLength={3}
        reasonLabel="Reason (kept in the audit log)"
        onConfirm={async (reason) => {
          if (!toggling) return;
          try {
            await setActive.mutateAsync({ coupon: toggling, reason });
          } catch (error) {
            notify.error('Couldn’t update the coupon', errorText(error));
            throw error;
          }
        }}
      />
      {history && <RedemptionHistory coupon={history} onClose={() => setHistory(null)} />}
    </div>
  );
}

function CouponDialog({ coupon, plans, onClose }: { coupon: Coupon | null; plans: MembershipPlan[]; onClose: () => void }) {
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
    return { planName: plan?.name ?? 'a ₹1,000 plan', base, discount, belowMin: base < minAmount };
  }, [values.kind, values.percent, values.amount, values.max_discount, values.min_amount, examplePlanId, activePlans]);

  const save = useMutation({
    mutationFn: (v: CouponFormOut) => api.coupons.save(toInput(v), coupon?.id),
    meta: { silentError: true },
    onSuccess: (saved) => {
      notify.saved(`Coupon ${saved.code}`);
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
      title={coupon ? `Edit ${coupon.code}` : 'New coupon'}
      description="Discounts apply to the plan price before tax. A coupon never brings the payable amount below ₹1."
      size="lg"
      dismissible={!save.isPending}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={save.isPending}>Cancel</Button>
          <Button type="submit" form="coupon-form" loading={save.isPending} loadingText="Saving…">{coupon ? 'Save changes' : 'Create coupon'}</Button>
        </>
      }
    >
      <form id="coupon-form" noValidate onSubmit={handleSubmit((v) => save.mutate(v))} className="space-y-4 pb-2">
        {coupon && coupon.redemption_count > 0 && (
          <Notice tone="info" title={`Used ${coupon.redemption_count} time${coupon.redemption_count === 1 ? '' : 's'}`}>
            Changes apply to future use only; discounts already given stay as they were.
          </Notice>
        )}
        <div className="grid gap-4 sm:grid-cols-2">
          <Input label="Code" required {...register('code')} error={errors.code?.message} placeholder="WELCOME10" autoCapitalize="characters" spellCheck={false} maxLength={32} hint="Members type this; not case-sensitive" />
          <Select label="Applies to" required {...register('applies_to')} options={(Object.keys(APPLIES_LABEL) as CouponAppliesTo[]).map((k) => ({ value: k, label: APPLIES_LABEL[k] }))} />
        </div>
        <Textarea label="Description" optional rows={2} {...register('description')} error={errors.description?.message} hint="Shown to staff and members with the quote" />
        <RadioGroup name="kind" label="Discount type" required inputProps={register('kind')}
          options={[{ value: 'percent', label: 'Percentage' }, { value: 'flat', label: 'Flat amount' }]} />
        <div className="grid gap-4 sm:grid-cols-2">
          {values.kind === 'flat' ? (
            <Input label="Discount (₹)" required inputMode="decimal" {...register('amount')} error={errors.amount?.message} leftAdornment={<span className="text-sm text-muted">₹</span>} />
          ) : (
            <>
              <Input label="Discount (%)" required inputMode="decimal" {...register('percent')} error={errors.percent?.message} hint="Rounded down to the paisa" />
              <Input label="Maximum discount (₹)" optional inputMode="decimal" {...register('max_discount')} error={errors.max_discount?.message} leftAdornment={<span className="text-sm text-muted">₹</span>} />
            </>
          )}
          <Input label="Minimum plan price (₹)" optional inputMode="decimal" {...register('min_amount')} error={errors.min_amount?.message} leftAdornment={<span className="text-sm text-muted">₹</span>} />
        </div>

        {example && (
          <div className="rounded-xl border border-line bg-surface-sunken p-3 text-sm" aria-live="polite">
            <div className="mb-2 flex flex-wrap items-center gap-2">
              <TicketPercent aria-hidden className="size-4 text-muted" />
              <span className="font-medium text-fg">Example</span>
              {activePlans.length > 1 && (
                <Select aria-label="Example plan" value={examplePlanId || activePlans[0]?.id} onChange={(e) => setExamplePlanId(e.target.value)}
                  options={activePlans.map((p) => ({ value: p.id, label: p.name }))} className="h-9 sm:w-52" />
              )}
            </div>
            {example.belowMin ? (
              <p className="text-warn-fg">{example.planName} ({formatINR(example.base)}) is below the minimum plan price, so this coupon would not apply.</p>
            ) : (
              <p className="tabular text-fg">
                {example.planName}: {formatINR(example.base)} − {formatINR(example.discount)} = <span className="font-semibold">{formatINR(example.base - example.discount)}</span> before tax
              </p>
            )}
          </div>
        )}

        <fieldset className="rounded-xl border border-line p-3">
          <legend className="px-1 text-sm font-semibold text-fg">Validity and limits</legend>
          <div className="grid gap-4 sm:grid-cols-2">
            <DateInput label="Valid from" optional {...register('valid_from')} error={errors.valid_from?.message} />
            <DateInput label="Valid until" optional {...register('valid_to')} error={errors.valid_to?.message} hint="Inclusive, India time" />
            <Input label="Maximum redemptions" optional inputMode="numeric" {...register('max_redemptions')} error={errors.max_redemptions?.message} hint="Blank = unlimited" />
            <Input label="Uses per member" optional inputMode="numeric" {...register('per_member_limit')} error={errors.per_member_limit?.message} hint="Blank = unlimited" />
          </div>
        </fieldset>

        <fieldset className="rounded-xl border border-line p-3">
          <legend className="px-1 text-sm font-semibold text-fg">Plans</legend>
          <Checkbox label="All plans" description="Turn off to choose specific plans" {...register('all_plans')} />
          {!values.all_plans && (
            <div className="mt-3 grid gap-2 sm:grid-cols-2">
              {activePlans.length === 0 && <p className="text-sm text-muted">No active plans yet.</p>}
              {activePlans.map((p) => (
                <Checkbox key={p.id} label={p.name} description={formatINR(p.price_minor)} checked={selectedPlans.includes(p.id)}
                  onChange={(e) => togglePlan(p.id, e.target.checked)} />
              ))}
              {errors.plan_ids?.message && <p role="alert" className="text-sm text-danger-fg sm:col-span-2">{errors.plan_ids.message}</p>}
            </div>
          )}
        </fieldset>
        <Switch label="Coupon is active" description="Inactive coupons cannot be used" {...register('active')} />
        {save.isError && <Notice tone="danger" title="Couldn’t save the coupon">{errorText(save.error)}</Notice>}
      </form>
    </Dialog>
  );
}

function RedemptionHistory({ coupon, onClose }: { coupon: Coupon; onClose: () => void }) {
  const rows = useQuery({ queryKey: ['coupons', 'redemptions', coupon.id], queryFn: () => api.coupons.redemptions(coupon.id) });
  const columns: DataTableColumn<CouponRedemption>[] = [
    { id: 'when', header: 'Used', cell: (r) => <span className="tabular text-sm">{formatDateTime(r.redeemed_at)}</span> },
    { id: 'member', header: 'Member', cell: (r) => <div><div className="font-medium">{r.member_name}</div><div className="tabular text-xs text-muted">{r.member_code}</div></div> },
    { id: 'plan', header: 'Plan', hideBelow: 'md', cell: (r) => <span>{r.plan_name ?? '—'} <span className="text-xs text-muted">({r.kind === 'new' ? 'new' : 'renewal'})</span></span> },
    { id: 'discount', header: 'Discount', numeric: true, cell: (r) => <span className="tabular">{formatINR(r.discount_minor)}</span> },
    {
      id: 'state', header: 'Status',
      cell: (r) => r.reversed_at
        ? <span title={r.reversal_reason ?? undefined}><StatusChip status="reversed" kind="payment" /></span>
        : <StatusChip status="completed" kind="generic" label="Applied" />,
    },
  ];
  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }} title={`${coupon.code}: redemption history`}
      description={`${coupon.redemption_count} active use${coupon.redemption_count === 1 ? '' : 's'}, ${formatINR(coupon.discount_given_minor)} in discounts.`} size="xl"
      footer={<Button variant="secondary" onClick={onClose}>Close</Button>}>
      <DataTable caption={`Redemptions of ${coupon.code}`} columns={columns} rows={rows.data} getRowId={(r) => r.id}
        loading={rows.isPending} error={rows.error} onRetry={() => void rows.refetch()}
        emptyTitle="Not used yet" emptyDescription="Redemptions appear here when a membership is bought or renewed with this coupon."
        pageSize={20} dense />
    </Dialog>
  );
}
