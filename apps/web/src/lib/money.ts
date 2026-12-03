/**
 * All monetary values in the application are integer paise.
 * Never use floating point arithmetic for stored financial values.
 */

export const PAISE_PER_RUPEE = 100;

export function toMinorFromRupees(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.round(value * PAISE_PER_RUPEE);
}

/** Parses an INR input string such as "1,200.50" without floating point arithmetic. */
export function parseRupeesToMinor(input: string): number | null {
  const cleaned = input.replace(/[₹,\s]/g, '');
  if (cleaned === '') return null;
  const match = /^(\d+)(?:\.(\d{0,2}))?$/.exec(cleaned);
  if (!match) return null;
  const rupees = Number.parseInt(match[1] ?? '0', 10);
  const paise = Number.parseInt((match[2] ?? '').padEnd(2, '0'), 10);
  if (!Number.isSafeInteger(rupees * 100 + paise)) return null;
  return rupees * 100 + paise;
}

export function formatINR(minor: number, options?: { showPaise?: boolean; compact?: boolean }): string {
  const safe = Number.isFinite(minor) ? Math.round(minor) : 0;
  const rupees = safe / PAISE_PER_RUPEE;
  if (options?.compact) return `₹${formatIndianCompact(rupees)}`;
  const showPaise = options?.showPaise ?? safe % 100 !== 0;
  return new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: 'INR',
    minimumFractionDigits: showPaise ? 2 : 0,
    maximumFractionDigits: showPaise ? 2 : 0,
  }).format(rupees);
}

export function formatINRPlain(minor: number): string {
  const safe = Math.round(minor);
  return (safe / PAISE_PER_RUPEE).toFixed(2);
}

export function formatIndianCompact(rupees: number): string {
  const abs = Math.abs(rupees);
  if (abs >= 10_000_000) return `${trimDecimal(rupees / 10_000_000)}Cr`;
  if (abs >= 100_000) return `${trimDecimal(rupees / 100_000)}L`;
  if (abs >= 1_000) return `${trimDecimal(rupees / 1_000)}k`;
  return new Intl.NumberFormat('en-IN', { maximumFractionDigits: 0 }).format(rupees);
}

function trimDecimal(value: number): string {
  return value.toFixed(value >= 10 ? 0 : 1).replace(/\.0$/, '');
}

export function sumMinor(values: Array<number | null | undefined>): number {
  return values.reduce<number>((total, value) => total + (value ?? 0), 0);
}

export function clampNonNegative(minor: number): number {
  return Math.max(0, Math.round(minor));
}

export interface InvoiceTotalsInput {
  priceMinor: number;
  discountMinor: number;
  taxRateBps: number;
  taxInclusive: boolean;
}

export interface InvoiceTotals {
  taxableMinor: number;
  discountMinor: number;
  taxMinor: number;
  totalMinor: number;
}

/**
 * Tax is stored in basis points (18% = 1800) and rounded half-up to the nearest paise.
 * Inclusive tax is extracted from the discounted price; exclusive tax is added to it.
 */
export function computeInvoiceTotals(input: InvoiceTotalsInput): InvoiceTotals {
  const price = Math.max(0, Math.round(input.priceMinor));
  const discount = Math.min(price, Math.max(0, Math.round(input.discountMinor)));
  const discounted = price - discount;
  const rate = Math.max(0, Math.round(input.taxRateBps));

  if (rate === 0) {
    return { taxableMinor: discounted, discountMinor: discount, taxMinor: 0, totalMinor: discounted };
  }

  if (input.taxInclusive) {
    const tax = roundHalfUp((discounted * rate) / (10_000 + rate));
    return {
      taxableMinor: discounted - tax,
      discountMinor: discount,
      taxMinor: tax,
      totalMinor: discounted,
    };
  }

  const tax = roundHalfUp((discounted * rate) / 10_000);
  return {
    taxableMinor: discounted,
    discountMinor: discount,
    taxMinor: tax,
    totalMinor: discounted + tax,
  };
}

export function roundHalfUp(value: number): number {
  return Math.floor(value + 0.5);
}

export function outstandingMinor(totalMinor: number, paidMinor: number): number {
  return Math.max(0, Math.round(totalMinor) - Math.round(paidMinor));
}

export function percentage(part: number, total: number): number {
  if (total <= 0) return 0;
  return Math.round((part / total) * 100);
}
