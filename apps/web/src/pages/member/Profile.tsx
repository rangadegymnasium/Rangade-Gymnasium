import type React from 'react';
import { useEffect, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { BadgeCheck, ChevronRight, FileLock2, HeartPulse, KeyRound, LogOut, PauseCircle, PencilLine, ShieldCheck } from 'lucide-react';
import { useAuth } from '@/app/auth-context';
import { api } from '@/lib/api/client';
import { userMessageForError } from '@/lib/api/errors';
import { formatDate, gymToday, daysBetween } from '@/lib/dates';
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
  toast,
} from '@/components/ui';
import type { Member, NotificationPreferences, PrivacyRequestType } from '@/types/domain';
import type { NotificationPreferenceInput } from '@/lib/api/types';
import { AppUpdateRow } from '@/components/app-update-row';
import { memberKeys, usePortalSummary } from './shared';

type ProfileValues = z.infer<typeof memberProfileSchema>;

/** Email can only be the preferred channel when an email address is saved with it. */
export const contactFormSchema = memberProfileSchema.superRefine((v, ctx) => {
  if (v.preferred_channel === 'email' && !v.email?.trim()) {
    ctx.addIssue({ code: 'custom', path: ['email'], message: 'Add an email address, or choose another preferred channel' });
  }
});

