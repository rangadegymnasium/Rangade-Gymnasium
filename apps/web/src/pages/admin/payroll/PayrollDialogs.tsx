import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Ban, Plus } from 'lucide-react';
import { api } from '@/lib/api/client';
import { formatDate, gymToday } from '@/lib/dates';
import { formatINR, parseRupeesToMinor } from '@/lib/money';
import { formatDays, isValidPayableDays } from '@/lib/payroll';
import { T, translate, useT } from '@/lib/i18n';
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
import { invalidatePayroll, itemKindLabel, payTypeLabel, salaryModeLabel } from './shared';

const SALARY_MODES: SalaryPaymentMode[] = ['cash', 'upi', 'bank_transfer'];
const modeOptions = () => SALARY_MODES.map((value) => ({ value, label: salaryModeLabel(value) }));
const rupeesText = (minor: number) => (minor / 100).toFixed(minor % 100 === 0 ? 0 : 2);

export interface PayrollStaffRef {
  id: string;
  full_name: string;
  staff_code: string;
}

/** Salary setup for one staff member: current salary, change from a date (history kept). */
export function SalaryDialog({ staff, onClose }: { staff: PayrollStaffRef; onClose: () => void }) {
  const t = useT();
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
    amount: amountMinor === null || amountMinor <= 0 ? t('adminFinance.payroll.amountRequired') : amountMinor > 100_000_000 ? t('adminFinance.payroll.amountMax') : null,
    leave: !Number.isInteger(leave) || leave < 0 || leave > 31 ? t('adminFinance.payroll.leaveRange') : null,
    from: values.effective_from ? null : t('adminFinance.payroll.fromRequired'),
  };
  const invalid = Boolean(errors.amount || errors.leave || errors.from);

  const save = useMutation({
    mutationFn: () => api.payroll.saveSalary(staff.id, {
      pay_type: values.pay_type, amount_minor: amountMinor ?? 0, effective_from: values.effective_from,
      paid_leave_days: leave, payment_mode: values.payment_mode, notes: values.notes.trim() || undefined,
    }),
    meta: { silentError: true },
    onSuccess: () => { notify.saved(translate('adminFinance.payroll.salary')); invalidatePayroll(qc); onClose(); },
  });

  return (
    <Dialog
      open
      onOpenChange={(o) => { if (!o) onClose(); }}
      title={t('adminFinance.payroll.salary')}
      description={<>{staff.full_name} · <span className="tabular">{staff.staff_code}</span></>}
      size="lg"
      dismissible={!save.isPending}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={save.isPending}>{t('common.cancel')}</Button>
          <Button type="submit" form="salary-form" loading={save.isPending}>{t('adminFinance.payroll.saveSalary')}</Button>
        </>
      }
    >
      <div className="space-y-4 pb-2">
        {salary.isError && <Notice tone="danger">{errorText(salary.error)}</Notice>}
        {current ? (
          <Notice tone="info" title={t('adminFinance.payroll.currentSalary')}>
            {t(current.pay_type === 'per_day' ? 'adminFinance.payroll.currentDaily' : 'adminFinance.payroll.currentMonthly', {
              payType: payTypeLabel(current.pay_type),
              amount: formatINR(current.amount_minor),
              date: formatDate(current.effective_from),
              count: current.paid_leave_days,
              mode: salaryModeLabel(current.payment_mode),
            })}
          </Notice>
        ) : salary.isSuccess ? (
          <Notice tone="warn" title={t('adminFinance.payroll.noSalarySet')}>{t('adminFinance.payroll.noSalaryBody')}</Notice>
        ) : null}
        <form id="salary-form" noValidate className="grid gap-4 sm:grid-cols-2" onSubmit={(e) => { e.preventDefault(); setTouched(true); if (!invalid) save.mutate(); }}>
          <Select label={t('adminFinance.payroll.payTypeLabel')} value={values.pay_type} onChange={(e) => set({ pay_type: e.target.value as PayType })}
            options={[{ value: 'monthly', label: t('adminFinance.payroll.payType.monthly') }, { value: 'per_day', label: t('adminFinance.payroll.perDayWorked') }]} />
          <Input label={t(values.pay_type === 'monthly' ? 'adminFinance.payroll.monthlySalaryRupees' : 'adminFinance.payroll.dailyRateRupees')} inputMode="decimal" value={values.amount}
            onChange={(e) => set({ amount: e.target.value })} error={touched && errors.amount} required />
          <DateInput label={t('adminFinance.payroll.appliesFrom')} value={values.effective_from} onChange={(e) => set({ effective_from: e.target.value })}
            error={touched && errors.from} hint={t('adminFinance.payroll.appliesFromHint')} required />
          <Input label={t('adminFinance.payroll.paidLeaveDays')} inputMode="numeric" value={values.paid_leave_days}
            onChange={(e) => set({ paid_leave_days: e.target.value })} error={touched && errors.leave} hint={t('adminFinance.payroll.paidLeaveHint')} />
          <Select label={t('adminFinance.payroll.usuallyPaidBy')} value={values.payment_mode} onChange={(e) => set({ payment_mode: e.target.value as SalaryPaymentMode })} options={modeOptions()} />
          <Input label={t('adminFinance.labels.notes')} optional value={values.notes} maxLength={500} onChange={(e) => set({ notes: e.target.value })} />
        </form>
        {save.isError && <Notice tone="danger" title={t('adminFinance.labels.notSaved')}>{errorText(save.error)}</Notice>}
        {salary.data && salary.data.history.length > 0 && (
          <section aria-label={t('adminFinance.payroll.salaryHistory')}>
            <h3 className="mb-2 text-sm font-semibold">{t('adminFinance.payroll.history')}</h3>
            <ul className="divide-y divide-line rounded-2xl border border-line">
              {salary.data.history.map((row) => (
                <li key={row.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-sm">
                  <span className="tabular">{t('adminFinance.payroll.fromDate', { date: formatDate(row.effective_from) })}</span>
                  <span className="tabular font-medium">{formatINR(row.amount_minor)} {t(row.pay_type === 'per_day' ? 'adminFinance.payroll.perDaySuffix' : 'adminFinance.payroll.perMonthSuffix')}</span>
                  <span className="text-xs text-muted">{t('adminFinance.payroll.historyLeave', { count: row.paid_leave_days })} · {salaryModeLabel(row.payment_mode)}{row.notes ? ` · ${row.notes}` : ''}</span>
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
  const t = useT();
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
    staff: staffId ? null : t('adminFinance.payroll.chooseStaff'),
    amount: amountMinor === null || amountMinor <= 0 ? t('adminFinance.payroll.amountRequired') : null,
    date: !date ? t('adminFinance.payroll.chooseDate') : date > gymToday() ? t('adminFinance.labels.notFuture') : null,
  };

  const create = useMutation({
    mutationFn: () => api.payroll.createAdvance({ staff_id: staffId, amount_minor: amountMinor ?? 0, advance_date: date, payment_mode: mode, note: note.trim() || undefined }),
    meta: { silentError: true },
    onSuccess: () => {
      notify.success(translate('adminFinance.payroll.advanceRecorded'), translate('adminFinance.payroll.advanceRecordedHint'));
      setAmount(''); setNote(''); setTouched(false);
      invalidatePayroll(qc);
    },
  });
  const cancel = useMutation({
    mutationFn: ({ id, reason }: { id: string; reason: string }) => api.payroll.cancelAdvance(id, reason),
    onSuccess: () => { notify.success(translate('adminFinance.payroll.advanceCancelled')); invalidatePayroll(qc); },
    onError: (error) => notify.error(translate('adminFinance.payroll.advanceCancelFailed'), errorText(error)),
  });

  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }} title={t('adminFinance.payroll.advancesTitle')}
      description={staff ? <>{staff.full_name} · <span className="tabular">{staff.staff_code}</span></> : t('adminFinance.payroll.advancesDescription')}
      size="lg"
      footer={<Button variant="secondary" onClick={onClose}>{t('common.close')}</Button>}
    >
      <div className="space-y-4 pb-2">
        <form noValidate className="grid gap-3 rounded-2xl border border-line p-3 sm:grid-cols-2"
          onSubmit={(e) => { e.preventDefault(); setTouched(true); if (!errors.staff && !errors.amount && !errors.date) create.mutate(); }}>
          {!staff && (
            <Select label={t('adminFinance.payroll.staffMember')} value={staffId} onChange={(e) => setStaffId(e.target.value)} placeholder={t('adminFinance.payroll.choose')} error={touched && errors.staff}
              options={(staffOptions ?? []).map((s) => ({ value: s.id, label: `${s.full_name} (${s.staff_code})` }))} />
          )}
          <Input label={t('adminFinance.labels.amountRupees')} inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} error={touched && errors.amount} required />
          <DateInput label={t('adminFinance.payroll.givenOn')} value={date} max={gymToday()} onChange={(e) => setDate(e.target.value)} error={touched && errors.date} />
          <Select label={t('adminFinance.payroll.paidBy')} value={mode} onChange={(e) => setMode(e.target.value as SalaryPaymentMode)} options={modeOptions()} />
          <Input label={t('adminFinance.labels.note')} optional value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} containerClassName="sm:col-span-full" />
          <div className="sm:col-span-full">
            <Button type="submit" leftIcon={<Plus aria-hidden className="size-4" />} loading={create.isPending}>{t('adminFinance.payroll.recordAdvance')}</Button>
          </div>
          {create.isError && <div className="sm:col-span-full"><Notice tone="danger" title={t('adminFinance.labels.notSaved')}>{errorText(create.error)}</Notice></div>}
        </form>
        {advances.isError && <Notice tone="danger">{errorText(advances.error)}</Notice>}
        {advances.data && advances.data.length === 0 && <p className="text-sm text-muted">{t('adminFinance.payroll.noAdvances')}</p>}
        {advances.data && advances.data.length > 0 && (
          <ul className="divide-y divide-line rounded-2xl border border-line" aria-label={t('adminFinance.payroll.advances')}>
            {advances.data.map((a) => (
              <li key={a.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
                <div className="min-w-0">
                  <div className="text-sm font-medium tabular">{staff ? '' : `${a.staff_name} · `}{t('adminFinance.payroll.amountOn', { amount: formatINR(a.amount_minor), date: formatDate(a.advance_date) })}</div>
                  <div className="text-xs text-muted">
                    {t('adminFinance.payroll.recoveredLine', { recovered: formatINR(a.recovered_minor), outstanding: formatINR(a.outstanding_minor) })}
                    {a.pending_minor > 0 ? ` · ${t('adminFinance.payroll.inDrafts', { amount: formatINR(a.pending_minor) })}` : ''}{a.note ? ` · ${a.note}` : ''}
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <Chip tone={a.status === 'open' ? 'warn' : a.status === 'recovered' ? 'positive' : 'neutral'}>
                    {t(`adminFinance.payroll.advanceStatus.${a.status}`)}
                  </Chip>
                  {a.status === 'open' && a.recovered_minor === 0 && (
                    <Button size="sm" variant="ghost" aria-label={t('adminFinance.payroll.cancelAdvanceOf', { amount: formatINR(a.amount_minor) })} onClick={() => setCancelling(a)}>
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
        title={t('adminFinance.payroll.cancelAdvanceTitle')}
        description={t('adminFinance.payroll.cancelAdvanceBody')}
        confirmLabel={t('adminFinance.payroll.cancelAdvance')}
        destructive
        onConfirm={(reason) => cancelling ? cancel.mutateAsync({ id: cancelling.id, reason }).then(() => undefined) : undefined}
      />
    </Dialog>
  );
}

const ITEM_KINDS: PayslipItemKind[] = ['bonus', 'allowance', 'deduction', 'penalty', 'advance_recovery'];
const kindOptions = () => ITEM_KINDS.map((value) => ({ value, label: itemKindLabel(value) }));

export function AddItemDialog({ payslip, onClose }: { payslip: PayslipDetail; onClose: () => void }) {
  const t = useT();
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
    amount: amountMinor === null || amountMinor <= 0 ? t('adminFinance.payroll.amountRequired')
      : kind === 'advance_recovery' && advance && amountMinor > available ? t('adminFinance.payroll.stillToRecover', { amount: formatINR(available) }) : null,
    advance: kind === 'advance_recovery' && !advance ? t('adminFinance.payroll.noOpenAdvanceForStaff') : null,
  };
  const add = useMutation({
    mutationFn: () => api.payroll.addItem(payslip.id, {
      kind, amount_minor: amountMinor ?? 0, label: label.trim() || undefined, note: note.trim() || undefined,
      advance_id: kind === 'advance_recovery' ? advanceId : undefined,
    }),
    meta: { silentError: true },
    onSuccess: (detail) => { qc.setQueryData(['payroll', 'payslip', payslip.id], detail); invalidatePayroll(qc); notify.success(translate('adminFinance.payroll.lineAdded')); onClose(); },
  });
  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }} title={t('adminFinance.payroll.addLineTitle')} description={`${payslip.staff_name} · ${payslip.month}`}
      dismissible={!add.isPending}
      footer={<><Button variant="secondary" onClick={onClose} disabled={add.isPending}>{t('common.cancel')}</Button><Button type="submit" form="item-form" loading={add.isPending}>{t('adminFinance.payroll.addLine')}</Button></>}
    >
      <form id="item-form" noValidate className="space-y-4 pb-2" onSubmit={(e) => { e.preventDefault(); setTouched(true); if (!errors.amount && !errors.advance) add.mutate(); }}>
        <Select label={t('adminFinance.labels.type')} value={kind} onChange={(e) => setKind(e.target.value as PayslipItemKind)} options={kindOptions()}
          hint={t(kind === 'bonus' || kind === 'allowance' ? 'adminFinance.payroll.addedToPay' : 'adminFinance.payroll.takenOffPay')} />
        {kind === 'advance_recovery' && (
          <Select label={t('adminFinance.payroll.advance')} value={advanceId} onChange={(e) => setAdvanceId(e.target.value)} error={touched && errors.advance}
            placeholder={payslip.advances.length ? undefined : t('adminFinance.payroll.noOpenAdvance')}
            options={payslip.advances.map((a) => ({ value: a.id, label: t('adminFinance.payroll.advanceOption', { date: formatDate(a.advance_date), amount: formatINR(a.outstanding_minor) }) }))} />
        )}
        <Input label={t('adminFinance.labels.amountRupees')} inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} error={touched && errors.amount} required />
        <Input label={t('adminFinance.labels.description')} optional value={label} maxLength={120} onChange={(e) => setLabel(e.target.value)} placeholder={itemKindLabel(kind)} />
        <Textarea label={t('adminFinance.labels.note')} optional value={note} maxLength={500} rows={2} onChange={(e) => setNote(e.target.value)} />
        {add.isError && <Notice tone="danger" title={t('adminFinance.payroll.notAdded')}>{errorText(add.error)}</Notice>}
      </form>
    </Dialog>
  );
}

export function OverrideDialog({ payslip, onClose }: { payslip: PayslipDetail; onClose: () => void }) {
  const t = useT();
  const qc = useQueryClient();
  const [days, setDays] = useState(payslip.payable_days_override !== null ? String(payslip.payable_days_override) : formatDays(payslip.computed_payable_days));
  const [reason, setReason] = useState(payslip.override_reason ?? '');
  const [touched, setTouched] = useState(false);
  const value = Number(days);
  const errors = {
    days: days.trim() === '' || !isValidPayableDays(value) ? t('adminFinance.payroll.payableDaysRange') : null,
    reason: reason.trim().length < 5 ? t('adminFinance.payroll.reasonMin') : null,
  };
  const save = useMutation({
    mutationFn: (clear: boolean) => api.payroll.setOverride(payslip.id, clear ? null : value, clear ? undefined : reason.trim()),
    meta: { silentError: true },
    onSuccess: (detail) => { qc.setQueryData(['payroll', 'payslip', payslip.id], detail); invalidatePayroll(qc); notify.saved(translate('adminFinance.payroll.payableDays')); onClose(); },
  });
  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }} title={t('adminFinance.payroll.adjustPayableDays')}
      description={t('adminFinance.payroll.attendanceGives', { computed: formatDays(payslip.computed_payable_days), working: payslip.working_days })}
      dismissible={!save.isPending}
      footer={
        <>
          {payslip.payable_days_override !== null && <Button variant="ghost" onClick={() => save.mutate(true)} disabled={save.isPending}>{t('adminFinance.payroll.useAttendance')}</Button>}
          <Button variant="secondary" onClick={onClose} disabled={save.isPending}>{t('common.cancel')}</Button>
          <Button type="submit" form="override-form" loading={save.isPending}>{t('common.save')}</Button>
        </>
      }
    >
      <form id="override-form" noValidate className="space-y-4 pb-2" onSubmit={(e) => { e.preventDefault(); setTouched(true); if (!errors.days && !errors.reason) save.mutate(false); }}>
        <Input label={t('adminFinance.payroll.payableDays')} inputMode="decimal" value={days} onChange={(e) => setDays(e.target.value)} error={touched && errors.days} required />
        <Textarea label={t('common.reason')} value={reason} rows={2} maxLength={500} onChange={(e) => setReason(e.target.value)} error={touched && errors.reason} required
          hint={t('adminFinance.payroll.auditHint')} />
        {save.isError && <Notice tone="danger" title={t('adminFinance.labels.notSaved')}>{errorText(save.error)}</Notice>}
      </form>
    </Dialog>
  );
}

