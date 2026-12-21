import type React from 'react';
import { useEffect, useState } from 'react';
import { useForm, type DefaultValues, type FieldValues, type Resolver } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Building2, CheckCircle2, DatabaseBackup, ImageOff, ImagePlus, Minus } from 'lucide-react';
import { api } from '@/lib/api/client';
import type { GymUpdateInput } from '@/lib/api/types';
import { userMessageForError } from '@/lib/api/errors';
import { financialYearFor, gymToday } from '@/lib/dates';
import { getLanguage, translate, translateIn, useT, type TKey } from '@/lib/i18n';
import { ADMIN_PERMISSIONS, MEMBER_PERMISSIONS, STAFF_PERMISSIONS } from '@/lib/permissions';
import { useOnlineStatus } from '@/hooks/useOnlineStatus';
import { Button, Card, Checkbox, Chip, DateInput, Fieldset, Input, LoadingState, Notice, QueryState, Select, Switch, Textarea, toast } from '@/components/ui';
import type { AttendanceSettings, Gym, PaymentMode, RolePermissions } from '@/types/domain';
import { GymLogoDialog } from '@/components/photo-dialogs';
import { ALL_PAYMENT_MODES, GSTIN_RE, gymQueryKey, gymUpdateInput, paymentModeLabel, readSettings } from './gym-settings';

const msg = (key: TKey) => ({ error: () => translateIn(getLanguage(), key) });
const atMostDays = (count: number) => ({ error: () => translate('adminComms.shared.atMostDays', { count }) });

/* Shared ------------------------------------------------------------- */

function useSaveGym(what: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: GymUpdateInput) => api.settings.updateGym(input),
    meta: { silentError: true },
    onSuccess: (gym) => {
      qc.setQueryData(gymQueryKey, gym);
      void qc.invalidateQueries({ queryKey: gymQueryKey });
      toast.success(translate('adminComms.settings.savedToast', { what }), { description: translate('adminComms.shared.auditRecorded') });
    },
  });
}

/** react-hook-form bound to a gym snapshot; resets when the saved gym changes. */
function useGymForm<T extends FieldValues>(schema: z.ZodType<T, T>, gym: Gym, toValues: (gym: Gym) => T) {
  const form = useForm<T>({ resolver: zodResolver(schema) as unknown as Resolver<T>, defaultValues: toValues(gym) as DefaultValues<T> });
  const { reset } = form;
  useEffect(() => { reset(toValues(gym) as DefaultValues<T>); }, [gym, reset]); // eslint-disable-line react-hooks/exhaustive-deps
  return form;
}

function SectionCard({ title, description, children }: { title: string; description?: string; children: React.ReactNode }) {
  return (
    <Card as="section" className="mb-4">
      <h2 className="font-display text-[1.25rem] font-medium leading-tight text-fg">{title}</h2>
      {description && <p className="mb-4 text-sm text-muted">{description}</p>}
      {children}
    </Card>
  );
}

function SaveBar({ pending, dirty, error, onReset }: { pending: boolean; dirty: boolean; error: unknown; onReset: () => void }) {
  const online = useOnlineStatus();
  const t = useT();
  return (
    <div className="mt-4 space-y-3">
      {error ? <Notice tone="danger">{userMessageForError(error)}</Notice> : null}
      <div className="flex flex-wrap items-center gap-2">
        <Button type="submit" loading={pending} loadingText={t('common.saving')} disabled={!online || !dirty}>{t('adminComms.shared.saveChanges')}</Button>
        {dirty && <Button type="button" variant="ghost" onClick={onReset} disabled={pending}>{t('adminComms.shared.discardChanges')}</Button>}
        {!online && <span className="text-xs text-muted">{t('adminComms.shared.offlineNothingSaved')}</span>}
      </div>
    </div>
  );
}

const phoneRe = /^(\+91[\s-]?)?[6-9]\d{4}[\s-]?\d{5}$/;

/* Gym profile ------------------------------------------------------- */

