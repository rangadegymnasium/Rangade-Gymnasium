import { describe, it, expect } from 'vitest';
import { formatINR, parseRupeesToMinor, computeInvoiceTotals } from './money';

describe('money', () => {
  it('parses rupees to paise', () => {
    expect(parseRupeesToMinor('1,234.56')).toBe(123456);
  });
  it('formats INR', () => {
    expect(formatINR(123456)).toContain('1,234.56');
  });
  it('computes totals', () => {
    const t = computeInvoiceTotals({ priceMinor: 100000, discountMinor: 10000, taxRateBps: 1800, taxInclusive: false });
    expect(t.totalMinor).toBe(106200);
  });
});
