import type React from 'react';
import { useEffect, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { BadgeCheck, Camera, ChevronRight, FileLock2, HeartPulse, KeyRound, LogOut, PauseCircle, PencilLine, ShieldCheck } from 'lucide-react';
import { useAuth } from '@/app/auth-context';
import { api } from '@/lib/api/client';
import { userMessageForError } from '@/lib/api/errors';
import { formatDate, gymToday, daysBetween } from '@/lib/dates';
import { T, translate, useT, type TKey } from '@/lib/i18n';
import { displayPhone, preferredChannelLabel } from '@/lib/phone';
import { memberProfileSchema } from '@/lib/validation';
import { useSingleFlight } from '@/hooks/useSingleFlight';
import { displayLoginId } from '@/lib/login-id';
import { ChangePasswordForm } from '@/pages/auth/password';
import {
  Avatar,
  Button,
  Card,
  ConfirmDialog,
  EmptyState,
  ErrorState,
  Input,
  Notice,
  PageHeader,
  RadioGroup,
  SectionHeader,
  Sheet,
  Skeleton,
  StatusChip,
  Switch,
  Textarea,
  cn,
  toast,
} from '@/components/ui';
import type { Member, NotificationPreferences, PrivacyRequestType } from '@/types/domain';
import type { NotificationPreferenceInput } from '@/lib/api/types';
import { AppUpdateRow } from '@/components/app-update-row';
import { LanguageSection } from '@/components/language-picker';
import { MyPhotoDialog } from '@/components/photo-dialogs';
import { glowCta, memberKeys, usePortalSummary } from './shared';

type ProfileValues = z.infer<typeof memberProfileSchema>;

/** Email can only be the preferred channel when an email address is saved with it. */
export const contactFormSchema = memberProfileSchema.superRefine((v, ctx) => {
  if (v.preferred_channel === 'email' && !v.email?.trim()) {
    ctx.addIssue({ code: 'custom', path: ['email'], message: translate('member.profile.emailNeeded') });
  }
});

export default function MemberProfile() {
  const t = useT();
  const summary = usePortalSummary();
  const header = <PageHeader title={t('member.profile.title')} description={t('member.profile.description')} />;

  if (summary.isPending) {
    return (
      <>
        {header}
        <div role="status" aria-label={t('member.profile.loading')} className="space-y-4">
          <Skeleton className="h-40 rounded-[28px]" />
          <Skeleton className="h-80 rounded-[28px]" />
        </div>
      </>
    );
  }
  if (summary.isError) {
    return (
      <>
        {header}
        <ErrorState error={summary.error} title={t('member.profile.loadError')} onRetry={() => void summary.refetch()} retrying={summary.isRefetching} />
      </>
    );
  }

  const { member, preferences } = summary.data;
  return (
    <>
    <ScrollToHash />
    <div className="space-y-7">
      {header}
      {/* lg+: details and contact form on the left, messages and privacy on the right. */}
      <div className="space-y-7 lg:grid lg:grid-cols-2 lg:items-start lg:gap-6 lg:space-y-0">
        <div className="min-w-0 space-y-7">
          <IdentityCard member={member} />
          <ContactForm member={member} />
          <PasswordSection />
        </div>
        <div className="min-w-0 space-y-7">
          <LanguageSection className="rounded-[28px] border-white/5" />
          <PreferencesCard member={member} preferences={preferences} />
          <PrivacySection />
          <MoreLinks />
          <AppUpdateRow className="rounded-[28px] border-white/5" />
          <SignOut />
        </div>
      </div>
    </div>
    </>
  );
}

/** Scrolls to #preferences etc. when linked from Notifications. */
function ScrollToHash() {
  const { hash } = useLocation();
  useEffect(() => {
    if (!hash) return;
    const el = document.getElementById(hash.slice(1));
    el?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }, [hash]);
  return null;
}

/* ------------------------------------------------------------------ */
/* Identity (read-only — changes are routed to the gym)                */
/* ------------------------------------------------------------------ */

function age(dob: string | null): number | null {
  if (!dob) return null;
  return Math.floor(daysBetween(dob, gymToday()) / 365.25);
}

const detailTile = 'min-w-0 rounded-[20px] border border-white/5 bg-surface-raised px-4 py-3';

function IdentityCard({ member }: { member: Member }) {
  const t = useT();
  const [correctionOpen, setCorrectionOpen] = useState(false);
  const [photoOpen, setPhotoOpen] = useState(false);
  const years = age(member.date_of_birth);
  return (
    <section aria-label={t('member.profile.yourDetails')} className="relative overflow-hidden rounded-[28px] border border-white/5 bg-surface p-5">
      {/* Soft mint→peach wash behind the avatar header (decorative). */}
      <div aria-hidden className="pointer-events-none absolute inset-x-0 top-0 h-24 bg-member-glow opacity-[0.12]" />
      <div className="relative flex items-center gap-4">
        <span className="shrink-0 rounded-full bg-member-glow p-[3px]">
          <span className="block rounded-full bg-surface p-0.5"><Avatar name={member.full_name} src={member.photo_url} size="xl" /></span>
        </span>
        <div className="min-w-0">
          <p className="break-words font-display text-[1.6rem] font-semibold leading-tight">{member.full_name}</p>
          <p className="text-sm text-muted tabular">{member.member_code}</p>
          <div className="mt-1.5"><StatusChip status={member.status} kind="member" /></div>
          <Button size="sm" variant="ghost" className="-ml-3 mt-1 rounded-full text-fg" leftIcon={<Camera aria-hidden className="size-4" />} onClick={() => setPhotoOpen(true)}>
            {member.photo_url ? t('photo.changePhoto') : t('photo.addPhoto')}
          </Button>
        </div>
      </div>
      <MyPhotoDialog open={photoOpen} onOpenChange={setPhotoOpen} />
      <dl className="relative mt-5 grid grid-cols-2 gap-3 text-sm">
        <div className={detailTile}>
          <dt className="text-xs text-muted">{t('member.health.mobile')}</dt>
          <dd className="mt-0.5 font-medium tabular">{displayPhone(member.phone)}</dd>
        </div>
        <div className={detailTile}>
          <dt className="text-xs text-muted">{t('member.profile.dob')}</dt>
          <dd className="mt-0.5 font-medium tabular">{member.date_of_birth ? <>{formatDate(member.date_of_birth)}{years !== null && <span className="text-muted"> · {t('member.profile.years', { count: years })}</span>}</> : '—'}</dd>
        </div>
        <div className={detailTile}>
          <dt className="text-xs text-muted">{t('member.profile.memberSince')}</dt>
          <dd className="mt-0.5 font-medium tabular">{formatDate(member.joined_on)}</dd>
        </div>
        <div className={detailTile}>
          <dt className="text-xs text-muted">{t('member.profile.preferredChannel')}</dt>
          <dd className="mt-0.5 font-medium">{preferredChannelLabel(member.preferred_channel)}</dd>
        </div>
      </dl>
      <div className="relative mt-4 flex items-center justify-between gap-3 rounded-[20px] border border-white/10 px-4 py-3">
        <p className="text-xs text-muted">{t('member.profile.verifiedHint')}</p>
        <Button size="sm" variant="secondary" className="shrink-0 rounded-full border-white/10" leftIcon={<PencilLine aria-hidden className="size-4" />} onClick={() => setCorrectionOpen(true)}>
          {t('member.profile.requestChange')}
        </Button>
      </div>
      <PrivacyRequestSheet open={correctionOpen} onOpenChange={setCorrectionOpen} initialType="correction" />
    </section>
  );
}

/* ------------------------------------------------------------------ */
/* Sign-in and password (members change their own; staff cannot)       */
/* ------------------------------------------------------------------ */

function PasswordSection() {
  const t = useT();
  const { user } = useAuth();
  const loginId = displayLoginId(user?.email);
  return (
    <section id="password" aria-labelledby="password-heading" className="scroll-mt-20">
      <SectionHeader
        title={<span id="password-heading" className="flex items-center gap-2"><KeyRound aria-hidden className="size-5" /> {t('member.profile.passwordTitle')}</span>}
        description={t('member.profile.passwordHint')}
      />
      <Card className="rounded-[28px] border-white/5">
        {loginId && (
          <p className="mb-4 rounded-[20px] border border-white/5 bg-surface-raised px-4 py-3 text-sm">
            <span className="text-muted">{t('member.profile.loginId')} </span>
            <span className="break-all font-semibold tabular">{loginId}</span>
          </p>
        )}
        <ChangePasswordForm />
        <p className="mt-3 text-xs text-muted">{t('member.profile.forgot')}</p>
      </Card>
    </section>
  );
}

/* ------------------------------------------------------------------ */
/* Permitted contact edits                                             */
/* ------------------------------------------------------------------ */

function profileDefaults(member: Member): ProfileValues {
  return {
    email: member.email ?? '',
    address: member.address ?? '',
    emergency_contact_name: member.emergency_contact_name ?? '',
    emergency_contact_phone: member.emergency_contact_phone ?? '',
    preferred_channel: member.preferred_channel,
  };
}

function ContactForm({ member }: { member: Member }) {
  const t = useT();
  const qc = useQueryClient();
  const { register, handleSubmit, reset, watch, setValue, formState: { errors, isDirty } } = useForm<ProfileValues>({
    resolver: zodResolver(contactFormSchema),
    defaultValues: profileDefaults(member),
  });

  useEffect(() => {
    reset(profileDefaults(member));
  }, [member, reset]);

  const save = useMutation({
    mutationFn: (values: ProfileValues) =>
      api.memberPortal.updateProfile({
        email: values.email?.trim() || undefined,
        address: values.address?.trim() || undefined,
        emergency_contact_name: values.emergency_contact_name.trim(),
        emergency_contact_phone: values.emergency_contact_phone.trim(),
        preferred_channel: values.preferred_channel,
      }),
    meta: { silentError: true },
    onSuccess: (_data, values) => {
      toast.success(t('member.profile.contactSaved'));
      reset(values);
      void qc.invalidateQueries({ queryKey: memberKeys.summary });
    },
  });

  const channel = watch('preferred_channel');
  return (
    <section aria-labelledby="contact-heading">
      <SectionHeader title={<span id="contact-heading">{t('member.profile.contactTitle')}</span>} description={t('member.profile.contactHint')} />
      <Card className="rounded-[28px] border-white/5">
        <form noValidate onSubmit={handleSubmit((v) => save.mutate(v))} className="space-y-4">
          <Input label={t('member.shared.channel.email')} optional type="email" inputMode="email" autoComplete="email" autoCapitalize="none" {...register('email')} error={errors.email?.message} hint={t('member.profile.emailHint')} />
          <Textarea label={t('member.profile.address')} optional rows={2} autoComplete="street-address" {...register('address')} error={errors.address?.message} />
          <div className="grid gap-4 sm:grid-cols-2">
            <Input label={t('member.profile.emergencyName')} required autoComplete="off" {...register('emergency_contact_name')} error={errors.emergency_contact_name?.message} />
            <Input label={t('member.profile.emergencyMobile')} required type="tel" inputMode="tel" autoComplete="off" {...register('emergency_contact_phone')} error={errors.emergency_contact_phone?.message} />
          </div>
          <RadioGroup
            name="preferred_channel"
            label={t('member.profile.preferredChannel')}
            value={channel}
            onChange={(v) => setValue('preferred_channel', v as ProfileValues['preferred_channel'], { shouldDirty: true })}
            options={[
              { value: 'whatsapp', label: 'WhatsApp' },
              { value: 'email', label: t('member.shared.channel.email'), disabled: !watch('email') },
              { value: 'none', label: t('member.profile.noMessages'), description: t('member.profile.noMessagesHint') },
            ]}
          />
          {save.isError && <Notice tone="danger" title={t('member.health.notSaved')}>{userMessageForError(save.error)}</Notice>}
          <Button type="submit" size="lg" fullWidth className={glowCta} loading={save.isPending} loadingText={t('common.saving')} disabled={!isDirty}>
            {t('member.profile.saveContact')}
          </Button>
        </form>
      </Card>
    </section>
  );
}

/* ------------------------------------------------------------------ */
/* Communication preferences                                           */
/* ------------------------------------------------------------------ */

function prefsFrom(preferences: NotificationPreferences | null, member: Member): NotificationPreferenceInput {
  return {
    whatsapp_enabled: preferences?.whatsapp_enabled ?? member.preferred_channel === 'whatsapp',
    email_enabled: preferences?.email_enabled ?? Boolean(member.email),
    service_updates: preferences?.service_updates ?? true,
    payment_reminders: preferences?.payment_reminders ?? true,
    rejoining_marketing: preferences?.rejoining_marketing ?? false,
  };
}

function PreferencesCard({ member, preferences }: { member: Member; preferences: NotificationPreferences | null }) {
  const t = useT();
  const qc = useQueryClient();
  const initial = prefsFrom(preferences, member);
  const [draft, setDraft] = useState<NotificationPreferenceInput>(initial);
  const initialKey = JSON.stringify(initial);
  useEffect(() => {
    setDraft(JSON.parse(initialKey) as NotificationPreferenceInput);
  }, [initialKey]);
  const dirty = JSON.stringify(draft) !== initialKey;

  const save = useMutation({
    mutationFn: (input: NotificationPreferenceInput) => api.memberPortal.updatePreferences(input),
    meta: { silentError: true },
    onSuccess: () => {
      toast.success(t('member.profile.prefsSaved'));
      void qc.invalidateQueries({ queryKey: memberKeys.summary });
    },
  });

  const toggle = (key: keyof NotificationPreferenceInput) => (e: React.ChangeEvent<HTMLInputElement>) => setDraft((d) => ({ ...d, [key]: e.target.checked }));
  const noChannel = !draft.whatsapp_enabled && !draft.email_enabled;

  return (
    <section aria-labelledby="prefs-heading" id="preferences">
      <SectionHeader title={<span id="prefs-heading">{t('member.profile.prefsTitle')}</span>} description={t('member.profile.prefsHint')} />
      <Card className="rounded-[28px] border-white/5">
        {preferences?.paused_until && (
          <Notice tone="info" icon={<PauseCircle />} className="mb-4" title={t('member.profile.paused')}>
            <T k="member.profile.pausedUntil" values={{ date: <span className="tabular">{formatDate(preferences.paused_until)}</span> }} />
          </Notice>
        )}
        <fieldset>
          <legend className="text-xs font-semibold uppercase tracking-[0.12em] text-muted">{t('member.profile.channels')}</legend>
          <div className="divide-y divide-line">
            <Switch label="WhatsApp" description={t('member.profile.whatsappHint')} checked={draft.whatsapp_enabled} onChange={toggle('whatsapp_enabled')} />
            <Switch
              label={t('member.shared.channel.email')}
              description={member.email ? t('member.profile.emailSentTo', { email: member.email }) : t('member.profile.emailAddFirst')}
              checked={draft.email_enabled}
              disabled={!member.email}
              onChange={toggle('email_enabled')}
            />
          </div>
        </fieldset>
        <fieldset className="mt-5">
          <legend className="text-xs font-semibold uppercase tracking-[0.12em] text-muted">{t('member.profile.serviceMessages')}</legend>
          <div className="divide-y divide-line">
            <Switch label={t('member.profile.feeReminders')} description={t('member.profile.feeRemindersHint')} checked={draft.payment_reminders} onChange={toggle('payment_reminders')} />
            <Switch label={t('member.profile.receiptsUpdates')} description={t('member.profile.receiptsUpdatesHint')} checked={draft.service_updates} onChange={toggle('service_updates')} />
          </div>
        </fieldset>
        <fieldset className="mt-5">
          <legend className="text-xs font-semibold uppercase tracking-[0.12em] text-muted">{t('member.profile.optional')}</legend>
          <Switch
            label={t('member.profile.rejoinOffers')}
            description={t('member.profile.rejoinOffersHint')}
            checked={draft.rejoining_marketing}
            onChange={toggle('rejoining_marketing')}
          />
        </fieldset>
        {noChannel && <Notice tone="warn" className="mt-4">{t('member.profile.noChannel')}</Notice>}
        {save.isError && <Notice tone="danger" className="mt-4" title={t('member.health.notSaved')}>{userMessageForError(save.error)}</Notice>}
        <Button className={cn('mt-5', glowCta)} size="lg" fullWidth loading={save.isPending} loadingText={t('common.saving')} disabled={!dirty} onClick={() => save.mutate(draft)}>
          {t('member.profile.savePrefs')}
        </Button>
      </Card>
    </section>
  );
}

/* ------------------------------------------------------------------ */
/* Privacy requests                                                    */
/* ------------------------------------------------------------------ */

const privacyTypes = [
  { value: 'correction', label: 'member.profile.privacyType.correction', description: 'member.profile.privacyType.correctionHint' },
  { value: 'access', label: 'member.profile.privacyType.access', description: 'member.profile.privacyType.accessHint' },
  { value: 'consent_withdrawal', label: 'member.profile.privacyType.withdraw', description: 'member.profile.privacyType.withdrawHint' },
  { value: 'deletion', label: 'member.profile.privacyType.deletion', description: 'member.profile.privacyType.deletionHint' },
  { value: 'grievance', label: 'member.profile.privacyType.grievance', description: 'member.profile.privacyType.grievanceHint' },
] as const satisfies ReadonlyArray<{ value: PrivacyRequestType; label: TKey; description: TKey }>;

const privacyTypeLabel = (type: PrivacyRequestType) => {
  const key = privacyTypes.find((p) => p.value === type)?.label;
  return key ? translate(key) : translate('member.profile.privacyType.otherRequest');
};

const privacySchema = z.object({
  type: z.enum(['access', 'correction', 'deletion', 'consent_withdrawal', 'grievance', 'other']),
  details: z.string().trim().min(10, { error: () => translate('member.profile.detailsTooShort') }).max(2000, { error: () => translate('member.profile.detailsTooLong') }),
});
type PrivacyValues = z.infer<typeof privacySchema>;

function PrivacyRequestSheet({ open, onOpenChange, initialType = 'correction' }: { open: boolean; onOpenChange: (o: boolean) => void; initialType?: PrivacyRequestType }) {
  const t = useT();
  const qc = useQueryClient();
  const once = useSingleFlight();
  const { register, handleSubmit, reset, watch, setValue, formState: { errors } } = useForm<PrivacyValues>({
    resolver: zodResolver(privacySchema),
    defaultValues: { type: initialType, details: '' },
  });
  useEffect(() => {
    if (open) reset({ type: initialType, details: '' });
  }, [open, initialType, reset]);

  const submit = useMutation({
    mutationFn: (v: PrivacyValues) => api.memberPortal.submitPrivacyRequest(v.type, v.details.trim()),
    meta: { silentError: true },
    onSuccess: () => {
      toast.success(t('member.profile.requestSent'), { description: t('member.profile.requestSentHint') });
      void qc.invalidateQueries({ queryKey: memberKeys.privacy });
      onOpenChange(false);
    },
  });
  const type = watch('type');
  return (
    <Sheet
      open={open}
      onOpenChange={onOpenChange}
      side="bottom"
      title={t('member.profile.privacyRequest')}
      description={t('member.profile.privacyRequestHint')}
      dismissible={!submit.isPending}
      footer={
        <>
          <Button variant="secondary" onClick={() => onOpenChange(false)} disabled={submit.isPending}>{t('common.cancel')}</Button>
          <Button type="submit" form="privacy-form" loading={submit.isPending} loadingText={t('member.requests.sending')}>{t('member.requests.send')}</Button>
        </>
      }
    >
      <form id="privacy-form" noValidate onSubmit={handleSubmit((v) => once(() => submit.mutateAsync(v)))} className="space-y-4 pb-2">
        <RadioGroup
          name="privacy-type"
          label={t('member.profile.whatDo')}
          required
          value={type}
          onChange={(v) => setValue('type', v as PrivacyRequestType)}
          options={privacyTypes.map((p) => ({ value: p.value, label: t(p.label), description: t(p.description) }))}
        />
        <Textarea
          label={t('member.profile.details')}
          required
          rows={4}
          placeholder={type === 'correction' ? t('member.profile.detailsPlaceholderCorrection') : t('member.profile.detailsPlaceholder')}
          {...register('details')}
          error={errors.details?.message}
          hint={t('member.support.noHealth')}
        />
        {type === 'deletion' && <Notice tone="warn">{t('member.profile.deletionWarn')}</Notice>}
        {submit.isError && <Notice tone="danger" title={t('member.requests.notSent')}>{userMessageForError(submit.error)}</Notice>}
      </form>
    </Sheet>
  );
}

function PrivacySection() {
  const t = useT();
  const [open, setOpen] = useState(false);
  const requests = useQuery({ queryKey: memberKeys.privacy, queryFn: () => api.memberPortal.privacyRequests() });
  return (
    <section aria-labelledby="privacy-heading">
      <SectionHeader
        title={<span id="privacy-heading">{t('member.profile.privacyTitle')}</span>}
        description={t('member.profile.privacyHint')}
        action={<Button size="sm" variant="secondary" className="rounded-full border-white/10" onClick={() => setOpen(true)}>{t('member.profile.newRequest')}</Button>}
      />
      <Card padding="none" className="overflow-hidden rounded-[28px] border-white/5">
        {requests.isPending ? (
          <div className="space-y-3 p-4" role="status" aria-label={t('member.profile.loadingPrivacy')}>{[0, 1].map((i) => <Skeleton key={i} className="h-12" />)}</div>
        ) : requests.isError ? (
          <ErrorState compact error={requests.error} onRetry={() => void requests.refetch()} retrying={requests.isRefetching} />
        ) : requests.data.length === 0 ? (
          <EmptyState compact icon={<ShieldCheck />} title={t('member.profile.noPrivacy')} description={t('member.profile.noPrivacyHint')} />
        ) : (
          <ul className="divide-y divide-line">
            {requests.data.map((r) => (
              <li key={r.id} className="flex items-start gap-3 px-4 py-3.5">
                <span aria-hidden className="flex size-12 shrink-0 items-center justify-center rounded-2xl bg-surface-raised text-teal"><FileLock2 className="size-5" /></span>
                <div className="min-w-0 flex-1">
                  <p className="text-[15px] font-semibold">{privacyTypeLabel(r.request_type)}</p>
                  <p className="text-xs text-muted">
                    <T k="member.profile.sentOn" values={{ date: <span className="tabular">{formatDate(r.submitted_at)}</span> }} />
                    {r.resolved_at ? <> · <T k="member.profile.closedOn" values={{ date: <span className="tabular">{formatDate(r.resolved_at)}</span> }} /></> : <> · <T k="member.profile.replyBy" values={{ date: <span className="tabular">{formatDate(r.due_by)}</span> }} /></>}
                  </p>
                  {r.resolution_note && <p className="mt-1 text-sm text-muted">{r.resolution_note}</p>}
                </div>
                <StatusChip status={r.status} kind="request" />
              </li>
            ))}
          </ul>
        )}
      </Card>
      <PrivacyRequestSheet open={open} onOpenChange={setOpen} />
    </section>
  );
}

/* ------------------------------------------------------------------ */

function MoreLinks() {
  const t = useT();
  const links = [
    { to: '/member/health', label: t('member.health.title'), hint: t('member.profile.healthHint'), icon: HeartPulse, tone: 'text-glow-mint' },
    { to: '/member/notifications', label: t('member.profile.messageHistory'), hint: t('member.profile.messageHistoryHint'), icon: BadgeCheck, tone: 'text-teal' },
  ];
  return (
    <ul className="divide-y divide-line overflow-hidden rounded-[28px] border border-white/5 bg-surface">
      {links.map((l) => (
        <li key={l.to}>
          <Link to={l.to} className="focus-ring flex min-h-[4.5rem] items-center gap-3 px-4 py-3 hover:bg-surface-raised">
            <span aria-hidden className={cn('flex size-12 shrink-0 items-center justify-center rounded-2xl bg-surface-raised', l.tone)}><l.icon className="size-[1.375rem]" /></span>
            <span className="min-w-0 flex-1">
              <span className="block font-display text-base font-semibold">{l.label}</span>
              <span className="block text-xs text-muted">{l.hint}</span>
            </span>
            <span aria-hidden className="flex size-9 shrink-0 items-center justify-center rounded-full bg-surface-raised text-fg"><ChevronRight className="size-4" /></span>
          </Link>
        </li>
      ))}
    </ul>
  );
}

function SignOut() {
  const t = useT();
  const { signOut } = useAuth();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button variant="outline" size="lg" fullWidth className="rounded-full border-white/10" leftIcon={<LogOut aria-hidden className="size-5" />} onClick={() => setOpen(true)}>
        {t('shell.signOut')}
      </Button>
      <ConfirmDialog
        open={open}
        onOpenChange={setOpen}
        title={t('member.profile.signOutTitle')}
        description={t('member.profile.signOutHint')}
        confirmLabel={t('shell.signOut')}
        requireReason={false}
        onConfirm={async () => {
          await signOut();
          navigate('/login', { replace: true });
        }}
      />
    </>
  );
}