const profileSchema = z.object({
  legal_name: z.string().trim().min(2, msg('adminComms.profile.legalName')).max(120),
  display_name: z.string().trim().min(2, msg('adminComms.profile.displayName')).max(80),
  address_line1: z.string().trim().min(3, msg('adminComms.profile.address')).max(160),
  address_line2: z.string().trim().max(160),
  city: z.string().trim().min(2, msg('adminComms.profile.city')).max(60),
  state: z.string().trim().min(2, msg('adminComms.profile.state')).max(60),
  postal_code: z.string().trim().regex(/^\d{6}$/, msg('adminComms.profile.pin')),
  phone: z.string().trim().regex(phoneRe, msg('adminComms.profile.phone')),
  email: z.string().trim().email(msg('adminComms.profile.email')),
  support_phone: z.string().trim().refine((v) => v === '' || phoneRe.test(v), msg('adminComms.profile.phone')),
  support_email: z.string().trim().refine((v) => v === '' || z.string().email().safeParse(v).success, msg('adminComms.profile.email')),
});
type ProfileValues = z.infer<typeof profileSchema>;

export function GymProfileSection({ gym }: { gym: Gym }) {
  const s = readSettings(gym);
  const t = useT();
  const save = useSaveGym(t('adminComms.profile.saved'));
  const [logoOpen, setLogoOpen] = useState(false);
  const { register, handleSubmit, reset, formState: { errors, isDirty } } = useGymForm(profileSchema, gym, (g) => ({
    legal_name: g.legal_name, display_name: g.display_name, address_line1: g.address_line1, address_line2: g.address_line2 ?? '',
    city: g.city, state: g.state, postal_code: g.postal_code, phone: g.phone, email: g.email,
    support_phone: readSettings(g).support_phone ?? '', support_email: readSettings(g).support_email ?? '',
  }));
  return (
    <SectionCard title={t('adminComms.profile.title')} description={t('adminComms.profile.description')}>
      <form noValidate onSubmit={handleSubmit((v: ProfileValues) => save.mutate(gymUpdateInput(gym, {
        legal_name: v.legal_name, display_name: v.display_name, address_line1: v.address_line1, address_line2: v.address_line2 || undefined,
        city: v.city, state: v.state, postal_code: v.postal_code, phone: v.phone, email: v.email,
      }, { support_phone: v.support_phone, support_email: v.support_email })))}>
        <div className="mb-4 flex flex-wrap items-center gap-4">
          <div className="flex size-16 shrink-0 items-center justify-center overflow-hidden rounded-2xl border border-line bg-surface-sunken p-1">
            {gym.logo_url ? <img src={gym.logo_url} alt={t('adminComms.profile.logoAlt', { name: gym.display_name })} className="size-full object-contain" /> : <ImageOff aria-hidden className="size-6 text-muted" />}
          </div>
          <div className="min-w-0 flex-1 text-sm">
            <p className="font-medium text-fg">{t('adminComms.profile.logo')}</p>
            <p className="text-muted">{gym.logo_url ? t('adminComms.profile.logoUsed') : t('adminComms.profile.noLogo')}</p>
          </div>
          <Button type="button" variant="secondary" size="sm" leftIcon={<ImagePlus aria-hidden className="size-4" />} onClick={() => setLogoOpen(true)}>
            {gym.logo_url ? t('photo.changeLogo') : t('photo.uploadLogo')}
          </Button>
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <Input label={t('adminComms.profile.legalNameLabel')} required hint={t('adminComms.profile.legalNameHint')} {...register('legal_name')} error={errors.legal_name?.message} />
          <Input label={t('adminComms.profile.displayNameLabel')} required {...register('display_name')} error={errors.display_name?.message} />
          <Input label={t('adminComms.profile.address1')} required {...register('address_line1')} error={errors.address_line1?.message} />
          <Input label={t('adminComms.profile.address2')} optional {...register('address_line2')} error={errors.address_line2?.message} />
          <Input label={t('adminComms.profile.cityLabel')} required {...register('city')} error={errors.city?.message} />
          <Input label={t('adminComms.profile.stateLabel')} required {...register('state')} error={errors.state?.message} />
          <Input label={t('adminComms.profile.pinLabel')} required inputMode="numeric" {...register('postal_code')} error={errors.postal_code?.message} />
          <Input label={t('adminComms.profile.phoneLabel')} required type="tel" inputMode="tel" {...register('phone')} error={errors.phone?.message} />
          <Input label={t('adminComms.profile.emailLabel')} required type="email" {...register('email')} error={errors.email?.message} />
          <div className="hidden sm:block" />
          <Input label={t('adminComms.profile.supportPhone')} optional type="tel" hint={t('adminComms.profile.supportPhoneHint')} {...register('support_phone')} error={errors.support_phone?.message} />
          <Input label={t('adminComms.profile.supportEmail')} optional type="email" {...register('support_email')} error={errors.support_email?.message} />
        </div>
        <p className="mt-3 text-xs text-muted">{t('adminComms.profile.facts', { country: gym.country, currency: gym.currency, tz: gym.timezone })}{s.member_id_prefix ? ` · ${t('adminComms.profile.memberPrefix', { prefix: s.member_id_prefix })}` : ''}</p>
        <SaveBar pending={save.isPending} dirty={isDirty} error={save.error} onReset={() => reset()} />
      </form>
      <GymLogoDialog open={logoOpen} onOpenChange={setLogoOpen} gym={gym} queryKey={gymQueryKey} />
    </SectionCard>
  );
}

