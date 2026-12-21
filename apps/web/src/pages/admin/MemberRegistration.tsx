import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, CheckCircle2, Download, FileText, KeyRound, Receipt, Share2 } from 'lucide-react';
import { api } from '@/lib/api/client';
import { useAuth } from '@/app/auth-context';
import { canViewHealth } from '@/lib/permissions';
import { isApiError, userMessageForError } from '@/lib/api/errors';
import { formatINR } from '@/lib/money';
import { formatDate, gymToday } from '@/lib/dates';
import { normaliseIndianPhone } from '@/lib/phone';
import {
  Button,
  Card,
  DescriptionList,
  EmptyState,
  ErrorState,
  LoadingState,
  Notice,
  PageHeader,
  StatusChip,
  buttonStyles,
  cn,
  toast,
} from '@/components/ui';
import type { Invoice, Member, Membership, Payment } from '@/types/domain';
import { DuplicateCheckStep, type DuplicateReview } from './members/registration-check';
import { DetailsStep, PrivacyConsentStep, type ConsentValues, type DetailsValues } from './members/registration-details';
import { HealthStep, type HealthStepValues } from './members/registration-health';
import { MembershipPlanForm, PaymentForm, type PaymentSubmit, type PlanSubmit } from './members/billing-forms';
import { CONSENT_WORDING_VERSION, DEFAULT_HEALTH_FLAG_REASON, PRIVACY_NOTICE_VERSION, downloadBlob, shareOrDownload } from './members/shared';
import { ShareInvoiceWhatsappButton } from '@/components/whatsapp/share-invoice-whatsapp';
import { CredentialsHandover, LoginPasswordDialog, loginIdForPhone } from './ops/LoginCredentials';
import { normaliseMobile } from '@/lib/login-id';
import { T, useT, type TKey } from '@/lib/i18n';

const STEPS = [
  'adminMembers.registration.steps.duplicate',
  'adminMembers.registration.steps.details',
  'adminMembers.registration.steps.privacy',
  'adminMembers.registration.steps.health',
  'adminMembers.registration.steps.plan',
  'adminMembers.registration.steps.payment',
  'adminMembers.registration.steps.invoice',
] as const satisfies readonly TKey[];

interface WizardState {
  review: DuplicateReview | null;
  details: DetailsValues | null;
  consent: ConsentValues | null;
  member: Member | null;
  health: 'submitted' | 'deferred' | null;
  escalated: boolean;
  membership: Membership | null;
  invoice: Invoice | null;
  payment: Payment | 'pending' | null;
}

const INITIAL: WizardState = {
  review: null,
  details: null,
  consent: null,
  member: null,
  health: null,
  escalated: false,
  membership: null,
  invoice: null,
  payment: null,
};

