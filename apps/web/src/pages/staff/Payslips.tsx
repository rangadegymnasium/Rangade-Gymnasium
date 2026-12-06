import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { FileDown } from 'lucide-react';
import { api } from '@/lib/api/client';
import { formatDate } from '@/lib/dates';
import { formatINR } from '@/lib/money';
import { formatDays, payrollMonthLabel, salaryModeLabel } from '@/lib/payroll';
import { Button, Dialog, EmptyState, ErrorState, ListItem, LoadingState, Notice, PageHeader } from '@/components/ui';
import type { Payslip } from '@/types/payroll';
import { errorText, usePdfDelivery } from '../admin/finance/shared';
import { intlLocale, useT } from '@/lib/i18n';
import { AttendanceCalendar, PayslipFigures, PayslipLines, PayslipStatusChip } from '../admin/payroll/shared';

/** Staff app: the signed-in staff member's own finalised/paid payslips (read-only). */
export default function StaffPayslips() {
  const t = useT();
  const list = useQuery({ queryKey: ['payroll', 'mine'], queryFn: () => api.payroll.myPayslips() });
  const [open, setOpen] = useState<Payslip | null>(null);

  return (
    <div className="mx-auto w-full max-w-3xl space-y-5">
      <PageHeader title={t('staff.payslips.title')} description={t('staff.payslips.description')} backTo="/staff/profile" />
      {list.isPending && <LoadingState label={t('staff.payslips.loading')} />}
      {list.isError && <ErrorState error={list.error} onRetry={() => void list.refetch()} />}
      {list.data && list.data.length === 0 && (
        <EmptyState title={t('staff.payslips.emptyTitle')} description={t('staff.payslips.emptyBody')} />
      )}
      {list.data && list.data.length > 0 && (
        <ul className="divide-y divide-line rounded-3xl border border-line bg-surface" aria-label={t('staff.payslips.list')}>
          {list.data.map((p) => (
            <li key={p.id}>
              <ListItem
                onClick={() => setOpen(p)}
                title={payrollMonthLabel(p.month, intlLocale())}
                subtitle={<span className="tabular">{t('staff.payslips.summary', { payable: formatDays(p.payable_days), working: p.working_days, net: formatINR(p.net_minor) })}</span>}
                trailing={<PayslipStatusChip status={p.status} />}
              />
            </li>
          ))}
        </ul>
      )}
      {open && <MyPayslipDialog payslip={open} onClose={() => setOpen(null)} />}
    </div>
  );
}

function MyPayslipDialog({ payslip, onClose }: { payslip: Payslip; onClose: () => void }) {
  const t = useT();
  const detail = useQuery({ queryKey: ['payroll', 'mine', payslip.id], queryFn: () => api.payroll.get(payslip.id) });
  const pdf = usePdfDelivery();
  const p = detail.data;
  return (
    <Dialog
      open
      onOpenChange={(o) => { if (!o) onClose(); }}
      title={t('staff.payslips.dialogTitle', { month: payrollMonthLabel(payslip.month, intlLocale()) })}
      description={
        p?.status === 'paid' && p.paid_on
          ? p.payment_mode
            ? t('staff.payslips.paidBy', { date: formatDate(p.paid_on), mode: salaryModeLabel(p.payment_mode) })
            : t('staff.payslips.paid', { date: formatDate(p.paid_on) })
          : t('staff.payslips.pending')
      }
      size="lg"
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>{t('common.close')}</Button>
          <Button leftIcon={<FileDown aria-hidden className="size-4" />} loading={pdf.pendingKey === 'pdf'}
            onClick={() => void pdf.run('pdf', () => api.payroll.pdf(payslip.id), 'download', `Payslip ${payslip.month}`)}>{t('staff.payslips.download')}</Button>
        </>
      }
    >
      {detail.isPending && <LoadingState label={t('staff.payslips.loadingOne')} />}
      {detail.isError && <Notice tone="danger">{errorText(detail.error)}</Notice>}
      {p && (
        <div className="space-y-5 pb-2">
          <PayslipFigures payslip={p} />
          <PayslipLines payslip={p} items={p.items} />
          <section aria-label={t('staff.payslips.attendance')}>
            <h3 className="mb-2 text-sm font-semibold">{t('staff.payslips.attendance')}</h3>
            <AttendanceCalendar days={p.attendance_days} />
          </section>
          <p className="text-xs text-muted">{t('staff.payslips.questions')}</p>
        </div>
      )}
    </Dialog>
  );
}