/* Invoices, GST and payment modes ----------------------------------- */

const invoiceSchema = z
  .object({
    invoice_prefix: z.string().trim().regex(/^[A-Za-z0-9-]{1,10}$/, msg('adminComms.invoice.prefixFormat')),
    invoice_document_type: z.enum(['receipt', 'tax_invoice']),
    invoice_due_days: z.number(msg('adminComms.shared.enterNumber')).int().min(0, msg('adminComms.invoice.negative')).max(60, atMostDays(60)),
    gst_enabled: z.boolean(),
    gst_ca_confirmed: z.boolean(),
    gstin: z.string().trim(),
    gst_rate_percent: z.number(msg('adminComms.invoice.enterRate')).min(0).max(50, msg('adminComms.invoice.rateMax')),
    payment_modes: z.array(z.enum(['cash', 'upi', 'card', 'bank_transfer', 'other'])).min(1, msg('adminComms.invoice.keepMode')),
  })
  .superRefine((v, ctx) => {
    if (v.gst_enabled) {
      if (!v.gst_ca_confirmed) ctx.addIssue({ code: 'custom', path: ['gst_ca_confirmed'], message: translate('adminComms.invoice.caConfirm') });
      if (!GSTIN_RE.test(v.gstin.toUpperCase())) ctx.addIssue({ code: 'custom', path: ['gstin'], message: translate('adminComms.invoice.gstin') });
      if (!(v.gst_rate_percent > 0)) ctx.addIssue({ code: 'custom', path: ['gst_rate_percent'], message: translate('adminComms.invoice.gstRate') });
    }
    if (v.invoice_document_type === 'tax_invoice' && !v.gst_enabled) {
      ctx.addIssue({ code: 'custom', path: ['invoice_document_type'], message: translate('adminComms.invoice.taxNeedsGst') });
    }
  });
type InvoiceValues = z.infer<typeof invoiceSchema>;

