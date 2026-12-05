import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  MAX_ENCODED_TEXT,
  MAX_WHATSAPP_TEXT,
  buildWhatsappLink,
  canSendWhatsapp,
  clipWhatsappText,
  handleWhatsappLinkClick,
  openWhatsappUrl,
  whatsappDigits,
  whatsappModeOf,
  whatsappUrl,
} from './whatsapp';
import type { RolePermissions } from '@/types/domain';

const perms = (extra: Record<string, boolean> = {}) => extra as unknown as RolePermissions;

describe('whatsappDigits', () => {
  it('keeps digits only and drops the plus sign', () => {
    expect(whatsappDigits('+91 98765 43210')).toBe('919876543210');
    expect(whatsappDigits('+91-(98765)-43210')).toBe('919876543210');
  });
  it('adds the India country code to 10-digit and 0-prefixed mobiles', () => {
    expect(whatsappDigits('9876543210')).toBe('919876543210');
    expect(whatsappDigits('09876543210')).toBe('919876543210');
    expect(whatsappDigits('0091 9876543210')).toBe('919876543210');
  });
  it('accepts other E.164 numbers', () => {
    expect(whatsappDigits('+44 7700 900123')).toBe('447700900123');
  });
  it('rejects empty, too short, too long and zero-leading numbers', () => {
    expect(whatsappDigits('')).toBeNull();
    expect(whatsappDigits(null)).toBeNull();
    expect(whatsappDigits('12345')).toBeNull();
    expect(whatsappDigits('1234567890123456')).toBeNull();
    expect(whatsappDigits('0123456789')).toBeNull();
    expect(whatsappDigits('abc')).toBeNull();
  });
});

describe('buildWhatsappLink', () => {
  it('builds a wa.me URL with an encoded message', () => {
    const link = buildWhatsappLink('+919876543210', 'Hello Asha & team,\nPaid ₹1,000? 100% #1 https://x.in/i/abc?x=1');
    expect(link?.truncated).toBe(false);
    expect(link?.url.startsWith('https://wa.me/919876543210?text=')).toBe(true);
    const text = new URL(link!.url).searchParams.get('text');
    expect(text).toBe('Hello Asha & team,\nPaid ₹1,000? 100% #1 https://x.in/i/abc?x=1');
    expect(link!.url).not.toMatch(/[\s#&]text|\n| /);
  });
  it('omits ?text for an empty message', () => {
    expect(whatsappUrl('9876543210', '   ')).toBe('https://wa.me/919876543210');
    expect(whatsappUrl('9876543210')).toBe('https://wa.me/919876543210');
  });
  it('returns null for an invalid number', () => {
    expect(buildWhatsappLink('123', 'Hi')).toBeNull();
    expect(whatsappUrl(undefined, 'Hi')).toBeNull();
  });
  it('clips very long messages and reports it', () => {
    const long = 'word '.repeat(1000);
    const link = buildWhatsappLink('9876543210', long)!;
    expect(link.truncated).toBe(true);
    const text = new URL(link.url).searchParams.get('text')!;
    expect(Array.from(text).length).toBeLessThanOrEqual(MAX_WHATSAPP_TEXT);
    expect(text.endsWith('…')).toBe(true);
  });
});

describe('clipWhatsappText', () => {
  it('leaves short text alone (trimmed)', () => {
    expect(clipWhatsappText('  Hello  ')).toEqual({ text: 'Hello', truncated: false });
  });
  it('keeps the encoded length within the guard for multi-byte text', () => {
    const devanagari = 'नमस्ते '.repeat(400);
    const { text, truncated } = clipWhatsappText(devanagari);
    expect(truncated).toBe(true);
    expect(encodeURIComponent(text).length).toBeLessThanOrEqual(MAX_ENCODED_TEXT);
  });
  it('does not split emoji surrogate pairs', () => {
    const { text } = clipWhatsappText('💪'.repeat(20), 10);
    expect(() => encodeURIComponent(text)).not.toThrow();
  });
});

describe('canSendWhatsapp', () => {
  it('allows admins unless explicitly revoked', () => {
    expect(canSendWhatsapp({ role: 'admin', permissions: perms() })).toBe(true);
    expect(canSendWhatsapp({ role: 'admin', permissions: perms({ send_whatsapp: false }) })).toBe(false);
  });
  it('requires an explicit grant for staff', () => {
    expect(canSendWhatsapp({ role: 'staff', permissions: perms() })).toBe(false);
    expect(canSendWhatsapp({ role: 'staff', permissions: perms({ send_whatsapp: true }) })).toBe(true);
  });
  it('never allows members or signed-out users', () => {
    expect(canSendWhatsapp({ role: 'member', permissions: perms({ send_whatsapp: true }) })).toBe(false);
    expect(canSendWhatsapp(null)).toBe(false);
  });
});

describe('whatsappModeOf', () => {
  it('defaults to own_click', () => {
    expect(whatsappModeOf({})).toBe('own_click');
    expect(whatsappModeOf(null)).toBe('own_click');
    expect(whatsappModeOf({ whatsapp_mode: 'weird' })).toBe('own_click');
    expect(whatsappModeOf({ whatsapp_mode: 'cloud_api' })).toBe('cloud_api');
    expect(whatsappModeOf({ whatsapp_mode: 'disabled' })).toBe('disabled');
  });
});

describe('opening WhatsApp', () => {
  type CapWindow = Window & { Capacitor?: { isNativePlatform?: () => boolean } };
  afterEach(() => {
    delete (window as CapWindow).Capacitor;
    vi.restoreAllMocks();
  });
  const url = 'https://wa.me/919876543210?text=Hi';

  it('opens a new tab on the web and leaves link clicks alone', () => {
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    openWhatsappUrl(url);
    expect(open).toHaveBeenCalledWith(url, '_blank', 'noopener,noreferrer');
    const event = { preventDefault: vi.fn() };
    handleWhatsappLinkClick(event, url);
    expect(event.preventDefault).not.toHaveBeenCalled();
  });

  it('hands the link to the OS in the native app instead of window.open', () => {
    (window as CapWindow).Capacitor = { isNativePlatform: () => true };
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    const assign = vi.fn();
    vi.spyOn(window, 'location', 'get').mockReturnValue({ ...window.location, assign } as Location);
    const event = { preventDefault: vi.fn() };
    handleWhatsappLinkClick(event, url);
    expect(event.preventDefault).toHaveBeenCalled();
    expect(assign).toHaveBeenCalledWith(url);
    expect(open).not.toHaveBeenCalled();
  });
});
