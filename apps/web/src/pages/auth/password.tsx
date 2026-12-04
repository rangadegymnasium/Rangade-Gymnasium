import type React from 'react';
import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useForm, useWatch } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { Check, Eye, EyeOff, KeyRound, ShieldCheck, X } from 'lucide-react';
import { api } from '@/lib/api/client';
import { isApiError, userMessageForError } from '@/lib/api/errors';
import { Button, Input, LoadingState, Notice, buttonStyles, cn } from '@/components/ui';

/** Strong password policy for new passwords (reset + activation). Sign-in itself only checks that a password was entered. */
export const passwordRules = [
  { id: 'length', label: 'At least 10 characters', test: (v: string) => v.length >= 10 },
  { id: 'case', label: 'Upper and lower case letters', test: (v: string) => /[a-z]/.test(v) && /[A-Z]/.test(v) },
  { id: 'number', label: 'At least one number', test: (v: string) => /\d/.test(v) },
  { id: 'symbol', label: 'At least one symbol, e.g. ! @ # $', test: (v: string) => /[^A-Za-z0-9\s]/.test(v) },
  { id: 'spaces', label: 'No spaces at the start or end', test: (v: string) => v.length > 0 && v.trim() === v },
] as const;

const COMMON = ['password', 'rangade', 'gymnasium', '12345678', 'qwerty', 'letmein', 'welcome'];

export const newPasswordSchema = z
  .object({
    password: z
      .string()
      .max(72, 'Use 72 characters or fewer')
      .superRefine((value, ctx) => {
        const failed = passwordRules.find((rule) => !rule.test(value));
        if (failed) ctx.addIssue({ code: 'custom', message: `Password needs: ${failed.label.toLowerCase()}` });
        else if (COMMON.some((word) => value.toLowerCase().includes(word))) ctx.addIssue({ code: 'custom', message: 'Avoid common words such as the gym name or “password”' });
      }),
    confirm_password: z.string().min(1, 'Re-enter the password'),
  })
  .refine((v) => v.password === v.confirm_password, { message: 'The passwords do not match', path: ['confirm_password'] });

type NewPasswordValues = z.infer<typeof newPasswordSchema>;

export function passwordStrength(value: string): 0 | 1 | 2 | 3 | 4 {
  const passed = passwordRules.filter((r) => r.test(value)).length;
  if (!value) return 0;
  if (passed <= 2) return 1;
  if (passed === 3 || passed === 4) return 2;
  return value.length >= 14 ? 4 : 3;
}

const strengthLabel = ['', 'Weak', 'Fair', 'Strong', 'Very strong'] as const;
const strengthColour = ['bg-line', 'bg-danger', 'bg-brand', 'bg-mint', 'bg-mint'] as const;

