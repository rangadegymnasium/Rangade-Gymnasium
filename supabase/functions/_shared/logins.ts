// Member/staff logins are created by the admin with a mobile number + password (owner decision, 2026-12-04).
// Supabase Auth needs an email, so a mobile number maps to an internal address on the reserved `.invalid`
// domain (RFC 2606): it can never receive mail. Keep in sync with apps/web/src/lib/login-id.ts.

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

/** Problem with an admin-chosen password, or null when it is acceptable. */
export function passwordProblem(value: unknown): string | null {
  const password = typeof value === 'string' ? value : '';
  if (password.length < PASSWORD_MIN) return `Use a password of at least ${PASSWORD_MIN} characters.`;
  if (password.length > PASSWORD_MAX) return `Use a password of at most ${PASSWORD_MAX} characters.`;
  if (!/[A-Za-z]/.test(password) || !/\d/.test(password)) return 'Use letters and numbers in the password.';
  return null;
}

// Members sign in with their registered full name + a password that is, by default, their registered
// 10-digit mobile number (owner decision, 2026-12-05). Staff keep the admin-set rule above.

/** Login email for a second login on a shared mobile (family members): `<mobile>-<member id prefix>@…`. */
export function memberLoginEmailFallback(mobile: string, memberId: string): string {
  return `${mobile}-${memberId.slice(0, 8).toLowerCase()}@${LOGIN_EMAIL_DOMAIN}`;
}

/** True when no password was given (the member's mobile number is then used). */
export function isBlankPassword(value: unknown): boolean {
  return value === undefined || value === null || (typeof value === 'string' && value.length === 0);
}

/**
 * Problem with a member login password, or null. The member's own 10-digit mobile number is always accepted
 * (it is the default); anything else must pass the normal rule.
 */
export function memberPasswordProblem(value: unknown, mobile: string | null): string | null {
  if (mobile && value === mobile) return null;
  return passwordProblem(value);
}

export const WEAK_PASSWORD_CONFIG_MESSAGE =
  'Mobile-number passwords are blocked by the Auth password rules. In Supabase Dashboard → Authentication → Providers → Email, set Password requirements to "No required characters" (minimum length 10).';

/** True when Supabase Auth rejected a password as weak (its project password rules). */
export function isWeakPasswordError(error: { code?: string; name?: string; message?: string } | null | undefined): boolean {
  if (!error) return false;
  if (error.code === 'weak_password' || error.name === 'AuthWeakPasswordError') return true;
  return /weak|password should (contain|be)/i.test(error.message ?? '');
}
