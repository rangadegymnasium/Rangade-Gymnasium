import { describe, expect, it } from 'vitest';
import { KNOWN_AUDIT_ACTIONS, displayValue, humaniseAction } from './audit-utils';

describe('audit-utils: admin-created logins', () => {
  it('labels the login actions in plain words', () => {
    expect(humaniseAction('account.login_created')).toMatch(/login created/i);
    expect(humaniseAction('account.password_set_by_admin')).toMatch(/password reset by admin/i);
    expect(humaniseAction('member.created')).toBe('Member — created');
    expect(KNOWN_AUDIT_ACTIONS).toEqual(expect.arrayContaining(['account.login_created', 'account.password_set_by_admin']));
  });

  it('shows internal mobile-login addresses as the mobile number', () => {
    expect(displayValue('9876543210@login.rangade.invalid')).toBe('98765 43210');
    expect(displayValue('owner@example.com')).toBe('owner@example.com');
  });
});
