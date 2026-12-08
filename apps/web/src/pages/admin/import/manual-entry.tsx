import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api/client';
import { isApiError, userMessageForError } from '@/lib/api/errors';
import { formatDate, gymToday } from '@/lib/dates';
import { getLanguage, translate, translateIn, useT, type TKey } from '@/lib/i18n';
import { parseImportAmount } from '@/lib/imports/csv';
import { formatINR } from '@/lib/money';
import { Button, Checkbox, DateInput, Dialog, Input, Notice, RadioGroup, Select, Textarea, toast } from '@/components/ui';
import type { MemberDetail } from '@/types/domain';
import type { ImportKind, ImportRow, ImportRowResult } from '@/types/imports';
import { PAYMENT_MODE_OPTIONS } from '@/pages/admin/members/shared';

/**
 * "Add existing …" forms on the member detail page. They are single-row
 * imports through the same RPCs as the CSV import (batch label "Manual entry"),
 * so the same validation, audit and undo rules apply: no FY invoice number is
 * used, nothing is sent to the member, and past dates never trigger reminders.
 */

const MANUAL_LABEL = 'Manual entry';
const msg = (key: TKey) => ({ error: () => translateIn(getLanguage(), key) });
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, msg('adminComms.manual.validDate'));
const optionalAmount = z.string().trim().refine((v) => v === '' || parseImportAmount(v) !== null, msg('adminComms.manual.amountRupees'));
const requiredAmount = z.string().trim().refine((v) => (parseImportAmount(v) ?? 0) > 0, msg('adminComms.manual.amountAboveZero'));

function rowErrors(error: unknown): string[] {
  if (isApiError(error) && Array.isArray(error.details)) {
    return (error.details as ImportRowResult[]).flatMap((result) => result.errors);
  }
  return [userMessageForError(error)];
}

async function commitOne(kind: ImportKind, row: Omit<ImportRow, 'row'>, memberLabel: string) {
  const result = await api.imports.commit(kind, [{ row: 1, ...row }], `${MANUAL_LABEL}: ${memberLabel}`.slice(0, 120));
  if (result.inserted === 0) throw new Error(translate('adminComms.manual.alreadyInApp'));
  return result;
}

function useInvalidateMember(memberId: string) {
  const qc = useQueryClient();
  return () => {
    void qc.invalidateQueries({ queryKey: ['member', memberId] });
    void qc.invalidateQueries({ queryKey: ['members'] });
    void qc.invalidateQueries({ queryKey: ['import-batches'] });
    void qc.invalidateQueries({ queryKey: ['memberships'] });
    void qc.invalidateQueries({ queryKey: ['invoices'] });
    void qc.invalidateQueries({ queryKey: ['payments'] });
  };
}

/* ------------------------------------------------------------------ */
/* Add existing membership                                             */
/* ------------------------------------------------------------------ */

const membershipSchema = z
  .object({
    plan_id: z.string().min(1, msg('adminComms.manual.choosePlan')),
    start_date: isoDate,
    end_date: z.string().refine((v) => v === '' || /^\d{4}-\d{2}-\d{2}$/.test(v), msg('adminComms.manual.validDate')),
    price: optionalAmount,
    discount: optionalAmount,
    paid: optionalAmount,
    notes: z.string().trim().max(500),
  })
  .refine((v) => v.end_date === '' || v.end_date >= v.start_date, { path: ['end_date'], ...msg('adminComms.manual.endAfterStart') });
type MembershipValues = z.infer<typeof membershipSchema>;

