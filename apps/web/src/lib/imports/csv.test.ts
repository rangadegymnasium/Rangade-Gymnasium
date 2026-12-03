import { describe, expect, it } from 'vitest';
import {
  buildErrorReport,
  buildImportTemplate,
  canImportData,
  chunkRows,
  decodeImportBytes,
  findFileDuplicates,
  mergeFileProblems,
  normaliseHeader,
  normaliseImportDate,
  parseImportAmount,
  parseImportCsv,
  summariseResults,
} from './csv';
import type { RolePermissions } from '@/types/domain';

describe('normaliseImportDate', () => {
  it('reads Indian and ISO formats', () => {
    expect(normaliseImportDate('05/01/2024')).toBe('2024-01-05');
    expect(normaliseImportDate('5-1-24')).toBe('2024-01-05');
    expect(normaliseImportDate('31.12.2023')).toBe('2023-12-31');
    expect(normaliseImportDate('2024-01-05')).toBe('2024-01-05');
    expect(normaliseImportDate('2024/1/5')).toBe('2024-01-05');
    expect(normaliseImportDate('2024-01-05 00:00:00')).toBe('2024-01-05');
    expect(normaliseImportDate('2024-01-05T10:00:00Z')).toBe('2024-01-05');
  });
  it('reads Excel serial numbers', () => {
    expect(normaliseImportDate('45231')).toBe('2023-11-01');
  });
  it('rejects impossible or unknown dates', () => {
    expect(normaliseImportDate('31/02/2024')).toBeNull();
    expect(normaliseImportDate('13/13/2024')).toBeNull();
    expect(normaliseImportDate('Jan 5')).toBeNull();
    expect(normaliseImportDate('')).toBeNull();
    expect(normaliseImportDate(undefined)).toBeNull();
  });
  it('accepts 29 Feb only in leap years', () => {
    expect(normaliseImportDate('29/02/2024')).toBe('2024-02-29');
    expect(normaliseImportDate('29/02/2023')).toBeNull();
  });
});

describe('parseImportAmount', () => {
  it('handles rupee symbols, Rs, INR and Indian grouping', () => {
    expect(parseImportAmount('₹1,50,000.50')).toBe(15_000_050);
    expect(parseImportAmount('Rs. 1500')).toBe(150_000);
    expect(parseImportAmount('INR 999')).toBe(99_900);
    expect(parseImportAmount(' 1 500 ')).toBe(150_000);
    expect(parseImportAmount(1200)).toBe(120_000);
    expect(parseImportAmount('0')).toBe(0);
  });
  it('rejects negatives, text and three decimals', () => {
    expect(parseImportAmount('-100')).toBeNull();
    expect(parseImportAmount('abc')).toBeNull();
    expect(parseImportAmount('10.555')).toBeNull();
    expect(parseImportAmount('')).toBeNull();
    expect(parseImportAmount('999999999')).toBeNull();
  });
});

describe('headers', () => {
  it('maps labels and aliases to template keys', () => {
    expect(normaliseHeader('﻿Mobile No.')).toBe('phone');
    expect(normaliseHeader(' Full Name ')).toBe('full_name');
    expect(normaliseHeader('Price (₹)')).toBe('price');
    expect(normaliseHeader('UTR')).toBe('reference');
  });
});

describe('parseImportCsv', () => {
  it('parses a BOM-prefixed Excel CSV and normalises values', () => {
    const text = '﻿invoice_no,invoice_date,member_code,Total (₹),status\r\nGYM/1,05/01/2024,OLD-1,"₹1,500",issued\r\n,,,,\r\n';
    const parsed = parseImportCsv('invoices', text);
    expect(parsed.fileErrors).toEqual([]);
    expect(parsed.rows).toHaveLength(1);
    expect(parsed.rows[0]).toMatchObject({ row: 2, invoice_no: 'GYM/1', invoice_date: '2024-01-05', total: '1500.00', member_code: 'OLD-1' });
  });
  it('keeps unrecognised values for the server to report', () => {
    const parsed = parseImportCsv('payments', 'phone,payment_date,amount,mode\n9822012345,32/01/2024,abc,cash\n');
    expect(parsed.rows[0]).toMatchObject({ payment_date: '32/01/2024', amount: 'abc' });
  });
  it('reports missing required columns and member reference', () => {
    const parsed = parseImportCsv('memberships', 'plan,notes\nMonthly,x\n');
    expect(parsed.fileErrors.join(' ')).toContain('start_date');
    expect(parsed.fileErrors.join(' ')).toContain('member_code or phone');
  });
  it('warns about ignored columns and needs data rows', () => {
    expect(parseImportCsv('members', 'full_name,phone,shoe_size\nA B,9822012345,9\n').fileWarnings[0]).toContain('shoe_size');
    expect(parseImportCsv('members', 'full_name,phone\n').fileErrors[0]).toContain('no data rows');
  });
});

