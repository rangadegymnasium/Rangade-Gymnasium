import type React from 'react';
import { useEffect } from 'react';
import { useForm, type DefaultValues, type FieldValues, type Resolver } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Building2, CheckCircle2, DatabaseBackup, ImageOff, Minus } from 'lucide-react';
import { api } from '@/lib/api/client';
import type { GymUpdateInput } from '@/lib/api/types';
import { userMessageForError } from '@/lib/api/errors';
import { financialYearFor, gymToday } from '@/lib/dates';
import { ADMIN_PERMISSIONS, MEMBER_PERMISSIONS, STAFF_PERMISSIONS, ROLE_LABEL } from '@/lib/permissions';
import { useOnlineStatus } from '@/hooks/useOnlineStatus';
import { Button, Card, Checkbox, Chip, DateInput, Fieldset, Input, LoadingState, Notice, QueryState, Select, Switch, Textarea, toast } from '@/components/ui';
import type { AttendanceSettings, Gym, PaymentMode, RolePermissions } from '@/types/domain';
import { ALL_PAYMENT_MODES, GSTIN_RE, gymQueryKey, gymUpdateInput, readSettings } from './gym-settings';

/* Shared ------------------------------------------------------------- */

function useSaveGym(what: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: GymUpdateInput) => api.settings.updateGym(input),
    meta: { silentError: true },
    onSuccess: (gym) => {
      qc.setQueryData(gymQueryKey, gym);
      void qc.invalidateQueries({ queryKey: gymQueryKey });
      toast.success(`${what} saved`, { description: 'The change has been recorded in the audit log.' });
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
      <h2 className="font-display text-lg font-bold text-fg">{title}</h2>
      {description && <p className="mb-4 text-sm text-muted">{description}</p>}
      {children}
    </Card>
  );
}

function SaveBar({ pending, dirty, error, onReset }: { pending: boolean; dirty: boolean; error: unknown; onReset: () => void }) {
  const online = useOnlineStatus();
  return (
    <div className="mt-4 space-y-3">
      {error ? <Notice tone="danger">{userMessageForError(error)}</Notice> : null}
      <div className="flex flex-wrap items-center gap-2">
        <Button type="submit" loading={pending} loadingText="Saving…" disabled={!online || !dirty}>Save changes</Button>
        {dirty && <Button type="button" variant="ghost" onClick={onReset} disabled={pending}>Discard changes</Button>}
        {!online && <span className="text-xs text-muted">You’re offline — nothing will be saved.</span>}
      </div>
    </div>
  );
}

const phoneRe = /^(\+91[\s-]?)?[6-9]\d{4}[\s-]?\d{5}$/;

/* Gym profile ------------------------------------------------------- */

const profileSchema = z.object({
  legal_name: z.string().trim().min(2, 'Enter the legal name').max(120),
  display_name: z.string().trim().min(2, 'Enter the display name').max(80),
  address_line1: z.string().trim().min(3, 'Enter the address').max(160),
  address_line2: z.string().trim().max(160),
  city: z.string().trim().min(2, 'Enter the city').max(60),
  state: z.string().trim().min(2, 'Enter the state').max(60),
  postal_code: z.string().trim().regex(/^\d{6}$/, 'Enter a 6-digit PIN code'),
  phone: z.string().trim().regex(phoneRe, 'Enter a valid Indian mobile number'),
  email: z.string().trim().email('Enter a valid email address'),
  support_phone: z.string().trim().refine((v) => v === '' || phoneRe.test(v), 'Enter a valid Indian mobile number'),
  support_email: z.string().trim().refine((v) => v === '' || z.string().email().safeParse(v).success, 'Enter a valid email address'),
});
type ProfileValues = z.infer<typeof profileSchema>;

