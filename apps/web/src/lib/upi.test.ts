import { describe, expect, it } from 'vitest';
import {
  buildUpiNote,
  buildUpiUri,
  canOpenUpiApps,
  formatCountdown,
  formatUpiAmount,
  isValidUtr,
  isValidVpa,
  normalizeUtr,
  parseUpiUri,
  secondsUntil,
  toUpiAscii,
  upiQrFileName,
} from './upi';

describe('formatUpiAmount', () => {
  it('always renders two decimals from paise', () => {
    expect(formatUpiAmount(177000)).toBe('1770.00');
    expect(formatUpiAmount(100)).toBe('1.00');
    expect(formatUpiAmount(105)).toBe('1.05');
    expect(formatUpiAmount(1)).toBe('0.01');
    expect(formatUpiAmount(123456789)).toBe('1234567.89');
  });

  it('rejects zero, negative and fractional paise', () => {
    expect(() => formatUpiAmount(0)).toThrow();
    expect(() => formatUpiAmount(-100)).toThrow();
    expect(() => formatUpiAmount(10.5)).toThrow();
  });
});

describe('VPA and UTR validation', () => {
  it('accepts common UPI IDs', () => {
    expect(isValidVpa('rangadegym@okicici')).toBe(true);
    expect(isValidVpa('rangade.gym-01_pune@ybl')).toBe(true);
    expect(isValidVpa(' 9876543210@paytm ')).toBe(true);
  });

  it('rejects malformed UPI IDs', () => {
    expect(isValidVpa('rangadegym')).toBe(false);
    expect(isValidVpa('a@okicici')).toBe(false);
    expect(isValidVpa('gym@1bank')).toBe(false);
    expect(isValidVpa('gym name@okaxis')).toBe(false);
    expect(isValidVpa('')).toBe(false);
    expect(isValidVpa(null)).toBe(false);
  });

  it('accepts exactly 12 digits after removing spaces', () => {
    expect(isValidUtr('412345678901')).toBe(true);
    expect(isValidUtr('4123 4567 8901')).toBe(true);
    expect(normalizeUtr('4123-4567-8901')).toBe('412345678901');
    expect(isValidUtr('41234567890')).toBe(false);
    expect(isValidUtr('4123456789012')).toBe(false);
    expect(isValidUtr('41234567890A')).toBe(false);
  });
});

describe('toUpiAscii / buildUpiNote', () => {
  it('strips accents and non-ASCII and trims to the limit', () => {
    expect(toUpiAscii('Café  Gym ₹', 50)).toBe('Cafe Gym');
    expect(toUpiAscii('रंगडे Gym', 50)).toBe('Gym');
    expect(toUpiAscii('x'.repeat(80), 50)).toHaveLength(50);
  });

  it('keeps the order reference and stays within 50 ASCII characters', () => {
    const note = buildUpiNote('RGP-7K2M9Q', 'Quarterly membership with personal training add-on');
    expect(note.startsWith('RGP-7K2M9Q ')).toBe(true);
    expect(note.length).toBeLessThanOrEqual(50);
    expect(/^[\x20-\x7E]+$/.test(note)).toBe(true);
    expect(buildUpiNote('RGP-7K2M9Q')).toBe('RGP-7K2M9Q');
  });
});

describe('buildUpiUri', () => {
  const base = {
    vpa: 'rangadegym@okicici',
    payeeName: 'Rangade Gymnasium & Fitness',
    amountMinor: 177000,
    orderRef: 'RGP-7K2M9Q',
    note: 'RGP-7K2M9Q Monthly',
  };

  it('builds the NPCI parameters in order with proper encoding', () => {
    const uri = buildUpiUri(base);
    expect(uri).toBe(
      'upi://pay?pa=rangadegym@okicici&pn=Rangade%20Gymnasium%20%26%20Fitness&am=1770.00&cu=INR&tr=RGP-7K2M9Q&tn=RGP-7K2M9Q%20Monthly',
    );
  });

  it('round-trips through parseUpiUri', () => {
    const parsed = parseUpiUri(buildUpiUri({ ...base, note: 'Fee = paid? #1 / 100%' }));
    expect(parsed).toEqual({
      pa: 'rangadegym@okicici',
      pn: 'Rangade Gymnasium & Fitness',
      am: '1770.00',
      cu: 'INR',
      tr: 'RGP-7K2M9Q',
      tn: 'Fee = paid? #1 / 100%',
    });
  });

  it('limits the note to 50 ASCII characters and defaults it to the reference', () => {
    const long = parseUpiUri(buildUpiUri({ ...base, note: `Membership ${'é'.repeat(70)}` }));
    expect(long.tn!.length).toBeLessThanOrEqual(50);
    expect(/^[\x20-\x7E]*$/.test(long.tn!)).toBe(true);
    expect(parseUpiUri(buildUpiUri({ ...base, note: undefined })).tn).toBe('RGP-7K2M9Q');
    expect(parseUpiUri(buildUpiUri({ ...base, note: '₹₹₹' })).tn).toBe('RGP-7K2M9Q');
  });

  it('refuses invalid inputs instead of producing a bad link', () => {
    expect(() => buildUpiUri({ ...base, vpa: 'not-a-vpa' })).toThrow();
    expect(() => buildUpiUri({ ...base, amountMinor: 0 })).toThrow();
    expect(() => buildUpiUri({ ...base, payeeName: '₹' })).toThrow();
    expect(() => buildUpiUri({ ...base, orderRef: '' })).toThrow();
  });
});

describe('device and countdown helpers', () => {
  it('offers the UPI app button on phones only', () => {
    expect(canOpenUpiApps('Mozilla/5.0 (Linux; Android 14; Pixel 8) Mobile Safari')).toBe(true);
    expect(canOpenUpiApps('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)')).toBe(true);
    expect(canOpenUpiApps('Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) Safari/605.1.15')).toBe(false);
    expect(canOpenUpiApps('Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/130')).toBe(false);
  });

  it('counts down whole seconds and never goes negative', () => {
    const now = Date.parse('2026-12-04T10:00:00Z');
    expect(secondsUntil('2026-12-04T10:30:00Z', now)).toBe(1800);
    expect(secondsUntil('2026-12-04T09:59:00Z', now)).toBe(0);
    expect(secondsUntil(null, now)).toBe(0);
    expect(secondsUntil('nonsense', now)).toBe(0);
    expect(formatCountdown(125)).toBe('2:05');
    expect(formatCountdown(0)).toBe('0:00');
    expect(formatCountdown(3725)).toBe('1:02:05');
  });

  it('names the QR file after the order', () => {
    expect(upiQrFileName('RGP-7K2M9Q')).toBe('upi-RGP-7K2M9Q.png');
    expect(upiQrFileName('../x')).toBe('upi-x.png');
  });
});
