import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import type { z } from 'zod';
import { CalendarClock, CalendarPlus, PauseCircle, PlayCircle, RefreshCw, Snowflake } from 'lucide-react';
import { api } from '@/lib/api/client';
import { userMessageForError } from '@/lib/api/errors';
import { defaultRenewalStart } from '@/lib/membership';
import { extensionSchema, freezeSchema, type ExtensionFormValues, type FreezeFormValues } from '@/lib/validation';
import { formatINR, parseRupeesToMinor } from '@/lib/money';
import { addDaysToDate, addMonthsToDate, daysBetween, formatDate, gymToday, relativeDaysLabel } from '@/lib/dates';
import { useT } from '@/lib/i18n';
import {
  Button,
  Card,
  ConfirmDialog,
  DataTable,
  DateInput,
  DescriptionList,
  Dialog,
  EmptyState,
  ErrorState,
  Input,
  LoadingState,
  Notice,
  ProgressBar,
  StatusChip,
  Textarea,
  toast,
  type DataTableColumn,
} from '@/components/ui';
import type { MemberDetail, Membership } from '@/types/domain';
import { MembershipPlanForm, type PlanSubmit } from './billing-forms';
import { ChangeDatesDialog } from '../finance/ChangeDatesDialog';

export function useInvalidateMember(memberId: string) {
  const qc = useQueryClient();
  return () => {
    void qc.invalidateQueries({ queryKey: ['member', memberId] });
    void qc.invalidateQueries({ queryKey: ['members'] });
    void qc.invalidateQueries({ queryKey: ['memberships'] });
    void qc.invalidateQueries({ queryKey: ['dashboard'] });
    void qc.invalidateQueries({ queryKey: ['payments'] });
    void qc.invalidateQueries({ queryKey: ['invoices'] });
    void qc.invalidateQueries({ queryKey: ['payment-review'] });
  };
}

type Action = 'renew' | 'assign' | 'freeze' | 'extend' | 'dates' | 'hold' | 'release' | null;