export function InvoiceSection({ gym }: { gym: Gym }) {
  const t = useT();
  const save = useSaveGym(t('adminComms.invoice.saved'));
  const { register, handleSubmit, reset, watch, setValue, formState: { errors, isDirty } } = useGymForm(invoiceSchema, gym, (g) => {
    const s = readSettings(g);
    return {
      invoice_prefix: g.invoice_prefix,
      invoice_document_type: s.invoice_document_type ?? (g.gst_enabled ? 'tax_invoice' : 'receipt'),
      invoice_due_days: s.invoice_due_days ?? 0,
      gst_enabled: g.gst_enabled,
      gst_ca_confirmed: Boolean(s.gst_ca_confirmed) && g.gst_enabled,
      gstin: g.gstin ?? '',
      gst_rate_percent: g.gst_rate_bps / 100,
      payment_modes: s.payment_modes?.length ? s.payment_modes : [...ALL_PAYMENT_MODES],
    };
  });
  const gstEnabled = watch('gst_enabled');
  const modes = watch('payment_modes') ?? [];
  const prefix = watch('invoice_prefix');
  const fy = financialYearFor(gymToday());

  function toggleMode(mode: PaymentMode, on: boolean) {
    const next = on ? [...new Set([...modes, mode])] : modes.filter((m) => m !== mode);
    setValue('payment_modes', next, { shouldDirty: true, shouldValidate: true });
  }

  return (
    <SectionCard title={t('adminComms.invoice.title')} description={t('adminComms.invoice.description')}>
      <form noValidate onSubmit={handleSubmit((v: InvoiceValues) => save.mutate(gymUpdateInput(gym, {
        invoice_prefix: v.invoice_prefix.toUpperCase(),
        gst_enabled: v.gst_enabled,
        gstin: v.gst_enabled ? v.gstin.toUpperCase() : undefined,
        gst_rate_bps: v.gst_enabled ? Math.round(v.gst_rate_percent * 100) : 0,
      }, {
        invoice_document_type: v.invoice_document_type,
        invoice_due_days: v.invoice_due_days,
        gst_ca_confirmed: v.gst_enabled && v.gst_ca_confirmed,
        payment_modes: v.payment_modes,
        financial_year_start_month: 4,
      })))}>
        <div className="grid gap-4 sm:grid-cols-2">
          <Input label={t('adminComms.invoice.prefix')} required hint={t('adminComms.invoice.prefixHint', { example: `${(prefix || 'RG').toUpperCase()}/${fy}/0001` })} {...register('invoice_prefix')} error={errors.invoice_prefix?.message} />
          <Input label={t('adminComms.invoice.fy')} value={t('adminComms.invoice.fyValue', { fy })} readOnly disabled hint={t('adminComms.invoice.fyHint')} />
          <Select label={t('adminComms.invoice.docType')} required {...register('invoice_document_type')} error={errors.invoice_document_type?.message}
            options={[{ value: 'receipt', label: t('adminComms.invoice.receipt') }, { value: 'tax_invoice', label: t('adminComms.invoice.taxInvoice') }]} />
          <Input label={t('adminComms.invoice.dueDays')} type="number" required {...register('invoice_due_days', { valueAsNumber: true })} error={errors.invoice_due_days?.message} />
        </div>

        <Fieldset legend={t('adminComms.invoice.gst')} description={t('adminComms.invoice.gstIntro')} className="mt-6">
          <Switch label={t('adminComms.invoice.chargeGst')} description={t('adminComms.invoice.chargeGstHint')} {...register('gst_enabled', {
            onChange: (e: React.ChangeEvent<HTMLInputElement>) => { if (!e.target.checked) setValue('gst_ca_confirmed', false); },
          })} />
          {gstEnabled ? (
            <div className="mt-3 space-y-4 rounded-2xl border border-line p-4">
              <Checkbox required label={t('adminComms.invoice.caCheck')} description={t('adminComms.invoice.caCheckHint')} {...register('gst_ca_confirmed')} error={errors.gst_ca_confirmed?.message} />
              <div className="grid gap-4 sm:grid-cols-2">
                <Input label={t('adminComms.invoice.gstinLabel')} required autoComplete="off" spellCheck={false} className="uppercase" hint={t('adminComms.invoice.gstinHint')} {...register('gstin')} error={errors.gstin?.message} />
                <Input label={t('adminComms.invoice.rateLabel')} required type="number" step="0.01" inputMode="decimal" {...register('gst_rate_percent', { valueAsNumber: true })} error={errors.gst_rate_percent?.message} />
              </div>
            </div>
          ) : (
            <p className="mt-2 text-sm text-muted">{t('adminComms.invoice.gstOff')}</p>
          )}
        </Fieldset>

        <Fieldset legend={t('adminComms.invoice.modes')} description={t('adminComms.invoice.modesHint')} className="mt-6">
          <div className="grid gap-1 sm:grid-cols-3">
            {ALL_PAYMENT_MODES.map((m) => (
              <Checkbox key={m} label={paymentModeLabel(m)} checked={modes.includes(m)} onChange={(e) => toggleMode(m, e.target.checked)} />
            ))}
          </div>
          {errors.payment_modes?.message && <p role="alert" className="mt-1 text-sm text-danger-fg">{errors.payment_modes.message}</p>}
        </Fieldset>
        <SaveBar pending={save.isPending} dirty={isDirty} error={save.error} onReset={() => reset()} />
      </form>
    </SectionCard>
  );
}

