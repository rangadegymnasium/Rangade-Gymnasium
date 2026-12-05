import { useId, useState } from 'react';
import { Copy, Eye, EyeOff, KeyRound, Wand2 } from 'lucide-react';
import { Button, Dialog, Input, Notice, RadioGroup, toast } from '@/components/ui';
import { displayLoginId, generatePassword, loginEmailForMobile, normaliseMobile, passwordProblem, PASSWORD_MIN } from '@/lib/login-id';
import { userMessageForError } from '@/lib/api/errors';

/**
 * Admin-created logins (owner decision 2026-12-04): staff login ID = their 10-digit mobile number,
 * password = one the admin sets and hands over. No email invitations.
 * Members (owner decision 2026-12-05) sign in with their registered full name + a password that is, by default,
 * their registered mobile number; their login is also created automatically on their first sign-in.
 */

/** "98765 43210" for a valid Indian mobile, otherwise the value as typed. */
export function loginIdForPhone(phone: string | null | undefined): string {
  const mobile = normaliseMobile(phone);
  return mobile ? displayLoginId(loginEmailForMobile(mobile)) : String(phone ?? '');
}

export const PASSWORD_HINT = `At least ${PASSWORD_MIN} characters, with letters and numbers.`;

/**
 * Problem with a member login password, or null. The member's own 10-digit mobile number is always accepted
 * (it is the default); anything else follows the normal rule. Same rule as the server (_shared/logins.ts).
 */
export function memberPasswordProblem(password: string, phone: string | null | undefined): string | null {
  const mobile = normaliseMobile(phone);
  if (mobile && password === mobile) return null;
  return passwordProblem(password);
}

/** Password input for a login the admin sets: show/hide toggle and a "Generate" button. Controlled. */
export function LoginPasswordField({
  value,
  onChange,
  error,
  label = 'Password',
  hint = PASSWORD_HINT,
  disabled,
  name = 'login_password',
}: {
  value: string;
  onChange: (value: string) => void;
  error?: string | null;
  label?: string;
  hint?: string;
  disabled?: boolean;
  name?: string;
}) {
  const [visible, setVisible] = useState(false);
  return (
    <div className="flex flex-col gap-2 sm:flex-row sm:items-start">
      <Input
        label={label}
        required
        name={name}
        containerClassName="flex-1"
        className="pr-12 font-mono"
        type={visible ? 'text' : 'password'}
        autoComplete="new-password"
        autoCapitalize="off"
        autoCorrect="off"
        spellCheck={false}
        value={value}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value)}
        hint={hint}
        error={error}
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
      <Button
        type="button"
        variant="secondary"
        className="sm:mt-7"
        disabled={disabled}
        leftIcon={<Wand2 aria-hidden className="size-4" />}
        onClick={() => {
          onChange(generatePassword());
          setVisible(true);
        }}
      >
        Generate
      </Button>
    </div>
  );
}

async function copyCredentials(text: string) {
  try {
    await navigator.clipboard.writeText(text);
    toast.success('Login details copied');
  } catch {
    toast.error('Couldn’t copy. Write the details down instead.');
  }
}

/**
 * Shows a new login's ID + password once, so the admin can hand it over. For members (`member`), the login is
 * their full name; `passwordIsMobile` says the password is their mobile number.
 */
export function CredentialsHandover({
  name,
  loginId,
  password,
  className,
  member = false,
  passwordIsMobile = false,
}: {
  name: string;
  loginId: string;
  password: string;
  className?: string;
  member?: boolean;
  passwordIsMobile?: boolean;
}) {
  const headingId = useId();
  const passwordText = passwordIsMobile ? `their mobile number (${password})` : password;
  const copyText = member ? `Login: full name ${name}\nPassword: ${passwordText}` : `Login ID (mobile): ${loginId}\nPassword: ${password}`;
  return (
    <Notice tone="positive" icon={<KeyRound />} className={className} title={<span id={headingId}>Give these sign-in details to {name}</span>}>
      <dl aria-labelledby={headingId} className="mt-2 grid gap-2 text-fg sm:grid-cols-2">
        <div>
          <dt className="text-xs font-semibold uppercase tracking-wide text-muted">{member ? 'Login: full name' : 'Login ID (mobile number)'}</dt>
          <dd className={member ? 'break-words text-base' : 'font-mono text-base tabular'} data-testid="handover-login-id">{member ? name : loginId}</dd>
        </div>
        <div>
          <dt className="text-xs font-semibold uppercase tracking-wide text-muted">{passwordIsMobile ? 'Password: their mobile number' : 'Password'}</dt>
          <dd className="break-all font-mono text-base" data-testid="handover-password">{password}</dd>
        </div>
      </dl>
      <p className="mt-2">
        {passwordIsMobile
          ? 'They can change it after signing in. If they forget it, reset it to their mobile number from their record.'
          : 'This password will not be shown again. If it is lost, reset it from the person’s record.'}
      </p>
      <Button size="sm" variant="secondary" className="mt-3" leftIcon={<Copy aria-hidden className="size-4" />} onClick={() => void copyCredentials(copyText)}>
        Copy login details
      </Button>
    </Notice>
  );
}

