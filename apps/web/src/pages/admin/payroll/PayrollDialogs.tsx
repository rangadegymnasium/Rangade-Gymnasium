import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Ban, Plus } from 'lucide-react';
import { api } from '@/lib/api/client';
import { formatDate, gymToday } from '@/lib/dates';
import { formatINR, parseRupeesToMinor } from '@/lib/money';
import { ITEM_KIND_LABEL, PAY_TYPE_LABEL, SALARY_MODE_LABEL, formatDays, isValidPayableDays } from '@/lib/payroll';
import {
  Button,
  Chip,
  ConfirmDialog,
  DateInput,
  Dialog,
  Input,
  Notice,
  Select,
  Textarea,
  notify,
} from '@/components/ui';
import type { PayType, PayslipDetail, PayslipItemKind, SalaryAdvance, SalaryPaymentMode } from '@/types/payroll';
import { errorText } from '../finance/shared';
import { invalidatePayroll } from './shared';

const MODE_OPTIONS = (Object.keys(SALARY_MODE_LABEL) as SalaryPaymentMode[]).map((value) => ({ value, label: SALARY_MODE_LABEL[value] }));
const rupeesText = (minor: number) => (minor / 100).toFixed(minor % 100 === 0 ? 0 : 2);

export interface PayrollStaffRef {
  id: string;
  full_name: string;
  staff_code: string;
}

/** Salary setup for one staff member: current salary, change from a date (history kept). */
export function SalaryDialog({ staff, onClose }: { staff: PayrollStaffRef; onClose: () => void }) {
  const qc = useQueryClient();
  const salary = useQuery({ queryKey: ['payroll', 'salary', staff.id], queryFn: () => api.payroll.salary(staff.id) });
  const current = salary.data?.current ?? null;
  const [form, setForm] = useState<{ pay_type: PayType; amount: string; effective_from: string; paid_leave_days: string; payment_mode: SalaryPaymentMode; notes: string } | null>(null);
  const values = form ?? {
    pay_type: current?.pay_type ?? 'monthly',
    amount: current ? rupeesText(current.amount_minor) : '',
    effective_from: gymToday(),
    paid_leave_days: String(current?.paid_leave_days ?? 0),
    payment_mode: current?.payment_mode ?? 'cash',
    notes: '',
  };
  const set = (patch: Partial<typeof values>) => setForm({ ...values, ...patch });
  const [touched, setTouched] = useState(false);
  const amountMinor = parseRupeesToMinor(values.amount);
  const leave = Number(values.paid_leave_days);
  const errors = {
    amount: amountMinor === null || amountMinor <= 0 ? 'Enter the amount in rupees' : amountMinor > 100_000_000 ? 'At most ₹10,00,000' : null,
    leave: !Number.isInteger(leave) || leave < 0 || leave > 31 ? 'Whole days, 0 to 31' : null,
    from: values.effective_from ? null : 'Choose the date the salary applies from',
  };
  const invalid = Boolean(errors.amount || errors.leave || errors.from);

  const save = useMutation({
    mutationFn: () => api.payroll.saveSalary(staff.id, {
      pay_type: values.pay_type, amount_minor: amountMinor ?? 0, effective_from: values.effective_from,
      paid_leave_days: leave, payment_mode: values.payment_mode, notes: values.notes.trim() || undefined,
    }),
    meta: { silentError: true },
    onSuccess: () => { notify.saved('Salary'); invalidatePayroll(qc); onClose(); },
  });

  return (
    <Dialog
      open
      onOpenChange={(o) => { if (!o) onClose(); }}
      title="Salary"
      description={<>{staff.full_name} · <span className="tabular">{staff.staff_code}</span></>}
      size="lg"
      dismissible={!save.isPending}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={save.isPending}>Cancel</Button>
          <Button type="submit" form="salary-form" loading={save.isPending}>Save salary</Button>
        </>
      }
    >
      <div className="space-y-4 pb-2">
        {salary.isError && <Notice tone="danger">{errorText(salary.error)}</Notice>}
        {current ? (
          <Notice tone="info" title="Current salary">
            {PAY_TYPE_LABEL[current.pay_type]} {formatINR(current.amount_minor)}{current.pay_type === 'per_day' ? ' a day' : ' a month'} from{' '}
            <span className="tabular">{formatDate(current.effective_from)}</span> · {current.paid_leave_days} paid leave day(s) a month · {SALARY_MODE_LABEL[current.payment_mode]}
          </Notice>
        ) : salary.isSuccess ? (
          <Notice tone="warn" title="No salary set">Payroll skips this staff member until a salary is saved.</Notice>
        ) : null}
        <form id="salary-form" noValidate className="grid gap-4 sm:grid-cols-2" onSubmit={(e) => { e.preventDefault(); setTouched(true); if (!invalid) save.mutate(); }}>
          <Select label="Pay type" value={values.pay_type} onChange={(e) => set({ pay_type: e.target.value as PayType })}
            options={[{ value: 'monthly', label: 'Monthly salary' }, { value: 'per_day', label: 'Per day worked' }]} />
          <Input label={values.pay_type === 'monthly' ? 'Monthly salary (₹)' : 'Rate per day (₹)'} inputMode="decimal" value={values.amount}
            onChange={(e) => set({ amount: e.target.value })} error={touched && errors.amount} required />
          <DateInput label="Applies from" value={values.effective_from} onChange={(e) => set({ effective_from: e.target.value })}
            error={touched && errors.from} hint="Earlier months keep the salary that applied then." required />
          <Input label="Paid leave days a month" inputMode="numeric" value={values.paid_leave_days}
            onChange={(e) => set({ paid_leave_days: e.target.value })} error={touched && errors.leave} hint="Absences up to this many days are still paid." />
          <Select label="Usually paid by" value={values.payment_mode} onChange={(e) => set({ payment_mode: e.target.value as SalaryPaymentMode })} options={MODE_OPTIONS} />
          <Input label="Notes" optional value={values.notes} maxLength={500} onChange={(e) => set({ notes: e.target.value })} />
        </form>
        {save.isError && <Notice tone="danger" title="Not saved">{errorText(save.error)}</Notice>}
        {salary.data && salary.data.history.length > 0 && (
          <section aria-label="Salary history">
            <h3 className="mb-2 text-sm font-semibold">History</h3>
            <ul className="divide-y divide-line rounded-xl border border-line">
              {salary.data.history.map((row) => (
                <li key={row.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-sm">
                  <span className="tabular">From {formatDate(row.effective_from)}</span>
                  <span className="tabular font-medium">{formatINR(row.amount_minor)} {row.pay_type === 'per_day' ? '/ day' : '/ month'}</span>
                  <span className="text-xs text-muted">{row.paid_leave_days} paid leave · {SALARY_MODE_LABEL[row.payment_mode]}{row.notes ? ` · ${row.notes}` : ''}</span>
                </li>
              ))}
            </ul>
          </section>
        )}
      </div>
    </Dialog>
  );
}

