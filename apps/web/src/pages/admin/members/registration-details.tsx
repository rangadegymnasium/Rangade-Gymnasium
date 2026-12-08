import type React from 'react';
import { Controller, useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { ShieldCheck } from 'lucide-react';
import { memberFormSchema } from '@/lib/validation';
import { gymToday } from '@/lib/dates';
import { Button, Card, Checkbox, DateInput, Fieldset, Input, Notice, RadioGroup, Select, Switch, Textarea } from '@/components/ui';
import { passwordProblem } from '@/lib/login-id';
import { T, translate, useT } from '@/lib/i18n';
import { CONSENT_WORDING_VERSION, PRIVACY_NOTICE_VERSION } from './shared';
import { LoginPasswordField, loginIdForPhone, passwordHint } from '../ops/LoginCredentials';

/* ------------------------------------------------------------------ */
/* Step 2 — member details + emergency contact                         */
/* ------------------------------------------------------------------ */

export const detailsSchema = memberFormSchema
  .omit({ create_login: true, allow_duplicate: true })
  .superRefine((values, ctx) => {
    if (values.date_of_birth && values.date_of_birth > gymToday()) {
      ctx.addIssue({ code: 'custom', path: ['date_of_birth'], message: translate('adminMembers.profileForm.dobFuture') });
    }
    if (values.joined_on > gymToday()) {
      ctx.addIssue({ code: 'custom', path: ['joined_on'], message: translate('adminMembers.profileForm.joinedFuture') });
    }
    if (values.preferred_channel === 'email' && !values.email) {
      ctx.addIssue({ code: 'custom', path: ['email'], message: translate('adminMembers.profileForm.emailForChannel') });
    }
  });
export type DetailsValues = z.infer<typeof detailsSchema>;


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
  const t = useT();
  const channelOptions = [
    { value: 'whatsapp', label: 'WhatsApp' },
    { value: 'email', label: t('adminMembers.profileForm.email') },
    { value: 'sms', label: 'SMS' },
    { value: 'none', label: t('adminMembers.profileForm.channelNone') },
  ];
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
        <h2 id="details-title" className="font-display text-[1.25rem] font-medium leading-tight">{t('adminMembers.details.title')}</h2>
        <p className="mt-1 text-sm text-muted">{t('adminMembers.details.description')}</p>
        <div className="mt-4 grid gap-4 sm:grid-cols-2">
          <Input label={t('adminMembers.profileForm.fullName')} required autoComplete="off" {...register('full_name')} error={errors.full_name?.message} />
          <Input label={t('adminMembers.profileForm.mobile')} required type="tel" inputMode="numeric" className="tabular" hint={t('adminMembers.details.mobileHint')} {...register('phone')} error={errors.phone?.message} />
          <Input label={t('adminMembers.profileForm.email')} optional type="email" autoComplete="off" hint={t('adminMembers.details.emailHint')} {...register('email')} error={errors.email?.message} />
          <DateInput label={t('adminMembers.profileForm.dateOfBirth')} optional max={gymToday()} {...register('date_of_birth')} error={errors.date_of_birth?.message} />
          <Textarea label={t('adminMembers.profileForm.address')} optional rows={2} containerClassName="sm:col-span-2" {...register('address')} error={errors.address?.message} />
          <DateInput label={t('adminMembers.profileForm.joiningDate')} required max={gymToday()} {...register('joined_on')} error={errors.joined_on?.message} />
          <Select label={t('adminMembers.profileForm.channel')} required options={channelOptions} {...register('preferred_channel')} error={errors.preferred_channel?.message} />
        </div>
      </Card>

      <Card as="section">
        <Fieldset legend={t('adminMembers.details.emergencyLegend')} description={t('adminMembers.details.emergencyDescription')}>
          <div className="grid gap-4 sm:grid-cols-2">
            <Input label={t('adminMembers.profileForm.contactName')} required {...register('emergency_contact_name')} error={errors.emergency_contact_name?.message} />
            <Input label={t('adminMembers.profileForm.contactMobile')} required type="tel" inputMode="numeric" className="tabular" {...register('emergency_contact_phone')} error={errors.emergency_contact_phone?.message} />
          </div>
        </Fieldset>
      </Card>

      <Card as="section">
        <Textarea label={t('adminMembers.profileForm.internalNote')} optional rows={2} hint={t('adminMembers.details.noteHint')} {...register('notes')} error={errors.notes?.message} />
      </Card>

      <div className="flex flex-wrap justify-between gap-3">
        <Button variant="ghost" onClick={onBack}>{t('common.back')}</Button>
        <Button type="submit" loading={checking} loadingText={t('adminMembers.details.checking')}>{t('adminMembers.details.continue')}</Button>
      </div>
    </form>
  );
}

/* ------------------------------------------------------------------ */
/* Step 3 — privacy notice + consent capture                           */
/* ------------------------------------------------------------------ */

