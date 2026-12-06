import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CalendarDays, FileDown, Lock, Plus, RefreshCw, RotateCcw, Trash2, Wallet } from 'lucide-react';
import { api } from '@/lib/api/client';
import { formatDate, formatDateTime } from '@/lib/dates';
import { formatINR } from '@/lib/money';
import { formatDays } from '@/lib/payroll';
import { T, translate, useT } from '@/lib/i18n';
import { Button, ConfirmDialog, Notice, Sheet, Skeleton, notify } from '@/components/ui';
import type { PayslipDetail, PayslipItem, SalaryPaymentMode } from '@/types/payroll';
import { errorText, usePdfDelivery } from '../finance/shared';
import { AddItemDialog, MarkPaidDialog, OverrideDialog } from './PayrollDialogs';
import { AttendanceCalendar, PayslipFigures, PayslipLines, PayslipStatusChip, invalidatePayroll, monthLabel, salaryModeLabel } from './shared';

type Panel = 'item' | 'override' | 'paid' | 'finalise' | 'reopen' | 'discard' | null;

/** Payslip detail (side panel on desktop, full-height sheet on phones) with every payroll action. */
export function PayslipSheet({ payslipId, defaultMode, onClose }: { payslipId: string; defaultMode?: SalaryPaymentMode; onClose: () => void }) {
  const t = useT();
  const qc = useQueryClient();
  const query = useQuery({ queryKey: ['payroll', 'payslip', payslipId], queryFn: () => api.payroll.get(payslipId) });
  const [panel, setPanel] = useState<Panel>(null);
  const pdf = usePdfDelivery();
  const p = query.data;

  const apply = (detail: PayslipDetail) => { qc.setQueryData(['payroll', 'payslip', payslipId], detail); invalidatePayroll(qc); };
  const recalc = useMutation({
    mutationFn: () => api.payroll.recalculate(payslipId),
    onSuccess: (d) => { apply(d); notify.success(translate('adminFinance.payroll.recalculated')); },
    onError: (e) => notify.error(translate('adminFinance.payroll.recalculateFailed'), errorText(e)),
  });
  const remove = useMutation({
    mutationFn: (item: PayslipItem) => api.payroll.removeItem(item.id),
    onSuccess: apply,
    onError: (e) => notify.error(translate('adminFinance.payroll.removeFailed'), errorText(e)),
  });
  const finalise = useMutation({
    mutationFn: () => api.payroll.finalise(payslipId),
    onSuccess: (d) => { apply(d); notify.success(translate('adminFinance.payroll.payslipFinalised'), translate('adminFinance.payroll.payslipFinalisedHint')); },
    onError: (e) => notify.error(translate('adminFinance.payroll.finaliseFailed'), errorText(e)),
  });
  const reopen = useMutation({
    mutationFn: (reason: string) => api.payroll.unfinalise(payslipId, reason),
    onSuccess: (d) => { apply(d); notify.success(translate('adminFinance.payroll.reopened')); },
    onError: (e) => notify.error(translate('adminFinance.payroll.reopenFailed'), errorText(e)),
  });
  const discard = useMutation({
    mutationFn: (reason: string) => api.payroll.discard(payslipId, reason),
    onSuccess: () => { invalidatePayroll(qc); notify.success(translate('adminFinance.payroll.draftDiscarded')); onClose(); },
    onError: (e) => notify.error(translate('adminFinance.payroll.discardFailed'), errorText(e)),
  });
  const isDraft = p?.status === 'draft';

  return (
    <Sheet
      open
      onOpenChange={(o) => { if (!o) onClose(); }}
      title={p ? p.staff_name : t('adminFinance.payroll.payslip')}
      description={p ? <>{monthLabel(p.month)} · <span className="tabular">{p.staff_code}</span>{p.designation ? ` · ${p.designation}` : ''}</> : undefined}
      className="sm:max-w-xl"
      footer={p ? (
        <>
          <Button variant="secondary" leftIcon={<FileDown aria-hidden className="size-4" />} loading={pdf.pendingKey === 'pdf'}
            onClick={() => void pdf.run('pdf', () => api.payroll.pdf(payslipId), 'download', t('adminFinance.payroll.pdfTitle', { name: p.staff_name, month: p.month }))}>{t('adminFinance.payroll.pdf')}</Button>
          {isDraft && <Button leftIcon={<Lock aria-hidden className="size-4" />} onClick={() => setPanel('finalise')} disabled={p.net_minor < 0}>{t('adminFinance.payroll.finalise')}</Button>}
          {p.status === 'finalised' && <Button leftIcon={<Wallet aria-hidden className="size-4" />} onClick={() => setPanel('paid')}>{t('adminFinance.payroll.markPaid')}</Button>}
        </>
      ) : undefined}
    >
      {query.isPending && <div className="space-y-3"><Skeleton className="h-6 w-1/2" /><Skeleton className="h-24 w-full" /><Skeleton className="h-40 w-full" /></div>}
      {query.isError && <Notice tone="danger" action={<Button size="sm" variant="secondary" onClick={() => void query.refetch()}>{t('common.retry')}</Button>}>{errorText(query.error)}</Notice>}
      {p && (
        <div className="space-y-5 pb-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <PayslipStatusChip status={p.status} />
            <span className="text-xs text-muted">
              {p.status === 'paid' && p.paid_on ? <>{t('adminFinance.payroll.paidOnBy', { date: formatDate(p.paid_on), mode: p.payment_mode ? salaryModeLabel(p.payment_mode) : '—' })}{p.payment_reference ? ` · ${p.payment_reference}` : ''}</>
                : p.finalised_at ? <>{t('adminFinance.payroll.finalisedAt', { date: formatDateTime(p.finalised_at) })}</>
                  : p.calculated_at ? <>{t('adminFinance.payroll.calculatedAt', { date: formatDateTime(p.calculated_at) })}</> : null}
            </span>
          </div>

          {isDraft && p.pending_days > 0 && (
            <Notice tone="warn" title={t('adminFinance.payroll.monthNotOver')}>{t('adminFinance.payroll.monthNotOverBody', { count: p.pending_days })}</Notice>
          )}
          {p.payable_days_override !== null && (
            <Notice tone="info" title={t('adminFinance.payroll.overrideTitle', { days: formatDays(p.payable_days), computed: formatDays(p.computed_payable_days) })}>
              {p.override_reason ?? t('adminFinance.payroll.overrideFallback')}
            </Notice>
          )}
          {p.net_minor < 0 && <Notice tone="danger" title={t('adminFinance.payroll.negativeTitle')}>{t('adminFinance.payroll.negativeBody')}</Notice>}

          <PayslipFigures payslip={p} />

          {isDraft && (
            <div className="flex flex-wrap gap-2">
              <Button size="sm" variant="secondary" leftIcon={<RefreshCw aria-hidden className="size-4" />} loading={recalc.isPending} onClick={() => recalc.mutate()}>{t('adminFinance.payroll.recalculate')}</Button>
              <Button size="sm" variant="secondary" leftIcon={<Plus aria-hidden className="size-4" />} onClick={() => setPanel('item')}>{t('adminFinance.payroll.addLine')}</Button>
              <Button size="sm" variant="secondary" leftIcon={<CalendarDays aria-hidden className="size-4" />} onClick={() => setPanel('override')}>{t('adminFinance.payroll.adjustDays')}</Button>
              <Button size="sm" variant="ghost" leftIcon={<Trash2 aria-hidden className="size-4" />} onClick={() => setPanel('discard')}>{t('adminFinance.payroll.discard')}</Button>
            </div>
          )}
          {p.status === 'finalised' && p.can_reopen && (
            <Button size="sm" variant="ghost" leftIcon={<RotateCcw aria-hidden className="size-4" />} onClick={() => setPanel('reopen')}>{t('adminFinance.payroll.reopenAsDraft')}</Button>
          )}

          <section aria-label={t('adminFinance.payroll.pay')}>
            <h3 className="mb-1 text-sm font-semibold">{t('adminFinance.payroll.pay')}</h3>
            <PayslipLines payslip={p} items={p.items} onRemove={isDraft ? (item) => remove.mutate(item) : undefined}
              removingId={remove.isPending ? remove.variables?.id : null} />
            {isDraft && p.advances.length > 0 && (
              <p className="mt-2 text-xs text-muted">
                {t('adminFinance.payroll.openAdvances', { list: p.advances.map((a) => t('adminFinance.payroll.advanceItem', { date: formatDate(a.advance_date), amount: formatINR(a.outstanding_minor) })).join(', ') })}{' '}
                {t('adminFinance.payroll.removingKeepsOut')}
              </p>
            )}
          </section>

          <section aria-label={t('adminFinance.payroll.attendance')}>
            <h3 className="mb-2 text-sm font-semibold">{t('adminFinance.payroll.attendance')}</h3>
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
        title={t('adminFinance.payroll.finaliseTitle')}
        description={t('adminFinance.payroll.finaliseBody')}
        confirmLabel={t('adminFinance.payroll.finalise')}
        onConfirm={() => finalise.mutateAsync().then(() => undefined)}
      >
        {p && <p className="text-sm"><T k="adminFinance.payroll.finaliseNet" values={{ amount: <span className="font-semibold tabular">{formatINR(p.net_minor)}</span>, days: formatDays(p.payable_days) }} /></p>}
      </ConfirmDialog>
      <ConfirmDialog
        open={panel === 'reopen'}
        onOpenChange={(o) => { if (!o) setPanel(null); }}
        title={t('adminFinance.payroll.reopenTitle')}
        description={t('adminFinance.payroll.reopenBody')}
        confirmLabel={t('adminFinance.payroll.reopen')}
        requireReason
        onConfirm={(reason) => reopen.mutateAsync(reason).then(() => undefined)}
      />
      <ConfirmDialog
        open={panel === 'discard'}
        onOpenChange={(o) => { if (!o) setPanel(null); }}
        title={t('adminFinance.payroll.discardTitle')}
        description={t('adminFinance.payroll.discardBody')}
        confirmLabel={t('adminFinance.payroll.discardDraft')}
        destructive
        onConfirm={(reason) => discard.mutateAsync(reason).then(() => undefined)}
      />
    </Sheet>
  );
}
