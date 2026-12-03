import type { GymUpdateInput } from '@/lib/api/types';
import type { Gym, GymSettings, PaymentMode } from '@/types/domain';
import type { ReminderPolicy } from '../comms/template-utils';

export const gymQueryKey = ['gym'] as const;

/**
 * Extra settings keys stored in the gyms.settings jsonb column. `settings_update` merges
 * (`settings || payload.settings`), so these persist with both the Supabase and demo adapters.
 * Requested as typed GymSettings fields in contracts/REQUESTS.md.
 */
export interface ExtendedSettings {
  invoice_document_type: 'receipt' | 'tax_invoice';
  financial_year_start_month: number;
  gst_ca_confirmed: boolean;
  gst_ca_confirmed_note: string;
  payment_modes: PaymentMode[];
  attendance_shift_start: string;
  attendance_shift_end: string;
  reminder_send_time: string;
  inactivity_timeout_minutes: number;
  privacy_notice_text: string;
  privacy_notice_version: string;
  retention_notes: string;
  reminder_policy: ReminderPolicy;
}

export type AllSettings = GymSettings & Partial<ExtendedSettings>;

export const ALL_PAYMENT_MODES: Array<{ value: PaymentMode; label: string }> = [
  { value: 'cash', label: 'Cash' },
  { value: 'upi', label: 'UPI' },
  { value: 'card', label: 'Card' },
  { value: 'bank_transfer', label: 'Bank transfer' },
  { value: 'other', label: 'Other' },
];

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
    // Extended keys are stored in the same jsonb column; see ExtendedSettings.
    settings: settings as Partial<GymSettings>,
  };
}

/** GSTIN format: 2-digit state code, 10-char PAN, entity digit, 'Z', checksum. Format check only — never invent one. */
export const GSTIN_RE = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;
