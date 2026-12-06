import type { PreferredChannel } from '@/types/domain';
import { translate } from '@/lib/i18n/store';

export interface NormalisedPhone {
  e164: string;
  national: string;
  valid: boolean;
}

/**
 * Normalises Indian mobile numbers to E.164 (+91XXXXXXXXXX).
 * Accepts +91, 91, 0 prefixes, spaces, dashes and brackets.
 */
export function normaliseIndianPhone(input: string): NormalisedPhone {
  const digits = input.replace(/\D/g, '');
  let national = digits;
  if (digits.length === 12 && digits.startsWith('91')) national = digits.slice(2);
  if (digits.length === 11 && digits.startsWith('0')) national = digits.slice(1);
  const valid = /^[6-9]\d{9}$/.test(national);
  return {
    e164: valid ? `+91${national}` : '',
    national,
    valid,
  };
}

export function isValidIndianPhone(input: string): boolean {
  return normaliseIndianPhone(input).valid;
}

export function displayPhone(input: string | null | undefined): string {
  if (!input) return '—';
  const { national, valid } = normaliseIndianPhone(input);
  if (!valid) return input;
  return `+91 ${national.slice(0, 5)} ${national.slice(5)}`;
}

export function whatsappRecipient(input: string): string | null {
  const { e164, valid } = normaliseIndianPhone(input);
  return valid ? e164.replace('+', '') : null;
}

export function maskPhone(input: string | null | undefined): string {
  if (!input) return '—';
  const { national } = normaliseIndianPhone(input);
  if (national.length !== 10) return input;
  return `+91 ${national.slice(0, 2)}•••••${national.slice(-3)}`;
}

export function preferredChannelLabel(channel: PreferredChannel): string {
  switch (channel) {
    case 'whatsapp':
      return translate('shared.channel.whatsapp');
    case 'email':
      return translate('shared.channel.email');
    case 'sms':
      return translate('shared.channel.sms');
    default:
      return translate('shared.channel.none');
  }
}
