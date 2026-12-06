import { useEffect } from 'react';
import { useForm, useWatch } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api/client';
import { userMessageForError } from '@/lib/api/errors';
import { daysBetween, formatDate } from '@/lib/dates';
import { changeDatesProblem, planEndDateForStart, shiftedDueDate } from '@/lib/membership';
import { Button, DateInput, DescriptionList, Dialog, Notice, Textarea, toast } from '@/components/ui';
import type { Membership } from '@/types/domain';
import { T, translate, useT } from '@/lib/i18n';

const isoDate = /^\d{4}-\d{2}-\d{2}$/;

const changeDatesSchema = z
  .object({
    start_date: z.string().regex(isoDate, { error: () => translate('adminFinance.changeDates.chooseStart') }),
    end_date: z.string().regex(isoDate, { error: () => translate('adminFinance.changeDates.chooseEnd') }),
    reason: z.string().trim().min(5, { error: () => translate('adminFinance.changeDates.reasonMin') }).max(500),
  })
  .refine((v) => v.end_date >= v.start_date, { path: ['end_date'], error: () => translate('adminFinance.changeDates.endAfterStart') });
type ChangeDatesForm = z.infer<typeof changeDatesSchema>;

/** Query keys whose data shows membership dates, status or reminders. */
const AFFECTED_QUERIES = ['member', 'members', 'memberships', 'dashboard', 'invoices', 'payments', 'notifications'];

export interface ChangeDatesDialogProps {
  membership: Membership;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onDone?: (updated: Membership) => void;
}

/**
 * Admin correction of a membership period (e.g. the start date was entered wrong at registration).
 * The end date is filled from the plan length (plus extension days already granted) whenever the start changes,
 * and can then be edited. Issued invoices are never edited; reminders are rescheduled by the server.
 */