/* Attendance policy -------------------------------------------------- */

const timeRe = /^\d{2}:\d{2}$/;
const optionalTime = z.string().refine((v) => v === '' || timeRe.test(v), msg('adminComms.shared.chooseTime'));
const attendanceSchema = z
  .object({
    shift_start: z.string().regex(timeRe, msg('adminComms.shared.chooseTime')),
    late_after: z.string().regex(timeRe, msg('adminComms.shared.chooseTime')),
    half_day_hours: z.number(msg('adminComms.attendance.enterHours')).min(1, msg('adminComms.attendance.minHours')).max(12, msg('adminComms.attendance.maxHours')),
    weekly_off_day: z.number().int().min(-1).max(6),
    split_shifts_enabled: z.boolean(),
    second_shift_start: optionalTime,
    second_shift_late_after: optionalTime,
  })
  .refine((v) => v.late_after >= v.shift_start, { ...msg('adminComms.attendance.lateAfterStart'), path: ['late_after'] })
  .refine((v) => !v.split_shifts_enabled || v.second_shift_start !== '', { ...msg('adminComms.attendance.secondStart'), path: ['second_shift_start'] })
  .refine((v) => !v.split_shifts_enabled || !v.second_shift_start || v.second_shift_start > v.late_after, { ...msg('adminComms.attendance.secondAfterFirst'), path: ['second_shift_start'] })
  .refine((v) => !v.split_shifts_enabled || !v.second_shift_late_after || v.second_shift_late_after >= v.second_shift_start, { ...msg('adminComms.attendance.secondLate'), path: ['second_shift_late_after'] });
type AttendanceValues = z.infer<typeof attendanceSchema>;

const WEEKDAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'] as const;
export const attendanceSettingsKey = ['attendance', 'settings'] as const;

function toAttendanceValues(st: AttendanceSettings): AttendanceValues {
  return {
    shift_start: st.shift_start.slice(0, 5),
    late_after: st.late_after.slice(0, 5),
    half_day_hours: Number(st.half_day_hours),
    weekly_off_day: st.weekly_off_day,
    split_shifts_enabled: st.split_shifts_enabled,
    second_shift_start: st.second_shift_start?.slice(0, 5) ?? '',
    second_shift_late_after: st.second_shift_late_after?.slice(0, 5) ?? '',
  };
}

/**
 * Attendance policy is read and saved through attendance.settings()/saveSettings() — the same source the
 * check-in, late-mark and monthly-summary logic uses — never through the general gym settings form.
 */
export function AttendanceSection() {
  const qc = useQueryClient();
  const settings = useQuery({ queryKey: attendanceSettingsKey, queryFn: () => api.attendance.settings() });
  const t = useT();
  return (
    <SectionCard title={t('adminComms.attendance.title')} description={t('adminComms.attendance.description')}>
      <QueryState query={settings} loading={<LoadingState variant="detail" label={t('adminComms.attendance.loading')} />}>
        {(st) => <AttendanceForm settings={st} onSaved={(next) => {
          qc.setQueryData(attendanceSettingsKey, next);
          for (const key of ['attendance', 'gym', 'dashboard']) void qc.invalidateQueries({ queryKey: [key] });
        }} />}
      </QueryState>
    </SectionCard>
  );
}