export function MembershipsTab({ member }: { member: MemberDetail }) {
  const t = useT();
  const [action, setAction] = useState<Action>(null);
  const [target, setTarget] = useState<Membership | null>(null);
  const invalidate = useInvalidateMember(member.id);
  const current = member.current_membership;
  const latest = member.memberships[0] ?? null;
  const cancelled = member.status === 'cancelled';

  const open = (a: Action, m: Membership | null) => {
    setTarget(m);
    setAction(a);
  };

  const hold = useMutation({
    meta: { silentError: true },
    mutationFn: ({ id, onHold, reason }: { id: string; onHold: boolean; reason: string }) => api.memberships.setHold(id, onHold, reason),
    onSuccess: (_m, v) => {
      invalidate();
      toast.success(v.onHold ? t('adminMembers.memberships.onHold') : t('adminMembers.memberships.holdReleased'));
    },
  });

  const columns: DataTableColumn<Membership>[] = [
    { id: 'plan', header: t('adminMembers.memberships.columns.plan'), cell: (m) => <span className="font-semibold">{m.plan_name}</span> },
    { id: 'period', header: t('adminMembers.memberships.columns.period'), sortable: true, sortValue: (m) => m.start_date, cell: (m) => <span className="tabular whitespace-nowrap">{formatDate(m.start_date)} – {formatDate(m.end_date)}</span> },
    { id: 'due', header: t('adminMembers.memberships.columns.due'), hideBelow: 'lg', cell: (m) => <span className="tabular">{formatDate(m.due_date)}</span> },
    { id: 'total', header: t('adminMembers.memberships.columns.total'), numeric: true, cell: (m) => formatINR(m.total_minor) },
    { id: 'balance', header: t('adminMembers.memberships.columns.balance'), numeric: true, hideBelow: 'md', cell: (m) => <span className={m.outstanding_minor > 0 ? 'font-semibold text-danger-fg' : 'text-muted'}>{formatINR(m.outstanding_minor)}</span> },
    {
      id: 'status',
      header: t('adminMembers.memberships.columns.status'),
      cell: (m) => (
        <span className="flex flex-col items-start gap-1">
          <StatusChip status={m.effective_status} kind="membership" />
          {m.extension_days > 0 && <span className="text-xs tabular text-muted">{t('adminMembers.memberships.daysExtended', { count: m.extension_days })}</span>}
          {m.freeze_start && <span className="text-xs tabular text-muted">{t('adminMembers.memberships.frozenRange', { from: formatDate(m.freeze_start), to: formatDate(m.freeze_end) })}</span>}
        </span>
      ),
    },
  ];

  const canChange = current && !['cancelled', 'expired'].includes(current.effective_status);
  const isOnHold = current?.status === 'on_hold' || current?.effective_status === 'on_hold';

  return (
    <div className="space-y-4">
      {current ? (
        <Card as="section" aria-labelledby="current-ms">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h2 id="current-ms" className="font-display text-[1.25rem] font-medium leading-tight">{current.plan_name}</h2>
              <p className="text-sm tabular text-muted">{formatDate(current.start_date)} – {formatDate(current.end_date)} · {relativeDaysLabel(current.days_remaining)}</p>
            </div>
            <StatusChip status={current.effective_status} kind="membership" size="md" />
          </div>
          <ProgressBar
            className="mt-4"
            value={Math.max(0, daysBetween(current.start_date, gymToday()))}
            max={Math.max(1, daysBetween(current.start_date, current.end_date) + 1)}
            label={t('adminMembers.memberships.periodUsed')}
            valueText={t('adminMembers.memberships.remaining', { days: relativeDaysLabel(current.days_remaining) })}
            tone={current.days_remaining !== null && current.days_remaining <= 4 ? 'warn' : 'positive'}
          />
          <div className="mt-4 flex flex-wrap gap-2">
            <Button size="sm" leftIcon={<RefreshCw aria-hidden className="size-4" />} onClick={() => open('renew', current)} disabled={cancelled}>{t('adminMembers.memberships.renew')}</Button>
            <Button size="sm" variant="secondary" leftIcon={<Snowflake aria-hidden className="size-4" />} onClick={() => open('freeze', current)} disabled={!canChange}>{t('adminMembers.memberships.freeze')}</Button>
            <Button size="sm" variant="secondary" leftIcon={<CalendarPlus aria-hidden className="size-4" />} onClick={() => open('extend', current)} disabled={!canChange}>{t('adminMembers.memberships.extend')}</Button>
            <Button size="sm" variant="secondary" leftIcon={<CalendarClock aria-hidden className="size-4" />} onClick={() => open('dates', current)} disabled={cancelled || current.status === 'cancelled'}>{t('adminMembers.memberships.changeDates')}</Button>
            {isOnHold ? (
              <Button size="sm" variant="secondary" leftIcon={<PlayCircle aria-hidden className="size-4" />} onClick={() => open('release', current)}>{t('adminMembers.memberships.releaseHold')}</Button>
            ) : (
              <Button size="sm" variant="secondary" leftIcon={<PauseCircle aria-hidden className="size-4" />} onClick={() => open('hold', current)} disabled={!canChange}>{t('adminMembers.memberships.putOnHold')}</Button>
            )}
          </div>
        </Card>
      ) : (
        <EmptyState
          title={t('adminMembers.memberships.noCurrent')}
          description={latest ? t('adminMembers.memberships.lastEnded', { date: formatDate(latest.end_date) }) : t('adminMembers.memberships.assignToActivate')}
          action={
            !cancelled && (
              <Button onClick={() => open(latest ? 'renew' : 'assign', latest)}>{latest ? t('adminMembers.memberships.renewMembership') : t('adminMembers.memberships.assignPlan')}</Button>
            )
          }
        />
      )}

      <section aria-labelledby="ms-history">
        <h2 id="ms-history" className="mb-2 font-display text-[1.25rem] font-medium leading-tight">{t('adminMembers.memberships.history')}</h2>
        <DataTable
          caption={t('adminMembers.memberships.historyCaption')}
          columns={columns}
          rows={member.memberships}
          getRowId={(m) => m.id}
          defaultSort={{ id: 'period', direction: 'desc' }}
          emptyTitle={t('adminMembers.memberships.empty')}
          dense
        />
      </section>

      <RenewDialog
        open={action === 'renew' || action === 'assign'}
        onOpenChange={(o) => !o && setAction(null)}
        member={member}
        previous={action === 'renew' ? target : null}
        onDone={invalidate}
      />
      {target && <FreezeDialog open={action === 'freeze'} onOpenChange={(o) => !o && setAction(null)} membership={target} onDone={invalidate} />}
      {target && <ExtendDialog open={action === 'extend'} onOpenChange={(o) => !o && setAction(null)} membership={target} onDone={invalidate} />}
      {target && <ChangeDatesDialog open={action === 'dates'} onOpenChange={(o) => !o && setAction(null)} membership={target} onDone={invalidate} />}
      <ConfirmDialog
        open={action === 'hold' || action === 'release'}
        onOpenChange={(o) => !o && setAction(null)}
        title={action === 'hold' ? t('adminMembers.memberships.holdTitle') : t('adminMembers.memberships.releaseTitle')}
        description={action === 'hold' ? t('adminMembers.memberships.holdDescription') : t('adminMembers.memberships.releaseDescription')}
        confirmLabel={action === 'hold' ? t('adminMembers.memberships.putOnHold') : t('adminMembers.memberships.releaseHold')}
        requireReason
        reasonLabel={t('common.reason')}
        onConfirm={async (reason) => {
          try {
            await hold.mutateAsync({ id: target!.id, onHold: action === 'hold', reason });
          } catch (e) {
            toast.error(t('adminMembers.memberships.updateFailed'), { description: userMessageForError(e) });
            throw e;
          }
        }}
      />
    </div>
  );
}

