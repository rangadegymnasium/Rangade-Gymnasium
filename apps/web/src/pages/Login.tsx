import { useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { ArrowLeft, ArrowRight, Clock, Lock, Mail, MailCheck, Phone, ShieldAlert, UserRound } from 'lucide-react';
import { useAuth } from '@/app/auth-context';
import { api } from '@/lib/api/client';
import { isApiError, userMessageForError } from '@/lib/api/errors';
import { Button, Input, Notice, Tabs } from '@/components/ui';
import { GYM_FACTS, telLink } from '@/lib/gym-facts';
import { authEmailFromIdentifier, isMobileIdentifier, memberNameProblem } from '@/lib/login-id';
import { AuthShell } from '@/pages/auth/AuthShell';
import { PasswordInput } from '@/pages/auth/password';
import { useCooldown } from '@/pages/member/shared';
import type { UserRole } from '@/types/domain';

const emailField = z.string().trim().min(1, 'Enter your email address').email('Enter a valid email address');

/** Members and staff sign in with their 10-digit mobile number; the owner/admin signs in with email. */
const identifierField = z
  .string()
  .trim()
  .min(1, 'Enter your mobile number or email')
  .refine((value) => authEmailFromIdentifier(value) !== null, 'Enter a 10-digit mobile number or a valid email address');

/**
 * Members sign in with their registered full name (owner decision, 2026-12-05). A mobile number or email typed here
 * still works, so members who already had a mobile-number login are not locked out.
 */
const memberNameField = z
  .string()
  .trim()
  .superRefine((value, ctx) => {
    if (authEmailFromIdentifier(value) !== null) return;
    const problem = memberNameProblem(value);
    if (problem) ctx.addIssue({ code: 'custom', message: problem });
  });

// Sign-in only checks that a password was typed: the policy is enforced when a password is set, and
// echoing it here would hint at account details.
const passwordField = z.string().min(1, 'Enter your password');
const signInSchema = z.object({ identifier: identifierField, password: passwordField });
const memberSignInSchema = z.object({ identifier: memberNameField, password: passwordField });
const forgotSchema = z.object({ email: emailField });

type SignInValues = z.infer<typeof signInSchema>;
type ForgotValues = z.infer<typeof forgotSchema>;
type Mode = 'signin' | 'forgot';
/** Which sign-in form is shown: members (full name) or staff and the owner (mobile number / email). */
export type LoginAudience = 'member' | 'staff';

const AUDIENCE_STORAGE_KEY = 'rangade.login.audience';

function readAudience(): LoginAudience {
  try {
    return window.localStorage.getItem(AUDIENCE_STORAGE_KEY) === 'staff' ? 'staff' : 'member';
  } catch {
    return 'member';
  }
}

function saveAudience(audience: LoginAudience) {
  try {
    window.localStorage.setItem(AUDIENCE_STORAGE_KEY, audience);
  } catch {
    // Private mode / storage disabled: the choice just isn't remembered.
  }
}

const RESEND_COOLDOWN_SECONDS = 60;

const homeFor = (role: UserRole) => (role === 'admin' ? '/admin' : role === 'staff' ? '/staff' : '/member');

/** Maps sign-in failures to safe, generic copy. Never says whether an account exists. */
function signInError(error: unknown, audience: LoginAudience): { tone: 'danger' | 'warn'; title: string; body: string } {
  if (isApiError(error)) {
    switch (error.code) {
      case 'UNAUTHENTICATED':
      case 'NOT_FOUND':
      case 'VALIDATION':
        // Also used for paused/closed accounts that the auth server rejects before checking the password, so
        // the wording must not depend on whether the account exists.
        return audience === 'member'
          ? { tone: 'danger', title: 'We couldn’t sign you in', body: 'The name or password is incorrect. Use your full name as the gym registered it. First time? Your password is your registered mobile number. If you have forgotten your password or the gym has paused your access, please speak to the front desk.' }
          : { tone: 'danger', title: 'We couldn’t sign you in', body: 'The mobile number, email or password is incorrect. Check both and try again. If you have forgotten your password or the gym has paused your access, please speak to the front desk.' };
      case 'FORBIDDEN':
        return { tone: 'warn', title: 'This account is not active', body: 'Your access has been paused or closed by the gym. Please speak to the gym front desk or owner to restore it.' };
      case 'RATE_LIMITED':
        return { tone: 'warn', title: 'Too many attempts', body: 'For your security, sign-in is paused for a few minutes. Please wait and try again.' };
      case 'NOT_CONFIGURED':
      case 'PROVIDER_ERROR':
        return { tone: 'warn', title: 'Sign-in is temporarily unavailable', body: 'Please try again in a little while. Nothing about your account has changed.' };
      default:
        break;
    }
  }
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return { tone: 'warn', title: 'You’re offline', body: 'Connect to the internet and try again.' };
  }
  if (/network unavailable|failed to fetch|networkerror/i.test(userMessageForError(error))) {
    return { tone: 'warn', title: 'Couldn’t reach the gym’s server', body: 'Check your connection and try again. Nothing about your account has changed.' };
  }
  return { tone: 'danger', title: 'Something went wrong', body: userMessageForError(error) };
}

