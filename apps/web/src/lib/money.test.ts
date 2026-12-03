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

describe('integer paise and tax rounding', () => {
  it('rounds tax half-up to the nearest paise', () => {
    // 5 paise at 10% = 0.5 paise -> 1 paise.
    expect(computeInvoiceTotals({ priceMinor: 5, discountMinor: 0, taxRateBps: 1000, taxInclusive: false }).taxMinor).toBe(1);
    // 4 paise at 10% = 0.4 paise -> 0.
    expect(computeInvoiceTotals({ priceMinor: 4, discountMinor: 0, taxRateBps: 1000, taxInclusive: false }).taxMinor).toBe(0);
    // ₹999.99 at 18% = 17999.82 paise -> 18000.
    expect(computeInvoiceTotals({ priceMinor: 99_999, discountMinor: 0, taxRateBps: 1800, taxInclusive: false }))
      .toEqual({ taxableMinor: 99_999, discountMinor: 0, taxMinor: 18_000, totalMinor: 117_999 });
  });

  it('extracts inclusive tax so that taxable + tax equals the price', () => {
    const totals = computeInvoiceTotals({ priceMinor: 150_000, discountMinor: 0, taxRateBps: 1800, taxInclusive: true });
    expect(totals.taxMinor).toBe(22_881);
    expect(totals.taxableMinor + totals.taxMinor).toBe(150_000);
    expect(totals.totalMinor).toBe(150_000);
  });

  it('applies the discount before tax and never discounts below zero', () => {
    expect(computeInvoiceTotals({ priceMinor: 100_000, discountMinor: 250_000, taxRateBps: 1800, taxInclusive: false }))
      .toEqual({ taxableMinor: 0, discountMinor: 100_000, taxMinor: 0, totalMinor: 0 });
  });

  it('keeps every amount an integer number of paise', () => {
    for (const price of [1, 99, 12_345, 149_999]) {
      for (const rate of [0, 500, 1200, 1800, 2800]) {
        const totals = computeInvoiceTotals({ priceMinor: price, discountMinor: 0, taxRateBps: rate, taxInclusive: price % 2 === 0 });
        for (const value of Object.values(totals)) expect(Number.isInteger(value)).toBe(true);
      }
    }
  });

  it('parses rupee input to paise without floating point drift', () => {
    expect(parseRupeesToMinor('0.29')).toBe(29);
    expect(parseRupeesToMinor('1,00,000.10')).toBe(10_000_010);
    expect(parseRupeesToMinor('abc')).toBeNull();
  });
});
