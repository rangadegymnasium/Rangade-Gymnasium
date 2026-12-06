import type { GymUpdateInput } from '@/lib/api/types';
import { getLanguage, translateIn } from '@/lib/i18n';
import type { Gym, GymSettings, PaymentMode } from '@/types/domain';
import type { ReminderPolicy } from '../comms/template-utils';

export const gymQueryKey = ['gym'] as const;

/**
 * Gym settings plus the page-only `reminder_policy` key (stored in the same jsonb column; `settings_update` merges).
 * Attendance policy is not edited here: it has its own API (attendance.settings / saveSettings).
 */
export type AllSettings = GymSettings & { reminder_policy?: ReminderPolicy };

export const ALL_PAYMENT_MODES: PaymentMode[] = ['cash', 'upi', 'card', 'bank_transfer', 'other'];

export function paymentModeLabel(mode: PaymentMode): string {
  return translateIn(getLanguage(), `adminComms.paymentModes.${mode === 'other' ? 'misc' : mode}`);
}

export function readSettings(gym: Gym): AllSettings {
  return gym.settings as AllSettings;
}

/** Full update payload from the current gym, with overrides. Settings changes are merged server-side. */
export function gymUpdateInput(
  gym: Gym,
  overrides: Partial<Omit<GymUpdateInput, 'settings'>> = {},
  settings: Partial<AllSettings> = {},
): GymUpdateInput {
  return {
    legal_name: gym.legal_name,
    display_name: gym.display_name,
    address_line1: gym.address_line1,
    address_line2: gym.address_line2 ?? undefined,
    city: gym.city,
    state: gym.state,
    postal_code: gym.postal_code,
    phone: gym.phone,
    email: gym.email,
    gst_enabled: gym.gst_enabled,
    gstin: gym.gstin ?? undefined,
    gst_rate_bps: gym.gst_rate_bps,
    invoice_prefix: gym.invoice_prefix,
    ...overrides,
    settings: settings as Partial<GymSettings>,
  };
}

/** GSTIN format: 2-digit state code, 10-char PAN, entity digit, 'Z', checksum. Format check only — never invent one. */
export const GSTIN_RE = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;