export default function Login() {
  const { signIn } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const [params, setParams] = useSearchParams();
  const mode: Mode = params.get('mode') === 'forgot' ? 'forgot' : 'signin';
  const reason = (location.state as { reason?: string } | null)?.reason;

  const setMode = (next: Mode) => {
    const nextParams = new URLSearchParams(params);
    if (next === 'forgot') nextParams.set('mode', 'forgot');
    else nextParams.delete('mode');
    setParams(nextParams, { replace: true });
  };

  const [rememberedIdentifier, setRememberedIdentifier] = useState('');
  const [audience, setAudienceState] = useState<LoginAudience>(readAudience);
  // Focus the first field on arrival, but not after a tab switch (focus stays on the tab for keyboard users).
  const switchedAudience = useRef(false);
  const setAudience = (next: string) => {
    const value: LoginAudience = next === 'staff' ? 'staff' : 'member';
    switchedAudience.current = true;
    setAudienceState(value);
    saveAudience(value);
  };

  const forgotSubtitle = audience === 'member'
    ? 'We email a reset link to the email you gave the gym. No email on file? The front desk resets it for you.'
    : 'Staff: the gym resets it for you. Gym owner: we email you a secure reset link.';

  return (
    <AuthShell
      title={mode === 'forgot' ? 'Reset your password' : 'Welcome back'}
      subtitle={mode === 'forgot' ? forgotSubtitle : 'Sign in to see your membership, payments and daily work.'}
      footer={<DemoAccounts />}
    >
      {reason === 'inactivity' && mode === 'signin' && (
        <Notice tone="info" icon={<Clock />} className="mb-4">
          You were signed out after a period of inactivity.
        </Notice>
      )}
      {reason === 'revoked' && mode === 'signin' && (
        <Notice tone="warn" icon={<ShieldAlert />} className="mb-4">
          Your session ended because your account details changed. Please sign in again.
        </Notice>
      )}
      {mode === 'forgot' ? (
        <ForgotPassword audience={audience} identifier={rememberedIdentifier} onBack={() => setMode('signin')} />
      ) : (
        <>
          <Tabs
            variant="pill"
            label="Sign in as"
            selectFromCount={0}
            className="mb-5"
            value={audience}
            onValueChange={setAudience}
            items={[{ value: 'member', label: 'Member' }, { value: 'staff', label: 'Staff / Owner' }]}
          />
          <SignInForm
            key={audience}
            audience={audience}
            focusOnMount={!switchedAudience.current}
            onForgot={(identifier) => {
              setRememberedIdentifier(identifier.trim());
              setMode('forgot');
            }}
            onSignIn={async (values) => {
              const user = await signIn(values.identifier.trim(), values.password);
              navigate(homeFor(user.role), { replace: true });
            }}
          />
        </>
      )}
    </AuthShell>
  );
}