const consentSchema = z
  .object({
    privacy_acknowledged: z.boolean().refine((v) => v, { error: () => translate('adminMembers.consent.acknowledgeRequired') }),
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
  const t = useT();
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
            <h2 id="privacy-title" className="font-display text-[1.25rem] font-medium leading-tight">{t('adminMembers.consent.privacyTitle')}</h2>
            <p className="text-xs tabular text-muted">{t('adminMembers.consent.wordingVersion', { version: PRIVACY_NOTICE_VERSION })}</p>
          </div>
        </div>
        <div className="mt-4 space-y-3 rounded-2xl bg-surface-sunken p-4 text-sm leading-relaxed text-fg">
          <p>{t('adminMembers.consent.readIntro')}</p>
          <p><strong>{t('adminMembers.consent.collectTitle')}</strong> {t('adminMembers.consent.collectBody', { gym: gymName })}</p>
          <p><strong>{t('adminMembers.consent.whyTitle')}</strong> {t('adminMembers.consent.whyBody')}</p>
          <p><strong>{t('adminMembers.consent.whoTitle')}</strong> {t('adminMembers.consent.whoBody')}</p>
          <p><strong>{t('adminMembers.consent.choicesTitle')}</strong> {t('adminMembers.consent.choicesBody')}</p>
          <p><strong>{t('adminMembers.consent.retentionTitle')}</strong> {t('adminMembers.consent.retentionBody')}</p>
        </div>
        <Checkbox
          className="mt-4"
          required
          label={t('adminMembers.consent.acknowledge')}
          {...register('privacy_acknowledged')}
          error={errors.privacy_acknowledged?.message}
        />
      </Card>

      <Card as="section">
        <Fieldset
          legend={t('adminMembers.consent.choicesLegend')}
          description={t('adminMembers.consent.choicesDescription', { version: CONSENT_WORDING_VERSION })}
        >
          <div className="grid gap-x-6 sm:grid-cols-2">
            <div>
              <p className="mt-1 text-xs font-semibold uppercase tracking-wide text-muted">{t('adminMembers.consent.channels')}</p>
              <Switch label="WhatsApp" description={t('adminMembers.consent.whatsappHint')} {...register('whatsapp_enabled')} />
              <Switch label={t('adminMembers.consent.email')} description={hasEmail ? t('adminMembers.consent.emailHint') : t('adminMembers.consent.emailMissing')} disabled={!hasEmail} {...register('email_enabled')} />
            </div>
            <div>
              <p className="mt-1 text-xs font-semibold uppercase tracking-wide text-muted">{t('adminMembers.consent.messageTypes')}</p>
              <Switch label={t('adminMembers.comms.serviceUpdates')} description={t('adminMembers.consent.serviceUpdatesHint')} {...register('service_updates')} />
              <Switch label={t('adminMembers.comms.paymentReminders')} description={t('adminMembers.consent.remindersHint')} {...register('payment_reminders')} />
              <Switch label={t('adminMembers.comms.rejoiningOffers')} description={t('adminMembers.consent.rejoiningHint')} {...register('rejoining_marketing')} />
            </div>
          </div>
          {!anyChannel && (
            <Notice tone="info">{t('adminMembers.consent.noChannel')}</Notice>
          )}
        </Fieldset>
      </Card>

      <Card as="section">
        <Fieldset legend={t('adminMembers.consent.appLegend')} description={t('adminMembers.consent.appDescription')}>
          <Checkbox
            label={t('adminMembers.consent.createLogin')}
            description={<T k="adminMembers.consent.createLoginHint" values={{ mobile: <span className="tabular">{loginIdForPhone(phone)}</span> }} />}
            {...register('create_login')}
          />
          {!createLogin && (
            <p className="mt-2 text-xs text-muted">{t('adminMembers.consent.loginNotNeeded')}</p>
          )}
          {createLogin && (
            <div className="mt-3 space-y-3">
              <Controller
                control={control}
                name="login_password_mode"
                render={({ field }) => (
                  <RadioGroup
                    name="login_password_mode"
                    label={t('adminMembers.consent.passwordLabel')}
                    value={field.value}
                    onChange={field.onChange}
                    options={[
                      { value: 'mobile', label: t('adminMembers.consent.useMobile'), description: <span className="tabular">{loginIdForPhone(phone)}</span> },
                      { value: 'custom', label: t('adminMembers.consent.customPassword'), description: passwordHint() },
                    ]}
                  />
                )}
              />
              {passwordMode === 'custom' && (
                <Controller
                  control={control}
                  name="login_password"
                  render={({ field }) => (
                    <LoginPasswordField label={t('adminMembers.consent.customPasswordLabel')} value={field.value} onChange={field.onChange} error={errors.login_password?.message} />
                  )}
                />
              )}
            </div>
          )}
        </Fieldset>
      </Card>

      {error}

      <Notice tone="info">{t('adminMembers.consent.enquiryNotice')}</Notice>

      <div className="flex flex-wrap justify-between gap-3">
        <Button variant="ghost" onClick={onBack} disabled={saving}>{t('common.back')}</Button>
        <Button type="submit" loading={saving} loadingText={t('adminMembers.consent.creating')}>{t('adminMembers.consent.submit')}</Button>
      </div>
    </form>
  );
}
