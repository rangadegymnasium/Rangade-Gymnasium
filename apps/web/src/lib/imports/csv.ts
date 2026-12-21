import Papa from 'papaparse';
import type { AuthUser } from '@/types/domain';
import type { ImportKind, ImportRow, ImportRowResult } from '@/types/imports';

/** Server accepts at most this many rows per call (import_validate / import_commit). */
export const IMPORT_CHUNK_SIZE = 500;
/** Upload limits: plenty for ~2,000 members and their history. */
export const IMPORT_MAX_FILE_BYTES = 5 * 1024 * 1024;
export const IMPORT_MAX_ROWS = 10_000;

export const IMPORT_ORDER: ImportKind[] = ['members', 'memberships', 'invoices', 'payments'];

export const IMPORT_KIND_LABEL: Record<ImportKind, string> = {
  members: 'Members',
  memberships: 'Memberships',
  invoices: 'Invoices',
  payments: 'Payments',
};

export const IMPORT_KIND_HELP: Record<ImportKind, string> = {
  members: 'People who already train at the gym. Matched by mobile number or member code; existing members are skipped.',
  memberships: 'Past and current membership periods. Each row needs an existing member and plan.',
  invoices: 'Invoices issued before the app, with their original numbers. They never use or collide with the app’s numbering.',
  payments: 'Money already received against an imported invoice. No receipt numbers or messages are generated.',
};

export interface ImportColumn {
  key: string;
  label: string;
  required?: boolean;
  example: string;
  type?: 'date' | 'amount' | 'text' | 'phone' | 'flag';
  help?: string;
}

export const IMPORT_COLUMNS: Record<ImportKind, ImportColumn[]> = {
  members: [
    { key: 'member_code', label: 'Old member code', example: 'OLD-104', help: 'Kept as the member code if it is in the app format (e.g. RG-2023-0042) and unused; otherwise stored as the legacy code.' },
    { key: 'full_name', label: 'Full name', required: true, example: 'Rohan Patil' },
    { key: 'phone', label: 'Mobile', required: true, example: '98220 12345', type: 'phone' },
    { key: 'email', label: 'Email', example: 'rohan@example.com' },
    { key: 'date_of_birth', label: 'Date of birth', example: '14/08/1994', type: 'date' },
    { key: 'address', label: 'Address', example: 'Kothrud, Pune' },
    { key: 'emergency_contact_name', label: 'Emergency contact', example: 'Sneha Patil' },
    { key: 'emergency_contact_phone', label: 'Emergency mobile', example: '98220 54321', type: 'phone' },
    { key: 'joined_on', label: 'Joined on', example: '01/06/2023', type: 'date' },
    { key: 'preferred_channel', label: 'Preferred channel', example: 'whatsapp', help: 'whatsapp, email, sms or none' },
    { key: 'whatsapp_consent', label: 'WhatsApp consent', example: 'no', type: 'flag', help: 'yes only if the member agreed to WhatsApp messages' },
    { key: 'email_consent', label: 'Email consent', example: 'no', type: 'flag' },
    { key: 'service_updates_consent', label: 'Service updates consent', example: 'no', type: 'flag' },
    { key: 'payment_reminders_consent', label: 'Fee reminder consent', example: 'no', type: 'flag' },
    { key: 'notes', label: 'Notes', example: 'Morning batch' },
  ],
  memberships: [
    { key: 'member_code', label: 'Member code', example: 'OLD-104', help: 'Member code (new or legacy) or mobile number' },
    { key: 'phone', label: 'Mobile', example: '98220 12345', type: 'phone' },
    { key: 'plan', label: 'Plan', required: true, example: 'Monthly', help: 'Plan name exactly as in the app' },
    { key: 'start_date', label: 'Start date', required: true, example: '01/11/2026', type: 'date' },
    { key: 'end_date', label: 'End date', example: '30/11/2026', type: 'date', help: 'Blank = calculated from the plan' },
    { key: 'due_date', label: 'Fee due date', example: '01/11/2026', type: 'date' },
    { key: 'price', label: 'Price (₹)', example: '1500', type: 'amount', help: 'Blank = current plan price' },
    { key: 'discount', label: 'Discount (₹)', example: '0', type: 'amount' },
    { key: 'paid', label: 'Paid (₹)', example: '1500', type: 'amount', help: 'For reference; import invoices and payments to track balances' },
    { key: 'notes', label: 'Notes', example: '' },
  ],
  invoices: [
    { key: 'invoice_no', label: 'Invoice number', required: true, example: 'GYM/2025/118' },
    { key: 'invoice_date', label: 'Invoice date', required: true, example: '01/11/2026', type: 'date' },
    { key: 'member_code', label: 'Member code', example: 'OLD-104' },
    { key: 'phone', label: 'Mobile', example: '98220 12345', type: 'phone' },
    { key: 'membership_start_date', label: 'Membership start date', example: '01/11/2026', type: 'date', help: 'Which membership the invoice is for (blank if the member has only one)' },
    { key: 'status', label: 'Status', example: 'issued', help: 'issued or cancelled' },
    { key: 'taxable', label: 'Taxable value (₹)', example: '1500', type: 'amount' },
    { key: 'discount', label: 'Discount (₹)', example: '0', type: 'amount' },
    { key: 'tax', label: 'Tax (₹)', example: '0', type: 'amount' },
    { key: 'tax_rate', label: 'Tax rate (%)', example: '0' },
    { key: 'total', label: 'Total (₹)', required: true, example: '1500', type: 'amount' },
    { key: 'due_date', label: 'Due date', example: '01/11/2026', type: 'date' },
    { key: 'cancellation_reason', label: 'Cancellation reason', example: '' },
  ],
  payments: [
    { key: 'member_code', label: 'Member code', example: 'OLD-104' },
    { key: 'phone', label: 'Mobile', example: '98220 12345', type: 'phone' },
    { key: 'invoice_no', label: 'Invoice number', example: 'GYM/2025/118', help: 'Blank = latest issued invoice of the membership' },
    { key: 'membership_start_date', label: 'Membership start date', example: '01/11/2026', type: 'date' },
    { key: 'payment_date', label: 'Payment date', required: true, example: '02/11/2026', type: 'date' },
    { key: 'amount', label: 'Amount (₹)', required: true, example: '1500', type: 'amount' },
    { key: 'mode', label: 'Mode', required: true, example: 'upi', help: 'cash, upi, card, bank_transfer or other' },
    { key: 'reference', label: 'Reference / UTR', example: '412345678901' },
    { key: 'notes', label: 'Notes', example: '' },
  ],
};