export default function AdminMemberRegistration() {
  const t = useT();
  const qc = useQueryClient();
  const { user, gymName } = useAuth();
  const [step, setStep] = useState(0);
  const [state, setState] = useState<WizardState>(INITIAL);
  const [phoneRecheckNotice, setPhoneRecheckNotice] = useState(false);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const patch = (next: Partial<WizardState>) => setState((s) => ({ ...s, ...next }));

  // Move focus to the step heading for screen-reader and keyboard users.
  useEffect(() => {
    headingRef.current?.focus();
    window.scrollTo?.({ top: 0, behavior: 'smooth' });
  }, [step]);

  // Warn before leaving with unsaved details (before the member is created) or mid-way after creation.
  const dirty = step > 0 && step < 6;
  useEffect(() => {
    if (!dirty) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [dirty]);

  const invalidate = () => {
    void qc.invalidateQueries({ queryKey: ['members'] });
    void qc.invalidateQueries({ queryKey: ['dashboard'] });
  };

  /* Step 2 → re-run duplicate check if the mobile number changed. */
  const recheck = useMutation({
    meta: { silentError: true },
    mutationFn: (phone: string) => api.members.duplicates(normaliseIndianPhone(phone).e164),
  });

  async function submitDetails(values: DetailsValues) {
    const national = normaliseIndianPhone(values.phone).national;
    if (national !== state.review?.phone) {
      try {
        const matches = await recheck.mutateAsync(values.phone);
        if (matches.length > 0) {
          patch({ details: values, review: { phone: national, matches, override: null } });
          setPhoneRecheckNotice(true);
          setStep(0);
          return;
        }
        patch({ review: { phone: national, matches: [], override: null } });
      } catch (error) {
        toast.error(t('adminMembers.registration.recheckFailed'), { description: userMessageForError(error) });
        return;
      }
    }
    patch({ details: values });
    setStep(2);
  }

  /* Step 3 → create the member (status Enquiry) with consent choices. */
  const createMember = useMutation({
    meta: { silentError: true },
    mutationFn: async (consent: ConsentValues) => {
      const d = state.details!;
      const override = state.review?.override;
      return api.members.create({
        full_name: d.full_name,
        phone: d.phone,
        email: d.email || undefined,
        date_of_birth: d.date_of_birth || undefined,
        address: d.address || undefined,
        emergency_contact_name: d.emergency_contact_name,
        emergency_contact_phone: d.emergency_contact_phone,
        joined_on: d.joined_on,
        preferred_channel: d.preferred_channel,
        notes: d.notes?.trim() || undefined,
        allow_duplicate: Boolean(override),
        duplicate_override_reason: override?.reason || undefined,
        privacy_notice_version: PRIVACY_NOTICE_VERSION,
        consent_wording_version: CONSENT_WORDING_VERSION,
        create_login: consent.create_login,
        // Blank = the member's mobile number (owner decision 2026-12-05).
        login_password: consent.create_login && consent.login_password_mode === 'custom' ? consent.login_password : undefined,
        whatsapp_enabled: consent.whatsapp_enabled,
        email_enabled: Boolean(d.email) && consent.email_enabled,
        service_updates: consent.service_updates,
        payment_reminders: consent.payment_reminders,
        rejoining_marketing: consent.rejoining_marketing,
      });
    },
    onSuccess: ({ member }, consent) => {
      invalidate();
      patch({ member, consent });
      toast.success(t('adminMembers.registration.memberCreated'), { description: t('adminMembers.registration.memberIdValue', { code: member.member_code }) });
      setStep(3);
    },
    onError: (error) => {
      if (isApiError(error) && error.code === 'DUPLICATE_MEMBER') {
        const matches = Array.isArray(error.details) ? (error.details as DuplicateReview['matches']) : [];
        patch({ review: { phone: normaliseIndianPhone(state.details?.phone ?? '').national, matches, override: null } });
        setPhoneRecheckNotice(true);
        setStep(0);
      }
    },
  });

  /* Step 4 → health declaration (+ optional owner-review flag, kept inside the restricted health record). */
  const saveHealth = useMutation({
    meta: { silentError: true },
    mutationFn: async (values: HealthStepValues) => {
      const member = state.member!;
      const { escalate, escalate_reason, ...input } = values;
      const declaration = await api.health.submit(member.id, { ...input, privacy_acknowledged: true });
      if (escalate) {
        await api.health.flagForReview(declaration.id, escalate_reason?.trim() || DEFAULT_HEALTH_FLAG_REASON);
      }
      return escalate || Boolean(declaration.requires_owner_review);
    },
    onSuccess: (escalated) => {
      patch({ health: 'submitted', escalated });
      toast.success(t('adminMembers.registration.healthSaved'), escalated ? { description: t('adminMembers.registration.flaggedForReview') } : undefined);
      setStep(4);
    },
  });

  /* Step 5 → membership + invoice. */
  const plans = useQuery({ queryKey: ['plans', { includeInactive: false }], queryFn: () => api.plans.list(false), enabled: step === 4 });
  const createMembership = useMutation({
    meta: { silentError: true },
    mutationFn: async (values: PlanSubmit) => {
      const member = state.member!;
      const membership = await api.memberships.create({ member_id: member.id, ...values, create_invoice: true });
      const detail = await api.members.get(member.id);
      const invoice = detail.invoices.find((inv) => inv.membership_id === membership.id && inv.status !== 'cancelled') ?? null;
      return { membership, invoice };
    },
    onSuccess: ({ membership, invoice }) => {
      invalidate();
      patch({ membership, invoice });
      toast.success(t('adminMembers.registration.membershipAssigned'), invoice ? { description: t('adminMembers.registration.invoiceIssued', { number: invoice.invoice_no }) } : undefined);
      setStep(5);
    },
  });

  /* Step 6 → payment now or pending. */
  const recordPayment = useMutation({
    meta: { silentError: true },
    mutationFn: async (values: PaymentSubmit) => {
      const payment = await api.payments.record({
        member_id: state.member!.id,
        membership_id: state.membership!.id,
        invoice_id: state.invoice?.id,
        ...values,
      });
      const invoice = state.invoice ? await api.invoices.get(state.invoice.id) : null;
      return { payment, invoice };
    },
    onSuccess: ({ payment, invoice }) => {
      invalidate();
      void qc.invalidateQueries({ queryKey: ['payments'] });
      patch({ payment, invoice: invoice ?? state.invoice });
      toast.success(t('adminMembers.registration.paymentRecorded'), payment.receipt_no ? { description: t('adminMembers.registration.receiptNo', { number: payment.receipt_no }) } : undefined);
      setStep(6);
    },
  });

  const healthAllowed = canViewHealth(user?.role, user?.permissions);
  const memberCreated = Boolean(state.member);

  return (
    <div className="mx-auto max-w-4xl">
      <PageHeader
        title={t('adminMembers.registration.title')}
        description={t('adminMembers.registration.description')}
        backTo="/admin/members"
        backLabel={t('adminMembers.common.members')}
        meta={state.member ? <span className="text-sm font-semibold tabular">{state.member.full_name} · {state.member.member_code}</span> : undefined}
      />

      <Stepper current={step} />

      <h2 ref={headingRef} tabIndex={-1} className="sr-only">
        {t('adminMembers.registration.stepHeading', { step: step + 1, total: STEPS.length, name: t(STEPS[step]!) })}
      </h2>

      <div className="mt-5">
        {step === 0 && (
          <>
            {phoneRecheckNotice && (
              <Notice tone="warn" className="mb-4" title={t('adminMembers.registration.duplicatesTitle')}>
                {t('adminMembers.registration.duplicatesBody')}
              </Notice>
            )}
            <DuplicateCheckStep
              key={state.review?.phone ?? 'new'}
              initial={state.review}
              onContinue={(review) => {
                setPhoneRecheckNotice(false);
                patch({ review });
                setStep(1);
              }}
            />
          </>
        )}

        {step === 1 && (
          <DetailsStep
            defaults={{ ...(state.details ?? {}), phone: state.details?.phone ?? state.review?.phone ?? '' }}
            onBack={() => setStep(0)}
            onSubmit={(v) => void submitDetails(v)}
            checking={recheck.isPending}
          />
        )}

        {step === 2 && state.details && (
          <PrivacyConsentStep
            gymName={gymName}
            hasEmail={Boolean(state.details.email)}
            phone={state.details.phone}
            defaults={state.consent ?? undefined}
            onBack={() => setStep(1)}
            onSubmit={(v) => createMember.mutate(v)}
            saving={createMember.isPending}
            error={
              createMember.isError && !(isApiError(createMember.error) && createMember.error.code === 'DUPLICATE_MEMBER') ? (
                <Notice tone="danger" title={t('adminMembers.registration.createFailed')}>{userMessageForError(createMember.error)}</Notice>
              ) : null
            }
          />
        )}

        {step === 3 && state.member && (
          <HealthStep
            canEnter={healthAllowed}
            emergency={{ name: state.member.emergency_contact_name, phone: state.member.emergency_contact_phone }}
            onSubmit={(v) => saveHealth.mutate(v)}
            onSkip={() => {
              patch({ health: 'deferred' });
              setStep(4);
            }}
            saving={saveHealth.isPending}
            error={saveHealth.isError ? <Notice tone="danger" title={t('adminMembers.registration.healthFailed')}>{userMessageForError(saveHealth.error)}</Notice> : null}
          />
        )}

        {step === 4 && state.member && (
          <Card as="section" aria-labelledby="plan-title">
            <h2 id="plan-title" className="font-display text-[1.25rem] font-medium leading-tight">{t('adminMembers.registration.planTitle')}</h2>
            <p className="mt-1 text-sm text-muted">{t('adminMembers.registration.planDescription')}</p>
            <div className="mt-4">
              {plans.isPending ? (
                <LoadingState variant="list" label={t('adminMembers.registration.loadingPlans')} />
              ) : plans.isError ? (
                <ErrorState compact error={plans.error} onRetry={() => void plans.refetch()} />
              ) : !plans.data?.some((p) => p.is_active) ? (
                <EmptyState
                  title={t('adminMembers.registration.noPlansTitle')}
                  description={t('adminMembers.registration.noPlansDescription')}
                  action={<Link to={`/admin/members/${state.member.id}`} className={buttonStyles({ variant: 'secondary' })}>{t('adminMembers.registration.openRecord')}</Link>}
                />
              ) : (
                <>
                  <MembershipPlanForm
                    formId="reg-plan"
                    plans={plans.data}
                    couponKind="new"
                    memberId={state.member.id}
                    defaultStart={state.details?.joined_on && state.details.joined_on >= gymToday() ? state.details.joined_on : gymToday()}
                    onSubmit={(v) => createMembership.mutate(v)}
                    submitLabel={t('adminMembers.registration.assignAndInvoice')}
                    saving={createMembership.isPending}
                  />
                  {createMembership.isError && (
                    <Notice tone="danger" className="mt-4" title={t('adminMembers.registration.membershipFailed')}>{userMessageForError(createMembership.error)}</Notice>
                  )}
                </>
              )}
            </div>
          </Card>
        )}

        {step === 5 && state.membership && (
          <PaymentStep
            balanceMinor={state.invoice?.balance_minor ?? state.membership.outstanding_minor ?? state.membership.total_minor}
            totalMinor={state.membership.total_minor}
            canRecord={Boolean(user) && user?.permissions.manage_payments !== false}
            hasInvoice={Boolean(state.invoice)}
            saving={recordPayment.isPending}
            error={recordPayment.isError ? userMessageForError(recordPayment.error) : null}
            onPay={(v) => recordPayment.mutate(v)}
            onPending={() => {
              patch({ payment: 'pending' });
              setStep(6);
            }}
          />
        )}

        {step === 6 && state.member && <DoneStep state={state} />}
      </div>

      {memberCreated && step >= 3 && step < 6 && (
        <p className="mt-6 text-center text-xs text-muted">
          <T k="adminMembers.registration.savedHint" values={{ link: <Link className="underline" to={`/admin/members/${state.member!.id}`}>{t('adminMembers.registration.theirRecord')}</Link> }} />
        </p>
      )}

    </div>
  );
}

/* ------------------------------------------------------------------ */

function Stepper({ current }: { current: number }) {
  const t = useT();
  return (
    <nav aria-label={t('adminMembers.registration.progress')}>
      {/* Phones: one compact line instead of seven step bubbles wrapping over three rows. */}
      <p className="text-sm font-semibold text-fg sm:hidden" aria-current="step">
        <span className="tabular text-muted">{t('adminMembers.registration.stepOf', { step: current + 1, total: STEPS.length })}</span>{t(STEPS[current]!)}
      </p>
      <div aria-hidden className="mt-2 h-1.5 overflow-hidden rounded-full bg-surface-sunken sm:hidden">
        <div className="h-full rounded-full bg-member-glow" style={{ width: `${((current + 1) / STEPS.length) * 100}%` }} />
      </div>
      <ol className="hidden flex-wrap gap-2 pb-1 sm:flex">
        {STEPS.map((stepKey, i) => {
          const label = t(stepKey);
          const done = i < current;
          const active = i === current;
          return (
            <li key={label} aria-current={active ? 'step' : undefined} className="flex shrink-0 items-center gap-2">
              <span
                className={cn(
                  'flex size-7 items-center justify-center rounded-full text-xs font-bold tabular',
                  done && 'bg-mint text-ink',
                  active && 'bg-member-glow text-ink',
                  !done && !active && 'bg-surface-sunken text-muted',
                )}
              >
                {done ? <Check aria-hidden className="size-4" /> : i + 1}
              </span>
              <span className={cn('text-sm', active ? 'font-semibold text-fg' : 'text-muted', !active && 'sr-only md:not-sr-only')}>
                {label}
                {done && <span className="sr-only">{t('adminMembers.registration.completed')}</span>}
              </span>
              {i < STEPS.length - 1 && <span aria-hidden className="h-px w-4 bg-line md:w-6" />}
            </li>
          );
        })}
      </ol>
    </nav>
  );
}

function PaymentStep({
  balanceMinor,
  totalMinor,
  canRecord,
  hasInvoice,
  saving,
  error,
  onPay,
  onPending,
}: {
  balanceMinor: number;
  totalMinor: number;
  canRecord: boolean;
  hasInvoice: boolean;
  saving: boolean;
  error: string | null;
  onPay: (values: PaymentSubmit) => void;
  onPending: () => void;
}) {
  const t = useT();
  const [choice, setChoice] = useState<'now' | 'pending'>(canRecord && hasInvoice && balanceMinor > 0 ? 'now' : 'pending');
  return (
    <Card as="section" aria-labelledby="pay-title">
      <h2 id="pay-title" className="font-display text-[1.25rem] font-medium leading-tight">{t('adminMembers.registration.payment.title')}</h2>
      <p className="mt-1 text-sm text-muted">
        <T k="adminMembers.registration.payment.totalPayable" values={{ amount: <span className="font-semibold tabular text-fg">{formatINR(totalMinor)}</span> }} />
      </p>
      <div role="radiogroup" aria-label={t('adminMembers.registration.payment.title')} className="mt-4 grid gap-2 sm:grid-cols-2">
        {(['now', 'pending'] as const).map((value) => (
          <button
            key={value}
            type="button"
            role="radio"
            aria-checked={choice === value}
            disabled={value === 'now' && (!canRecord || !hasInvoice || balanceMinor <= 0)}
            onClick={() => setChoice(value)}
            className={cn(
              'focus-ring min-h-14 rounded-2xl border px-4 py-3 text-left text-sm disabled:opacity-50',
              choice === value ? 'border-brand bg-brand/10' : 'border-line bg-surface',
            )}
          >
            <span className="block font-semibold">{value === 'now' ? t('adminMembers.registration.payment.now') : t('adminMembers.registration.payment.pending')}</span>
            <span className="block text-xs text-muted">{value === 'now' ? t('adminMembers.registration.payment.nowHint') : t('adminMembers.registration.payment.pendingHint')}</span>
          </button>
        ))}
      </div>
      {!canRecord && <Notice tone="info" className="mt-3">{t('adminMembers.registration.payment.cannotRecord')}</Notice>}

      {choice === 'now' ? (
        <div className="mt-5 space-y-4">
          <PaymentForm formId="reg-payment" balanceMinor={balanceMinor} onSubmit={onPay} />
          {error && <Notice tone="danger" title={t('adminMembers.registration.payment.failed')}>{error}</Notice>}
          <div className="flex justify-end">
            <Button type="submit" form="reg-payment" loading={saving} loadingText={t('adminMembers.registration.payment.recording')}>{t('adminMembers.registration.payment.record')}</Button>
          </div>
        </div>
      ) : (
        <div className="mt-5 flex justify-end">
          <Button onClick={onPending}>{t('adminMembers.registration.payment.continuePending')}</Button>
        </div>
      )}
    </Card>
  );
}

function DoneStep({ state }: { state: WizardState }) {
  const t = useT();
  const member = state.member!;
  const payment = state.payment && state.payment !== 'pending' ? state.payment : null;
  const invoice = state.invoice;

  const invoicePdf = useMutation({
    meta: { silentError: true },
    mutationFn: async (share: boolean) => {
      const file = await api.invoices.pdf(invoice!.id);
      if (share) return shareOrDownload(file.blob, file.filename, t('adminMembers.registration.done.invoiceTitle', { number: invoice!.invoice_no }));
      downloadBlob(file.blob, file.filename);
      return 'downloaded' as const;
    },
    onError: (e) => toast.error(t('adminMembers.registration.done.invoicePdfFailed'), { description: userMessageForError(e) }),
  });
  const receiptPdf = useMutation({
    meta: { silentError: true },
    mutationFn: async (share: boolean) => {
      const file = await api.payments.receiptPdf(payment!.id);
      if (share) return shareOrDownload(file.blob, file.filename, t('adminMembers.registration.done.receiptTitle', { number: payment!.receipt_no ?? '' }));
      downloadBlob(file.blob, file.filename);
      return 'downloaded' as const;
    },
    onError: (e) => toast.error(t('adminMembers.registration.done.receiptPdfFailed'), { description: userMessageForError(e) }),
  });

  const qc = useQueryClient();
  const [loginDialog, setLoginDialog] = useState(false);
  const [loginCreatedNow, setLoginCreatedNow] = useState(false);
  // Password chosen at registration: shown once here for hand-over (never stored). Default: their mobile number.
  const registrationUsesMobile = state.consent?.login_password_mode !== 'custom';
  const registrationPassword = state.consent?.create_login && member.auth_user_id
    ? registrationUsesMobile ? normaliseMobile(member.phone) : state.consent.login_password
    : null;
  const hasLogin = loginCreatedNow || Boolean(member.auth_user_id);

  return (
    <div className="space-y-5">
      <Card as="section" className="text-center" aria-labelledby="done-title">
        <CheckCircle2 aria-hidden className="mx-auto size-12 text-positive-fg" />
        <h2 id="done-title" className="mt-2 font-display text-2xl font-bold">{t('adminMembers.registration.done.title')}</h2>
        <p className="mt-1 text-sm text-muted"><T k="adminMembers.registration.done.registered" values={{ name: member.full_name, code: <span className="font-semibold tabular text-fg">{member.member_code}</span> }} /></p>
      </Card>

      <Card as="section">
        <DescriptionList
          columns={2}
          items={[
            { label: t('adminMembers.registration.done.plan'), value: state.membership ? `${state.membership.plan_name}` : t('adminMembers.registration.done.notAssigned') },
            { label: t('adminMembers.registration.done.period'), value: state.membership ? <span className="tabular">{formatDate(state.membership.start_date)} – {formatDate(state.membership.end_date)}</span> : '—' },
            { label: t('adminMembers.registration.done.invoice'), value: invoice ? <span className="tabular">{invoice.invoice_no}</span> : t('adminMembers.registration.done.notIssued') },
            { label: t('adminMembers.registration.done.payment'), value: payment ? <span className="tabular">{formatINR(payment.amount_minor)} · {payment.receipt_no ?? ''}</span> : <StatusChip status="pending" kind="payment" /> },
            { label: t('adminMembers.registration.done.balance'), value: <span className="tabular">{formatINR(invoice?.balance_minor ?? state.membership?.outstanding_minor ?? 0)}</span> },
            {
              label: t('adminMembers.registration.done.health'),
              value: state.health === 'submitted' ? (state.escalated ? t('adminMembers.registration.done.healthSavedFlagged') : t('adminMembers.registration.done.healthSaved')) : t('adminMembers.registration.done.healthDeferred'),
            },
          ]}
        />
      </Card>

      {(invoice || payment) && (
        <Card as="section" aria-labelledby="docs-title">
          <h2 id="docs-title" className="font-display text-[1.25rem] font-medium leading-tight">{t('adminMembers.registration.done.shareTitle')}</h2>
          <div className="mt-3 flex flex-wrap gap-2">
            {invoice && (
              <>
                <Button variant="secondary" leftIcon={<Download aria-hidden className="size-4" />} loading={invoicePdf.isPending && invoicePdf.variables === false} onClick={() => invoicePdf.mutate(false)}>
                  {t('adminMembers.registration.done.downloadInvoice')}
                </Button>
                <Button variant="secondary" leftIcon={<Share2 aria-hidden className="size-4" />} loading={invoicePdf.isPending && invoicePdf.variables === true} onClick={() => invoicePdf.mutate(true)}>
                  {t('adminMembers.registration.done.shareInvoice')}
                </Button>
                <ShareInvoiceWhatsappButton invoiceId={invoice.id} invoiceNo={invoice.invoice_no} status={invoice.status} />
              </>
            )}
            {payment && (
              <>
                <Button variant="secondary" leftIcon={<Receipt aria-hidden className="size-4" />} loading={receiptPdf.isPending && receiptPdf.variables === false} onClick={() => receiptPdf.mutate(false)}>
                  {t('adminMembers.registration.done.downloadReceipt')}
                </Button>
                <Button variant="secondary" leftIcon={<Share2 aria-hidden className="size-4" />} loading={receiptPdf.isPending && receiptPdf.variables === true} onClick={() => receiptPdf.mutate(true)}>
                  {t('adminMembers.registration.done.shareReceipt')}
                </Button>
              </>
            )}
          </div>
          <p className="mt-2 text-xs text-muted">{t('adminMembers.registration.done.copyInAccount')}</p>
        </Card>
      )}

      {registrationPassword ? (
        <CredentialsHandover name={member.full_name} loginId={loginIdForPhone(member.phone)} password={registrationPassword} member passwordIsMobile={registrationUsesMobile} />
      ) : (
        <Notice tone={hasLogin ? 'positive' : 'info'} icon={<KeyRound />} title={hasLogin ? t('adminMembers.registration.done.loginCreated') : t('adminMembers.registration.done.noLogin')}>
          {hasLogin
            ? t('adminMembers.registration.done.loginCreatedBody', { name: member.full_name })
            : t('adminMembers.registration.done.noLoginBody')}
          {!hasLogin && (
            <div className="mt-3">
              <Button size="sm" variant="secondary" leftIcon={<KeyRound aria-hidden className="size-4" />} onClick={() => setLoginDialog(true)}>
                {t('adminMembers.registration.done.createLogin')}
              </Button>
            </div>
          )}
        </Notice>
      )}
      <LoginPasswordDialog
        open={loginDialog}
        onOpenChange={setLoginDialog}
        mode="create"
        name={member.full_name}
        phone={member.phone}
        memberMobileDefault
        onSave={(password, { useMobile }) => api.members.createLogin(member.id, useMobile ? undefined : password)}
        onSaved={() => {
          setLoginCreatedNow(true);
          void qc.invalidateQueries({ queryKey: ['member', member.id] });
          toast.success(t('adminMembers.detail.loginCreated'), { description: t('adminMembers.detail.loginCreatedDescription', { name: member.full_name }) });
        }}
      />

      <div className="flex flex-wrap justify-end gap-2">
        <Link to="/admin/members/new" reloadDocument className={buttonStyles({ variant: 'secondary' })}>{t('adminMembers.registration.done.registerAnother')}</Link>
        <Link to={`/admin/members/${member.id}`} className={buttonStyles({ variant: 'primary' })}>
          <FileText aria-hidden className="size-4" /> {t('adminMembers.registration.openRecord')}
        </Link>
      </div>
    </div>
  );
}