export function AddExistingMembershipDialog({ member, open, onOpenChange }: { member: MemberDetail; open: boolean; onOpenChange: (open: boolean) => void }) {
  const invalidate = useInvalidateMember(member.id);
  const t = useT();
  const [serverErrors, setServerErrors] = useState<string[]>([]);
  const plans = useQuery({ queryKey: ['plans', 'all'], queryFn: () => api.plans.list(true), enabled: open });
  const { register, handleSubmit, reset, formState: { errors } } = useForm<MembershipValues>({
    resolver: zodResolver(membershipSchema),
    defaultValues: { plan_id: '', start_date: '', end_date: '', price: '', discount: '', paid: '', notes: '' },
  });
  const save = useMutation({
    meta: { silentError: true },
    mutationFn: (values: MembershipValues) => commitOne('memberships', {
      member_id: member.id,
      plan_id: values.plan_id,
      start_date: values.start_date,
      end_date: values.end_date,
      price: values.price,
      discount: values.discount,
      paid: values.paid,
      notes: values.notes,
    }, member.member_code),
    onSuccess: () => {
      invalidate();
      toast.success(t('adminComms.manual.membershipAdded'), { description: t('adminComms.manual.membershipAddedHint') });
      reset();
      setServerErrors([]);
      onOpenChange(false);
    },
    onError: (error) => setServerErrors(rowErrors(error)),
  });

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => { if (!next) setServerErrors([]); onOpenChange(next); }}
      title={t('adminComms.manual.membershipTitle')}
      description={t('adminComms.manual.membershipDescription', { name: member.full_name })}
      dismissible={!save.isPending}
      footer={(
        <>
          <Button variant="secondary" onClick={() => onOpenChange(false)} disabled={save.isPending}>{t('common.cancel')}</Button>
          <Button type="submit" form="existing-membership-form" loading={save.isPending} loadingText={t('adminComms.manual.saving')}>{t('adminComms.manual.addMembership')}</Button>
        </>
      )}
    >
      <form id="existing-membership-form" noValidate className="space-y-4" onSubmit={handleSubmit((values) => { setServerErrors([]); save.mutate(values); })}>
        {serverErrors.length > 0 && (
          <Notice tone="danger" title={t('adminComms.manual.membershipFailed')}><ul className="list-disc pl-5">{serverErrors.map((m) => <li key={m}>{m}</li>)}</ul></Notice>
        )}
        <Select
          label={t('adminComms.manual.plan')}
          required
          placeholder={plans.isPending ? t('adminComms.manual.loadingPlans') : t('adminComms.manual.choosePlanPlaceholder')}
          options={(plans.data ?? []).map((p) => ({ value: p.id, label: `${p.name}${p.is_active ? '' : ` ${t('adminComms.manual.inactive')}`} · ${formatINR(p.price_minor)}` }))}
          {...register('plan_id')}
          error={errors.plan_id?.message ?? (plans.isError ? t('adminComms.manual.plansFailed') : undefined)}
        />
        <div className="grid gap-4 sm:grid-cols-2">
          <DateInput label={t('adminComms.manual.startDate')} required max={gymToday()} {...register('start_date')} error={errors.start_date?.message} />
          <DateInput label={t('adminComms.manual.endDate')} optional hint={t('adminComms.manual.endHint')} {...register('end_date')} error={errors.end_date?.message} />
        </div>
        <div className="grid gap-4 sm:grid-cols-3">
          <Input label={t('adminComms.manual.price')} optional inputMode="decimal" hint={t('adminComms.manual.priceHint')} {...register('price')} error={errors.price?.message} />
          <Input label={t('adminComms.manual.discount')} optional inputMode="decimal" {...register('discount')} error={errors.discount?.message} />
          <Input label={t('adminComms.manual.paid')} optional inputMode="decimal" {...register('paid')} error={errors.paid?.message} />
        </div>
        <Textarea label={t('adminComms.manual.notes')} optional rows={2} {...register('notes')} error={errors.notes?.message} />
      </form>
    </Dialog>
  );
}

/* ------------------------------------------------------------------ */
/* Add existing invoice and/or payment                                 */
/* ------------------------------------------------------------------ */

