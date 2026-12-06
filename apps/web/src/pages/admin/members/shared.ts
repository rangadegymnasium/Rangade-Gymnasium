import type { MemberStatus, PaymentMode, PrivacyRequestType } from '@/types/domain';
import type { TKey } from '@/lib/i18n';

/** Triggers a browser download for a Blob (PDF/CSV). Object URL is revoked after the click. */
export function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.rel = 'noopener';
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1500);
}

export function downloadText(content: string, filename: string, type = 'text/csv;charset=utf-8') {
  downloadBlob(new Blob([content], { type }), filename);
}

/** Shares a PDF via the Web Share API when files can be shared (mobile/PWA); otherwise downloads it. */
export async function shareOrDownload(blob: Blob, filename: string, title: string): Promise<'shared' | 'downloaded'> {
  const file = typeof File !== 'undefined' ? new File([blob], filename, { type: blob.type || 'application/pdf' }) : null;
  const nav = typeof navigator !== 'undefined' ? (navigator as Navigator & { canShare?: (data: ShareData) => boolean }) : null;
  if (file && nav?.share && nav.canShare?.({ files: [file] })) {
    try {
      await nav.share({ files: [file], title });
      return 'shared';
    } catch {
      // User cancelled the share sheet or sharing failed — fall back to download.
    }
  }
  downloadBlob(blob, filename);
  return 'downloaded';
}

export const MEMBER_STATUS_OPTIONS: Array<{ value: MemberStatus; label: string }> = [
  { value: 'enquiry', label: 'Enquiry' },
  { value: 'active', label: 'Active' },
  { value: 'expiring_soon', label: 'Expiring soon' },
  { value: 'expired', label: 'Expired' },
  { value: 'on_hold', label: 'On hold' },
  { value: 'cancelled', label: 'Cancelled' },
];

export const MEMBERSHIP_STATE_OPTIONS = [
  { value: 'active', label: 'Membership active' },
  { value: 'expiring', label: 'Membership expiring soon' },
  { value: 'expired', label: 'Membership expired' },
  { value: 'none', label: 'No membership' },
] as const;

export const PAYMENT_MODE_OPTIONS: Array<{ value: PaymentMode; label: string }> = [
  { value: 'cash', label: 'Cash' },
  { value: 'upi', label: 'UPI' },
  { value: 'card', label: 'Card' },
  { value: 'bank_transfer', label: 'Bank transfer' },
  { value: 'other', label: 'Other' },
];

/** Message keys for the option lists above (labels there stay English for screens not yet translated). */
export const MEMBER_STATUS_KEY = {
  enquiry: 'status.enquiry',
  active: 'status.active',
  expiring_soon: 'status.expiring_soon',
  expired: 'status.expired',
  on_hold: 'status.on_hold',
  cancelled: 'status.cancelled',
} as const satisfies Record<MemberStatus, TKey>;

export const MEMBERSHIP_STATE_KEY = {
  active: 'adminMembers.memberStatus.membershipActive',
  expiring: 'adminMembers.memberStatus.membershipExpiring',
  expired: 'adminMembers.memberStatus.membershipExpired',
  none: 'adminMembers.memberStatus.noMembership',
} as const satisfies Record<(typeof MEMBERSHIP_STATE_OPTIONS)[number]['value'], TKey>;

export const PAYMENT_MODE_KEY = {
  cash: 'adminMembers.paymentMode.cash',
  upi: 'adminMembers.paymentMode.upi',
  card: 'adminMembers.paymentMode.card',
  bank_transfer: 'adminMembers.paymentMode.bank_transfer',
  other: 'adminMembers.paymentMode.otherMode',
} as const satisfies Record<PaymentMode, TKey>;

export function paymentModeLabel(mode: PaymentMode | string): string {
  return PAYMENT_MODE_OPTIONS.find((option) => option.value === mode)?.label ?? mode;
}

/** Wording version of the registration privacy notice. Bump when the text below changes (stored with the consent record). */
export const PRIVACY_NOTICE_VERSION = 'registration-privacy-v1';
/** Wording version of the communication consent choices shown at registration. */
export const CONSENT_WORDING_VERSION = 'comms-consent-v1';
/** Wording version of the health & safety notice (the backend records its own acknowledgement_version). */
export const HEALTH_NOTICE_VERSION = 'health-notice-v1';

export const PRIVACY_TYPE_LABEL: Record<PrivacyRequestType, string> = {
  access: 'Access / copy of data',
  correction: 'Correction',
  deletion: 'Deletion',
  consent_withdrawal: 'Consent withdrawal',
  grievance: 'Grievance',
  other: 'Other',
};

export const PRIVACY_TYPE_KEY = {
  access: 'adminMembers.privacyType.access',
  correction: 'adminMembers.privacyType.correction',
  deletion: 'adminMembers.privacyType.deletion',
  consent_withdrawal: 'adminMembers.privacyType.consent_withdrawal',
  grievance: 'adminMembers.privacyType.grievance',
  other: 'adminMembers.privacyType.otherRequest',
} as const satisfies Record<PrivacyRequestType, TKey>;

/** Reason stored with an owner-review flag when staff do not type one (no health details in it). */
export const DEFAULT_HEALTH_FLAG_REASON = 'Flagged at registration for owner review before training starts';