export function MarkPaidDialog({ payslip, defaultMode, onClose }: { payslip: PayslipDetail; defaultMode?: SalaryPaymentMode; onClose: () => void }) {
  const t = useT();
  const qc = useQueryClient();
  const [paidOn, setPaidOn] = useState(gymToday());
  const [mode, setMode] = useState<SalaryPaymentMode>(defaultMode ?? 'cash');
  const [reference, setReference] = useState('');
  const [note, setNote] = useState('');
  const pay = useMutation({
    mutationFn: () => api.payroll.markPaid(payslip.id, { paid_on: paidOn, payment_mode: mode, reference: reference.trim() || undefined, note: note.trim() || undefined }),
    meta: { silentError: true },
    onSuccess: (detail) => { qc.setQueryData(['payroll', 'payslip', payslip.id], detail); invalidatePayroll(qc); notify.success(translate('adminFinance.payroll.markedPaid')); onClose(); },
  });
  const dateError = !paidOn ? t('adminFinance.payroll.choosePaymentDate') : paidOn > gymToday() ? t('adminFinance.labels.notFuture') : paidOn < `${payslip.month}-01` ? t('adminFinance.payroll.beforeMonth') : null;
  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }} title={t('adminFinance.payroll.markSalaryPaid')}
      description={<T k="adminFinance.payroll.netOf" values={{ name: payslip.staff_name, amount: <span className="tabular font-semibold">{formatINR(payslip.net_minor)}</span> }} />}
      dismissible={!pay.isPending}
      footer={<><Button variant="secondary" onClick={onClose} disabled={pay.isPending}>{t('common.cancel')}</Button><Button type="submit" form="paid-form" loading={pay.isPending}>{t('adminFinance.payroll.markPaid')}</Button></>}
    >
      <form id="paid-form" noValidate className="space-y-4 pb-2" onSubmit={(e) => { e.preventDefault(); if (!dateError) pay.mutate(); }}>
        <DateInput label={t('adminFinance.payroll.paidOn')} value={paidOn} max={gymToday()} onChange={(e) => setPaidOn(e.target.value)} error={dateError} required />
        <Select label={t('adminFinance.payroll.paidBy')} value={mode} onChange={(e) => setMode(e.target.value as SalaryPaymentMode)} options={modeOptions()} />
        <Input label={t('adminFinance.payroll.reference')} optional value={reference} maxLength={120} onChange={(e) => setReference(e.target.value)} placeholder={t('adminFinance.payroll.referencePlaceholder')} />
        <Input label={t('adminFinance.labels.note')} optional value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} />
        <p className="text-xs text-muted">{t('adminFinance.payroll.paidLocked')}</p>
        {pay.isError && <Notice tone="danger" title={t('adminFinance.labels.notSaved')}>{errorText(pay.error)}</Notice>}
      </form>
    </Dialog>
  );
}
