/**
 * Member and staff logins are created by the admin with a mobile number + password (owner decision, 2026-12-04).
 * Supabase Auth needs an email, so a mobile number maps to an internal address on the reserved `.invalid` domain
 * (RFC 2606) that can never receive mail. The owner/admin keeps signing in with a real email.
 * Keep in sync with supabase/functions/_shared/logins.ts.
 */
import { translate } from '@/lib/i18n/store';

export const LOGIN_EMAIL_DOMAIN = 'login.rangade.invalid';
export const PASSWORD_MIN = 10;
export const PASSWORD_MAX = 72;

/** Indian mobile number -> 10 digits (accepts +91 / 91 / 0 prefixes, spaces, dashes); null if invalid. */
export function normaliseMobile(value: unknown): string | null {
  let digits = String(value ?? '').replace(/\D/g, '');
  if (digits.length === 12 && digits.startsWith('91')) digits = digits.slice(2);
  else if (digits.length === 11 && digits.startsWith('0')) digits = digits.slice(1);
  return /^[6-9]\d{9}$/.test(digits) ? digits : null;
}

export function loginEmailForMobile(mobile: string): string {
  return `${mobile}@${LOGIN_EMAIL_DOMAIN}`;
}

/** True for an internal mobile-login address. */
export function isMobileLoginEmail(email: string | null | undefined): boolean {
  return typeof email === 'string' && email.toLowerCase().endsWith(`@${LOGIN_EMAIL_DOMAIN}`);
}

/** What the user typed on the sign-in screen -> the Auth email; null when it is neither an email nor a mobile. */
export function authEmailFromIdentifier(identifier: string): string | null {
  const value = identifier.trim();
  if (value.includes('@')) return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value) ? value.toLowerCase() : null;
  const mobile = normaliseMobile(value);
  return mobile ? loginEmailForMobile(mobile) : null;
}

/** True when the identifier is a mobile number (not an email). */
export function isMobileIdentifier(identifier: string): boolean {
  return !identifier.includes('@') && normaliseMobile(identifier) !== null;
}

/** Longest full name accepted on the sign-in screen. */
export const NAME_MAX = 120;

/**
 * Members sign in with their registered full name + password (owner decision, 2026-12-05). True when the identifier
 * reads as a name: not an email, not a mobile number, contains a letter, at least 2 characters.
 */
export function isNameIdentifier(identifier: string): boolean {
  const value = identifier.trim();
  if (value.length < 2 || value.length > NAME_MAX || value.includes('@')) return false;
  if (normaliseMobile(value) !== null) return false;
  return /\p{L}/u.test(value);
}

/** A full name compared the way the server does: trimmed, inner spaces collapsed, case-insensitive. */
export function normaliseFullName(value: string): string {
  return value.trim().replace(/\s+/g, ' ').toLocaleLowerCase('en-IN');
}

/** Problem with a typed member full name, or null when it can be sent to the server. */
export function memberNameProblem(value: string): string | null {
  const trimmed = value.trim();
  if (!trimmed) return translate('shared.login.nameEmpty');
  if (trimmed.length > NAME_MAX) return translate('shared.login.nameTooLong');
  return isNameIdentifier(trimmed) ? null : translate('shared.login.nameNotRegistered');
}

/** How to show a login to people: "98765 43210" for mobile logins, the email otherwise. */
export function displayLoginId(email: string | null | undefined): string {
  if (!email) return '';
  if (!isMobileLoginEmail(email)) return email;
  const mobile = email.split('@')[0] ?? '';
  return mobile.length === 10 ? `${mobile.slice(0, 5)} ${mobile.slice(5)}` : mobile;
}

/** Problem with a new password, or null when it is acceptable (same rule as the server). */
export function passwordProblem(password: string): string | null {
  if (password.length < PASSWORD_MIN) return translate('shared.login.passwordMin', { min: PASSWORD_MIN });
  if (password.length > PASSWORD_MAX) return translate('shared.login.passwordMax', { max: PASSWORD_MAX });
  if (!/[A-Za-z]/.test(password) || !/\d/.test(password)) return translate('shared.login.passwordMix');
  return null;
}

/** A readable random password for the admin to hand over (no look-alike characters). */
export function generatePassword(length = 12): string {
  const letters = 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ';
  const digits = '23456789';
  const all = letters + digits;
  const bytes = new Uint32Array(length);
  crypto.getRandomValues(bytes);
  const chars = Array.from(bytes, (n) => all[n % all.length] as string);
  chars[0] = letters[(bytes[0] ?? 0) % letters.length] as string;
  chars[length - 1] = digits[(bytes[length - 1] ?? 0) % digits.length] as string;
  return chars.join('');
}
