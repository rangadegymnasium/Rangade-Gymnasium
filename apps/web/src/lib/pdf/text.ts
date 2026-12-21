import { format, isValid, parseISO } from 'date-fns';
import { gymToday } from '@/lib/dates';

/** Strips/normalises characters outside WinAnsi ASCII so StandardFonts.Helvetica never throws. */
export function safePdfText(value: unknown): string {
  return String(value ?? '-')
    .replaceAll('₹', 'Rs. ')
    .replaceAll('–', '-')
    .replaceAll('—', '-')
    .replaceAll('·', '-')
    .replace(/[^\x20-\x7E]/g, '');
}

/** Formats a date string in ASCII English (dd MMM yyyy) for WinAnsi PDFs regardless of UI language. */
export function formatPdfDate(value: string | null | undefined): string {
  if (!value) return '-';
  if (value.length <= 10) {
    const date = parseISO(`${value}T00:00:00`);
    return isValid(date) ? format(date, 'dd MMM yyyy') : '-';
  }
  const instant = new Date(value);
  return isValid(instant) ? format(parseISO(`${gymToday(instant)}T00:00:00`), 'dd MMM yyyy') : '-';
}