/** Salary advances: record one, see outstanding amounts, cancel a mistaken entry. */
export function AdvancesDialog({ staff, staffOptions, onClose }: {
  staff?: PayrollStaffRef | null;
  staffOptions?: PayrollStaffRef[];
  onClose: () => void;
}) {
  const qc = useQueryClient();
  const advances = useQuery({ queryKey: ['payroll', 'advances', staff?.id ?? 'all'], queryFn: () => api.payroll.advances(staff?.id) });
  const [staffId, setStaffId] = useState(staff?.id ?? '');
  const [amount, setAmount] = useState('');
  const [date, setDate] = useState(gymToday());
  const [mode, setMode] = useState<SalaryPaymentMode>('cash');
  const [note, setNote] = useState('');
  const [touched, setTouched] = useState(false);
  const [cancelling, setCancelling] = useState<SalaryAdvance | null>(null);
  const amountMinor = parseRupeesToMinor(amount);
  const errors = {
    staff: staffId ? null : 'Choose the staff member',
    amount: amountMinor === null || amountMinor <= 0 ? 'Enter the amount in rupees' : null,
    date: !date ? 'Choose the date' : date > gymToday() ? 'Cannot be in the future' : null,
  };

  const create = useMutation({
    mutationFn: () => api.payroll.createAdvance({ staff_id: staffId, amount_minor: amountMinor ?? 0, advance_date: date, payment_mode: mode, note: note.trim() || undefined }),
    meta: { silentError: true },
    onSuccess: () => {
      notify.success('Advance recorded', 'It is suggested as a deduction in the next payroll draft.');
      setAmount(''); setNote(''); setTouched(false);
      invalidatePayroll(qc);
    },
  });
  const cancel = useMutation({
    mutationFn: ({ id, reason }: { id: string; reason: string }) => api.payroll.cancelAdvance(id, reason),
    onSuccess: () => { notify.success('Advance cancelled'); invalidatePayroll(qc); },
    onError: (error) => notify.error('Couldn’t cancel the advance', errorText(error)),
  });

  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }} title="Salary advances"
      description={staff ? <>{staff.full_name} · <span className="tabular">{staff.staff_code}</span></> : 'Money paid ahead of salary, recovered through payroll'}
      size="lg"
      footer={<Button variant="secondary" onClick={onClose}>Close</Button>}
    >
      <div className="space-y-4 pb-2">
        <form noValidate className="grid gap-3 rounded-xl border border-line p-3 sm:grid-cols-2"
          onSubmit={(e) => { e.preventDefault(); setTouched(true); if (!errors.staff && !errors.amount && !errors.date) create.mutate(); }}>
          {!staff && (
            <Select label="Staff member" value={staffId} onChange={(e) => setStaffId(e.target.value)} placeholder="Choose…" error={touched && errors.staff}
              options={(staffOptions ?? []).map((s) => ({ value: s.id, label: `${s.full_name} (${s.staff_code})` }))} />
          )}
          <Input label="Amount (₹)" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} error={touched && errors.amount} required />
          <DateInput label="Given on" value={date} max={gymToday()} onChange={(e) => setDate(e.target.value)} error={touched && errors.date} />
          <Select label="Paid by" value={mode} onChange={(e) => setMode(e.target.value as SalaryPaymentMode)} options={MODE_OPTIONS} />
          <Input label="Note" optional value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} containerClassName="sm:col-span-full" />
          <div className="sm:col-span-full">
            <Button type="submit" leftIcon={<Plus aria-hidden className="size-4" />} loading={create.isPending}>Record advance</Button>
          </div>
          {create.isError && <div className="sm:col-span-full"><Notice tone="danger" title="Not saved">{errorText(create.error)}</Notice></div>}
        </form>
        {advances.isError && <Notice tone="danger">{errorText(advances.error)}</Notice>}
        {advances.data && advances.data.length === 0 && <p className="text-sm text-muted">No advances recorded.</p>}
        {advances.data && advances.data.length > 0 && (
          <ul className="divide-y divide-line rounded-xl border border-line" aria-label="Advances">
            {advances.data.map((a) => (
              <li key={a.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
                <div className="min-w-0">
                  <div className="text-sm font-medium">{staff ? '' : `${a.staff_name} · `}<span className="tabular">{formatINR(a.amount_minor)}</span> on <span className="tabular">{formatDate(a.advance_date)}</span></div>
                  <div className="text-xs text-muted">
                    Recovered {formatINR(a.recovered_minor)} · outstanding {formatINR(a.outstanding_minor)}
                    {a.pending_minor > 0 ? ` · ${formatINR(a.pending_minor)} in draft payslips` : ''}{a.note ? ` · ${a.note}` : ''}
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <Chip tone={a.status === 'open' ? 'warn' : a.status === 'recovered' ? 'positive' : 'neutral'}>
                    {a.status === 'open' ? 'Open' : a.status === 'recovered' ? 'Recovered' : 'Cancelled'}
                  </Chip>
                  {a.status === 'open' && a.recovered_minor === 0 && (
                    <Button size="sm" variant="ghost" aria-label={`Cancel advance of ${formatINR(a.amount_minor)}`} onClick={() => setCancelling(a)}>
                      <Ban aria-hidden className="size-4" />
                    </Button>
                  )}
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>
      <ConfirmDialog
        open={cancelling !== null}
        onOpenChange={(o) => { if (!o) setCancelling(null); }}
        title="Cancel this advance?"
        description="Use this only for an advance recorded by mistake. Any suggested recovery is removed from draft payslips."
        confirmLabel="Cancel advance"
        destructive
        onConfirm={(reason) => cancelling ? cancel.mutateAsync({ id: cancelling.id, reason }).then(() => undefined) : undefined}
      />
    </Dialog>
  );
}

const KIND_OPTIONS = (Object.keys(ITEM_KIND_LABEL) as PayslipItemKind[]).map((value) => ({ value, label: ITEM_KIND_LABEL[value] }));

export function AddItemDialog({ payslip, onClose }: { payslip: PayslipDetail; onClose: () => void }) {
  const qc = useQueryClient();
  const [kind, setKind] = useState<PayslipItemKind>('bonus');
  const [label, setLabel] = useState('');
  const [amount, setAmount] = useState('');
  const [advanceId, setAdvanceId] = useState(payslip.advances[0]?.id ?? '');
  const [note, setNote] = useState('');
  const [touched, setTouched] = useState(false);
  const amountMinor = parseRupeesToMinor(amount);
  const advance = payslip.advances.find((a) => a.id === advanceId);
  const available = advance ? Math.max(0, advance.outstanding_minor - advance.pending_minor) : 0;
  const errors = {
    amount: amountMinor === null || amountMinor <= 0 ? 'Enter the amount in rupees'
      : kind === 'advance_recovery' && advance && amountMinor > available ? `At most ${formatINR(available)} is still to recover` : null,
    advance: kind === 'advance_recovery' && !advance ? 'This staff member has no open advance' : null,
  };
  const add = useMutation({
    mutationFn: () => api.payroll.addItem(payslip.id, {
      kind, amount_minor: amountMinor ?? 0, label: label.trim() || undefined, note: note.trim() || undefined,
      advance_id: kind === 'advance_recovery' ? advanceId : undefined,
    }),
    meta: { silentError: true },
    onSuccess: (detail) => { qc.setQueryData(['payroll', 'payslip', payslip.id], detail); invalidatePayroll(qc); notify.success('Line added'); onClose(); },
  });
  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }} title="Add a line" description={`${payslip.staff_name} · ${payslip.month}`}
      dismissible={!add.isPending}
      footer={<><Button variant="secondary" onClick={onClose} disabled={add.isPending}>Cancel</Button><Button type="submit" form="item-form" loading={add.isPending}>Add line</Button></>}
    >
      <form id="item-form" noValidate className="space-y-4 pb-2" onSubmit={(e) => { e.preventDefault(); setTouched(true); if (!errors.amount && !errors.advance) add.mutate(); }}>
        <Select label="Type" value={kind} onChange={(e) => setKind(e.target.value as PayslipItemKind)} options={KIND_OPTIONS}
          hint={kind === 'bonus' || kind === 'allowance' ? 'Added to the pay.' : 'Taken off the pay.'} />
        {kind === 'advance_recovery' && (
          <Select label="Advance" value={advanceId} onChange={(e) => setAdvanceId(e.target.value)} error={touched && errors.advance}
            placeholder={payslip.advances.length ? undefined : 'No open advance'}
            options={payslip.advances.map((a) => ({ value: a.id, label: `${formatDate(a.advance_date)} · ${formatINR(a.outstanding_minor)} outstanding` }))} />
        )}
        <Input label="Amount (₹)" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} error={touched && errors.amount} required />
        <Input label="Description" optional value={label} maxLength={120} onChange={(e) => setLabel(e.target.value)} placeholder={ITEM_KIND_LABEL[kind]} />
        <Textarea label="Note" optional value={note} maxLength={500} rows={2} onChange={(e) => setNote(e.target.value)} />
        {add.isError && <Notice tone="danger" title="Not added">{errorText(add.error)}</Notice>}
      </form>
    </Dialog>
  );
}

