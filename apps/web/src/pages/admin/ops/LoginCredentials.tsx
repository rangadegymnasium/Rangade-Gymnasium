import { useId, useState } from 'react';
import { Copy, Eye, EyeOff, KeyRound, Wand2 } from 'lucide-react';
import { Button, Dialog, Input, Notice, toast } from '@/components/ui';
import { displayLoginId, generatePassword, loginEmailForMobile, normaliseMobile, passwordProblem, PASSWORD_MIN } from '@/lib/login-id';
import { userMessageForError } from '@/lib/api/errors';

/**
 * Admin-created logins (owner decision 2026-12-04): login ID = the person's 10-digit mobile number,
 * password = one the admin sets and hands over. No email invitations.
 */

/** "98765 43210" for a valid Indian mobile, otherwise the value as typed. */
export function loginIdForPhone(phone: string | null | undefined): string {
  const mobile = normaliseMobile(phone);
  return mobile ? displayLoginId(loginEmailForMobile(mobile)) : String(phone ?? '');
}

export const PASSWORD_HINT = `At least ${PASSWORD_MIN} characters, with letters and numbers.`;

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

async function copyCredentials(loginId: string, password: string) {
  try {
    await navigator.clipboard.writeText(`Login ID (mobile): ${loginId}\nPassword: ${password}`);
    toast.success('Login details copied');
  } catch {
    toast.error('Couldn’t copy. Write the details down instead.');
  }
}

/** Shows a new login's ID + password once, so the admin can hand it over. */
export function CredentialsHandover({ name, loginId, password, className }: { name: string; loginId: string; password: string; className?: string }) {
  const headingId = useId();
  return (
    <Notice tone="positive" icon={<KeyRound />} className={className} title={<span id={headingId}>Give these sign-in details to {name}</span>}>
      <dl aria-labelledby={headingId} className="mt-2 grid gap-2 text-fg sm:grid-cols-2">
        <div>
          <dt className="text-xs font-semibold uppercase tracking-wide text-muted">Login ID (mobile number)</dt>
          <dd className="font-mono text-base tabular" data-testid="handover-login-id">{loginId}</dd>
        </div>
        <div>
          <dt className="text-xs font-semibold uppercase tracking-wide text-muted">Password</dt>
          <dd className="break-all font-mono text-base" data-testid="handover-password">{password}</dd>
        </div>
      </dl>
      <p className="mt-2">This password will not be shown again. If it is lost, reset it from the person’s record.</p>
      <Button size="sm" variant="secondary" className="mt-3" leftIcon={<Copy aria-hidden className="size-4" />} onClick={() => void copyCredentials(loginId, password)}>
        Copy login details
      </Button>
    </Notice>
  );
}

/**
 * Create a login (members) or reset a login's password (members and staff). After saving, the dialog shows
 * the login ID + password once for hand-over.
 */
export function LoginPasswordDialog({
  open,
  onOpenChange,
  mode,
  name,
  phone,
  onSave,
  onSaved,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  mode: 'create' | 'reset';
  name: string;
  /** The mobile number the login uses (for resets, the number it was created with). */
  phone: string;
  onSave: (password: string) => Promise<unknown>;
  onSaved?: () => void;
}) {
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitted, setSubmitted] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState<string | null>(null);
  const loginId = loginIdForPhone(phone);
  const problem = passwordProblem(password);

  const close = (next: boolean) => {
    if (!next) {
      setPassword('');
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
    try {
      await onSave(password);
      setSaved(password);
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
        <CredentialsHandover name={name} loginId={loginId} password={saved} />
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
          <div>
            <p className="text-sm font-medium text-fg">Login ID</p>
            <p className="font-mono text-base tabular text-fg">{loginId}</p>
            <p className="text-xs text-muted">Their mobile number</p>
          </div>
          <LoginPasswordField
            label={mode === 'create' ? 'Password' : 'New password'}
            value={password}
            onChange={setPassword}
            disabled={saving}
            error={submitted ? problem : null}
          />
          {error && <Notice tone="danger" title={mode === 'create' ? 'Login not created' : 'Password not changed'}>{error}</Notice>}
        </form>
      )}
    </Dialog>
  );
}