describe('decodeImportBytes', () => {
  it('strips the UTF-8 BOM', () => {
    const bytes = new TextEncoder().encode('﻿name,₹');
    expect(decodeImportBytes(bytes)).toEqual({ text: 'name,₹', warning: null });
  });
  it('falls back to Windows-1252 for non UTF-8 bytes', () => {
    const result = decodeImportBytes(new Uint8Array([0x4a, 0x6f, 0xe9]));
    expect(result.text).toBe('Joé');
    expect(result.warning).toContain('UTF-8');
  });
});

describe('whole-file checks', () => {
  it('finds duplicate phones across chunks regardless of formatting', () => {
    const rows = [
      { row: 2, full_name: 'A', phone: '+91 98220 12345' },
      { row: 3, full_name: 'B', phone: '09822012345' },
      { row: 4, full_name: 'C', phone: '9822099999', member_code: 'x1' },
      { row: 5, full_name: 'D', phone: '9822088888', member_code: 'X1' },
    ];
    const problems = findFileDuplicates('members', rows);
    expect(problems.get(3)?.[0]).toContain('row 2');
    expect(problems.get(5)?.[0]).toContain('member code');
    const merged = mergeFileProblems([{ row: 3, ok: true, errors: [], warnings: [], match: null, action: 'insert' }], problems);
    expect(merged[0]).toMatchObject({ ok: false, action: 'error' });
  });
  it('chunks into server-sized calls and summarises', () => {
    expect(chunkRows(Array.from({ length: 1201 }, (_, i) => i)).map((chunk) => chunk.length)).toEqual([500, 500, 201]);
    expect(summariseResults([
      { row: 2, ok: true, errors: [], warnings: ['w'], match: null, action: 'insert' },
      { row: 3, ok: true, errors: [], warnings: [], match: null, action: 'skip' },
      { row: 4, ok: false, errors: ['e'], warnings: [], match: null, action: 'error' },
    ])).toEqual({ total: 3, ready: 1, skip: 1, errors: 1, warnings: 1 });
  });
});

describe('templates and reports', () => {
  it('template has BOM, headers and an example row', () => {
    const template = buildImportTemplate('payments');
    expect(template.startsWith('﻿member_code,phone,invoice_no')).toBe(true);
    expect(template.trim().split('\r\n')).toHaveLength(2);
    // Round-trips through the parser without errors.
    const parsed = parseImportCsv('payments', template);
    expect(parsed.fileErrors).toEqual([]);
    expect(parsed.rows[0]).toMatchObject({ amount: '1500.00', payment_date: '2026-11-02' });
  });
  it('error report lists only failing rows and neutralises formulas', () => {
    const report = buildErrorReport('members', [
      { row: 2, full_name: '=HYPERLINK("x")', phone: '1' },
      { row: 3, full_name: 'Fine', phone: '9822012345' },
    ], [
      { row: 2, ok: false, errors: ['Bad phone'], warnings: [], match: null },
      { row: 3, ok: true, errors: [], warnings: [], match: null },
    ]);
    const lines = report.trim().split('\r\n');
    expect(lines).toHaveLength(2);
    expect(lines[1]).toContain(`"'=HYPERLINK(""x"")"`);
    expect(lines[1]).toContain('Bad phone');
  });
});

describe('canImportData', () => {
  const perms = (extra: Record<string, boolean>) => extra as unknown as RolePermissions;
  it('defaults true for admins and false for staff', () => {
    expect(canImportData({ role: 'admin', permissions: perms({}) })).toBe(true);
    expect(canImportData({ role: 'admin', permissions: perms({ import_data: false }) })).toBe(false);
    expect(canImportData({ role: 'staff', permissions: perms({}) })).toBe(false);
    expect(canImportData({ role: 'staff', permissions: perms({ import_data: true }) })).toBe(true);
    expect(canImportData({ role: 'member', permissions: perms({ import_data: true }) })).toBe(false);
    expect(canImportData(null)).toBe(false);
  });
});