function AttendanceForm({ settings, onSaved }: { settings: AttendanceSettings; onSaved: (next: AttendanceSettings) => void }) {
  const { register, handleSubmit, reset, watch, formState: { errors, isDirty } } = useForm<AttendanceValues>({
    resolver: zodResolver(attendanceSchema),
    defaultValues: toAttendanceValues(settings),
  });
  useEffect(() => { reset(toAttendanceValues(settings)); }, [settings, reset]);
  const t = useT();
  const split = watch('split_shifts_enabled');
  const save = useMutation({
    mutationFn: (v: AttendanceValues) => api.attendance.saveSettings({
      ...v,
      second_shift_start: v.split_shifts_enabled ? v.second_shift_start || null : null,
      second_shift_late_after: v.split_shifts_enabled ? v.second_shift_late_after || null : null,
    }),
    meta: { silentError: true },
    onSuccess: (next) => {
      onSaved(next);
      toast.success(t('adminComms.attendance.saved'), { description: t('adminComms.shared.auditRecorded') });
    },
  });
  return (
    <form noValidate onSubmit={handleSubmit((v) => save.mutate(v))}>
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        <DateInput type="time" label={t('adminComms.attendance.shiftStart')} required {...register('shift_start')} error={errors.shift_start?.message} />
        <DateInput type="time" label={t('adminComms.attendance.lateAfter')} required {...register('late_after')} error={errors.late_after?.message} />
        <Input label={t('adminComms.attendance.halfDay')} type="number" step="0.5" required {...register('half_day_hours', { valueAsNumber: true })} error={errors.half_day_hours?.message} />
        <Select label={t('adminComms.attendance.weeklyOff')} required {...register('weekly_off_day', { valueAsNumber: true })} error={errors.weekly_off_day?.message}
          options={[{ value: '-1', label: t('adminComms.attendance.noWeeklyOff') }, ...WEEKDAYS.map((d, i) => ({ value: String(i), label: t(`adminComms.attendance.weekdays.${d}`) }))]} />
      </div>
      <div className="mt-4">
        <Switch label={t('adminComms.attendance.split')} description={t('adminComms.attendance.splitHint')} {...register('split_shifts_enabled')} />
      </div>
      {split && (
        <div className="mt-4 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          <DateInput type="time" label={t('adminComms.attendance.secondShiftStart')} required {...register('second_shift_start')} error={errors.second_shift_start?.message} />
          <DateInput type="time" label={t('adminComms.attendance.secondShiftLate')} optional {...register('second_shift_late_after')} error={errors.second_shift_late_after?.message} />
        </div>
      )}
      <SaveBar pending={save.isPending} dirty={isDirty} error={save.error} onReset={() => reset()} />
    </form>
  );
}

/* Reminders, membership and session --------------------------------- */

const operationsSchema = z.object({
  reminder_send_time: z.string().regex(timeRe, msg('adminComms.shared.chooseTime')),
  expiring_soon_days: z.number(msg('adminComms.shared.enterDays')).int().min(1, msg('adminComms.shared.atLeastDay')).max(60, atMostDays(60)),
  inactivity_timeout_minutes: z.number(msg('adminComms.operations.enterMinutes')).int().min(5, msg('adminComms.operations.minMinutes')).max(60, msg('adminComms.operations.maxMinutes')),
});
type OperationsValues = z.infer<typeof operationsSchema>;

