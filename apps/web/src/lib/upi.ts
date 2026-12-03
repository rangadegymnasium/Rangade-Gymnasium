/**
 * UPI deep links and QR payloads (NPCI "upi://pay" linking spec).
 *
 * There is no payment gateway: the QR/link only pre-fills the payer's UPI app.
 * A payment is confirmed only when an admin verifies the UTR in the gym's own
 * UPI app or bank statement. Amounts are integer paise.
 */

/** Same rule as the server (settings_update): local part 2-256, handle 2-64 letters. */
export const VPA_PATTERN = /^[a-zA-Z0-9.\-_]{2,256}@[a-zA-Z]{2,64}$/;
export const UTR_PATTERN = /^[0-9]{12}$/;
export const UPI_NOTE_MAX = 50;
export const UPI_PAYEE_MAX = 50;

export interface UpiLinkInput {
  vpa: string;
  payeeName: string;
  amountMinor: number;
  /** Transaction reference: the order reference (RGP-XXXXXX). */
  orderRef: string;
  /** Short note shown in the payer's app; ASCII, trimmed to 50 characters. */
  note?: string;
}

export function isValidVpa(value: string | null | undefined): boolean {
  return VPA_PATTERN.test((value ?? '').trim());
}

/** Removes spaces/dashes a payer may copy along with the UTR. */
export function normalizeUtr(value: string | null | undefined): string {
  return (value ?? '').replace(/[\s-]/g, '');
}

export function isValidUtr(value: string | null | undefined): boolean {
  return UTR_PATTERN.test(normalizeUtr(value));
}

/** Integer paise to the "1770.00" form UPI apps expect (always two decimals). */
export function formatUpiAmount(amountMinor: number): string {
  if (!Number.isSafeInteger(amountMinor) || amountMinor <= 0) {
    throw new Error('UPI amount must be a positive whole number of paise.');
  }
  const rupees = Math.floor(amountMinor / 100);
  const paise = amountMinor % 100;
  return `${rupees}.${String(paise).padStart(2, '0')}`;
}

/**
 * Printable ASCII only: strips accents (é → e), drops other non-ASCII and
 * control characters, collapses whitespace and cuts to `max` characters.
 */
export function toUpiAscii(value: string, max: number): string {
  const ascii = value
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^\x20-\x7E]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return ascii.length > max ? ascii.slice(0, max).trimEnd() : ascii;
}

/** "RGP-7K2M9Q Monthly membership" etc.; the order reference is always kept. */
export function buildUpiNote(orderRef: string, label?: string | null): string {
  const ref = toUpiAscii(orderRef, UPI_NOTE_MAX);
  const rest = label ? toUpiAscii(label, UPI_NOTE_MAX) : '';
  if (!rest) return ref;
  return toUpiAscii(`${ref} ${rest}`, UPI_NOTE_MAX);
}

/** encodeURIComponent, but '@' stays literal in the VPA (some UPI apps reject %40). */
function encodeParam(value: string, keepAt = false): string {
  const encoded = encodeURIComponent(value);
  return keepAt ? encoded.replace(/%40/g, '@') : encoded;
}

/** upi://pay?pa=…&pn=…&am=…&cu=INR&tr=…&tn=… */
export function buildUpiUri(input: UpiLinkInput): string {
  const vpa = input.vpa.trim();
  if (!isValidVpa(vpa)) throw new Error('Enter a valid UPI ID.');
  const payee = toUpiAscii(input.payeeName, UPI_PAYEE_MAX);
  if (payee.length < 2) throw new Error('Enter the payee name.');
  const ref = toUpiAscii(input.orderRef, 35);
  if (!ref) throw new Error('An order reference is required.');
  const note = toUpiAscii(input.note ?? ref, UPI_NOTE_MAX) || ref;
  const params: Array<[string, string, boolean?]> = [
    ['pa', vpa, true],
    ['pn', payee],
    ['am', formatUpiAmount(input.amountMinor)],
    ['cu', 'INR'],
    ['tr', ref],
    ['tn', note],
  ];
  return `upi://pay?${params.map(([key, value, keepAt]) => `${key}=${encodeParam(value, keepAt)}`).join('&')}`;
}

/** Parses a upi:// link back into its parameters (tests and QR previews). */
export function parseUpiUri(uri: string): Record<string, string> {
  const query = uri.replace(/^upi:\/\/pay\?/, '');
  const result: Record<string, string> = {};
  for (const part of query.split('&')) {
    if (!part) continue;
    const index = part.indexOf('=');
    const key = index < 0 ? part : part.slice(0, index);
    const value = index < 0 ? '' : part.slice(index + 1);
    result[decodeURIComponent(key)] = decodeURIComponent(value);
  }
  return result;
}

/**
 * Phones/tablets can open a UPI app from a upi:// link; desktops cannot, so
 * they show the QR only.
 */
export function canOpenUpiApps(userAgent: string = typeof navigator === 'undefined' ? '' : navigator.userAgent): boolean {
  return /android|iphone|ipad|ipod|mobile/i.test(userAgent);
}

/** Whole seconds left until `expiresAt` (never negative). */
export function secondsUntil(expiresAt: string | null | undefined, now: number = Date.now()): number {
  if (!expiresAt) return 0;
  const target = Date.parse(expiresAt);
  if (Number.isNaN(target)) return 0;
  return Math.max(0, Math.floor((target - now) / 1000));
}

/** 125 → "2:05", 3725 → "1:02:05". */
export function formatCountdown(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const hours = Math.floor(safe / 3600);
  const minutes = Math.floor((safe % 3600) / 60);
  const seconds = safe % 60;
  const ss = String(seconds).padStart(2, '0');
  if (hours > 0) return `${hours}:${String(minutes).padStart(2, '0')}:${ss}`;
  return `${minutes}:${ss}`;
}

/** File-system safe name for a downloaded QR image. */
export function upiQrFileName(orderRef: string): string {
  return `upi-${orderRef.replace(/[^A-Za-z0-9-]/g, '') || 'payment'}.png`;
}
