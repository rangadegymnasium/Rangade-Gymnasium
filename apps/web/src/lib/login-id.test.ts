import { describe, expect, it } from 'vitest';
import { authEmailFromIdentifier, displayLoginId, generatePassword, isMobileIdentifier, isMobileLoginEmail, normaliseMobile, passwordProblem } from './login-id';

describe('login-id', () => {
  it('normalises Indian mobile numbers', () => {
    expect(normaliseMobile('+91 98765-43210')).toBe('9876543210');
    expect(normaliseMobile('09876543210')).toBe('9876543210');
    expect(normaliseMobile('1234567890')).toBeNull();
  });

  it('maps a mobile number or email to the Auth email', () => {
    expect(authEmailFromIdentifier(' 98765 43210 ')).toBe('9876543210@login.rangade.invalid');
    expect(authEmailFromIdentifier('Owner@Example.com')).toBe('owner@example.com');
    expect(authEmailFromIdentifier('12345')).toBeNull();
    expect(authEmailFromIdentifier('not-an-email@')).toBeNull();
    expect(isMobileIdentifier('9876543210')).toBe(true);
    expect(isMobileIdentifier('a@b.co')).toBe(false);
  });

  it('shows mobile logins as a mobile number', () => {
    expect(isMobileLoginEmail('9876543210@login.rangade.invalid')).toBe(true);
    expect(displayLoginId('9876543210@login.rangade.invalid')).toBe('98765 43210');
    expect(displayLoginId('owner@example.com')).toBe('owner@example.com');
  });

  it('matches the server password rule and generates valid passwords', () => {
    expect(passwordProblem('short1')).toMatch(/at least 10/);
    expect(passwordProblem('lettersonlyx')).toMatch(/letters and numbers/);
    expect(passwordProblem('Rangade2026')).toBeNull();
    for (let i = 0; i < 50; i++) expect(passwordProblem(generatePassword())).toBeNull();
  });
});
