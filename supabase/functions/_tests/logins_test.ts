// deno test --allow-env supabase/functions/_tests
import {
  isBlankPassword, isWeakPasswordError, loginEmailForMobile, memberLoginEmailFallback, memberPasswordProblem, normaliseMobile, passwordProblem,
} from '../_shared/logins.ts';

function assertEquals(actual: unknown, expected: unknown): void {
  if (actual !== expected) throw new Error(`Expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
}

Deno.test('normaliseMobile accepts Indian mobile formats', () => {
  assertEquals(normaliseMobile('98765 43210'), '9876543210');
  assertEquals(normaliseMobile('+91 98765-43210'), '9876543210');
  assertEquals(normaliseMobile('09876543210'), '9876543210');
  assertEquals(normaliseMobile('919876543210'), '9876543210');
  assertEquals(normaliseMobile('5876543210'), null);
  assertEquals(normaliseMobile('98765'), null);
  assertEquals(normaliseMobile(null), null);
});

Deno.test('login email uses the reserved .invalid domain', () => {
  assertEquals(loginEmailForMobile('9876543210'), '9876543210@login.rangade.invalid');
});

Deno.test('passwordProblem enforces length and letters+digits', () => {
  assertEquals(passwordProblem('short1'), 'Use a password of at least 10 characters.');
  assertEquals(passwordProblem('onlyletterss'), 'Use letters and numbers in the password.');
  assertEquals(passwordProblem('Rangade2026'), null);
  assertEquals(passwordProblem(undefined), 'Use a password of at least 10 characters.');
});

Deno.test('member passwords: the registered mobile is accepted, anything else follows the normal rule', () => {
  assertEquals(memberPasswordProblem('9876543210', '9876543210'), null);
  assertEquals(memberPasswordProblem('9876543211', '9876543210'), 'Use letters and numbers in the password.');
  assertEquals(memberPasswordProblem('9876543210', null), 'Use letters and numbers in the password.');
  assertEquals(memberPasswordProblem('Rangade2026', '9876543210'), null);
  assertEquals(passwordProblem('9876543210'), 'Use letters and numbers in the password.');
  assertEquals(isBlankPassword(undefined), true);
  assertEquals(isBlankPassword(''), true);
  assertEquals(isBlankPassword('x'), false);
});

Deno.test('shared-mobile member logins get a distinct address', () => {
  assertEquals(memberLoginEmailFallback('9876543210', 'ABCDEF12-3456-7890-abcd-ef1234567890'), '9876543210-abcdef12@login.rangade.invalid');
});

Deno.test('weak-password errors from Auth are recognised', () => {
  assertEquals(isWeakPasswordError({ code: 'weak_password', message: 'x' }), true);
  assertEquals(isWeakPasswordError({ message: 'Password should contain at least one character of each: abc' }), true);
  assertEquals(isWeakPasswordError({ message: 'User already registered' }), false);
  assertEquals(isWeakPasswordError(null), false);
});