export function ChangeDatesDialog({ membership, open, onOpenChange, onDone }: ChangeDatesDialogProps) {
  const t = useT();
  const qc = useQueryClient();
  const plans = useQuery({ queryKey: ['plans', 'catalogue', true], queryFn: () => api.plans.list(true), staleTime: 60_000, enabled: open });
  const plan = plans.data?.find((p) => p.id === membership.plan_id);
  const autoEnd = (start: string) => (plan && isoDate.test(start) ? planEndDateForStart(start, plan, membership.extension_days) : null);

  const { register, handleSubmit, control, reset, setValue, formState: { errors } } = useForm<ChangeDatesForm>({
    resolver: zodResolver(changeDatesSchema),
    defaultValues: { start_date: membership.start_date, end_date: membership.end_date, reason: '' },
    mode: 'onTouched',
  });
  const save = useMutation({
    meta: { silentError: true },
    mutationFn: (v: ChangeDatesForm) =>
      api.memberships.changeDates(membership.id, {
        start_date: v.start_date,
        // Sent only when it differs from the plan length, so the server records it as entered by hand.
        ...(autoEnd(v.start_date) === v.end_date ? {} : { end_date: v.end_date }),
        reason: v.reason.trim(),
      }),
    onSuccess: (updated) => {
      for (const key of AFFECTED_QUERIES) void qc.invalidateQueries({ queryKey: [key] });
      toast.success(translate('adminFinance.changeDates.changed'), { description: `${formatDate(updated.start_date)} – ${formatDate(updated.end_date)}` });
      onDone?.(updated);
      onOpenChange(false);
    },
  });
  // Each opening starts from the membership's current dates, without a previous error.
  const resetMutation = save.reset;
  useEffect(() => {
    if (!open) return;
    reset({ start_date: membership.start_date, end_date: membership.end_date, reason: '' });
    resetMutation();
  }, [open, membership.id, membership.start_date, membership.end_date, reset, resetMutation]);

  const start = useWatch({ control, name: 'start_date' }) ?? '';
  const end = useWatch({ control, name: 'end_date' }) ?? '';
  const datesValid = isoDate.test(start) && isoDate.test(end) && end >= start;
  const problem = datesValid ? changeDatesProblem(membership, start, end) : null;
  const blocked = membership.status === 'cancelled' || Boolean(membership.freeze_start || membership.freeze_end);
  const issuedInvoice = membership.invoice && membership.invoice.status !== 'draft' ? membership.invoice : null;
  const planEnd = autoEnd(start);

  const startField = register('start_date', {
    onChange: (e: { target: { value: string } }) => {
      const next = autoEnd(e.target.value);
      if (next) setValue('end_date', next, { shouldValidate: true, shouldDirty: true });
    },
  });

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      dismissible={!save.isPending}
      title={t('adminFinance.changeDates.title')}
      description={`${membership.member_name ? `${membership.member_name} · ` : ''}${t('adminFinance.changeDates.description', { plan: membership.plan_name, start: formatDate(membership.start_date), end: formatDate(membership.end_date) })}`}
      footer={
        <>
          <Button variant="secondary" onClick={() => onOpenChange(false)} disabled={save.isPending}>{t('common.cancel')}</Button>
          <Button type="submit" form="change-dates-form" loading={save.isPending} loadingText={t('common.saving')} disabled={blocked || Boolean(problem)}>
            {t('adminFinance.changeDates.save')}
          </Button>
        </>
      }
    >
      <form id="change-dates-form" noValidate onSubmit={handleSubmit((v) => save.mutate(v))} className="space-y-4 pb-2">
        {blocked && <Notice tone="warn">{changeDatesProblem(membership, membership.start_date, membership.end_date)}</Notice>}
        <div className="grid gap-4 sm:grid-cols-2">
          <DateInput label={t('adminFinance.labels.startDate')} required {...startField} error={errors.start_date?.message} disabled={blocked} />
          <DateInput
            label={t('adminFinance.labels.endDate')}
            required
            min={isoDate.test(start) ? start : undefined}
            {...register('end_date')}
            error={errors.end_date?.message}
            hint={planEnd
              ? (membership.extension_days > 0
                ? t('adminFinance.changeDates.planEndsExtended', { count: membership.extension_days, date: formatDate(planEnd) })
                : t('adminFinance.changeDates.planEnds', { date: formatDate(planEnd) }))
              : undefined}
            disabled={blocked}
          />
        </div>
        {datesValid && (
          <section aria-label={t('adminFinance.changeDates.result')} aria-live="polite">
            <DescriptionList
              columns={2}
              items={[
                { label: t('adminFinance.changeDates.newPeriod'), value: <span className="font-semibold tabular">{formatDate(start)} – {formatDate(end)}</span> },
                { label: t('adminFinance.changeDates.length'), value: <span className="tabular">{t('adminFinance.labels.days', { count: daysBetween(start, end) + 1 })}</span> },
                { label: t('adminFinance.labels.feeDueDate'), value: <span className="tabular">{formatDate(shiftedDueDate(membership, start, end))}</span> },
              ]}
            />
          </section>
        )}
        {!blocked && problem && <Notice tone="warn">{problem}</Notice>}
        {issuedInvoice && !blocked && (
          <Notice tone="info">
            <T k="adminFinance.changeDates.invoiceKept" values={{ invoiceNo: <span className="tabular">{issuedInvoice.invoice_no}</span> }} />
          </Notice>
        )}
        <Textarea label={t('common.reason')} required rows={2} {...register('reason')} error={errors.reason?.message} placeholder={t('adminFinance.changeDates.reasonPlaceholder')} disabled={blocked} />
        <p className="text-xs text-muted">{t('adminFinance.changeDates.remindersRescheduled')}</p>
        {save.isError && <Notice tone="danger" title={t('adminFinance.changeDates.failed')}>{userMessageForError(save.error)}</Notice>}
      </form>
    </Dialog>
  );
}