/** Keys that identify the member (at least one must be present). */
const MEMBER_REF_KEYS = ['member_code', 'phone', 'member_id'];

// ---------------------------------------------------------------------------
// Value normalisation
// ---------------------------------------------------------------------------

function pad2(value: number): string {
  return String(value).padStart(2, '0');
}

function validYmd(y: number, m: number, d: number): string | null {
  if (y < 1900 || y > 2100 || m < 1 || m > 12 || d < 1) return null;
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  if (d > last) return null;
  return `${y}-${pad2(m)}-${pad2(d)}`;
}

/**
 * Indian spreadsheet dates → yyyy-mm-dd. Accepts dd/mm/yyyy, dd-mm-yyyy,
 * dd.mm.yyyy, 2-digit years (20yy), yyyy-mm-dd, yyyy/mm/dd, an optional time part
 * and Excel serial day numbers. Returns null when not a real date.
 */
export function normaliseImportDate(input: string | null | undefined): string | null {
  const raw = (input ?? '').trim();
  if (!raw) return null;
  const value = raw.split(/[T ]/)[0] ?? '';
  let match = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/.exec(value);
  if (match) return validYmd(Number(match[1]), Number(match[2]), Number(match[3]));
  match = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2}|\d{4})$/.exec(value);
  if (match) {
    const year = match[3]!.length === 2 ? 2000 + Number(match[3]) : Number(match[3]);
    return validYmd(year, Number(match[2]), Number(match[1]));
  }
  // Excel serial date (days since 1899-12-30), e.g. 45231 = 2023-11-01.
  if (/^\d{5}$/.test(raw)) {
    const serial = Number(raw);
    if (serial >= 20000 && serial <= 80000) {
      const date = new Date(Date.UTC(1899, 11, 30) + serial * 86_400_000);
      return `${date.getUTCFullYear()}-${pad2(date.getUTCMonth() + 1)}-${pad2(date.getUTCDate())}`;
    }
  }
  return null;
}