const invoiceSchema = z
  .object({
    mode: z.enum(['invoice', 'payment']),
    membership_id: z.string(),
    invoice_no: z.string().trim().max(40),
    invoice_date: z.string(),
    total: z.string().trim(),
    tax: optionalAmount,
    status: z.enum(['issued', 'cancelled']),
    with_payment: z.boolean(),
    invoice_id: z.string(),
    payment_date: z.string(),
    amount: z.string().trim(),
    payment_mode: z.string(),
    reference: z.string().trim().max(80),
  })
  .superRefine((v, ctx) => {
    const issue = (path: string, message: string) => ctx.addIssue({ code: 'custom', path: [path], message });
    if (v.mode === 'invoice') {
      if (!v.membership_id) issue('membership_id', translate('adminComms.manual.chooseMembership'));
      if (!v.invoice_no) issue('invoice_no', translate('adminComms.manual.enterInvoiceNo'));
      if (!/^\d{4}-\d{2}-\d{2}$/.test(v.invoice_date)) issue('invoice_date', translate('adminComms.manual.chooseInvoiceDate'));
      if (!requiredAmount.safeParse(v.total).success) issue('total', translate('adminComms.manual.enterTotal'));
    } else if (!v.invoice_id) {
      issue('invoice_id', translate('adminComms.manual.chooseInvoice'));
    }
    if (v.mode === 'payment' || (v.with_payment && v.status === 'issued')) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(v.payment_date)) issue('payment_date', translate('adminComms.manual.choosePaymentDate'));
      if (!requiredAmount.safeParse(v.amount).success) issue('amount', translate('adminComms.manual.enterAmount'));
      if (!v.payment_mode) issue('payment_mode', translate('adminComms.manual.chooseMode'));
    }
  });
type InvoiceValues = z.infer<typeof invoiceSchema>;