export function PasswordChecklist({ value }: { value: string }) {
  const strength = passwordStrength(value);
  return (
    <div aria-live="polite" className="rounded-2xl bg-surface-sunken p-3.5">
      <div className="mb-2.5 flex items-center justify-between text-xs">
        <span className="font-medium text-muted">Password strength</span>
        <span className="font-semibold text-fg">{strengthLabel[strength] || '—'}</span>
      </div>
      <div className="mb-3 grid grid-cols-4 gap-1.5" aria-hidden>
        {[1, 2, 3, 4].map((step) => (
          <span key={step} className={cn('h-1.5 rounded-full transition-colors', strength >= step ? strengthColour[strength] : 'bg-line')} />
        ))}
      </div>
      <ul className="space-y-1.5 text-xs">
        {passwordRules.map((rule) => {
          const ok = rule.test(value);
          return (
            <li key={rule.id} className={cn('flex items-center gap-2', ok ? 'text-positive-fg' : 'text-muted')}>
              {ok ? <Check aria-hidden className="size-3.5" /> : <X aria-hidden className="size-3.5" />}
              <span>{rule.label}</span>
              <span className="sr-only">{ok ? '(done)' : '(not yet)'}</span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

export function PasswordInput(props: React.ComponentProps<typeof Input>) {
  const [visible, setVisible] = useState(false);
  return (
    <Input
      {...props}
      className={cn('pr-12', props.className)}
      type={visible ? 'text' : 'password'}
      rightAdornment={
        <button
          type="button"
          onClick={() => setVisible((v) => !v)}
          aria-label={visible ? 'Hide password' : 'Show password'}
          aria-pressed={visible}
          className="focus-ring -mr-3 flex size-11 items-center justify-center rounded-lg text-muted hover:text-fg"
        >
          {visible ? <EyeOff aria-hidden className="size-4" /> : <Eye aria-hidden className="size-4" />}
        </button>
      }
    />
  );
}

type LinkState = 'checking' | 'ready' | 'invalid';

/**
 * Waits for the recovery/invite session that Supabase creates from the email link.
 * If no session appears the link is treated as invalid or expired.
 */
export function useLinkSession(): LinkState {
  const [state, setState] = useState<LinkState>('checking');
  useEffect(() => {
    let cancelled = false;
    let timer: number | undefined;
    const check = async () => {
      const user = await api.auth.getCurrentUser().catch(() => null);
      if (cancelled) return;
      if (user) setState('ready');
      return user;
    };
    void check().then((user) => {
      if (!user && !cancelled) timer = window.setTimeout(() => { void check().then((u) => { if (!u && !cancelled) setState('invalid'); }); }, 2500);
    });
    const unsubscribe = api.auth.onAuthStateChange(() => { void check(); });
    return () => {
      cancelled = true;
      if (timer) window.clearTimeout(timer);
      unsubscribe();
    };
  }, []);
  return state;
}

/** Shared "choose a new password" form for reset and activation. */
export function NewPasswordForm({ submitLabel, onSaved }: { submitLabel: string; onSaved: () => Promise<void> | void }) {
  const [serverError, setServerError] = useState<string | null>(null);
  const [expired, setExpired] = useState(false);
  const { register, handleSubmit, control, formState: { errors, isSubmitting } } = useForm<NewPasswordValues>({
    resolver: zodResolver(newPasswordSchema),
    defaultValues: { password: '', confirm_password: '' },
    mode: 'onTouched',
  });
  const password = useWatch({ control, name: 'password' }) ?? '';

  const onSubmit = async (values: NewPasswordValues) => {
    setServerError(null);
    try {
      await api.auth.updatePassword(values.password);
      await onSaved();
    } catch (cause) {
      if (isApiError(cause) && cause.code === 'UNAUTHENTICATED') {
        setExpired(true);
        return;
      }
      setServerError(userMessageForError(cause));
    }
  };

  if (expired) return <InvalidLink />;

  return (
    <form noValidate onSubmit={handleSubmit(onSubmit)} className="space-y-4">
      <PasswordInput label="New password" required autoComplete="new-password" {...register('password')} error={errors.password?.message} />
      <PasswordChecklist value={password} />
      <PasswordInput label="Confirm new password" required autoComplete="new-password" {...register('confirm_password')} error={errors.confirm_password?.message} />
      {serverError && <Notice tone="danger">{serverError}</Notice>}
      <Button type="submit" size="lg" fullWidth loading={isSubmitting} loadingText="Saving…" leftIcon={<KeyRound aria-hidden className="size-5" />}>
        {submitLabel}
      </Button>
    </form>
  );
}

export function InvalidLink() {
  return (
    <div className="space-y-4 text-center">
      <Notice tone="warn" title="This link has expired or was already used">
        For your security, links work once and only for a short time. Request a new one from the sign-in screen.
      </Notice>
      <Link to="/login?mode=forgot" replace className={buttonStyles({ variant: 'primary', size: 'lg', fullWidth: true })}>
        Request a new link
      </Link>
      <Link to="/login" replace className={buttonStyles({ variant: 'ghost', fullWidth: true })}>
        Back to sign in
      </Link>
    </div>
  );
}

export function LinkChecking() {
  return <LoadingState label="Checking your link" variant="detail" />;
}

export function SavedPanel({ title, body, actionLabel, onAction }: { title: string; body: string; actionLabel: string; onAction: () => void }) {
  return (
    <div role="status" className="flex flex-col items-center text-center">
      <span aria-hidden className="mb-4 flex size-16 items-center justify-center rounded-full bg-mint/20 text-positive-fg">
        <ShieldCheck className="size-8" />
      </span>
      <p className="font-display text-xl font-bold">{title}</p>
      <p className="mt-1 text-sm text-muted">{body}</p>
      <Button size="lg" fullWidth className="mt-6" onClick={onAction}>{actionLabel}</Button>
    </div>
  );
}