export function OperationsSection({ gym }: { gym: Gym }) {
  const t = useT();
  const save = useSaveGym(t('adminComms.operations.saved'));
  const { register, handleSubmit, reset, formState: { errors, isDirty } } = useGymForm(operationsSchema, gym, (g) => {
    const s = readSettings(g);
    return {
      reminder_send_time: s.reminder_send_time ?? s.reminder_policy?.reminder_send_time ?? '10:00',
      expiring_soon_days: s.expiring_soon_days ?? 7,
      inactivity_timeout_minutes: s.inactivity_timeout_minutes ?? 15,
    };
  });
  return (
    <SectionCard title={t('adminComms.operations.title')} description={t('adminComms.operations.description')}>
      <form noValidate onSubmit={handleSubmit((v: OperationsValues) => save.mutate(gymUpdateInput(gym, {}, {
        ...v,
        reminder_policy: { ...(readSettings(gym).reminder_policy ?? { overdue_repeat_days: 3, overdue_max_reminders: 3, overdue_stop: 'paid_or_max', max_delivery_attempts: 3 }), reminder_send_time: v.reminder_send_time },
      })))}>
        <div className="grid gap-4 sm:grid-cols-3">
          <DateInput type="time" label={t('adminComms.operations.sendTime')} required {...register('reminder_send_time')} error={errors.reminder_send_time?.message} />
          <Input label={t('adminComms.operations.expiringSoon')} type="number" required {...register('expiring_soon_days', { valueAsNumber: true })} error={errors.expiring_soon_days?.message} />
          <Input label={t('adminComms.operations.autoSignOut')} type="number" required hint={t('adminComms.operations.autoSignOutHint')} {...register('inactivity_timeout_minutes', { valueAsNumber: true })} error={errors.inactivity_timeout_minutes?.message} />
        </div>
        <SaveBar pending={save.isPending} dirty={isDirty} error={save.error} onReset={() => reset()} />
      </form>
    </SectionCard>
  );
}

/* Privacy ------------------------------------------------------------ */

const privacySchema = z.object({
  privacy_notice_text: z.string().trim().min(50, msg('adminComms.privacy.noticeShort')).max(5000),
  privacy_notice_version: z.string().trim().regex(/^[0-9A-Za-z.-]{1,20}$/, msg('adminComms.privacy.versionFormat')),
  retention_notes: z.string().trim().max(2000),
  health_access_note: z.string().trim().max(500),
});
type PrivacyValues = z.infer<typeof privacySchema>;

export function PrivacySection({ gym }: { gym: Gym }) {
  const t = useT();
  const save = useSaveGym(t('adminComms.privacy.saved'));
  const current = readSettings(gym);
  const { register, handleSubmit, reset, watch, setError, formState: { errors, isDirty } } = useGymForm(privacySchema, gym, (g) => {
    const s = readSettings(g);
    return {
      privacy_notice_text: s.privacy_notice_text ?? '',
      privacy_notice_version: s.privacy_notice_version ?? '1.0',
      retention_notes: s.retention_notes ?? '',
      health_access_note: s.health_access_note ?? '',
    };
  });
  const text = watch('privacy_notice_text');
  const textChanged = (text ?? '').trim() !== (current.privacy_notice_text ?? '').trim();

  function submit(v: PrivacyValues) {
    if (textChanged && current.privacy_notice_text && v.privacy_notice_version === current.privacy_notice_version) {
      setError('privacy_notice_version', { message: t('adminComms.privacy.newVersion') });
      return;
    }
    save.mutate(gymUpdateInput(gym, {}, v));
  }

  return (
    <SectionCard title={t('adminComms.privacy.title')} description={t('adminComms.privacy.description')}>
      <form noValidate onSubmit={handleSubmit(submit)}>
        <div className="grid gap-4">
          <Textarea label={t('adminComms.privacy.notice')} required rows={8} hint={t('adminComms.privacy.noticeHint')} {...register('privacy_notice_text')} error={errors.privacy_notice_text?.message} />
          <div className="grid gap-4 sm:grid-cols-3">
            <Input label={t('adminComms.privacy.version')} required {...register('privacy_notice_version')} error={errors.privacy_notice_version?.message} hint={textChanged ? t('adminComms.privacy.versionHint') : undefined} />
          </div>
          <Textarea label={t('adminComms.privacy.retention')} optional rows={4} hint={t('adminComms.privacy.retentionHint')} {...register('retention_notes')} error={errors.retention_notes?.message} />
          <Textarea label={t('adminComms.privacy.healthNote')} optional rows={2} hint={t('adminComms.privacy.healthNoteHint')} {...register('health_access_note')} error={errors.health_access_note?.message} />
        </div>
        <Notice tone="info" className="mt-4">{t('adminComms.privacy.legal')}</Notice>
        <SaveBar pending={save.isPending} dirty={isDirty} error={save.error} onReset={() => reset()} />
      </form>
    </SectionCard>
  );
}