interface SignInFormProps {
  audience: LoginAudience;
  focusOnMount: boolean;
  onSignIn: (values: SignInValues) => Promise<void>;
  onForgot: (identifier: string) => void;
}

function SignInForm({ audience, focusOnMount, onSignIn, onForgot }: SignInFormProps) {
  const member = audience === 'member';
  const [failure, setFailure] = useState<ReturnType<typeof signInError> | null>(null);
  const { register, handleSubmit, getValues, setFocus, formState: { errors, isSubmitting } } = useForm<SignInValues>({
    resolver: zodResolver(member ? memberSignInSchema : signInSchema),
    defaultValues: { identifier: '', password: '' },
  });

  useEffect(() => {
    if (focusOnMount) setFocus('identifier');
  }, [focusOnMount, setFocus]);

  const onSubmit = async (values: SignInValues) => {
    setFailure(null);
    try {
      await onSignIn(values);
    } catch (error) {
      setFailure(signInError(error, audience));
    }
  };

  return (
    <form noValidate onSubmit={handleSubmit(onSubmit)} className="space-y-4" aria-describedby={failure ? 'signin-failure' : undefined}>
      {member ? (
        <Input
          label="Full name"
          type="text"
          autoComplete="name"
          autoCapitalize="words"
          autoCorrect="off"
          spellCheck={false}
          required
          leftAdornment={<UserRound aria-hidden className="size-4" />}
          {...register('identifier')}
          error={errors.identifier?.message}
          hint="Your full name as registered with the gym."
        />
      ) : (
        <Input
          label="Mobile number or email"
          type="text"
          autoComplete="username"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          required
          leftAdornment={<UserRound aria-hidden className="size-4" />}
          {...register('identifier')}
          error={errors.identifier?.message}
          hint="Staff: your 10-digit mobile number. Gym owner: your email."
        />
      )}
      <div>
        <PasswordInput
          label="Password"
          autoComplete="current-password"
          required
          leftAdornment={<Lock aria-hidden className="size-4" />}
          {...register('password')}
          error={errors.password?.message}
          hint={member ? 'First time? Your password is your registered mobile number.' : undefined}
        />
        <div className="mt-1 flex justify-end">
          <button
            type="button"
            onClick={() => onForgot(getValues('identifier'))}
            className="focus-ring -mr-1 inline-flex min-h-11 items-center rounded-lg px-1 text-sm font-semibold text-info-fg hover:underline"
          >
            Forgot password?
          </button>
        </div>
      </div>
      {failure && (
        <div id="signin-failure">
          <Notice tone={failure.tone} title={failure.title}>{failure.body}</Notice>
        </div>
      )}
      <Button type="submit" size="lg" fullWidth loading={isSubmitting} loadingText="Signing in…" rightIcon={<ArrowRight aria-hidden className="size-5" />}>
        Sign in
      </Button>
      <p className="text-center text-xs text-muted">
        {member
          ? 'Not registered yet? Join at the gym front desk, then sign in with your name and mobile number.'
          : 'New staff? The gym owner creates your login and gives you your password.'}
      </p>
    </form>
  );
}

/**
 * Members reset by email when they gave the gym one; otherwise (and for staff, whose mobile-number logins have no
 * mailbox) the gym front desk resets it. The owner/admin gets an email link. Staff start on the front-desk answer
 * unless an email was typed on sign-in; members start on the email form unless a mobile number was typed.
 */
function ForgotPassword({ audience, identifier, onBack }: { audience: LoginAudience; identifier: string; onBack: () => void }) {
  const member = audience === 'member';
  const [view, setView] = useState<'desk' | 'email'>(() => {
    if (identifier.includes('@')) return 'email';
    if (isMobileIdentifier(identifier)) return 'desk';
    return member ? 'email' : 'desk';
  });
  if (view === 'email') {
    return <ForgotPasswordForm audience={audience} defaultEmail={identifier.includes('@') ? identifier : ''} onBack={onBack} onDesk={() => setView('desk')} />;
  }
  return <AskFrontDesk audience={audience} mobile={isMobileIdentifier(identifier)} onBack={onBack} onEmail={() => setView('email')} />;
}

