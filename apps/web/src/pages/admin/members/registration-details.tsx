import type React from 'react';
import { Controller, useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { ShieldCheck } from 'lucide-react';
import { memberFormSchema } from '@/lib/validation';
import { gymToday } from '@/lib/dates';
import { Button, Card, Checkbox, DateInput, Fieldset, Input, Notice, RadioGroup, Select, Switch, Textarea } from '@/components/ui';
import { passwordProblem } from '@/lib/login-id';
import { CONSENT_WORDING_VERSION, PRIVACY_NOTICE_VERSION } from './shared';
import { LoginPasswordField, loginIdForPhone, PASSWORD_HINT } from '../ops/LoginCredentials';

/* ------------------------------------------------------------------ */
/* Step 2 — member details + emergency contact                         */
/* ------------------------------------------------------------------ */

export const detailsSchema = memberFormSchema
  .omit({ create_login: true, allow_duplicate: true })
  .superRefine((values, ctx) => {
    if (values.date_of_birth && values.date_of_birth > gymToday()) {
      ctx.addIssue({ code: 'custom', path: ['date_of_birth'], message: 'Date of birth cannot be in the future' });
    }
    if (values.joined_on > gymToday()) {
      ctx.addIssue({ code: 'custom', path: ['joined_on'], message: 'Joining date cannot be in the future' });
    }
    if (values.preferred_channel === 'email' && !values.email) {
      ctx.addIssue({ code: 'custom', path: ['email'], message: 'Add an email address to use email as the preferred channel' });
    }
  });
export type DetailsValues = z.infer<typeof detailsSchema>;

const CHANNEL_OPTIONS = [
  { value: 'whatsapp', label: 'WhatsApp' },
  { value: 'email', label: 'Email' },
  { value: 'sms', label: 'SMS' },
  { value: 'none', label: 'No automated messages' },
];

export function DetailsStep({
  defaults,
  onBack,
  onSubmit,
  checking,
}: {
  defaults: Partial<DetailsValues>;
  onBack: () => void;
  onSubmit: (values: DetailsValues) => void;
  checking?: boolean;
}) {
  const {
    register,
    handleSubmit,
    formState: { errors },
  } = useForm<DetailsValues>({
    resolver: zodResolver(detailsSchema),
    defaultValues: {
      full_name: '',
      phone: '',
      email: '',
      date_of_birth: '',
      address: '',
      emergency_contact_name: '',
      emergency_contact_phone: '',
      joined_on: gymToday(),
      preferred_channel: 'whatsapp',
      notes: '',
      ...defaults,
    },
  });

  return (
    <form noValidate onSubmit={handleSubmit(onSubmit)} className="space-y-5">
      <Card as="section" aria-labelledby="details-title">
        <h2 id="details-title" className="font-display text-lg font-semibold">Member details</h2>
        <p className="mt-1 text-sm text-muted">Fields marked * are required. Collect only what the member is comfortable sharing.</p>
        <div className="mt-4 grid gap-4 sm:grid-cols-2">
          <Input label="Full name" required autoComplete="off" {...register('full_name')} error={errors.full_name?.message} />
          <Input label="Mobile number" required type="tel" inputMode="numeric" className="tabular" hint="Changing this number repeats the duplicate check" {...register('phone')} error={errors.phone?.message} />
          <Input label="Email" optional type="email" autoComplete="off" hint="Needed for email receipts" {...register('email')} error={errors.email?.message} />
          <DateInput label="Date of birth" optional max={gymToday()} {...register('date_of_birth')} error={errors.date_of_birth?.message} />
          <Textarea label="Address" optional rows={2} containerClassName="sm:col-span-2" {...register('address')} error={errors.address?.message} />
          <DateInput label="Joining date" required max={gymToday()} {...register('joined_on')} error={errors.joined_on?.message} />
          <Select label="Preferred contact channel" required options={CHANNEL_OPTIONS} {...register('preferred_channel')} error={errors.preferred_channel?.message} />
        </div>
      </Card>

      <Card as="section">
        <Fieldset legend="Emergency contact" description="Who should the gym contact in an emergency?">
          <div className="grid gap-4 sm:grid-cols-2">
            <Input label="Contact name" required {...register('emergency_contact_name')} error={errors.emergency_contact_name?.message} />
            <Input label="Contact mobile" required type="tel" inputMode="numeric" className="tabular" {...register('emergency_contact_phone')} error={errors.emergency_contact_phone?.message} />
          </div>
        </Fieldset>
      </Card>

      <Card as="section">
        <Textarea label="Internal note" optional rows={2} hint="Visible to admins only. Do not record health information here." {...register('notes')} error={errors.notes?.message} />
      </Card>

      <div className="flex flex-wrap justify-between gap-3">
        <Button variant="ghost" onClick={onBack}>Back</Button>
        <Button type="submit" loading={checking} loadingText="Checking…">Continue to privacy notice</Button>
      </div>
    </form>
  );
}

/* ------------------------------------------------------------------ */
/* Step 3 — privacy notice + consent capture                           */
/* ------------------------------------------------------------------ */

const consentSchema = z
  .object({
    privacy_acknowledged: z.boolean().refine((v) => v, 'The member must acknowledge the privacy notice to continue'),
    whatsapp_enabled: z.boolean(),
    email_enabled: z.boolean(),
    service_updates: z.boolean(),
    payment_reminders: z.boolean(),
    rejoining_marketing: z.boolean(),
    create_login: z.boolean(),
    /**
     * Member app password (owner decision 2026-12-05): by default their mobile number; a custom one is optional.
     * Members sign in with their full name + this password.
     */
    login_password_mode: z.enum(['mobile', 'custom']),
    login_password: z.string(),
  })
  .superRefine((values, ctx) => {
    if (!values.create_login || values.login_password_mode !== 'custom') return;
    const problem = passwordProblem(values.login_password);
    if (problem) ctx.addIssue({ code: 'custom', path: ['login_password'], message: problem });
  });
export type ConsentValues = z.infer<typeof consentSchema>;

export function PrivacyConsentStep({
  gymName,
  hasEmail,
  phone,
  defaults,
  onBack,
  onSubmit,
  saving,
  error,
}: {
  gymName: string;
  hasEmail: boolean;
  /** Member's mobile number: their member app login ID. */
  phone: string;
  defaults?: Partial<ConsentValues>;
  onBack: () => void;
  onSubmit: (values: ConsentValues) => void;
  saving: boolean;
  error?: React.ReactNode;
}) {
  const {
    register,
    handleSubmit,
    watch,
    control,
    formState: { errors },
  } = useForm<ConsentValues>({
    resolver: zodResolver(consentSchema),
    defaultValues: {
      privacy_acknowledged: false,
      // Optional communication consent is OFF until the member clearly agrees (no pre-ticked boxes).
      whatsapp_enabled: false,
      email_enabled: false,
      service_updates: false,
      payment_reminders: false,
      rejoining_marketing: false,
      create_login: false,
      login_password_mode: 'mobile',
      login_password: '',
      ...defaults,
    },
  });
  const anyChannel = watch('whatsapp_enabled') || watch('email_enabled');
  const createLogin = watch('create_login');
  const passwordMode = watch('login_password_mode');

  return (
    <form noValidate onSubmit={handleSubmit(onSubmit)} className="space-y-5">
      <Card as="section" aria-labelledby="privacy-title">
        <div className="flex items-start gap-3">
          <ShieldCheck aria-hidden className="mt-0.5 size-6 shrink-0 text-info-fg" />
          <div className="min-w-0">
            <h2 id="privacy-title" className="font-display text-lg font-semibold">Privacy notice</h2>
            <p className="text-xs tabular text-muted">Wording version {PRIVACY_NOTICE_VERSION}</p>
          </div>
        </div>
        <div className="mt-4 space-y-3 rounded-2xl bg-surface-sunken p-4 text-sm leading-relaxed text-fg">
          <p>Please read this notice to the member, or let them read it, before continuing.</p>
          <p><strong>What we collect.</strong> {gymName} records your name, mobile number, emergency contact, membership, payment and invoice details, and anything optional you choose to share, such as email, date of birth and address.</p>
          <p><strong>Why.</strong> To manage your membership, issue invoices and receipts, contact you about your membership and keep you safe while training.</p>
          <p><strong>Who can see it.</strong> The gym owner and authorised staff, only as needed for their work. Health information is visible only to the owner and specifically authorised staff, and every view is logged.</p>
          <p><strong>Your choices.</strong> Messages beyond essential service information are optional. You can change your choices, ask for a copy of your data, ask for a correction, or ask for deletion where the law allows, by speaking to the front desk or using the member app.</p>
          <p><strong>Retention.</strong> Financial records are kept as required by law. Other information is kept only while it is needed.</p>
        </div>
        <Checkbox
          className="mt-4"
          required
          label="The member has read or been read this privacy notice and acknowledges it"
          {...register('privacy_acknowledged')}
          error={errors.privacy_acknowledged?.message}
        />
      </Card>

      <Card as="section">
        <Fieldset
          legend="Communication choices"
          description={`Ask the member and switch on only what they clearly agree to. Wording version ${CONSENT_WORDING_VERSION}.`}
        >
          <div className="grid gap-x-6 sm:grid-cols-2">
            <div>
              <p className="mt-1 text-xs font-semibold uppercase tracking-wide text-muted">Channels</p>
              <Switch label="WhatsApp" description="Messages to the registered mobile number" {...register('whatsapp_enabled')} />
              <Switch label="Email" description={hasEmail ? 'Messages to the email address provided' : 'Add an email address in the previous step to enable'} disabled={!hasEmail} {...register('email_enabled')} />
            </div>
            <div>
              <p className="mt-1 text-xs font-semibold uppercase tracking-wide text-muted">Message types</p>
              <Switch label="Service updates and receipts" description="Invoices, receipts and renewal confirmations" {...register('service_updates')} />
              <Switch label="Payment and expiry reminders" description="Before and after the fee due date" {...register('payment_reminders')} />
              <Switch label="Rejoining offers" description="Optional promotional messages after membership ends" {...register('rejoining_marketing')} />
            </div>
          </div>
          {!anyChannel && (
            <Notice tone="info">With no channel switched on, the member will not receive automated reminders. Staff can still follow up in person.</Notice>
          )}
        </Fieldset>
      </Card>

      <Card as="section">
        <Fieldset legend="Member app access" description="Optional. The member can view their membership, payments and invoices.">
          <Checkbox
            label="Create a member app login"
            description={<>The member signs in with their full name and a password: by default their mobile number (<span className="tabular">{loginIdForPhone(phone)}</span>). They can change it after signing in.</>}
            {...register('create_login')}
          />
          {!createLogin && (
            <p className="mt-2 text-xs text-muted">Not needed in most cases: the member can just sign in with their full name and mobile number, and the login is created automatically.</p>
          )}
          {createLogin && (
            <div className="mt-3 space-y-3">
              <Controller
                control={control}
                name="login_password_mode"
                render={({ field }) => (
                  <RadioGroup
                    name="login_password_mode"
                    label="Member app password"
                    value={field.value}
                    onChange={field.onChange}
                    options={[
                      { value: 'mobile', label: 'Use their mobile number as password (recommended)', description: <span className="tabular">{loginIdForPhone(phone)}</span> },
                      { value: 'custom', label: 'Set a custom password', description: PASSWORD_HINT },
                    ]}
                  />
                )}
              />
              {passwordMode === 'custom' && (
                <Controller
                  control={control}
                  name="login_password"
                  render={({ field }) => (
                    <LoginPasswordField label="Custom password" value={field.value} onChange={field.onChange} error={errors.login_password?.message} />
                  )}
                />
              )}
            </div>
          )}
        </Fieldset>
      </Card>

      {error}

      <Notice tone="info">Continuing creates the member record with status “Enquiry”. The status changes once a membership is assigned.</Notice>

      <div className="flex flex-wrap justify-between gap-3">
        <Button variant="ghost" onClick={onBack} disabled={saving}>Back</Button>
        <Button type="submit" loading={saving} loadingText="Creating member…">Create member and continue</Button>
      </div>
    </form>
  );
}
