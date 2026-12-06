import { useId, useState } from 'react';
import { Copy, Eye, EyeOff, KeyRound, Wand2 } from 'lucide-react';
import { Button, Dialog, Input, Notice, RadioGroup, toast } from '@/components/ui';
import { displayLoginId, generatePassword, loginEmailForMobile, normaliseMobile, passwordProblem, PASSWORD_MIN } from '@/lib/login-id';
import { userMessageForError } from '@/lib/api/errors';
import { translate, useT } from '@/lib/i18n';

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

/** The password rule in the current language. */
export function passwordHint(): string {
  return translate('adminOps.login.passwordHint', { min: PASSWORD_MIN });
}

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
  label,
  hint,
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
  const t = useT();
  const [visible, setVisible] = useState(false);
  return (
    <div className="flex flex-col gap-2 sm:flex-row sm:items-start">
      <Input
        label={label ?? t('adminOps.login.password')}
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
        hint={hint ?? passwordHint()}
        error={error}
        rightAdornment={
          <button
            type="button"
            onClick={() => setVisible((v) => !v)}
            aria-label={visible ? t('adminOps.login.hidePassword') : t('adminOps.login.showPassword')}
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
        {t('adminOps.login.generate')}
      </Button>
    </div>
  );
}

async function copyCredentials(text: string) {
  try {
    await navigator.clipboard.writeText(text);
    toast.success(translate('adminOps.login.copied'));
  } catch {
    toast.error(translate('adminOps.login.copyFailed'));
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
  const t = useT();
  const headingId = useId();
  const passwordText = passwordIsMobile ? t('adminOps.login.theirMobile', { mobile: password }) : password;
  const copyText = member ? t('adminOps.login.copyMember', { name, password: passwordText }) : t('adminOps.login.copyStaff', { id: loginId, password });
  return (
    <Notice tone="positive" icon={<KeyRound />} className={className} title={<span id={headingId}>{t('adminOps.login.giveTo', { name })}</span>}>
      <dl aria-labelledby={headingId} className="mt-2 grid gap-2 text-fg sm:grid-cols-2">
        <div>
          <dt className="text-xs font-semibold uppercase tracking-wide text-muted">{member ? t('adminOps.login.loginFullName') : t('adminOps.login.loginIdMobile')}</dt>
          <dd className={member ? 'break-words text-base' : 'font-mono text-base tabular'} data-testid="handover-login-id">{member ? name : loginId}</dd>
        </div>
        <div>
          <dt className="text-xs font-semibold uppercase tracking-wide text-muted">{passwordIsMobile ? t('adminOps.login.passwordIsMobile') : t('adminOps.login.password')}</dt>
          <dd className="break-all font-mono text-base" data-testid="handover-password">{password}</dd>
        </div>
      </dl>
      <p className="mt-2">
        {passwordIsMobile
          ? t('adminOps.login.mobileNote')
          : t('adminOps.login.onceNote')}
      </p>
      <Button size="sm" variant="secondary" className="mt-3" leftIcon={<Copy aria-hidden className="size-4" />} onClick={() => void copyCredentials(copyText)}>
        {t('adminOps.login.copyDetails')}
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
  const t = useT();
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

  const title = saved ? (mode === 'create' ? t('adminOps.login.created') : t('adminOps.login.reset')) : mode === 'create' ? t('adminOps.login.createFor', { name }) : t('adminOps.login.resetFor', { name });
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
              ? t('adminOps.login.memberCreateHelp')
              : t('adminOps.login.memberResetHelp')
            : mode === 'create'
              ? t('adminOps.login.staffCreateHelp')
              : t('adminOps.login.staffResetHelp')
      }
      dismissible={!saving}
      footer={
        saved ? (
          <Button onClick={() => close(false)}>{t('adminOps.done')}</Button>
        ) : (
          <>
            <Button variant="secondary" onClick={() => close(false)} disabled={saving}>{t('common.cancel')}</Button>
            <Button type="submit" form={formId} loading={saving}>{mode === 'create' ? t('adminOps.login.createLogin') : t('adminOps.login.setNewPassword')}</Button>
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
              <p className="text-sm font-medium text-fg">{t('adminOps.login.login')}</p>
              <p className="break-words text-base text-fg">{name}</p>
              <p className="text-xs text-muted">{t('adminOps.login.fullNameRegistered')}</p>
            </div>
          ) : (
            <div>
              <p className="text-sm font-medium text-fg">{t('adminOps.login.loginId')}</p>
              <p className="font-mono text-base tabular text-fg">{loginId}</p>
              <p className="text-xs text-muted">{t('adminOps.login.theirMobileNumber')}</p>
            </div>
          )}
          {mobile && (
            <RadioGroup
              name={`${formId}-choice`}
              label={mode === 'create' ? t('adminOps.login.password') : t('adminOps.login.newPassword')}
              value={choice}
              onChange={(v) => setChoice(v as 'mobile' | 'custom')}
              options={[
                { value: 'mobile', label: t('adminOps.login.useMobile'), description: <span className="tabular">{loginId}</span> },
                { value: 'custom', label: t('adminOps.login.useCustom'), description: passwordHint() },
              ]}
            />
          )}
          {!useMobile && (
            <LoginPasswordField
              label={mode === 'create' ? t('adminOps.login.password') : t('adminOps.login.newPassword')}
              value={password}
              onChange={setPassword}
              disabled={saving}
              error={submitted ? problem : null}
            />
          )}
          {error && <Notice tone="danger" title={mode === 'create' ? t('adminOps.login.notCreated') : t('adminOps.login.notChanged')}>{error}</Notice>}
        </form>
      )}
    </Dialog>
  );
}
