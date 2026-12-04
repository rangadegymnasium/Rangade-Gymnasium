import { useEffect, useState } from 'react';
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { ArrowLeft, ArrowRight, Clock, Lock, Mail, MailCheck, ShieldAlert } from 'lucide-react';
import { useAuth } from '@/app/auth-context';
import { api } from '@/lib/api/client';
import { isApiError, userMessageForError } from '@/lib/api/errors';
import { Button, Input, Notice } from '@/components/ui';
import { AuthShell } from '@/pages/auth/AuthShell';
import { PasswordInput } from '@/pages/auth/password';
import { useCooldown } from '@/pages/member/shared';
import type { UserRole } from '@/types/domain';

const emailField = z.string().trim().min(1, 'Enter your email address').email('Enter a valid email address');

// Sign-in only checks that a password was typed: the policy is enforced when a password is set, and
// echoing it here would hint at account details.
const signInSchema = z.object({ email: emailField, password: z.string().min(1, 'Enter your password') });
const forgotSchema = z.object({ email: emailField });

type SignInValues = z.infer<typeof signInSchema>;
type ForgotValues = z.infer<typeof forgotSchema>;
type Mode = 'signin' | 'forgot';

const RESEND_COOLDOWN_SECONDS = 60;

const homeFor = (role: UserRole) => (role === 'admin' ? '/admin' : role === 'staff' ? '/staff' : '/member');

/** Maps sign-in failures to safe, generic copy. Never says whether an account exists. */
function signInError(error: unknown): { tone: 'danger' | 'warn'; title: string; body: string } {
  if (isApiError(error)) {
    switch (error.code) {
      case 'UNAUTHENTICATED':
      case 'NOT_FOUND':
      case 'VALIDATION':
        // Also used for paused/closed accounts that the auth server rejects before checking the password, so
        // the wording must not depend on whether the account exists.
        return { tone: 'danger', title: 'We couldn’t sign you in', body: 'The email or password is incorrect. Check both and try again, or reset your password. If the gym has paused your access, please speak to the front desk.' };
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

  const [rememberedEmail, setRememberedEmail] = useState('');

  return (
    <AuthShell
      title={mode === 'forgot' ? 'Reset your password' : 'Welcome back'}
      subtitle={mode === 'forgot' ? 'Enter the email you use with the gym and we’ll send you a secure reset link.' : 'Sign in to see your membership, payments and daily work.'}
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
        <ForgotPasswordForm defaultEmail={rememberedEmail} onBack={() => setMode('signin')} />
      ) : (
        <SignInForm
          onForgot={(email) => {
            setRememberedEmail(email);
            setMode('forgot');
          }}
          onSignIn={async (values) => {
            const user = await signIn(values.email.trim(), values.password);
            navigate(homeFor(user.role), { replace: true });
          }}
        />
      )}
    </AuthShell>
  );
}

function SignInForm({ onSignIn, onForgot }: { onSignIn: (values: SignInValues) => Promise<void>; onForgot: (email: string) => void }) {
  const [failure, setFailure] = useState<ReturnType<typeof signInError> | null>(null);
  const { register, handleSubmit, getValues, setFocus, formState: { errors, isSubmitting } } = useForm<SignInValues>({
    resolver: zodResolver(signInSchema),
    defaultValues: { email: '', password: '' },
  });

  useEffect(() => {
    setFocus('email');
  }, [setFocus]);

  const onSubmit = async (values: SignInValues) => {
    setFailure(null);
    try {
      await onSignIn(values);
    } catch (error) {
      setFailure(signInError(error));
    }
  };

  return (
    <form noValidate onSubmit={handleSubmit(onSubmit)} className="space-y-4" aria-describedby={failure ? 'signin-failure' : undefined}>
      <Input
        label="Email"
        type="email"
        inputMode="email"
        autoComplete="username"
        autoCapitalize="none"
        spellCheck={false}
        required
        leftAdornment={<Mail aria-hidden className="size-4" />}
        {...register('email')}
        error={errors.email?.message}
      />
      <div>
        <PasswordInput
          label="Password"
          autoComplete="current-password"
          required
          leftAdornment={<Lock aria-hidden className="size-4" />}
          {...register('password')}
          error={errors.password?.message}
        />
        <div className="mt-1 flex justify-end">
          <button
            type="button"
            onClick={() => onForgot(getValues('email'))}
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
      <p className="text-center text-xs text-muted">New member? The gym sends you an invite to activate your account.</p>
    </form>
  );
}

function ForgotPasswordForm({ defaultEmail, onBack }: { defaultEmail: string; onBack: () => void }) {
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
    <form noValidate onSubmit={handleSubmit((v) => send(v.email))} className="space-y-4">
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
      />
      {failure && <Notice tone="danger">{failure}</Notice>}
      <Button type="submit" size="lg" fullWidth loading={isSubmitting} loadingText="Sending…" disabled={cooldown.active}>
        {cooldown.active ? `Try again in ${cooldown.remaining}s` : 'Send reset link'}
      </Button>
      <Button variant="ghost" fullWidth leftIcon={<ArrowLeft aria-hidden className="size-4" />} onClick={onBack}>
        Back to sign in
      </Button>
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
