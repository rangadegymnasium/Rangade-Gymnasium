import { describe, expect, it } from 'vitest';
import { currentInvoiceNumber, formatInvoiceNumber, formatReceiptNumber, isValidInvoiceNumber } from './invoice-number';

describe('invoice and receipt numbering', () => {
  it('uses zero-padded sequences and financial-year prefixes', () => {
    expect(formatInvoiceNumber('RG', '26-27', 42)).toBe('RG/26-27/00042');
    expect(formatReceiptNumber('RG', '26-27', 42)).toBe('RG/RCP/26-27/00042');
    expect(currentInvoiceNumber('RG', 1, new Date('2026-11-21T12:00:00.000Z'))).toBe('RG/26-27/00001');
  });

  it('validates invoice formats', () => {
    expect(isValidInvoiceNumber('RG/26-27/00042')).toBe(true);
    expect(isValidInvoiceNumber('RG/26-27/42')).toBe(false);
  });
});