export function OverrideDialog({ payslip, onClose }: { payslip: PayslipDetail; onClose: () => void }) {
  const qc = useQueryClient();
  const [days, setDays] = useState(payslip.payable_days_override !== null ? String(payslip.payable_days_override) : formatDays(payslip.computed_payable_days));
  const [reason, setReason] = useState(payslip.override_reason ?? '');
  const [touched, setTouched] = useState(false);
  const value = Number(days);
  const errors = {
    days: days.trim() === '' || !isValidPayableDays(value) ? 'Between 0 and 31, in half days (e.g. 24 or 24.5)' : null,
    reason: reason.trim().length < 5 ? 'Give a reason of at least 5 characters' : null,
  };
  const save = useMutation({
    mutationFn: (clear: boolean) => api.payroll.setOverride(payslip.id, clear ? null : value, clear ? undefined : reason.trim()),
    meta: { silentError: true },
    onSuccess: (detail) => { qc.setQueryData(['payroll', 'payslip', payslip.id], detail); invalidatePayroll(qc); notify.saved('Payable days'); onClose(); },
  });
  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }} title="Adjust payable days"
      description={`Attendance gives ${formatDays(payslip.computed_payable_days)} payable days of ${payslip.working_days} working days.`}
      dismissible={!save.isPending}
      footer={
        <>
          {payslip.payable_days_override !== null && <Button variant="ghost" onClick={() => save.mutate(true)} disabled={save.isPending}>Use attendance</Button>}
          <Button variant="secondary" onClick={onClose} disabled={save.isPending}>Cancel</Button>
          <Button type="submit" form="override-form" loading={save.isPending}>Save</Button>
        </>
      }
    >
      <form id="override-form" noValidate className="space-y-4 pb-2" onSubmit={(e) => { e.preventDefault(); setTouched(true); if (!errors.days && !errors.reason) save.mutate(false); }}>
        <Input label="Payable days" inputMode="decimal" value={days} onChange={(e) => setDays(e.target.value)} error={touched && errors.days} required />
        <Textarea label="Reason" value={reason} rows={2} maxLength={500} onChange={(e) => setReason(e.target.value)} error={touched && errors.reason} required
          hint="Saved to the audit log." />
        {save.isError && <Notice tone="danger" title="Not saved">{errorText(save.error)}</Notice>}
      </form>
    </Dialog>
  );
}

