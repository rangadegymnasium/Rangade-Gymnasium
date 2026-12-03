import { describe, expect, it } from 'vitest';
import { newPasswordSchema, passwordRules, passwordStrength } from './password';

describe('new password policy', () => {
  it('accepts a strong password', () => {
    expect(newPasswordSchema.safeParse({ password: 'Strong#Pass2026', confirm_password: 'Strong#Pass2026' }).success).toBe(true);
  });

  it.each([
    ['short', 'Ab1!xyz'],
    ['no upper case', 'lowercase#2026x'],
    ['no number', 'NoNumbers#Here'],
    ['no symbol', 'NoSymbol2026Ab'],
    ['common word', 'Password#2026x'],
    ['leading space', ' Leading#2026Ab'],
  ])('rejects %s', (_label, pw) => {
    expect(newPasswordSchema.safeParse({ password: pw, confirm_password: pw }).success).toBe(false);
  });

  it('requires matching confirmation', () => {
    const r = newPasswordSchema.safeParse({ password: 'Strong#Pass2026', confirm_password: 'Strong#Pass2027' });
    expect(r.success).toBe(false);
    expect(r.error?.issues[0]?.path).toEqual(['confirm_password']);
  });

  it('scores strength', () => {
    expect(passwordStrength('')).toBe(0);
    expect(passwordStrength('abc')).toBe(1);
    expect(passwordStrength('Strong#Pass26')).toBe(3);
    expect(passwordStrength('Very#Strong#Pass2026')).toBe(4);
    expect(passwordRules.length).toBeGreaterThanOrEqual(4);
  });
});
