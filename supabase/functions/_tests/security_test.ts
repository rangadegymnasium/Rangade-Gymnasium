// deno test supabase/functions/_tests  (underscore folder: never deployed)
import {
  allowedOrigins,
  BodyError,
  corsOriginFor,
  describeError,
  readBodyText,
  readJsonObject,
  redact,
  timingSafeEqual,
  verifyMetaSignature,
  verifySvixSignature,
} from '../_shared/security.ts';

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}
function assertEquals<T>(actual: T, expected: T, message = 'values differ'): void {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    throw new Error(`${message}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
  }
}
async function assertRejects(fn: () => Promise<unknown>, check: (error: unknown) => boolean, message: string) {
  try {
    await fn();
  } catch (error) {
    if (check(error)) return;
    throw new Error(`${message}: unexpected error ${error}`);
  }
  throw new Error(`${message}: did not throw`);
}

// Svix's published test vector (cross-checked with Python hmac).
const SVIX = {
  secret: 'whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw',
  id: 'msg_p5jXN8AQM9LWM0D4loKWxJek',
  timestamp: '1614265330',
  raw: '{"test": 2432232314}',
  signature: 'v1,g0hM9SsE+OTPJTGt/tmIKtSyZlE3uFJELVlNIOLJ1OE=',
};
const svixInput = (overrides: Partial<Parameters<typeof verifySvixSignature>[0]> = {}) => ({
  id: SVIX.id, timestamp: SVIX.timestamp, signatures: SVIX.signature, raw: SVIX.raw, secret: SVIX.secret,
  nowSeconds: Number(SVIX.timestamp) + 10, ...overrides,
});

Deno.test('timingSafeEqual compares exactly', () => {
  assert(timingSafeEqual('abc', 'abc'), 'equal strings');
  assert(!timingSafeEqual('abc', 'abd'), 'different strings');
  assert(!timingSafeEqual('abc', 'abcd'), 'different lengths');
  assert(!timingSafeEqual('', 'a'), 'empty vs non-empty');
  assert(timingSafeEqual('₹10', '₹10'), 'unicode');
});

Deno.test('svix: valid signature over the raw body', async () => {
  assertEquals(await verifySvixSignature(svixInput()), { ok: true });
  // several signatures (key rotation): any v1 match is enough
  assertEquals(await verifySvixSignature(svixInput({ signatures: `v1,AAAA ${SVIX.signature} v2,zzz` })), { ok: true });
  // secret without the whsec_ prefix
  assertEquals(await verifySvixSignature(svixInput({ secret: SVIX.secret.slice(6) })), { ok: true });
});

Deno.test('svix: tampered body, id, timestamp or secret is rejected', async () => {
  assertEquals((await verifySvixSignature(svixInput({ raw: '{"test": 2432232315}' }))).ok, false);
  assertEquals((await verifySvixSignature(svixInput({ raw: '{"test":2432232314}' }))).ok, false, 're-serialised JSON');
  assertEquals((await verifySvixSignature(svixInput({ id: 'msg_other' }))).ok, false);
  assertEquals((await verifySvixSignature(svixInput({ secret: 'whsec_' + btoa('another secret value') }))).ok, false);
  assertEquals((await verifySvixSignature(svixInput({ signatures: SVIX.signature.replace('v1,', 'v2,') }))).ok, false);
  assertEquals((await verifySvixSignature(svixInput({ signatures: 'v1,' }))).ok, false);
});

Deno.test('svix: replay outside the 5 minute window is rejected', async () => {
  const ts = Number(SVIX.timestamp);
  assertEquals(await verifySvixSignature(svixInput({ nowSeconds: ts + 301 })), { ok: false, reason: 'timestamp_out_of_window' });
  assertEquals(await verifySvixSignature(svixInput({ nowSeconds: ts - 301 })), { ok: false, reason: 'timestamp_out_of_window' });
  assertEquals((await verifySvixSignature(svixInput({ nowSeconds: ts + 299 }))).ok, true);
  assertEquals(await verifySvixSignature(svixInput({ timestamp: '1614265330.5' })), { ok: false, reason: 'bad_timestamp' });
});

Deno.test('svix: missing headers are rejected; a broken secret is a server error', async () => {
  assertEquals(await verifySvixSignature(svixInput({ id: null })), { ok: false, reason: 'missing_headers' });
  assertEquals(await verifySvixSignature(svixInput({ signatures: '' })), { ok: false, reason: 'missing_headers' });
  await assertRejects(() => verifySvixSignature(svixInput({ secret: 'whsec_***not base64***' })),
    (error) => error instanceof Error && /RESEND_WEBHOOK_SECRET/.test(error.message), 'invalid secret');
});

const META_BODY = '{"entry":[{"changes":[{"value":{"statuses":[{"id":"wamid.X","status":"delivered","timestamp":"1700000000"}]}}]}]}';
// openssl dgst -sha256 -hmac 'meta-test-secret'
const META_SIG = 'sha256=94cf1ec047d65b9d409b816acec573ce691992f499a20bc69dfd7dc7e64202a9';

Deno.test('meta: X-Hub-Signature-256 over the raw body', async () => {
  assertEquals(await verifyMetaSignature(META_SIG, META_BODY, 'meta-test-secret'), { ok: true });
  assertEquals(await verifyMetaSignature(META_SIG.toUpperCase().replace('SHA256=', 'sha256='), META_BODY, 'meta-test-secret'), { ok: true });
  assertEquals((await verifyMetaSignature(META_SIG, META_BODY + ' ', 'meta-test-secret')).ok, false);
  assertEquals((await verifyMetaSignature(META_SIG, META_BODY, 'wrong-secret')).ok, false);
  assertEquals(await verifyMetaSignature(null, META_BODY, 'meta-test-secret'), { ok: false, reason: 'missing_signature' });
  assertEquals(await verifyMetaSignature('sha1=abc', META_BODY, 'meta-test-secret'), { ok: false, reason: 'missing_signature' });
  assertEquals(await verifyMetaSignature('sha256=xyz', META_BODY, 'meta-test-secret'), { ok: false, reason: 'bad_signature' });
  await assertRejects(() => verifyMetaSignature(META_SIG, META_BODY, ''), (error) => error instanceof Error, 'empty secret');
});

Deno.test('body limits: declared and streamed sizes', async () => {
  const small = new Request('https://x.test', { method: 'POST', body: '{"a":1}' });
  assertEquals(await readJsonObject(small, 100), { a: 1 });
  const declared = new Request('https://x.test', { method: 'POST', body: 'x', headers: { 'content-length': '5000' } });
  await assertRejects(() => readBodyText(declared, 100), (error) => error instanceof BodyError && error.status === 413, 'declared size');
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (let i = 0; i < 10; i += 1) controller.enqueue(new Uint8Array(50));
      controller.close();
    },
  });
  const streamed = new Request('https://x.test', { method: 'POST', body: stream });
  await assertRejects(() => readBodyText(streamed, 100), (error) => error instanceof BodyError && error.status === 413, 'streamed size');
  const empty = new Request('https://x.test', { method: 'POST' });
  assertEquals(await readJsonObject(empty, 100), {});
});

Deno.test('json body: malformed or non-object bodies are 400', async () => {
  for (const body of ['{oops', '[1,2]', '"text"', 'null']) {
    await assertRejects(() => readJsonObject(new Request('https://x.test', { method: 'POST', body }), 100),
      (error) => error instanceof BodyError && error.status === 400, `body ${body}`);
  }
});

Deno.test('cors: configured origins only, never * once configured', () => {
  const allowed = allowedOrigins('https://rangade-gymnasium.vercel.app/', 'https://staging.example.test, not a url');
  assert(allowed !== null, 'configured');
  assertEquals(corsOriginFor('https://rangade-gymnasium.vercel.app', allowed), 'https://rangade-gymnasium.vercel.app');
  assertEquals(corsOriginFor('https://staging.example.test', allowed), 'https://staging.example.test');
  assertEquals(corsOriginFor('https://localhost', allowed), 'https://localhost', 'Android shell');
  assertEquals(corsOriginFor('capacitor://localhost', allowed), 'capacitor://localhost', 'iOS shell');
  assertEquals(corsOriginFor('https://evil.example', allowed), null);
  assertEquals(corsOriginFor('https://rangade-gymnasium.vercel.app.evil.example', allowed), null);
  assertEquals(corsOriginFor(null, allowed), null);
  // nothing configured: unchanged permissive behaviour (bearer tokens, no cookies)
  assertEquals(corsOriginFor('https://any.example', allowedOrigins(undefined, '')), null);
  assertEquals(corsOriginFor('https://localhost', allowedOrigins(undefined, '')), 'https://localhost');
});

Deno.test('logs: personal data and credentials are redacted', () => {
  const text = redact('insert failed: Failing row contains (abc, Ravi Kumar, +91 98765 43210, ravi@example.com). '
    + 'Key (phone)=(+919876543210) exists; token eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcdefghijklmnop key sb_secret_abcdefghijkl re_123456789abc');
  for (const secret of ['Ravi', '98765', 'ravi@example.com', '+919876543210', 'eyJhbGci', 'sb_secret_abc', 're_123456789abc']) {
    assert(!text.includes(secret), `"${secret}" survived redaction: ${text}`);
  }
  assert(describeError(new Error('Contact ravi@example.com')).includes('[email]'), 'describeError redacts');
  assertEquals(describeError('plain string'), 'Unknown error');
});