export default function MemberProfile() {
  const summary = usePortalSummary();
  const header = <PageHeader title="Profile" description="Your details, messages and privacy" />;

  if (summary.isPending) {
    return (
      <>
        {header}
        <div role="status" aria-label="Loading profile" className="space-y-4">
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
        <ErrorState error={summary.error} title="We couldn’t load your profile" onRetry={() => void summary.refetch()} retrying={summary.isRefetching} />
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

function IdentityCard({ member }: { member: Member }) {
  const [correctionOpen, setCorrectionOpen] = useState(false);
  const years = age(member.date_of_birth);
  return (
    <section aria-label="Your details" className="relative overflow-hidden rounded-[28px] border border-white/5 bg-surface p-5">
      <div aria-hidden className="pointer-events-none absolute -right-12 -top-12 size-40 rounded-full bg-brand/10 blur-2xl" />
      <div className="relative flex items-center gap-4">
        <Avatar name={member.full_name} size="xl" />
        <div className="min-w-0">
          <p className="break-words font-display text-2xl font-bold leading-tight">{member.full_name}</p>
          <p className="text-sm text-muted tabular">{member.member_code}</p>
          <div className="mt-1.5"><StatusChip status={member.status} kind="member" /></div>
        </div>
      </div>
      <dl className="relative mt-5 grid grid-cols-2 gap-3 text-sm">
        <div className="rounded-2xl bg-surface-sunken px-4 py-3">
          <dt className="text-xs text-muted">Mobile</dt>
          <dd className="mt-0.5 font-medium tabular">{displayPhone(member.phone)}</dd>
        </div>
        <div className="rounded-2xl bg-surface-sunken px-4 py-3">
          <dt className="text-xs text-muted">Date of birth</dt>
          <dd className="mt-0.5 font-medium tabular">{member.date_of_birth ? <>{formatDate(member.date_of_birth)}{years !== null && <span className="text-muted"> · {years} yrs</span>}</> : '—'}</dd>
        </div>
        <div className="rounded-2xl bg-surface-sunken px-4 py-3">
          <dt className="text-xs text-muted">Member since</dt>
          <dd className="mt-0.5 font-medium tabular">{formatDate(member.joined_on)}</dd>
        </div>
        <div className="rounded-2xl bg-surface-sunken px-4 py-3">
          <dt className="text-xs text-muted">Preferred channel</dt>
          <dd className="mt-0.5 font-medium">{preferredChannelLabel(member.preferred_channel)}</dd>
        </div>
      </dl>
      <div className="relative mt-4 flex items-center justify-between gap-3 rounded-2xl border border-line px-4 py-3">
        <p className="text-xs text-muted">Name, mobile and date of birth are verified by the gym. Ask the gym to change them.</p>
        <Button size="sm" variant="secondary" className="shrink-0 rounded-full" leftIcon={<PencilLine aria-hidden className="size-4" />} onClick={() => setCorrectionOpen(true)}>
          Request change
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
  const { user } = useAuth();
  const loginId = displayLoginId(user?.email);
  return (
    <section id="password" aria-labelledby="password-heading" className="scroll-mt-20">
      <SectionHeader
        title={<span id="password-heading" className="flex items-center gap-2"><KeyRound aria-hidden className="size-5" /> Sign-in &amp; password</span>}
        description="Change the password you use to sign in."
      />
      <Card className="rounded-[28px] border-white/5">
        {loginId && (
          <p className="mb-4 rounded-2xl bg-surface-sunken px-4 py-3 text-sm">
            <span className="text-muted">Your login ID: </span>
            <span className="break-all font-semibold tabular">{loginId}</span>
          </p>
        )}
        <ChangePasswordForm />
        <p className="mt-3 text-xs text-muted">Forgot your current password? Ask the gym front desk to reset it.</p>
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
      toast.success('Contact details saved');
      reset(values);
      void qc.invalidateQueries({ queryKey: memberKeys.summary });
    },
  });

  const channel = watch('preferred_channel');
  return (
    <section aria-labelledby="contact-heading">
      <SectionHeader title={<span id="contact-heading">Contact details</span>} description="You can update these yourself." />
      <Card className="rounded-[28px] border-white/5">
        <form noValidate onSubmit={handleSubmit((v) => save.mutate(v))} className="space-y-4">
          <Input label="Email" optional type="email" inputMode="email" autoComplete="email" autoCapitalize="none" {...register('email')} error={errors.email?.message} hint="Used for invoices and receipts if you choose email." />
          <Textarea label="Address" optional rows={2} autoComplete="street-address" {...register('address')} error={errors.address?.message} />
          <div className="grid gap-4 sm:grid-cols-2">
            <Input label="Emergency contact name" required autoComplete="off" {...register('emergency_contact_name')} error={errors.emergency_contact_name?.message} />
            <Input label="Emergency contact mobile" required type="tel" inputMode="tel" autoComplete="off" {...register('emergency_contact_phone')} error={errors.emergency_contact_phone?.message} />
          </div>
          <RadioGroup
            name="preferred_channel"
            label="Preferred channel"
            value={channel}
            onChange={(v) => setValue('preferred_channel', v as ProfileValues['preferred_channel'], { shouldDirty: true })}
            options={[
              { value: 'whatsapp', label: 'WhatsApp' },
              { value: 'email', label: 'Email', disabled: !watch('email') },
              { value: 'none', label: 'No automated messages', description: 'The gym may still call you about your membership.' },
            ]}
          />
          {save.isError && <Notice tone="danger" title="Not saved">{userMessageForError(save.error)}</Notice>}
          <Button type="submit" fullWidth loading={save.isPending} loadingText="Saving…" disabled={!isDirty}>
            Save contact details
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
      toast.success('Message preferences saved');
      void qc.invalidateQueries({ queryKey: memberKeys.summary });
    },
  });

  const toggle = (key: keyof NotificationPreferenceInput) => (e: React.ChangeEvent<HTMLInputElement>) => setDraft((d) => ({ ...d, [key]: e.target.checked }));
  const noChannel = !draft.whatsapp_enabled && !draft.email_enabled;

  return (
    <section aria-labelledby="prefs-heading" id="preferences">
      <SectionHeader title={<span id="prefs-heading">Messages from the gym</span>} description="Choose how and what we send you. You can change this any time." />
      <Card className="rounded-[28px] border-white/5">
        {preferences?.paused_until && (
          <Notice tone="info" icon={<PauseCircle />} className="mb-4" title="Messages paused">
            The gym has paused automated messages until <span className="tabular">{formatDate(preferences.paused_until)}</span>.
          </Notice>
        )}
        <fieldset>
          <legend className="text-xs font-semibold uppercase tracking-[0.12em] text-muted">Channels</legend>
          <div className="divide-y divide-line">
            <Switch label="WhatsApp" description="Sent to your registered mobile number." checked={draft.whatsapp_enabled} onChange={toggle('whatsapp_enabled')} />
            <Switch
              label="Email"
              description={member.email ? `Sent to ${member.email}.` : 'Add an email address above to use this.'}
              checked={draft.email_enabled}
              disabled={!member.email}
              onChange={toggle('email_enabled')}
            />
          </div>
        </fieldset>
        <fieldset className="mt-5">
          <legend className="text-xs font-semibold uppercase tracking-[0.12em] text-muted">Service messages</legend>
          <div className="divide-y divide-line">
            <Switch label="Fee and expiry reminders" description="A few days before your fee is due or your plan ends." checked={draft.payment_reminders} onChange={toggle('payment_reminders')} />
            <Switch label="Receipts and membership updates" description="Receipts, invoices, renewals and important gym notices." checked={draft.service_updates} onChange={toggle('service_updates')} />
          </div>
        </fieldset>
        <fieldset className="mt-5">
          <legend className="text-xs font-semibold uppercase tracking-[0.12em] text-muted">Optional</legend>
          <Switch
            label="Rejoining offers"
            description="Occasional messages about coming back after your plan ends. Turn off to opt out of marketing."
            checked={draft.rejoining_marketing}
            onChange={toggle('rejoining_marketing')}
          />
        </fieldset>
        {noChannel && <Notice tone="warn" className="mt-4">With both channels off you won’t receive reminders or receipts. You can still see everything in the app.</Notice>}
        {save.isError && <Notice tone="danger" className="mt-4" title="Not saved">{userMessageForError(save.error)}</Notice>}
        <Button className="mt-5" fullWidth loading={save.isPending} loadingText="Saving…" disabled={!dirty} onClick={() => save.mutate(draft)}>
          Save preferences
        </Button>
      </Card>
    </section>
  );
}