export function AddExistingInvoiceDialog({ member, open, onOpenChange }: { member: MemberDetail; open: boolean; onOpenChange: (open: boolean) => void }) {
  const invalidate = useInvalidateMember(member.id);
  const t = useT();
  const [serverErrors, setServerErrors] = useState<string[]>([]);
  const openInvoices = member.invoices.filter((invoice) => invoice.status === 'finalised' && invoice.balance_minor > 0);
  const { register, handleSubmit, watch, reset, formState: { errors } } = useForm<InvoiceValues>({
    resolver: zodResolver(invoiceSchema),
    defaultValues: {
      mode: 'invoice', membership_id: member.memberships[0]?.id ?? '', invoice_no: '', invoice_date: '', total: '', tax: '',
      status: 'issued', with_payment: false, invoice_id: openInvoices[0]?.id ?? '', payment_date: '', amount: '', payment_mode: 'cash', reference: '',
    },
  });
  const mode = watch('mode');
  const withPayment = watch('with_payment');
  const status = watch('status');

  const save = useMutation({
    meta: { silentError: true },
    mutationFn: async (values: InvoiceValues) => {
      const payment = {
        member_id: member.id,
        payment_date: values.payment_date,
        amount: values.amount,
        mode: values.payment_mode,
        reference: values.reference,
      };
      if (values.mode === 'payment') {
        const invoice = openInvoices.find((candidate) => candidate.id === values.invoice_id);
        await commitOne('payments', { ...payment, invoice_no: invoice?.invoice_no ?? '' }, member.member_code);
        return t('adminComms.manual.paymentAdded');
      }
      await commitOne('invoices', {
        member_id: member.id,
        membership_id: values.membership_id,
        invoice_no: values.invoice_no,
        invoice_date: values.invoice_date,
        total: values.total,
        tax: values.tax,
        status: values.status,
      }, member.member_code);
      if (values.with_payment && values.status === 'issued') {
        try {
          await commitOne('payments', { ...payment, invoice_no: values.invoice_no }, member.member_code);
        } catch (error) {
          throw new Error(t('adminComms.manual.paymentNotAdded', { errors: rowErrors(error).join(' ') }));
        }
        return t('adminComms.manual.invoiceAndPayment');
      }
      return t('adminComms.manual.invoiceAdded');
    },
    onSuccess: (message) => {
      invalidate();
      toast.success(message, { description: t('adminComms.manual.savedHint') });
      reset();
      setServerErrors([]);
      onOpenChange(false);
    },
    onError: (error) => {
      invalidate();
      setServerErrors(rowErrors(error));
    },
  });

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => { if (!next) setServerErrors([]); onOpenChange(next); }}
      title={t('adminComms.manual.invoiceTitle')}
      description={t('adminComms.manual.invoiceDescription')}
      size="lg"
      dismissible={!save.isPending}
      footer={(
        <>
          <Button variant="secondary" onClick={() => onOpenChange(false)} disabled={save.isPending}>{t('common.cancel')}</Button>
          <Button type="submit" form="existing-invoice-form" loading={save.isPending} loadingText={t('adminComms.manual.saving')}>{t('adminComms.manual.save')}</Button>
        </>
      )}
    >
      <form id="existing-invoice-form" noValidate className="space-y-4" onSubmit={handleSubmit((values) => { setServerErrors([]); save.mutate(values); })}>
        {serverErrors.length > 0 && (
          <Notice tone="danger" title={t('adminComms.manual.saveFailed')}><ul className="list-disc pl-5">{serverErrors.map((m) => <li key={m}>{m}</li>)}</ul></Notice>
        )}
        <RadioGroup
          name="mode"
          label={t('adminComms.manual.whatAdding')}
          options={[{ value: 'invoice', label: t('adminComms.manual.oldInvoice') }, { value: 'payment', label: t('adminComms.manual.againstInvoice') }]}
          inputProps={register('mode')}
        />
        {mode === 'invoice' ? (
          <>
            {member.memberships.length === 0 ? (
              <Notice tone="warn">{t('adminComms.manual.membershipFirst')}</Notice>
            ) : (
              <Select
                label={t('adminComms.manual.membership')}
                required
                options={member.memberships.map((m) => ({ value: m.id, label: `${m.plan_name} · ${formatDate(m.start_date)} – ${formatDate(m.end_date)}` }))}
                {...register('membership_id')}
                error={errors.membership_id?.message}
              />
            )}
            <div className="grid gap-4 sm:grid-cols-2">
              <Input label={t('adminComms.manual.invoiceNo')} required {...register('invoice_no')} error={errors.invoice_no?.message} />
              <DateInput label={t('adminComms.manual.invoiceDate')} required max={gymToday()} {...register('invoice_date')} error={errors.invoice_date?.message} />
              <Input label={t('adminComms.manual.total')} required inputMode="decimal" {...register('total')} error={errors.total?.message} />
              <Input label={t('adminComms.manual.tax')} optional inputMode="decimal" {...register('tax')} error={errors.tax?.message} />
            </div>
            <RadioGroup name="status" label={t('adminComms.shared.status')} options={[{ value: 'issued', label: t('adminComms.manual.issued') }, { value: 'cancelled', label: t('adminComms.manual.cancelled') }]} inputProps={register('status')} />
            {status === 'issued' && <Checkbox label={t('adminComms.manual.alreadyPaid')} {...register('with_payment')} />}
          </>
        ) : openInvoices.length === 0 ? (
          <Notice tone="info">{t('adminComms.manual.noOpenInvoice')}</Notice>
        ) : (
          <Select
            label={t('adminComms.manual.invoice')}
            required
            options={openInvoices.map((invoice) => ({ value: invoice.id, label: `${invoice.invoice_no} · ${t('adminComms.manual.due', { amount: formatINR(invoice.balance_minor) })}` }))}
            {...register('invoice_id')}
            error={errors.invoice_id?.message}
          />
        )}
        {(mode === 'payment' || (withPayment && status === 'issued')) && (
          <fieldset className="grid gap-4 rounded-2xl border border-line p-3 sm:grid-cols-2">
            <legend className="px-1 text-sm font-semibold">{t('adminComms.manual.paymentReceived')}</legend>
            <DateInput label={t('adminComms.manual.paymentDate')} required max={gymToday()} {...register('payment_date')} error={errors.payment_date?.message} />
            <Input label={t('adminComms.manual.amount')} required inputMode="decimal" {...register('amount')} error={errors.amount?.message} />
            <Select label={t('adminComms.manual.mode')} required options={PAYMENT_MODE_OPTIONS} {...register('payment_mode')} error={errors.payment_mode?.message} />
            <Input label={t('adminComms.manual.reference')} optional {...register('reference')} error={errors.reference?.message} />
          </fieldset>
        )}
      </form>
    </Dialog>
  );
}