export function GymProfileSection({ gym }: { gym: Gym }) {
  const s = readSettings(gym);
  const save = useSaveGym('Gym profile');
  const { register, handleSubmit, reset, formState: { errors, isDirty } } = useGymForm(profileSchema, gym, (g) => ({
    legal_name: g.legal_name, display_name: g.display_name, address_line1: g.address_line1, address_line2: g.address_line2 ?? '',
    city: g.city, state: g.state, postal_code: g.postal_code, phone: g.phone, email: g.email,
    support_phone: readSettings(g).support_phone ?? '', support_email: readSettings(g).support_email ?? '',
  }));
  return (
    <SectionCard title="Gym profile" description="Shown on invoices, receipts and messages.">
      <form noValidate onSubmit={handleSubmit((v: ProfileValues) => save.mutate(gymUpdateInput(gym, {
        legal_name: v.legal_name, display_name: v.display_name, address_line1: v.address_line1, address_line2: v.address_line2 || undefined,
        city: v.city, state: v.state, postal_code: v.postal_code, phone: v.phone, email: v.email,
      }, { support_phone: v.support_phone, support_email: v.support_email })))}>
        <div className="mb-4 flex items-center gap-4">
          <div className="flex size-16 items-center justify-center overflow-hidden rounded-2xl border border-line bg-surface-sunken">
            {gym.logo_url ? <img src={gym.logo_url} alt={`${gym.display_name} logo`} className="size-full object-contain" /> : <ImageOff aria-hidden className="size-6 text-muted" />}
          </div>
          <div className="text-sm">
            <p className="font-medium text-fg">Logo</p>
            <p className="text-muted">{gym.logo_url ? 'Used on invoices and receipts.' : 'No logo uploaded.'} Logo upload will be available once private file storage is connected.</p>
          </div>
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <Input label="Legal name" required hint="As registered; printed on invoices" {...register('legal_name')} error={errors.legal_name?.message} />
          <Input label="Display name" required {...register('display_name')} error={errors.display_name?.message} />
          <Input label="Address line 1" required {...register('address_line1')} error={errors.address_line1?.message} />
          <Input label="Address line 2" optional {...register('address_line2')} error={errors.address_line2?.message} />
          <Input label="City" required {...register('city')} error={errors.city?.message} />
          <Input label="State" required {...register('state')} error={errors.state?.message} />
          <Input label="PIN code" required inputMode="numeric" {...register('postal_code')} error={errors.postal_code?.message} />
          <Input label="Phone" required type="tel" inputMode="tel" {...register('phone')} error={errors.phone?.message} />
          <Input label="Email" required type="email" {...register('email')} error={errors.email?.message} />
          <div className="hidden sm:block" />
          <Input label="Support phone for members" optional type="tel" hint="Used in reminder messages" {...register('support_phone')} error={errors.support_phone?.message} />
          <Input label="Support email for members" optional type="email" {...register('support_email')} error={errors.support_email?.message} />
        </div>
        <p className="mt-3 text-xs text-muted">Country {gym.country} · Currency {gym.currency} · Time zone {gym.timezone}{s.member_id_prefix ? ` · Member ID prefix ${s.member_id_prefix}` : ''}</p>
        <SaveBar pending={save.isPending} dirty={isDirty} error={save.error} onReset={() => reset()} />
      </form>
    </SectionCard>
  );
}

/* Invoices, GST and payment modes ----------------------------------- */

const invoiceSchema = z
  .object({
    invoice_prefix: z.string().trim().regex(/^[A-Za-z0-9-]{1,10}$/, 'Use 1–10 letters, numbers or hyphens'),
    invoice_document_type: z.enum(['receipt', 'tax_invoice']),
    invoice_due_days: z.number({ message: 'Enter a number' }).int().min(0, 'Cannot be negative').max(60, 'At most 60 days'),
    gst_enabled: z.boolean(),
    gst_ca_confirmed: z.boolean(),
    gstin: z.string().trim(),
    gst_rate_percent: z.number({ message: 'Enter the rate' }).min(0).max(50, 'At most 50%'),
    payment_modes: z.array(z.enum(['cash', 'upi', 'card', 'bank_transfer', 'other'])).min(1, 'Keep at least one payment mode'),
  })
  .superRefine((v, ctx) => {
    if (v.gst_enabled) {
      if (!v.gst_ca_confirmed) ctx.addIssue({ code: 'custom', path: ['gst_ca_confirmed'], message: 'Confirm that your CA has approved GST registration and rate' });
      if (!GSTIN_RE.test(v.gstin.toUpperCase())) ctx.addIssue({ code: 'custom', path: ['gstin'], message: 'Enter the 15-character GSTIN from your registration certificate' });
      if (!(v.gst_rate_percent > 0)) ctx.addIssue({ code: 'custom', path: ['gst_rate_percent'], message: 'Enter the GST rate confirmed by your CA' });
    }
    if (v.invoice_document_type === 'tax_invoice' && !v.gst_enabled) {
      ctx.addIssue({ code: 'custom', path: ['invoice_document_type'], message: 'A tax invoice needs GST to be enabled and confirmed first' });
    }
  });