export function MarkPaidDialog({ payslip, defaultMode, onClose }: { payslip: PayslipDetail; defaultMode?: SalaryPaymentMode; onClose: () => void }) {
  const qc = useQueryClient();
  const [paidOn, setPaidOn] = useState(gymToday());
  const [mode, setMode] = useState<SalaryPaymentMode>(defaultMode ?? 'cash');
  const [reference, setReference] = useState('');
  const [note, setNote] = useState('');
  const pay = useMutation({
    mutationFn: () => api.payroll.markPaid(payslip.id, { paid_on: paidOn, payment_mode: mode, reference: reference.trim() || undefined, note: note.trim() || undefined }),
    meta: { silentError: true },
    onSuccess: (detail) => { qc.setQueryData(['payroll', 'payslip', payslip.id], detail); invalidatePayroll(qc); notify.success('Marked as paid'); onClose(); },
  });
  const dateError = !paidOn ? 'Choose the payment date' : paidOn > gymToday() ? 'Cannot be in the future' : paidOn < `${payslip.month}-01` ? 'Cannot be before the payroll month' : null;
  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }} title="Mark salary paid"
      description={<>{payslip.staff_name} · net <span className="tabular font-semibold">{formatINR(payslip.net_minor)}</span></>}
      dismissible={!pay.isPending}
      footer={<><Button variant="secondary" onClick={onClose} disabled={pay.isPending}>Cancel</Button><Button type="submit" form="paid-form" loading={pay.isPending}>Mark paid</Button></>}
    >
      <form id="paid-form" noValidate className="space-y-4 pb-2" onSubmit={(e) => { e.preventDefault(); if (!dateError) pay.mutate(); }}>
        <DateInput label="Paid on" value={paidOn} max={gymToday()} onChange={(e) => setPaidOn(e.target.value)} error={dateError} required />
        <Select label="Paid by" value={mode} onChange={(e) => setMode(e.target.value as SalaryPaymentMode)} options={MODE_OPTIONS} />
        <Input label="Reference" optional value={reference} maxLength={120} onChange={(e) => setReference(e.target.value)} placeholder="UPI / bank transaction ID" />
        <Input label="Note" optional value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} />
        <p className="text-xs text-muted">A paid payslip is locked and cannot be re-opened.</p>
        {pay.isError && <Notice tone="danger" title="Not saved">{errorText(pay.error)}</Notice>}
      </form>
    </Dialog>
  );
}