function RenewDialog({ open, onOpenChange, member, previous, onDone }: { open: boolean; onOpenChange: (o: boolean) => void; member: MemberDetail; previous: Membership | null; onDone: () => void }) {
  const t = useT();
  const plans = useQuery({ queryKey: ['plans', { includeInactive: false }], queryFn: () => api.plans.list(false), enabled: open });
  const save = useMutation({
    meta: { silentError: true },
    mutationFn: (v: PlanSubmit) =>
      previous ? api.memberships.renew(previous.id, { ...v, create_invoice: true }) : api.memberships.create({ member_id: member.id, ...v, create_invoice: true }),
    onSuccess: () => {
      onDone();
      toast.success(previous ? t('adminMembers.memberships.renewed') : t('adminMembers.memberships.assigned'), { description: t('adminMembers.memberships.invoiceIssued') });
      onOpenChange(false);
    },
  });
  const start = previous ? defaultRenewalStart(previous.end_date) : gymToday();
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      dismissible={!save.isPending}
      size="lg"
      title={previous ? t('adminMembers.memberships.renewMembership') : t('adminMembers.memberships.assignTitle')}
      description={previous ? t('adminMembers.memberships.renewDescription') : undefined}
      footer={
        <>
          <Button variant="secondary" onClick={() => onOpenChange(false)} disabled={save.isPending}>{t('common.cancel')}</Button>
          <Button type="submit" form="renew-form" loading={save.isPending} loadingText={t('common.saving')} disabled={!plans.data?.length}>
            {previous ? t('adminMembers.memberships.renewSubmit') : t('adminMembers.memberships.assignSubmit')}
          </Button>
        </>
      }
    >
      <div className="pb-2">
        {plans.isPending ? (
          <LoadingState label={t('adminMembers.memberships.loadingPlans')} />
        ) : plans.isError ? (
          <ErrorState compact error={plans.error} onRetry={() => void plans.refetch()} />
        ) : !plans.data.length ? (
          <EmptyState compact title={t('adminMembers.memberships.noPlansTitle')} description={t('adminMembers.memberships.noPlansDescription')} />
        ) : (
          <MembershipPlanForm formId="renew-form" plans={plans.data} defaultStart={start} onSubmit={(v) => save.mutate(v)} couponKind={previous ? 'renewal' : 'new'} memberId={member.id} />
        )}
        {save.isError && <Notice tone="danger" className="mt-3">{userMessageForError(save.error)}</Notice>}
      </div>
    </Dialog>
  );
}

function FreezeDialog({ open, onOpenChange, membership, onDone }: { open: boolean; onOpenChange: (o: boolean) => void; membership: Membership; onDone: () => void }) {
  const t = useT();
  const today = gymToday();
  const { register, handleSubmit, watch, setError, formState: { errors } } = useForm<FreezeFormValues>({
    resolver: zodResolver(freezeSchema),
    defaultValues: { freeze_start: today, freeze_end: addDaysToDate(today, 6), reason: '' },
  });
  const save = useMutation({
    meta: { silentError: true },
    mutationFn: (v: FreezeFormValues) => api.memberships.freeze(membership.id, v.freeze_start, v.freeze_end, v.reason),
    onSuccess: () => {
      onDone();
      toast.success(t('adminMembers.memberships.frozen'), { description: t('adminMembers.memberships.frozenDescription') });
      onOpenChange(false);
    },
  });
  const s = watch('freeze_start');
  const e = watch('freeze_end');
  const days = /^\d{4}-\d{2}-\d{2}$/.test(s) && /^\d{4}-\d{2}-\d{2}$/.test(e) ? daysBetween(s, e) + 1 : 0;
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      dismissible={!save.isPending}
      title={t('adminMembers.memberships.freezeTitle')}
      description={t('adminMembers.memberships.freezeDescription')}
      footer={
        <>
          <Button variant="secondary" onClick={() => onOpenChange(false)} disabled={save.isPending}>{t('common.cancel')}</Button>
          <Button type="submit" form="freeze-form" loading={save.isPending} loadingText={t('common.saving')}>{t('adminMembers.memberships.freeze')}</Button>
        </>
      }
    >
      <form
        id="freeze-form"
        noValidate
        className="grid gap-4 pb-2 sm:grid-cols-2"
        onSubmit={handleSubmit((v) => {
          if (v.freeze_end < v.freeze_start) {
            setError('freeze_end', { message: t('adminMembers.memberships.endBeforeStart') });
            return;
          }
          save.mutate(v);
        })}
      >
        <DateInput label={t('adminMembers.memberships.freezeFrom')} required min={membership.start_date} max={membership.end_date} {...register('freeze_start')} error={errors.freeze_start?.message} />
        <DateInput label={t('adminMembers.memberships.freezeUntil')} required min={s} {...register('freeze_end')} error={errors.freeze_end?.message} />
        <p className="text-sm tabular text-muted sm:col-span-2">{days > 0 ? t('adminMembers.memberships.freezeSummary', { count: days, date: formatDate(addDaysToDate(membership.end_date, days)) }) : ''}</p>
        <Textarea label={t('common.reason')} required rows={2} containerClassName="sm:col-span-2" {...register('reason')} error={errors.reason?.message} />
        {save.isError && <Notice tone="danger" className="sm:col-span-2">{userMessageForError(save.error)}</Notice>}
      </form>
    </Dialog>
  );
}