type InvoiceValues = z.infer<typeof invoiceSchema>;

export function InvoiceSection({ gym }: { gym: Gym }) {
  const save = useSaveGym('Invoice settings');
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
      payment_modes: s.payment_modes?.length ? s.payment_modes : ALL_PAYMENT_MODES.map((m) => m.value),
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
    <SectionCard title="Invoices, GST and payment modes" description="Invoice numbers are sequential per financial year (April–March) and are never reused.">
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
          <Input label="Invoice number prefix" required hint={`Next numbers look like ${(prefix || 'RG').toUpperCase()}/${fy}/0001`} {...register('invoice_prefix')} error={errors.invoice_prefix?.message} />
          <Input label="Financial year" value={`April–March (current: ${fy})`} readOnly disabled hint="Fixed to the Indian financial year" />
          <Select label="Document issued for payments" required {...register('invoice_document_type')} error={errors.invoice_document_type?.message}
            options={[{ value: 'receipt', label: 'Receipt / bill of supply (no GST)' }, { value: 'tax_invoice', label: 'GST tax invoice' }]} />
          <Input label="Payment due within (days of invoice)" type="number" required {...register('invoice_due_days', { valueAsNumber: true })} error={errors.invoice_due_days?.message} />
        </div>

        <Fieldset legend="GST" description="Off by default. Turn on only after your CA confirms GST registration, rate and invoice obligations." className="mt-6">
          <Switch label="Charge GST on invoices" description="Changes how new invoices are calculated. Existing invoices are not changed." {...register('gst_enabled', {
            onChange: (e: React.ChangeEvent<HTMLInputElement>) => { if (!e.target.checked) setValue('gst_ca_confirmed', false); },
          })} />
          {gstEnabled ? (
            <div className="mt-3 space-y-4 rounded-2xl border border-line p-4">
              <Checkbox required label="My CA has confirmed the GST registration, rate and invoice format" description="This app does not provide tax advice. Do not enter a GSTIN that has not been issued to this gym." {...register('gst_ca_confirmed')} error={errors.gst_ca_confirmed?.message} />
              <div className="grid gap-4 sm:grid-cols-2">
                <Input label="GSTIN" required autoComplete="off" spellCheck={false} className="uppercase" hint="15 characters, from the GST registration certificate" {...register('gstin')} error={errors.gstin?.message} />
                <Input label="GST rate (%)" required type="number" step="0.01" inputMode="decimal" {...register('gst_rate_percent', { valueAsNumber: true })} error={errors.gst_rate_percent?.message} />
              </div>
            </div>
          ) : (
            <p className="mt-2 text-sm text-muted">GST is off. Invoices show no GSTIN and no tax amount.</p>
          )}
        </Fieldset>

        <Fieldset legend="Payment modes accepted" description="Only these appear when recording a payment." className="mt-6">
          <div className="grid gap-1 sm:grid-cols-3">
            {ALL_PAYMENT_MODES.map((m) => (
              <Checkbox key={m.value} label={m.label} checked={modes.includes(m.value)} onChange={(e) => toggleMode(m.value, e.target.checked)} />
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
const optionalTime = z.string().refine((v) => v === '' || timeRe.test(v), 'Choose a time');
const attendanceSchema = z
  .object({
    shift_start: z.string().regex(timeRe, 'Choose a time'),
    late_after: z.string().regex(timeRe, 'Choose a time'),
    half_day_hours: z.number({ message: 'Enter hours' }).min(1, 'At least 1 hour').max(12, 'At most 12 hours'),
    weekly_off_day: z.number().int().min(-1).max(6),
    split_shifts_enabled: z.boolean(),
    second_shift_start: optionalTime,
    second_shift_late_after: optionalTime,
  })
  .refine((v) => v.late_after >= v.shift_start, { message: 'Late mark must be at or after shift start', path: ['late_after'] })
  .refine((v) => !v.split_shifts_enabled || v.second_shift_start !== '', { message: 'Choose when the second shift starts', path: ['second_shift_start'] })
  .refine((v) => !v.split_shifts_enabled || !v.second_shift_start || v.second_shift_start > v.late_after, { message: 'Second shift must start after the first shift’s late mark', path: ['second_shift_start'] })
  .refine((v) => !v.split_shifts_enabled || !v.second_shift_late_after || v.second_shift_late_after >= v.second_shift_start, { message: 'Late mark must be at or after the second shift start', path: ['second_shift_late_after'] });
type AttendanceValues = z.infer<typeof attendanceSchema>;

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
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
  return (
    <SectionCard title="Staff attendance policy" description="Used to mark Late and Half day automatically. Corrections always need a reason and keep the original entry.">
      <QueryState query={settings} loading={<LoadingState variant="detail" label="Loading attendance policy" />}>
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
      toast.success('Attendance policy saved', { description: 'The change has been recorded in the audit log.' });
    },
  });
  return (
    <form noValidate onSubmit={handleSubmit((v) => save.mutate(v))}>
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        <DateInput type="time" label="Shift starts (IST)" required {...register('shift_start')} error={errors.shift_start?.message} />
        <DateInput type="time" label="Mark late after (IST)" required {...register('late_after')} error={errors.late_after?.message} />
        <Input label="Half day if fewer than (hours)" type="number" step="0.5" required {...register('half_day_hours', { valueAsNumber: true })} error={errors.half_day_hours?.message} />
        <Select label="Weekly off" required {...register('weekly_off_day', { valueAsNumber: true })} error={errors.weekly_off_day?.message}
          options={[{ value: '-1', label: 'No fixed weekly off' }, ...WEEKDAYS.map((d, i) => ({ value: String(i), label: d }))]} />
      </div>
      <div className="mt-4">
        <Switch label="Allow split shifts" description="Lets staff check in twice a day (for example morning and evening batches)." {...register('split_shifts_enabled')} />
      </div>
      {split && (
        <div className="mt-4 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          <DateInput type="time" label="Second shift starts (IST)" required {...register('second_shift_start')} error={errors.second_shift_start?.message} />
          <DateInput type="time" label="Second shift late after (IST)" optional {...register('second_shift_late_after')} error={errors.second_shift_late_after?.message} />
        </div>
      )}
      <SaveBar pending={save.isPending} dirty={isDirty} error={save.error} onReset={() => reset()} />
    </form>
  );
}

/* Reminders, membership and session --------------------------------- */

const operationsSchema = z.object({
  reminder_send_time: z.string().regex(timeRe, 'Choose a time'),
  expiring_soon_days: z.number({ message: 'Enter days' }).int().min(1, 'At least 1 day').max(60, 'At most 60 days'),
  inactivity_timeout_minutes: z.number({ message: 'Enter minutes' }).int().min(5, 'At least 5 minutes').max(60, 'At most 60 minutes'),
});
type OperationsValues = z.infer<typeof operationsSchema>;

export function OperationsSection({ gym }: { gym: Gym }) {
  const save = useSaveGym('Reminder and session settings');
  const { register, handleSubmit, reset, formState: { errors, isDirty } } = useGymForm(operationsSchema, gym, (g) => {
    const s = readSettings(g);
    return {
      reminder_send_time: s.reminder_send_time ?? s.reminder_policy?.reminder_send_time ?? '10:00',
      expiring_soon_days: s.expiring_soon_days ?? 7,
      inactivity_timeout_minutes: s.inactivity_timeout_minutes ?? 15,
    };
  });
  return (
    <SectionCard title="Reminders and sessions" description="Detailed reminder timings and templates are in the Reminder centre.">
      <form noValidate onSubmit={handleSubmit((v: OperationsValues) => save.mutate(gymUpdateInput(gym, {}, {
        ...v,
        reminder_policy: { ...(readSettings(gym).reminder_policy ?? { overdue_repeat_days: 3, overdue_max_reminders: 3, overdue_stop: 'paid_or_max', max_delivery_attempts: 3 }), reminder_send_time: v.reminder_send_time },
      })))}>
        <div className="grid gap-4 sm:grid-cols-3">
          <DateInput type="time" label="Daily reminder send time (IST)" required {...register('reminder_send_time')} error={errors.reminder_send_time?.message} />
          <Input label="“Expiring soon” window (days)" type="number" required {...register('expiring_soon_days', { valueAsNumber: true })} error={errors.expiring_soon_days?.message} />
          <Input label="Admin auto sign-out after (minutes)" type="number" required hint="Inactive admin sessions are signed out" {...register('inactivity_timeout_minutes', { valueAsNumber: true })} error={errors.inactivity_timeout_minutes?.message} />
        </div>
        <SaveBar pending={save.isPending} dirty={isDirty} error={save.error} onReset={() => reset()} />
      </form>
    </SectionCard>
  );
}

/* Privacy ------------------------------------------------------------ */

const privacySchema = z.object({
  privacy_notice_text: z.string().trim().min(50, 'The notice should explain what is collected, why, who it is shared with and how to contact you').max(5000),
  privacy_notice_version: z.string().trim().regex(/^[0-9A-Za-z.-]{1,20}$/, 'Use a short version like 1.0 or 2026-12'),
  retention_notes: z.string().trim().max(2000),
  health_access_note: z.string().trim().max(500),
});
type PrivacyValues = z.infer<typeof privacySchema>;

export function PrivacySection({ gym }: { gym: Gym }) {
  const save = useSaveGym('Privacy settings');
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
      setError('privacy_notice_version', { message: 'You changed the notice text — give it a new version so consents can be traced to the wording shown' });
      return;
    }
    save.mutate(gymUpdateInput(gym, {}, v));
  }

  return (
    <SectionCard title="Privacy notice and retention" description="Shown at registration. Members’ acknowledgements are stored with the notice version they saw.">
      <form noValidate onSubmit={handleSubmit(submit)}>
        <div className="grid gap-4">
          <Textarea label="Privacy notice" required rows={8} hint="Plain language: data collected, purposes, service providers (messaging, email, hosting), privacy contact and retention approach." {...register('privacy_notice_text')} error={errors.privacy_notice_text?.message} />
          <div className="grid gap-4 sm:grid-cols-3">
            <Input label="Notice version" required {...register('privacy_notice_version')} error={errors.privacy_notice_version?.message} hint={textChanged ? 'Text changed — update the version' : undefined} />
          </div>
          <Textarea label="Retention notes" optional rows={4} hint="How long member, payment and health records are kept, as advised by your CA / legal adviser." {...register('retention_notes')} error={errors.retention_notes?.message} />
          <Textarea label="Health information access note" optional rows={2} hint="Shown to staff on restricted health screens." {...register('health_access_note')} error={errors.health_access_note?.message} />
        </div>
        <Notice tone="info" className="mt-4">This is not legal advice. Review the notice against the Digital Personal Data Protection Act, 2023 and Rules with your adviser before launch.</Notice>
        <SaveBar pending={save.isPending} dirty={isDirty} error={save.error} onReset={() => reset()} />
      </form>
    </SectionCard>
  );
}

