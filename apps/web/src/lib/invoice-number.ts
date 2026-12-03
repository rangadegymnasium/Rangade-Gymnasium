import { financialYearFor } from '@/lib/dates';

export function formatInvoiceNumber(prefix: string, financialYear: string, sequence: number): string {
  return `${prefix}/${financialYear}/${String(sequence).padStart(5, '0')}`;
}

export function formatReceiptNumber(prefix: string, financialYear: string, sequence: number): string {
  return `${prefix}/RCP/${financialYear}/${String(sequence).padStart(5, '0')}`;
}

export function currentInvoiceNumber(prefix: string, sequence: number, date = new Date()): string {
  return formatInvoiceNumber(prefix, financialYearFor(date.toISOString().slice(0, 10)), sequence);
}

export function isValidInvoiceNumber(value: string): boolean {
  return /^[A-Z0-9]{2,10}\/\d{2}-\d{2}\/\d{5}$/.test(value);
}