function AskFrontDesk({ audience, mobile, onBack, onEmail }: { audience: LoginAudience; mobile: boolean; onBack: () => void; onEmail: () => void }) {
  const member = audience === 'member' && !mobile;
  return (
    <div className="space-y-5">
      <div role="status" className="flex flex-col items-center text-center">
        <span aria-hidden className="mb-4 flex size-16 items-center justify-center rounded-full bg-teal/15 text-info-fg">
          <Phone className="size-8" />
        </span>
        <p className="font-display text-xl font-bold">Ask the gym front desk to reset your password</p>
        {member ? (
          <p className="mt-1 text-sm text-muted">
            No email on file with the gym? Visit or call the front desk and they will set a new password for you.
          </p>
        ) : (
          <p className="mt-1 text-sm text-muted">
            {mobile ? 'You sign in with your mobile number' : 'Staff sign in with their mobile number'}, so there is no reset email. Visit or call
            the front desk and they will set a new password for you.
          </p>
        )}
      </div>
      <a
        href={telLink(GYM_FACTS.phoneE164)}
        className="focus-ring flex min-h-11 w-full items-center justify-center gap-2 rounded-xl border border-line px-3 text-sm font-semibold tabular"
      >
        <Phone aria-hidden className="size-4" /> Call {GYM_FACTS.phoneDisplay}
      </a>
      <Button variant="ghost" fullWidth leftIcon={<ArrowLeft aria-hidden className="size-4" />} onClick={onBack}>
        Back to sign in
      </Button>
      <p className="text-center text-xs text-muted">
        {member ? 'Gave the gym an email?' : 'Gym owner?'}{' '}
        <button type="button" onClick={onEmail} className="focus-ring inline-flex min-h-11 items-center rounded-lg px-1 font-semibold text-info-fg hover:underline">
          Reset by email
        </button>
      </p>
    </div>
  );
}

