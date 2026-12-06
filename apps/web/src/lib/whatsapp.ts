import type { AuthUser, NotificationCategory } from '@/types/domain';
import type { WhatsappMode } from '@/types/whatsapp';

/**
 * Click-to-chat helpers for the gym's OWN WhatsApp (owner decision 1).
 * Only official https://wa.me links are built here: WhatsApp (app or web) opens with the
 * message pre-filled and a person presses Send. No WhatsApp Web/session automation (TSD 10.2).
 */

/** Longest message we pre-fill (characters). Longer text is clipped at a word boundary. */
export const MAX_WHATSAPP_TEXT = 1500;
/** Upper bound for the encoded ?text= value so the URL opens reliably on Android/iOS intents. */
export const MAX_ENCODED_TEXT = 6000;

/**
 * Digits for wa.me: country code + number, no '+', spaces or leading zeros.
 * 10-digit Indian mobiles (6-9…) get the 91 prefix; 0XXXXXXXXXX and 00<cc> forms are accepted.
 * Returns null when the number cannot be a WhatsApp number (8-15 digits per E.164).
 */
export function whatsappDigits(phone: string | null | undefined): string | null {
  if (!phone) return null;
  let digits = phone.replace(/\D/g, '');
  if (digits.startsWith('00')) digits = digits.slice(2);
  if (digits.length === 11 && digits.startsWith('0') && /^[6-9]/.test(digits.slice(1))) digits = `91${digits.slice(1)}`;
  if (digits.length === 10 && /^[6-9]/.test(digits)) digits = `91${digits}`;
  if (!/^[1-9]\d{7,14}$/.test(digits)) return null;
  return digits;
}

export interface ClippedText {
  text: string;
  truncated: boolean;
}

/** Trims and clips text to `max` characters (word boundary, ellipsis) and to the encoded-length guard. */
export function clipWhatsappText(text: string, max = MAX_WHATSAPP_TEXT): ClippedText {
  const clean = text.replace(/\r\n/g, '\n').trim();
  let out = clean;
  if (Array.from(out).length > max) out = clipAtWord(out, max);
  while (encodeURIComponent(out).length > MAX_ENCODED_TEXT && out.length > 1) {
    out = clipAtWord(out, Math.floor(Array.from(out).length * 0.9));
  }
  return { text: out, truncated: out !== clean };
}

function clipAtWord(text: string, max: number): string {
  // Array.from keeps emoji / surrogate pairs intact.
  const chars = Array.from(text).slice(0, Math.max(1, max - 1));
  let cut = chars.join('');
  const lastSpace = cut.search(/\s\S*$/);
  if (lastSpace > max * 0.6) cut = cut.slice(0, lastSpace);
  return `${cut.trimEnd()}…`;
}

export interface WhatsappLink {
  url: string;
  truncated: boolean;
}

/**
 * https://wa.me/<digits>?text=<urlencoded>. Opens the WhatsApp app on phones (also inside the
 * Capacitor app) and WhatsApp Web/Desktop on computers. Returns null for an invalid number.
 */
export function buildWhatsappLink(phone: string | null | undefined, text?: string | null): WhatsappLink | null {
  const digits = whatsappDigits(phone);
  if (!digits) return null;
  if (!text || !text.trim()) return { url: `https://wa.me/${digits}`, truncated: false };
  const clipped = clipWhatsappText(text);
  return { url: `https://wa.me/${digits}?text=${encodeURIComponent(clipped.text)}`, truncated: clipped.truncated };
}

/** Convenience: just the URL (or null). */
export function whatsappUrl(phone: string | null | undefined, text?: string | null): string | null {
  return buildWhatsappLink(phone, text)?.url ?? null;
}

/** Mirrors can_send_whatsapp(): admins default to allowed, staff need the send_whatsapp grant. */
export function canSendWhatsapp(user: Pick<AuthUser, 'role' | 'permissions'> | null | undefined): boolean {
  if (!user) return false;
  const granted = (user.permissions as unknown as Record<string, unknown> | undefined)?.send_whatsapp;
  if (user.role === 'admin') return granted !== false;
  if (user.role === 'staff') return granted === true;
  return false;
}

export function whatsappModeOf(settings: unknown): WhatsappMode {
  const mode = (settings as Record<string, unknown> | null | undefined)?.whatsapp_mode;
  return mode === 'cloud_api' || mode === 'disabled' ? mode : 'own_click';
}

export const WHATSAPP_MODE_LABEL: Record<WhatsappMode, string> = {
  own_click: 'Send from the gym’s own WhatsApp (one tap per message)',
  cloud_api: 'Send automatically (WhatsApp Business Platform)',
  disabled: 'Don’t send WhatsApp messages',
};

export const WHATSAPP_CATEGORY_LABEL: Record<NotificationCategory, string> = {
  welcome: 'Welcome',
  membership_due_4d: 'Renewal in 4 days',
  membership_due_3d: 'Renewal in 3 days',
  membership_due_date: 'Fee due today',
  membership_overdue: 'Overdue balance',
  membership_expired: 'Membership ended',
  membership_rejoin_7d: 'Rejoin (7 days)',
  membership_rejoin_final: 'Rejoin (final)',
  payment_receipt: 'Payment received',
  invoice_ready: 'Invoice ready',
  renewal_confirmed: 'Renewal confirmed',
  renewal_request: 'Renewal request',
  goal_reminder: 'Goal reminder',
};

function isNativeShell(): boolean {
  if (typeof window === 'undefined') return false;
  const capacitor = (window as unknown as { Capacitor?: { isNativePlatform?: () => boolean } }).Capacitor;
  return Boolean(capacitor?.isNativePlatform?.());
}

/**
 * Opens a wa.me link. Web: a new tab. Android/iOS app: a top-level navigation, which the Capacitor
 * shell never loads in the WebView: it hands any external https URL to the OS (Intent.ACTION_VIEW),
 * so the WhatsApp / WhatsApp Business app opens (or the browser, if WhatsApp is not installed).
 * window.open is not used there: the WebView blocks pop-ups that are not a direct tap, e.g. after
 * an awaited request or from the keyboard flow.
 */
export function openWhatsappUrl(url: string): void {
  if (isNativeShell()) {
    window.location.assign(url);
    return;
  }
  window.open(url, '_blank', 'noopener,noreferrer');
}

/**
 * onClick for an <a href="https://wa.me/..." target="_blank"> button. On the web the link opens
 * normally (new tab); in the native app it is routed through openWhatsappUrl.
 */
export function handleWhatsappLinkClick(event: { preventDefault: () => void }, url: string): void {
  if (!isNativeShell()) return;
  event.preventDefault();
  openWhatsappUrl(url);
}
