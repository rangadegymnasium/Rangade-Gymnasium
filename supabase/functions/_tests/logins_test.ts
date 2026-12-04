// deno test --allow-env supabase/functions/_tests
import { loginEmailForMobile, normaliseMobile, passwordProblem } from '../_shared/logins.ts';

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