function ForgotPasswordForm({ audience, defaultEmail, onBack, onDesk }: { audience: LoginAudience; defaultEmail: string; onBack: () => void; onDesk: () => void }) {
  const member = audience === 'member';
  const [sentTo, setSentTo] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const cooldown = useCooldown(RESEND_COOLDOWN_SECONDS);
  const [resending, setResending] = useState(false);
  const { register, handleSubmit, formState: { errors, isSubmitting } } = useForm<ForgotValues>({
    resolver: zodResolver(forgotSchema),
    defaultValues: { email: defaultEmail },
  });

  const send = async (email: string) => {
    setFailure(null);
    if (isMobileIdentifier(email)) {
      onDesk();
      return;
    }
    try {
      await api.auth.requestPasswordReset(email.trim());
      setSentTo(email.trim());
      cooldown.start();
    } catch (error) {
      if (isApiError(error) && (error.code === 'RATE_LIMITED' || error.code === 'NOT_FOUND' || error.code === 'UNAUTHENTICATED' || error.code === 'FORBIDDEN')) {
        // Never reveal whether an account exists: treat as sent. The auth server rate-limits repeat requests only
        // for addresses that have an account, so a distinct "too many requests" answer would confirm the account.
        setSentTo(email.trim());
        cooldown.start();
      } else {
        setFailure('We couldn’t send the link right now. Check your connection and try again.');
      }
    }
  };

  if (sentTo) {
    return (
      <div className="space-y-5">
        <div role="status" className="flex flex-col items-center text-center">
          <span aria-hidden className="mb-4 flex size-16 items-center justify-center rounded-full bg-teal/15 text-info-fg">
            <MailCheck className="size-8" />
          </span>
          <p className="font-display text-xl font-bold">Check your email</p>
          <p className="mt-1 text-sm text-muted">
            If an account matches <span className="break-all font-semibold text-fg">{sentTo}</span>, a password reset link is on its way. The link works once and expires soon.
          </p>
          <p className="mt-2 text-xs text-muted">
            Nothing after a few minutes? Check spam, then try again later — reset emails can only be sent a few times an hour.
          </p>
        </div>
        {failure && <Notice tone="warn">{failure}</Notice>}
        <Button
          variant="secondary"
          fullWidth
          disabled={cooldown.active}
          loading={resending}
          onClick={() => {
            setResending(true);
            void send(sentTo).finally(() => setResending(false));
          }}
        >
          {cooldown.active ? `Resend link in ${cooldown.remaining}s` : 'Resend link'}
        </Button>
        <Button variant="ghost" fullWidth leftIcon={<ArrowLeft aria-hidden className="size-4" />} onClick={onBack}>
          Back to sign in
        </Button>
        {api.mode === 'demo' && <p className="text-center text-[11px] text-muted">Demo mode: no email is actually sent.</p>}
      </div>
    );
  }

  return (
    <form
      noValidate
      onSubmit={(event) => {
        // A mobile number typed here goes to the front-desk answer instead of failing email validation.
        const typed = (event.currentTarget.elements.namedItem('email') as HTMLInputElement | null)?.value ?? '';
        if (isMobileIdentifier(typed)) {
          event.preventDefault();
          onDesk();
          return;
        }
        void handleSubmit((v) => send(v.email))(event);
      }}
      className="space-y-4"
    >
      <Input
        label="Email"
        type="email"
        inputMode="email"
        autoComplete="username"
        autoCapitalize="none"
        spellCheck={false}
        required
        autoFocus
        leftAdornment={<Mail aria-hidden className="size-4" />}
        {...register('email')}
        error={errors.email?.message}
        hint={member ? 'Enter the email you gave the gym. We’ll send a reset link.' : 'For the gym owner’s email login. Staff: ask the front desk.'}
      />
      {failure && <Notice tone="danger">{failure}</Notice>}
      <Button type="submit" size="lg" fullWidth loading={isSubmitting} loadingText="Sending…" disabled={cooldown.active}>
        {cooldown.active ? `Try again in ${cooldown.remaining}s` : 'Send reset link'}
      </Button>
      <Button variant="ghost" fullWidth leftIcon={<ArrowLeft aria-hidden className="size-4" />} onClick={onBack}>
        Back to sign in
      </Button>
      {member && (
        <p className="text-center text-xs text-muted">
          No email on file?{' '}
          <button type="button" onClick={onDesk} className="focus-ring inline-flex min-h-11 items-center rounded-lg px-1 font-semibold text-info-fg hover:underline">
            Ask the front desk
          </button>
        </p>
      )}
    </form>
  );
}

/** Dev-only demo account picker (never rendered against Supabase or in production builds). */
function DemoAccounts() {
  const { signIn } = useAuth();
  const navigate = useNavigate();
  const [accounts, setAccounts] = useState<Array<{ email: string; password: string; label: string }>>([]);
  const [busy, setBusy] = useState<string | null>(null);

  useEffect(() => {
    if (import.meta.env.DEV && api.mode === 'demo') {
      void import('@/lib/demo').then(({ DEMO_CREDENTIALS }) => setAccounts(DEMO_CREDENTIALS));
    }
  }, []);

  if (accounts.length === 0) return null;
  return (
    <div className="rounded-3xl border border-dashed border-line p-4">
      <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted">Demo accounts</p>
      <div className="flex flex-wrap gap-2">
        {accounts.map((account) => (
          <Button
            key={account.email}
            size="sm"
            variant="secondary"
            className="rounded-full"
            loading={busy === account.email}
            onClick={async () => {
              setBusy(account.email);
              try {
                const user = await signIn(account.email, account.password);
                navigate(homeFor(user.role), { replace: true });
              } finally {
                setBusy(null);
              }
            }}
          >
            {account.label}
          </Button>
        ))}
      </div>
    </div>
  );
}