function ExtendDialog({ open, onOpenChange, membership, onDone }: { open: boolean; onOpenChange: (o: boolean) => void; membership: Membership; onDone: () => void }) {
  const t = useT();
  const { register, handleSubmit, watch, setValue, getValues, formState: { errors } } = useForm<z.input<typeof extensionSchema>, unknown, ExtensionFormValues>({
    resolver: zodResolver(extensionSchema),
    defaultValues: { extension_days: 7, amount: '', discount: '', reason: '' },
  });
  const save = useMutation({
    meta: { silentError: true },
    mutationFn: (v: ExtensionFormValues) => api.memberships.extend(
      membership.id,
      v.extension_days,
      v.reason,
      parseRupeesToMinor(v.amount)!,
      v.discount ? parseRupeesToMinor(v.discount) ?? 0 : 0,
    ),
    onSuccess: () => {
      onDone();
      toast.success(t('adminMembers.memberships.extended'));
      onOpenChange(false);
    },
  });
  const days = Number(watch('extension_days')) || 0;
  const oneMonthDays = daysBetween(membership.end_date, addMonthsToDate(membership.end_date, 1));
  const twoMonthsDays = daysBetween(membership.end_date, addMonthsToDate(membership.end_date, 2));
  const presets = [
    { label: t('adminMembers.memberships.addOnOneMonth'), days: oneMonthDays, reason: t('adminMembers.memberships.addOnOneMonthReason') },
    { label: t('adminMembers.memberships.addOnTwoMonths'), days: twoMonthsDays, reason: t('adminMembers.memberships.addOnTwoMonthsReason') },
  ];
  const applyPreset = (presetDays: number, presetReason: string) => {
    setValue('extension_days', presetDays, { shouldValidate: true, shouldDirty: true });
    const currentReason = getValues('reason').trim();
    if (!currentReason || presets.some((p) => p.reason === currentReason)) {
      setValue('reason', presetReason, { shouldValidate: true, shouldDirty: true });
    }
  };
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      dismissible={!save.isPending}
      title={t('adminMembers.memberships.extendTitle')}
      description={t('adminMembers.memberships.extendDescription')}
      footer={
        <>
          <Button variant="secondary" onClick={() => onOpenChange(false)} disabled={save.isPending}>{t('common.cancel')}</Button>
          <Button type="submit" form="extend-form" loading={save.isPending} loadingText={t('common.saving')}>{t('adminMembers.memberships.extend')}</Button>
        </>
      }
    >
      <form id="extend-form" noValidate className="space-y-4 pb-2" onSubmit={handleSubmit((v) => save.mutate(v))}>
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
        <Input label={t('adminMembers.memberships.extraDays')} required type="number" inputMode="numeric" min={1} max={365} className="tabular" {...register('extension_days')} error={errors.extension_days?.message} />
        <DescriptionList
          columns={2}
          items={[
            { label: t('adminMembers.memberships.currentEnd'), value: <span className="tabular">{formatDate(membership.end_date)}</span> },
            { label: t('adminMembers.memberships.newEnd'), value: <span className="tabular">{days > 0 ? formatDate(addDaysToDate(membership.end_date, days)) : '—'}</span> },
          ]}
        />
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
        <Textarea label={t('common.reason')} required rows={2} {...register('reason')} error={errors.reason?.message} />
        {save.isError && <Notice tone="danger">{userMessageForError(save.error)}</Notice>}
      </form>
    </Dialog>
  );
}