/* Roles, backups ----------------------------------------------------- */

const PERMISSION_LABELS: Array<{ key: keyof RolePermissions; label: string }> = [
  { key: 'health_access', label: 'View health declarations' },
  { key: 'export_reports', label: 'Export reports' },
  { key: 'manage_payments', label: 'Record payments' },
  { key: 'reverse_payments', label: 'Reverse payments / cancel invoices' },
  { key: 'manage_staff', label: 'Manage staff' },
  { key: 'manage_settings', label: 'Change settings' },
  { key: 'manage_roles', label: 'Manage roles' },
  { key: 'manage_coupons', label: 'Manage discount coupons' },
  { key: 'send_whatsapp', label: 'Send WhatsApp messages from the gym’s number' },
  { key: 'import_data', label: 'Import existing data (CSV / manual entry)' },
  { key: 'verify_upi_payments', label: 'Verify UPI payments (administrators only; checked against the gym’s UPI account)' },
];

const ROLES: Array<{ role: 'admin' | 'staff' | 'member'; perms: RolePermissions; summary: string }> = [
  { role: 'admin', perms: ADMIN_PERMISSIONS, summary: 'Full access, including finance, health (restricted) and settings.' },
  { role: 'staff', perms: STAFF_PERMISSIONS, summary: 'Register and look up members, own attendance, follow-up tasks. No finance or health by default.' },
  { role: 'member', perms: MEMBER_PERMISSIONS, summary: 'Own membership, payments, invoices, profile and health declaration only.' },
];