/**
 * Create a login (members) or reset a login's password (members and staff). After saving, the dialog shows
 * the login ID + password once for hand-over. With `memberMobileDefault`, the login is a member's: they sign in
 * with their full name, and the password defaults to their mobile number (letters rule skipped for it).
 */
export function LoginPasswordDialog({
  open,
  onOpenChange,
  mode,
  name,
  phone,
  onSave,
  onSaved,
  memberMobileDefault = false,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  mode: 'create' | 'reset';
  name: string;
  /** The mobile number the login uses (for resets, the number it was created with). */
  phone: string;
  /** Called with the password to set; `useMobile` is true when it is the member's mobile number (default). */
  onSave: (password: string, options: { useMobile: boolean }) => Promise<unknown>;
  onSaved?: () => void;
  /** Member login: sign-in is their full name and the password defaults to their mobile number. */
  memberMobileDefault?: boolean;
}) {
  const mobile = memberMobileDefault ? normaliseMobile(phone) : null;
  const [choice, setChoice] = useState<'mobile' | 'custom'>('mobile');
  const useMobile = Boolean(mobile) && choice === 'mobile';
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitted, setSubmitted] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState<{ password: string; isMobile: boolean } | null>(null);
  const loginId = loginIdForPhone(phone);
  const problem = useMobile ? null : memberMobileDefault ? memberPasswordProblem(password, phone) : passwordProblem(password);

  const close = (next: boolean) => {
    if (!next) {
      setPassword('');
      setChoice('mobile');
      setError(null);
      setSubmitted(false);
      setSaved(null);
    }
    onOpenChange(next);
  };

  const submit = async () => {
    setSubmitted(true);
    setError(null);
    if (problem) return;
    setSaving(true);
    const value = useMobile && mobile ? mobile : password;
    try {
      await onSave(value, { useMobile });
      setSaved({ password: value, isMobile: useMobile });
      onSaved?.();
    } catch (e) {
      setError(userMessageForError(e));
    } finally {
      setSaving(false);
    }
  };

  const title = saved ? (mode === 'create' ? 'Login created' : 'Password reset') : mode === 'create' ? `Create a login for ${name}` : `Reset ${name}’s password`;
  const formId = `login-password-${mode}`;
  return (
    <Dialog
      open={open}
      onOpenChange={close}
      title={title}
      description={
        saved
          ? undefined
          : memberMobileDefault
            ? mode === 'create'
              ? 'Members sign in with their full name and this password. A login is also created automatically the first time they sign in with their name and mobile number.'
              : 'Members sign in with their full name and this password. They are signed out on all devices.'
            : mode === 'create'
              ? 'They sign in with their mobile number and the password you set here. Hand the password over in person.'
              : 'Set a new password and hand it over in person. They are signed out on all devices.'
      }
      dismissible={!saving}
      footer={
        saved ? (
          <Button onClick={() => close(false)}>Done</Button>
        ) : (
          <>
            <Button variant="secondary" onClick={() => close(false)} disabled={saving}>Cancel</Button>
            <Button type="submit" form={formId} loading={saving}>{mode === 'create' ? 'Create login' : 'Set new password'}</Button>
          </>
        )
      }
    >
      {saved ? (
        <CredentialsHandover name={name} loginId={loginId} password={saved.password} member={memberMobileDefault} passwordIsMobile={saved.isMobile} />
      ) : (
        <form
          id={formId}
          noValidate
          className="space-y-4 pb-2"
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
        >
          {memberMobileDefault ? (
            <div>
              <p className="text-sm font-medium text-fg">Login</p>
              <p className="break-words text-base text-fg">{name}</p>
              <p className="text-xs text-muted">Their full name, as registered</p>
            </div>
          ) : (
            <div>
              <p className="text-sm font-medium text-fg">Login ID</p>
              <p className="font-mono text-base tabular text-fg">{loginId}</p>
              <p className="text-xs text-muted">Their mobile number</p>
            </div>
          )}
          {mobile && (
            <RadioGroup
              name={`${formId}-choice`}
              label={mode === 'create' ? 'Password' : 'New password'}
              value={choice}
              onChange={(v) => setChoice(v as 'mobile' | 'custom')}
              options={[
                { value: 'mobile', label: 'Use their mobile number as password (recommended)', description: <span className="tabular">{loginId}</span> },
                { value: 'custom', label: 'Set a custom password', description: PASSWORD_HINT },
              ]}
            />
          )}
          {!useMobile && (
            <LoginPasswordField
              label={mode === 'create' ? 'Password' : 'New password'}
              value={password}
              onChange={setPassword}
              disabled={saving}
              error={submitted ? problem : null}
            />
          )}
          {error && <Notice tone="danger" title={mode === 'create' ? 'Login not created' : 'Password not changed'}>{error}</Notice>}
        </form>
      )}
    </Dialog>
  );
}