/* ------------------------------------------------------------------ */
/* Privacy requests                                                    */
/* ------------------------------------------------------------------ */

const privacyTypes: Array<{ value: PrivacyRequestType; label: string; description: string }> = [
  { value: 'correction', label: 'Correct my details', description: 'Something about you is wrong or out of date.' },
  { value: 'access', label: 'Get a copy of my data', description: 'A summary of the personal data the gym holds.' },
  { value: 'consent_withdrawal', label: 'Withdraw consent', description: 'Stop optional uses such as marketing or your health declaration.' },
  { value: 'deletion', label: 'Delete my data', description: 'Where the law allows. Some invoices must be kept for tax records.' },
  { value: 'grievance', label: 'Raise a concern', description: 'Tell us about a privacy problem.' },
];

const privacyTypeLabel = (t: PrivacyRequestType) => privacyTypes.find((p) => p.value === t)?.label ?? 'Other request';

const privacySchema = z.object({
  type: z.enum(['access', 'correction', 'deletion', 'consent_withdrawal', 'grievance', 'other']),
  details: z.string().trim().min(10, 'Please add a little more detail (at least 10 characters)').max(2000, 'Keep it under 2000 characters'),
});
type PrivacyValues = z.infer<typeof privacySchema>;

function PrivacyRequestSheet({ open, onOpenChange, initialType = 'correction' }: { open: boolean; onOpenChange: (o: boolean) => void; initialType?: PrivacyRequestType }) {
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
      toast.success('Request sent', { description: 'The gym will respond within 30 days.' });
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
      title="Privacy request"
      description="Your request goes to the gym owner, who will reply within 30 days."
      dismissible={!submit.isPending}
      footer={
        <>
          <Button variant="secondary" onClick={() => onOpenChange(false)} disabled={submit.isPending}>Cancel</Button>
          <Button type="submit" form="privacy-form" loading={submit.isPending} loadingText="Sending…">Send request</Button>
        </>
      }
    >
      <form id="privacy-form" noValidate onSubmit={handleSubmit((v) => once(() => submit.mutateAsync(v)))} className="space-y-4 pb-2">
        <RadioGroup
          name="privacy-type"
          label="What would you like to do?"
          required
          value={type}
          onChange={(v) => setValue('type', v as PrivacyRequestType)}
          options={privacyTypes}
        />
        <Textarea
          label="Details"
          required
          rows={4}
          placeholder={type === 'correction' ? 'e.g. My date of birth should be 12 March 1994.' : 'Tell us what you need.'}
          {...register('details')}
          error={errors.details?.message}
          hint="Please don’t include health details here."
        />
        {type === 'deletion' && <Notice tone="warn">Deleting your data closes your account. Invoices and payment records are kept for the period required by law.</Notice>}
        {submit.isError && <Notice tone="danger" title="Request not sent">{userMessageForError(submit.error)}</Notice>}
      </form>
    </Sheet>
  );
}