export function RolesSection() {
  return (
    <SectionCard title="Roles and permissions" description="Permissions are enforced on the server for every request, not only in the app.">
      <div className="overflow-x-auto rounded-xl border border-line">
        <table className="w-full text-left text-sm">
          <caption className="sr-only">Default permissions by role</caption>
          <thead className="bg-surface-sunken text-xs text-muted">
            <tr><th scope="col" className="p-3">Permission</th>{ROLES.map((r) => <th key={r.role} scope="col" className="p-3 text-center">{ROLE_LABEL[r.role]}</th>)}</tr>
          </thead>
          <tbody className="divide-y divide-line">
            {PERMISSION_LABELS.map((p) => (
              <tr key={p.key}>
                <th scope="row" className="p-3 font-medium text-fg">{p.label}</th>
                {ROLES.map((r) => (
                  <td key={r.role} className="p-3 text-center">
                    {r.perms[p.key]
                      ? <span className="inline-flex items-center gap-1 text-positive-fg"><CheckCircle2 aria-hidden className="size-4" /><span className="sr-only">Allowed</span></span>
                      : <span className="inline-flex items-center gap-1 text-subtle"><Minus aria-hidden className="size-4" /><span className="sr-only">Not allowed</span></span>}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <ul className="mt-3 space-y-1 text-sm text-muted">
        {ROLES.map((r) => <li key={r.role}><span className="font-medium text-fg">{ROLE_LABEL[r.role]}:</span> {r.summary}</li>)}
      </ul>
      <p className="mt-3 text-xs text-muted">These are the default role permissions. Any change to a person’s role or permissions is recorded in the audit log.</p>
    </SectionCard>
  );
}

export function BackupSection() {
  return (
    <SectionCard title="Backups and data safety">
      <div className="flex items-start gap-3 text-sm">
        <DatabaseBackup aria-hidden className="mt-0.5 size-5 shrink-0 text-muted" />
        <div className="space-y-2 text-muted">
          <p>Your data is stored in a managed Postgres database with automatic daily backups by the hosting provider. Backup status and restore points are viewed in the hosting dashboard by your developer; they are not shown in the app.</p>
          <ul className="list-disc space-y-1 pl-5">
            <li>Invoices and member photos are kept in private storage and opened through short-lived links.</li>
            <li>Ask your developer to test a restore at least once before launch and after major changes.</li>
            <li>Downloaded report files are outside these backups — store them securely.</li>
          </ul>
          <div className="flex flex-wrap gap-2 pt-1"><Chip tone="info"><Building2 aria-hidden className="size-3" />Managed hosting</Chip><Chip>Status: see hosting dashboard</Chip></div>
        </div>
      </div>
    </SectionCard>
  );
}