/** "₹1,50,000.50", "Rs. 1500", "1500" → paise. Null when not a valid non-negative amount. */
export function parseImportAmount(input: string | number | null | undefined): number | null {
  if (input === null || input === undefined) return null;
  const text = String(input).trim().toLowerCase().replace(/₹|rs\.?|inr|,|\s| /g, '');
  if (!text) return null;
  if (!/^\d{1,8}(\.\d{1,2})?$/.test(text)) return null;
  const rupees = Number(text);
  if (rupees > 20_000_000) return null;
  return Math.round(rupees * 100);
}

function minorToPlain(minor: number): string {
  return (minor / 100).toFixed(2);
}

/** "Mobile No." / "mobile_no" / " Phone " → template key when it is a known alias. */
export function normaliseHeader(header: string): string {
  const key = header
    .replace(/^﻿/, '')
    .trim()
    .toLowerCase()
    .replace(/\(.*?\)/g, '')
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
  return HEADER_ALIASES[key] ?? key;
}

const HEADER_ALIASES: Record<string, string> = {
  name: 'full_name',
  member_name: 'full_name',
  mobile: 'phone',
  mobile_no: 'phone',
  mobile_number: 'phone',
  phone_number: 'phone',
  contact: 'phone',
  old_member_code: 'member_code',
  member_id_code: 'member_code',
  code: 'member_code',
  dob: 'date_of_birth',
  birth_date: 'date_of_birth',
  joined: 'joined_on',
  joining_date: 'joined_on',
  join_date: 'joined_on',
  emergency_contact: 'emergency_contact_name',
  emergency_mobile: 'emergency_contact_phone',
  plan_name: 'plan',
  start: 'start_date',
  end: 'end_date',
  expiry_date: 'end_date',
  fee_due_date: 'due_date',
  invoice_number: 'invoice_no',
  bill_no: 'invoice_no',
  taxable_value: 'taxable',
  gst: 'tax',
  total_amount: 'total',
  paid_on: 'payment_date',
  payment_mode: 'mode',
  utr: 'reference',
  reference_utr: 'reference',
  fee_reminder_consent: 'payment_reminders_consent',
};