function PrivacySection() {
  const [open, setOpen] = useState(false);
  const requests = useQuery({ queryKey: memberKeys.privacy, queryFn: () => api.memberPortal.privacyRequests() });
  return (
    <section aria-labelledby="privacy-heading">
      <SectionHeader
        title={<span id="privacy-heading">Privacy &amp; data</span>}
        description="Correct, access, or delete your data, or withdraw consent."
        action={<Button size="sm" variant="secondary" className="rounded-full" onClick={() => setOpen(true)}>New request</Button>}
      />
      <Card padding="none" className="overflow-hidden rounded-[28px] border-white/5">
        {requests.isPending ? (
          <div className="space-y-3 p-4" role="status" aria-label="Loading privacy requests">{[0, 1].map((i) => <Skeleton key={i} className="h-12" />)}</div>
        ) : requests.isError ? (
          <ErrorState compact error={requests.error} onRetry={() => void requests.refetch()} retrying={requests.isRefetching} />
        ) : requests.data.length === 0 ? (
          <EmptyState compact icon={<ShieldCheck />} title="No privacy requests" description="Requests you make will be tracked here." />
        ) : (
          <ul className="divide-y divide-line">
            {requests.data.map((r) => (
              <li key={r.id} className="flex items-start gap-3 px-4 py-3.5">
                <span aria-hidden className="mt-0.5 flex size-10 shrink-0 items-center justify-center rounded-full bg-teal/15 text-info-fg"><FileLock2 className="size-5" /></span>
                <div className="min-w-0 flex-1">
                  <p className="text-[15px] font-semibold">{privacyTypeLabel(r.request_type)}</p>
                  <p className="text-xs text-muted">
                    Sent <span className="tabular">{formatDate(r.submitted_at)}</span>
                    {r.resolved_at ? <> · closed <span className="tabular">{formatDate(r.resolved_at)}</span></> : <> · reply by <span className="tabular">{formatDate(r.due_by)}</span></>}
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
  const links = [
    { to: '/member/health', label: 'Health declaration', hint: 'Private and optional', icon: HeartPulse },
    { to: '/member/notifications', label: 'Message history', hint: 'Reminders and receipts sent to you', icon: BadgeCheck },
  ];
  return (
    <ul className="divide-y divide-line overflow-hidden rounded-[28px] border border-white/5 bg-surface">
      {links.map((l) => (
        <li key={l.to}>
          <Link to={l.to} className="focus-ring flex min-h-16 items-center gap-3 px-4 py-3 hover:bg-surface-raised">
            <span aria-hidden className="flex size-10 items-center justify-center rounded-full bg-surface-raised text-fg"><l.icon className="size-5" /></span>
            <span className="min-w-0 flex-1">
              <span className="block text-[15px] font-semibold">{l.label}</span>
              <span className="block text-xs text-muted">{l.hint}</span>
            </span>
            <ChevronRight aria-hidden className="size-4 text-subtle" />
          </Link>
        </li>
      ))}
    </ul>
  );
}

function SignOut() {
  const { signOut } = useAuth();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button variant="outline" size="lg" fullWidth leftIcon={<LogOut aria-hidden className="size-5" />} onClick={() => setOpen(true)}>
        Sign out
      </Button>
      <ConfirmDialog
        open={open}
        onOpenChange={setOpen}
        title="Sign out?"
        description="You’ll need your login ID and password to sign in again."
        confirmLabel="Sign out"
        requireReason={false}
        onConfirm={async () => {
          await signOut();
          navigate('/login', { replace: true });
        }}
      />
    </>
  );
}
