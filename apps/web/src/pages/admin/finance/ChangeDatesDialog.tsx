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

const isoDate = /^\d{4}-\d{2}-\d{2}$/;

const changeDatesSchema = z
  .object({
    start_date: z.string().regex(isoDate, 'Choose the new start date'),
    end_date: z.string().regex(isoDate, 'Choose the new end date'),
    reason: z.string().trim().min(5, 'Enter a reason for the date change (at least 5 characters)').max(500),
  })
  .refine((v) => v.end_date >= v.start_date, { path: ['end_date'], message: 'End date must be on or after the start date' });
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
      toast.success('Membership dates changed', { description: `${formatDate(updated.start_date)} – ${formatDate(updated.end_date)}` });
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
      title="Change membership dates"
      description={`${membership.member_name ? `${membership.member_name} · ` : ''}${membership.plan_name} · now ${formatDate(membership.start_date)} – ${formatDate(membership.end_date)}`}
      footer={
        <>
          <Button variant="secondary" onClick={() => onOpenChange(false)} disabled={save.isPending}>Cancel</Button>
          <Button type="submit" form="change-dates-form" loading={save.isPending} loadingText="Saving…" disabled={blocked || Boolean(problem)}>
            Save dates
          </Button>
        </>
      }
    >
      <form id="change-dates-form" noValidate onSubmit={handleSubmit((v) => save.mutate(v))} className="space-y-4 pb-2">
        {blocked && <Notice tone="warn">{changeDatesProblem(membership, membership.start_date, membership.end_date)}</Notice>}
        <div className="grid gap-4 sm:grid-cols-2">
          <DateInput label="Start date" required {...startField} error={errors.start_date?.message} disabled={blocked} />
          <DateInput
            label="End date"
            required
            min={isoDate.test(start) ? start : undefined}
            {...register('end_date')}
            error={errors.end_date?.message}
            hint={planEnd
              ? `Plan length${membership.extension_days > 0 ? ` + ${membership.extension_days} extension day(s)` : ''} ends ${formatDate(planEnd)}`
              : undefined}
            disabled={blocked}
          />
        </div>
        {datesValid && (
          <section aria-label="Result" aria-live="polite">
            <DescriptionList
              columns={2}
              items={[
                { label: 'New period', value: <span className="font-semibold tabular">{formatDate(start)} – {formatDate(end)}</span> },
                { label: 'Length', value: <span className="tabular">{daysBetween(start, end) + 1} days</span> },
                { label: 'Fee due date', value: <span className="tabular">{formatDate(shiftedDueDate(membership, start, end))}</span> },
              ]}
            />
          </section>
        )}
        {!blocked && problem && <Notice tone="warn">{problem}</Notice>}
        {issuedInvoice && !blocked && (
          <Notice tone="info">
            Invoice <span className="tabular">{issuedInvoice.invoice_no}</span> is not changed: an issued invoice keeps its printed dates and amounts.
          </Notice>
        )}
        <Textarea label="Reason" required rows={2} {...register('reason')} error={errors.reason?.message} placeholder="e.g. Start date entered wrong at registration – saved to the audit log" disabled={blocked} />
        <p className="text-xs text-muted">Pending fee and expiry reminders are rescheduled from the new dates.</p>
        {save.isError && <Notice tone="danger" title="Couldn’t change the dates">{userMessageForError(save.error)}</Notice>}
      </form>
    </Dialog>
  );
}