/** Normalises one parsed CSV record into the row the server expects. */
export function normaliseImportRecord(kind: ImportKind, record: Record<string, unknown>, rowNumber: number): ImportRow {
  const row: ImportRow = { row: rowNumber };
  const columns = new Map(IMPORT_COLUMNS[kind].map((column) => [column.key, column]));
  for (const [rawKey, rawValue] of Object.entries(record)) {
    const key = normaliseHeader(rawKey);
    if (!key) continue;
    let value = rawValue === null || rawValue === undefined ? '' : String(rawValue).replace(/ /g, ' ').trim();
    // Spreadsheet formula guard added by some exports ('=…) is not data.
    if (value.startsWith("'") && /^'[=+@-]/.test(value)) value = value.slice(1);
    if (value === '') continue;
    const type = columns.get(key)?.type;
    if (type === 'date') {
      value = normaliseImportDate(value) ?? value;
    } else if (type === 'amount') {
      const minor = parseImportAmount(value);
      if (minor !== null) value = minorToPlain(minor);
    }
    row[key] = value;
  }
  return row;
}

// ---------------------------------------------------------------------------
// File handling
// ---------------------------------------------------------------------------

export interface ParsedImportFile {
  rows: ImportRow[];
  /** Problems with the file as a whole (nothing can be imported until fixed). */
  fileErrors: string[];
  /** Non-blocking notes about the file. */
  fileWarnings: string[];
  headers: string[];
  unknownHeaders: string[];
}

/** Decodes uploaded bytes as UTF-8 (BOM stripped); falls back to Windows-1252 for old Excel exports. */
export function decodeImportBytes(bytes: ArrayBuffer | Uint8Array): { text: string; warning: string | null } {
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const utf8 = new TextDecoder('utf-8', { fatal: false }).decode(view).replace(/^﻿/, '');
  if (!utf8.includes('�')) return { text: utf8, warning: null };
  try {
    const legacy = new TextDecoder('windows-1252').decode(view);
    return { text: legacy, warning: 'The file is not UTF-8. It was read as a Windows (Excel) file; check names with special characters. Save as “CSV UTF-8” next time.' };
  } catch {
    return { text: utf8, warning: 'Some characters could not be read. Save the file as “CSV UTF-8” and upload again.' };
  }
}

export function parseImportCsv(kind: ImportKind, text: string): ParsedImportFile {
  const fileErrors: string[] = [];
  const fileWarnings: string[] = [];
  const parsed = Papa.parse<Record<string, unknown>>(text.replace(/^﻿/, ''), {
    header: true,
    skipEmptyLines: false,
    transformHeader: (header) => normaliseHeader(header),
  });
  const headers = (parsed.meta.fields ?? []).filter(Boolean);
  const known = new Set([...IMPORT_COLUMNS[kind].map((column) => column.key), 'member_id', 'membership_id', 'plan_id']);
  const unknownHeaders = headers.filter((header) => !known.has(header));
  if (headers.length === 0) {
    fileErrors.push('The file has no header row. Download the template and keep its first row.');
    return { rows: [], fileErrors, fileWarnings, headers, unknownHeaders };
  }
  const missing = IMPORT_COLUMNS[kind].filter((column) => column.required && !headers.includes(column.key));
  if (missing.length > 0) {
    fileErrors.push(`Missing required column${missing.length > 1 ? 's' : ''}: ${missing.map((column) => column.key).join(', ')}.`);
  }
  if (kind !== 'members' && !headers.some((header) => MEMBER_REF_KEYS.includes(header))) {
    fileErrors.push('Add a member_code or phone column so each row can be matched to a member.');
  }
  if (unknownHeaders.length > 0) {
    fileWarnings.push(`Ignored column${unknownHeaders.length > 1 ? 's' : ''}: ${unknownHeaders.join(', ')}.`);
  }
  const structural = parsed.errors.filter((error) => error.type !== 'FieldMismatch' && error.code !== 'UndetectableDelimiter');
  for (const error of structural.slice(0, 5)) {
    fileErrors.push(`Row ${(error.row ?? 0) + 2}: ${error.message}`);
  }
  if (parsed.errors.some((error) => error.type === 'FieldMismatch')) {
    fileWarnings.push('Some rows have more or fewer cells than the header. Check for stray commas.');
  }
  const rows = parsed.data
    .map((record, index) => ({ record, line: index + 2 }))
    .filter(({ record }) => Object.values(record).some((v) => String(v ?? '').trim() !== ''))
    .map(({ record, line }) => normaliseImportRecord(kind, record, line))
    .filter((row) => Object.keys(row).length > 1);
  if (rows.length === 0 && fileErrors.length === 0) fileErrors.push('The file has a header but no data rows.');
  if (rows.length > IMPORT_MAX_ROWS) fileErrors.push(`The file has ${rows.length} rows; split it into files of at most ${IMPORT_MAX_ROWS}.`);
  return { rows, fileErrors, fileWarnings, headers, unknownHeaders };
}

// ---------------------------------------------------------------------------
// Whole-file checks (the server only sees one 500-row chunk at a time)
// ---------------------------------------------------------------------------

function phoneKey(value: unknown): string | null {
  const digits = String(value ?? '').replace(/\D/g, '');
  if (digits.length === 10) return digits;
  if (digits.length === 12 && digits.startsWith('91')) return digits.slice(2);
  if (digits.length === 11 && digits.startsWith('0')) return digits.slice(1);
  return null;
}

/** Duplicates across the whole file, keyed by row number. */
export function findFileDuplicates(kind: ImportKind, rows: ImportRow[]): Map<number, string[]> {
  const problems = new Map<number, string[]>();
  const add = (row: number, message: string) => problems.set(row, [...(problems.get(row) ?? []), message]);
  const seen = new Map<string, number>();
  const check = (row: ImportRow, key: string | null, label: string) => {
    if (!key) return;
    const first = seen.get(key);
    if (first !== undefined && first !== row.row) add(row.row, `Same ${label} as row ${first} in this file.`);
    else seen.set(key, row.row);
  };
  for (const row of rows) {
    if (kind === 'members') {
      const phone = phoneKey(row.phone);
      check(row, phone ? `phone:${phone}` : null, 'mobile number');
      const code = String(row.member_code ?? '').trim().toUpperCase();
      check(row, code ? `code:${code}` : null, 'member code');
    } else if (kind === 'invoices') {
      const number = String(row.invoice_no ?? '').trim().toUpperCase();
      check(row, number ? `inv:${number}` : null, 'invoice number');
    }
  }
  return problems;
}

/** Merges whole-file duplicate findings into the server results. */
export function mergeFileProblems(results: ImportRowResult[], problems: Map<number, string[]>): ImportRowResult[] {
  return results.map((result) => {
    const extra = (problems.get(result.row) ?? []).filter((message) => !result.errors.includes(message));
    if (extra.length === 0) return result;
    return { ...result, ok: false, action: 'error', errors: [...result.errors, ...extra] };
  });
}

export function chunkRows<T>(rows: T[], size = IMPORT_CHUNK_SIZE): T[][] {
  const chunks: T[][] = [];
  for (let index = 0; index < rows.length; index += size) chunks.push(rows.slice(index, index + size));
  return chunks;
}

export interface ImportSummary {
  total: number;
  ready: number;
  skip: number;
  errors: number;
  warnings: number;
}

export function summariseResults(results: ImportRowResult[]): ImportSummary {
  return results.reduce<ImportSummary>(
    (summary, result) => ({
      total: summary.total + 1,
      ready: summary.ready + (result.ok && result.action !== 'skip' ? 1 : 0),
      skip: summary.skip + (result.ok && result.action === 'skip' ? 1 : 0),
      errors: summary.errors + (result.ok ? 0 : 1),
      warnings: summary.warnings + (result.warnings.length > 0 ? 1 : 0),
    }),
    { total: 0, ready: 0, skip: 0, errors: 0, warnings: 0 },
  );
}

// ---------------------------------------------------------------------------
// Templates and error report
// ---------------------------------------------------------------------------

function csvCell(value: string): string {
  return /[",\n\r]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value;
}

/** Template CSV (UTF-8 BOM so Excel opens ₹ and names correctly): headers + one example row. */
export function buildImportTemplate(kind: ImportKind): string {
  const columns = IMPORT_COLUMNS[kind];
  const header = columns.map((column) => column.key).join(',');
  const example = columns.map((column) => csvCell(column.example)).join(',');
  return `﻿${header}\r\n${example}\r\n`;
}

/** The uploaded rows plus an "errors" column, for fix-and-reupload. */
export function buildErrorReport(kind: ImportKind, rows: ImportRow[], results: ImportRowResult[]): string {
  const keys = IMPORT_COLUMNS[kind].map((column) => column.key);
  const byRow = new Map(results.map((result) => [result.row, result]));
  const lines = [[...keys, 'errors', 'warnings'].join(',')];
  for (const row of rows) {
    const result = byRow.get(row.row);
    if (!result || result.ok) continue;
    const cells = keys.map((key) => {
      const text = String(row[key] ?? '');
      // Neutralise spreadsheet formulas in user-controlled cells.
      return csvCell(/^[=+@-]/.test(text) && !/^-?\d/.test(text) ? `'${text}` : text);
    });
    cells.push(csvCell(result.errors.join(' | ')), csvCell(result.warnings.join(' | ')));
    lines.push(cells.join(','));
  }
  return `﻿${lines.join('\r\n')}\r\n`;
}

export function downloadTextFile(filename: string, content: string, type = 'text/csv;charset=utf-8'): void {
  const blob = new Blob([content], { type });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// ---------------------------------------------------------------------------
// Permission
// ---------------------------------------------------------------------------

/** Mirrors import_can(): admins unless revoked, staff only when granted. */
export function canImportData(user: Pick<AuthUser, 'role' | 'permissions'> | null | undefined): boolean {
  if (!user) return false;
  const flag = (user.permissions as unknown as Record<string, boolean | undefined> | undefined)?.import_data;
  if (user.role === 'admin') return flag !== false;
  if (user.role === 'staff') return flag === true;
  return false;
}