/* Roles, backups ----------------------------------------------------- */

const PERMISSION_KEYS = [
  'health_access',
  'export_reports',
  'manage_payments',
  'reverse_payments',
  'manage_staff',
  'manage_settings',
  'manage_roles',
  'manage_coupons',
  'send_whatsapp',
  'import_data',
  'verify_upi_payments',
  'manage_timetable',
] as const satisfies ReadonlyArray<keyof RolePermissions>;

const ROLES: Array<{ role: 'admin' | 'staff' | 'member'; perms: RolePermissions }> = [
  { role: 'admin', perms: ADMIN_PERMISSIONS },
  { role: 'staff', perms: STAFF_PERMISSIONS },
  { role: 'member', perms: MEMBER_PERMISSIONS },
];

export function RolesSection() {
  const t = useT();
  const roleLabel = (role: 'admin' | 'staff' | 'member') => t(`adminComms.roles.names.${role}`);
  return (
    <SectionCard title={t('adminComms.roles.title')} description={t('adminComms.roles.description')}>
      <div className="overflow-x-auto rounded-2xl border border-line">
        <table className="w-full text-left text-sm">
          <caption className="sr-only">{t('adminComms.roles.caption')}</caption>
          <thead className="bg-surface-sunken text-xs text-muted">
            <tr><th scope="col" className="p-3">{t('adminComms.roles.permission')}</th>{ROLES.map((r) => <th key={r.role} scope="col" className="p-3 text-center">{roleLabel(r.role)}</th>)}</tr>
          </thead>
          <tbody className="divide-y divide-line">
            {PERMISSION_KEYS.map((key) => (
              <tr key={key}>
                <th scope="row" className="p-3 font-medium text-fg">{t(`adminComms.roles.perms.${key}`)}</th>
                {ROLES.map((r) => (
                  <td key={r.role} className="p-3 text-center">
                    {r.perms[key]
                      ? <span className="inline-flex items-center gap-1 text-positive-fg"><CheckCircle2 aria-hidden className="size-4" /><span className="sr-only">{t('adminComms.roles.allowed')}</span></span>
                      : <span className="inline-flex items-center gap-1 text-subtle"><Minus aria-hidden className="size-4" /><span className="sr-only">{t('adminComms.roles.notAllowed')}</span></span>}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <ul className="mt-3 space-y-1 text-sm text-muted">
        {ROLES.map((r) => <li key={r.role}><span className="font-medium text-fg">{roleLabel(r.role)}:</span> {t(`adminComms.roles.summaries.${r.role}`)}</li>)}
      </ul>
      <p className="mt-3 text-xs text-muted">{t('adminComms.roles.footer')}</p>
    </SectionCard>
  );
}

export function BackupSection() {
  const t = useT();
  return (
    <SectionCard title={t('adminComms.backup.title')}>
      <div className="flex items-start gap-3 text-sm">
        <DatabaseBackup aria-hidden className="mt-0.5 size-5 shrink-0 text-muted" />
        <div className="space-y-2 text-muted">
          <p>{t('adminComms.backup.body')}</p>
          <ul className="list-disc space-y-1 pl-5">
            <li>{t('adminComms.backup.private')}</li>
            <li>{t('adminComms.backup.test')}</li>
            <li>{t('adminComms.backup.downloads')}</li>
          </ul>
          <div className="flex flex-wrap gap-2 pt-1"><Chip tone="info"><Building2 aria-hidden className="size-3" />{t('adminComms.backup.managed')}</Chip><Chip>{t('adminComms.backup.status')}</Chip></div>
        </div>
      </div>
    </SectionCard>
  );
}
