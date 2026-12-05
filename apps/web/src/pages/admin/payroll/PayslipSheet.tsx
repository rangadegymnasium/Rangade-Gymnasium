import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CalendarDays, FileDown, Lock, Plus, RefreshCw, RotateCcw, Trash2, Wallet } from 'lucide-react';
import { api } from '@/lib/api/client';
import { formatDate, formatDateTime } from '@/lib/dates';
import { formatINR } from '@/lib/money';
import { SALARY_MODE_LABEL, formatDays, payrollMonthLabel } from '@/lib/payroll';
import { Button, ConfirmDialog, Notice, Sheet, Skeleton, notify } from '@/components/ui';
import type { PayslipDetail, PayslipItem, SalaryPaymentMode } from '@/types/payroll';
import { errorText, usePdfDelivery } from '../finance/shared';
import { AddItemDialog, MarkPaidDialog, OverrideDialog } from './PayrollDialogs';
import { AttendanceCalendar, PayslipFigures, PayslipLines, PayslipStatusChip, invalidatePayroll } from './shared';

type Panel = 'item' | 'override' | 'paid' | 'finalise' | 'reopen' | 'discard' | null;

/** Payslip detail (side panel on desktop, full-height sheet on phones) with every payroll action. */
export function PayslipSheet({ payslipId, defaultMode, onClose }: { payslipId: string; defaultMode?: SalaryPaymentMode; onClose: () => void }) {
  const qc = useQueryClient();
  const query = useQuery({ queryKey: ['payroll', 'payslip', payslipId], queryFn: () => api.payroll.get(payslipId) });
  const [panel, setPanel] = useState<Panel>(null);
  const pdf = usePdfDelivery();
  const p = query.data;

  const apply = (detail: PayslipDetail) => { qc.setQueryData(['payroll', 'payslip', payslipId], detail); invalidatePayroll(qc); };
  const recalc = useMutation({
    mutationFn: () => api.payroll.recalculate(payslipId),
    onSuccess: (d) => { apply(d); notify.success('Recalculated from attendance'); },
    onError: (e) => notify.error('Couldn’t recalculate', errorText(e)),
  });
  const remove = useMutation({
    mutationFn: (item: PayslipItem) => api.payroll.removeItem(item.id),
    onSuccess: apply,
    onError: (e) => notify.error('Couldn’t remove the line', errorText(e)),
  });
  const finalise = useMutation({
    mutationFn: () => api.payroll.finalise(payslipId),
    onSuccess: (d) => { apply(d); notify.success('Payslip finalised', 'It is now locked and visible to the staff member.'); },
    onError: (e) => notify.error('Couldn’t finalise', errorText(e)),
  });
  const reopen = useMutation({
    mutationFn: (reason: string) => api.payroll.unfinalise(payslipId, reason),
    onSuccess: (d) => { apply(d); notify.success('Payslip re-opened as a draft'); },
    onError: (e) => notify.error('Couldn’t re-open', errorText(e)),
  });
  const discard = useMutation({
    mutationFn: (reason: string) => api.payroll.discard(payslipId, reason),
    onSuccess: () => { invalidatePayroll(qc); notify.success('Draft discarded'); onClose(); },
    onError: (e) => notify.error('Couldn’t discard', errorText(e)),
  });
  const isDraft = p?.status === 'draft';

  return (
    <Sheet
      open
      onOpenChange={(o) => { if (!o) onClose(); }}
      title={p ? p.staff_name : 'Payslip'}
      description={p ? <>{payrollMonthLabel(p.month)} · <span className="tabular">{p.staff_code}</span>{p.designation ? ` · ${p.designation}` : ''}</> : undefined}
      className="sm:max-w-xl"
      footer={p ? (
        <>
          <Button variant="secondary" leftIcon={<FileDown aria-hidden className="size-4" />} loading={pdf.pendingKey === 'pdf'}
            onClick={() => void pdf.run('pdf', () => api.payroll.pdf(payslipId), 'download', `Payslip ${p.staff_name} ${p.month}`)}>PDF</Button>
          {isDraft && <Button leftIcon={<Lock aria-hidden className="size-4" />} onClick={() => setPanel('finalise')} disabled={p.net_minor < 0}>Finalise</Button>}
          {p.status === 'finalised' && <Button leftIcon={<Wallet aria-hidden className="size-4" />} onClick={() => setPanel('paid')}>Mark paid</Button>}
        </>
      ) : undefined}
    >
      {query.isPending && <div className="space-y-3"><Skeleton className="h-6 w-1/2" /><Skeleton className="h-24 w-full" /><Skeleton className="h-40 w-full" /></div>}
      {query.isError && <Notice tone="danger" action={<Button size="sm" variant="secondary" onClick={() => void query.refetch()}>Retry</Button>}>{errorText(query.error)}</Notice>}
      {p && (
        <div className="space-y-5 pb-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <PayslipStatusChip status={p.status} />
            <span className="text-xs text-muted">
              {p.status === 'paid' && p.paid_on ? <>Paid {formatDate(p.paid_on)} by {p.payment_mode ? SALARY_MODE_LABEL[p.payment_mode] : '—'}{p.payment_reference ? ` · ${p.payment_reference}` : ''}</>
                : p.finalised_at ? <>Finalised {formatDateTime(p.finalised_at)}</>
                  : p.calculated_at ? <>Calculated {formatDateTime(p.calculated_at)}</> : null}
            </span>
          </div>

          {isDraft && p.pending_days > 0 && (
            <Notice tone="warn" title="Month not over">{p.pending_days} day(s) are still to come and count as unpaid. Recalculate after the month ends.</Notice>
          )}
          {p.payable_days_override !== null && (
            <Notice tone="info" title={`Payable days set to ${formatDays(p.payable_days)} (attendance: ${formatDays(p.computed_payable_days)})`}>
              {p.override_reason ?? 'Adjusted by the admin.'}
            </Notice>
          )}
          {p.net_minor < 0 && <Notice tone="danger" title="Net pay below zero">Reduce the deductions before finalising.</Notice>}

          <PayslipFigures payslip={p} />

          {isDraft && (
            <div className="flex flex-wrap gap-2">
              <Button size="sm" variant="secondary" leftIcon={<RefreshCw aria-hidden className="size-4" />} loading={recalc.isPending} onClick={() => recalc.mutate()}>Recalculate</Button>
              <Button size="sm" variant="secondary" leftIcon={<Plus aria-hidden className="size-4" />} onClick={() => setPanel('item')}>Add line</Button>
              <Button size="sm" variant="secondary" leftIcon={<CalendarDays aria-hidden className="size-4" />} onClick={() => setPanel('override')}>Adjust days</Button>
              <Button size="sm" variant="ghost" leftIcon={<Trash2 aria-hidden className="size-4" />} onClick={() => setPanel('discard')}>Discard</Button>
            </div>
          )}
          {p.status === 'finalised' && p.can_reopen && (
            <Button size="sm" variant="ghost" leftIcon={<RotateCcw aria-hidden className="size-4" />} onClick={() => setPanel('reopen')}>Re-open as draft</Button>
          )}

          <section aria-label="Pay">
            <h3 className="mb-1 text-sm font-semibold">Pay</h3>
            <PayslipLines payslip={p} items={p.items} onRemove={isDraft ? (item) => remove.mutate(item) : undefined}
              removingId={remove.isPending ? remove.variables?.id : null} />
            {isDraft && p.advances.length > 0 && (
              <p className="mt-2 text-xs text-muted">
                Open advances: {p.advances.map((a) => `${formatDate(a.advance_date)} (${formatINR(a.outstanding_minor)} outstanding)`).join(', ')}.
                Removing a suggested recovery keeps it out of this payslip.
              </p>
            )}
          </section>

          <section aria-label="Attendance">
            <h3 className="mb-2 text-sm font-semibold">Attendance</h3>
            <AttendanceCalendar days={p.attendance_days} />
          </section>
        </div>
      )}

      {p && panel === 'item' && <AddItemDialog payslip={p} onClose={() => setPanel(null)} />}
      {p && panel === 'override' && <OverrideDialog payslip={p} onClose={() => setPanel(null)} />}
      {p && panel === 'paid' && <MarkPaidDialog payslip={p} defaultMode={defaultMode} onClose={() => setPanel(null)} />}
      <ConfirmDialog
        open={panel === 'finalise'}
        onOpenChange={(o) => { if (!o) setPanel(null); }}
        title="Finalise this payslip?"
        description="Figures are locked and the staff member can see the payslip. Only the owner can re-open it, with a reason."
        confirmLabel="Finalise"
        onConfirm={() => finalise.mutateAsync().then(() => undefined)}
      >
        {p && <p className="text-sm">Net pay <span className="font-semibold tabular">{formatINR(p.net_minor)}</span> for {formatDays(p.payable_days)} payable days.</p>}
      </ConfirmDialog>
      <ConfirmDialog
        open={panel === 'reopen'}
        onOpenChange={(o) => { if (!o) setPanel(null); }}
        title="Re-open as draft?"
        description="The payslip becomes editable again and is hidden from the staff member until finalised."
        confirmLabel="Re-open"
        requireReason
        onConfirm={(reason) => reopen.mutateAsync(reason).then(() => undefined)}
      />
      <ConfirmDialog
        open={panel === 'discard'}
        onOpenChange={(o) => { if (!o) setPanel(null); }}
        title="Discard this draft?"
        description="The draft and its lines are deleted. You can generate it again later."
        confirmLabel="Discard draft"
        destructive
        onConfirm={(reason) => discard.mutateAsync(reason).then(() => undefined)}
      />
    </Sheet>
  );
}
