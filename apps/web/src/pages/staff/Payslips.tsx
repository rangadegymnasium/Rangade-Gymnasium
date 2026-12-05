import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { FileDown } from 'lucide-react';
import { api } from '@/lib/api/client';
import { formatDate } from '@/lib/dates';
import { formatINR } from '@/lib/money';
import { SALARY_MODE_LABEL, formatDays, payrollMonthLabel } from '@/lib/payroll';
import { Button, Dialog, EmptyState, ErrorState, ListItem, LoadingState, Notice, PageHeader } from '@/components/ui';
import type { Payslip } from '@/types/payroll';
import { errorText, usePdfDelivery } from '../admin/finance/shared';
import { AttendanceCalendar, PayslipFigures, PayslipLines, PayslipStatusChip } from '../admin/payroll/shared';

/** Staff app: the signed-in staff member's own finalised/paid payslips (read-only). */
export default function StaffPayslips() {
  const list = useQuery({ queryKey: ['payroll', 'mine'], queryFn: () => api.payroll.myPayslips() });
  const [open, setOpen] = useState<Payslip | null>(null);

  return (
    <div className="mx-auto w-full max-w-3xl space-y-5">
      <PageHeader title="My payslips" description="Salary slips the owner has finalised" backTo="/staff/profile" />
      {list.isPending && <LoadingState label="Loading payslips" />}
      {list.isError && <ErrorState error={list.error} onRetry={() => void list.refetch()} />}
      {list.data && list.data.length === 0 && (
        <EmptyState title="No payslips yet" description="Your payslip appears here once the owner finalises the month’s payroll." />
      )}
      {list.data && list.data.length > 0 && (
        <ul className="divide-y divide-line rounded-3xl border border-line bg-surface" aria-label="Payslips">
          {list.data.map((p) => (
            <li key={p.id}>
              <ListItem
                onClick={() => setOpen(p)}
                title={payrollMonthLabel(p.month)}
                subtitle={<span className="tabular">{formatDays(p.payable_days)} of {p.working_days} days · net {formatINR(p.net_minor)}</span>}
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
  const detail = useQuery({ queryKey: ['payroll', 'mine', payslip.id], queryFn: () => api.payroll.get(payslip.id) });
  const pdf = usePdfDelivery();
  const p = detail.data;
  return (
    <Dialog
      open
      onOpenChange={(o) => { if (!o) onClose(); }}
      title={`Payslip · ${payrollMonthLabel(payslip.month)}`}
      description={p?.status === 'paid' && p.paid_on ? `Paid ${formatDate(p.paid_on)}${p.payment_mode ? ` by ${SALARY_MODE_LABEL[p.payment_mode]}` : ''}` : 'Finalised, payment pending'}
      size="lg"
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>Close</Button>
          <Button leftIcon={<FileDown aria-hidden className="size-4" />} loading={pdf.pendingKey === 'pdf'}
            onClick={() => void pdf.run('pdf', () => api.payroll.pdf(payslip.id), 'download', `Payslip ${payslip.month}`)}>Download PDF</Button>
        </>
      }
    >
      {detail.isPending && <LoadingState label="Loading payslip" />}
      {detail.isError && <Notice tone="danger">{errorText(detail.error)}</Notice>}
      {p && (
        <div className="space-y-5 pb-2">
          <PayslipFigures payslip={p} />
          <PayslipLines payslip={p} items={p.items} />
          <section aria-label="Attendance">
            <h3 className="mb-2 text-sm font-semibold">Attendance</h3>
            <AttendanceCalendar days={p.attendance_days} />
          </section>
          <p className="text-xs text-muted">Questions about this payslip? Speak to the gym owner.</p>
        </div>
      )}
    </Dialog>
  );
}
