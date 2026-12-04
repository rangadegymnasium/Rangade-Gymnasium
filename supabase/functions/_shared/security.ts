// Pure security helpers shared by the Edge Functions (no Deno.env or network
// access here, so they are unit-tested in ../_tests).

const encoder = new TextEncoder();

/** Constant-time comparison of two strings (UTF-8 bytes). Length is not secret. */
export function timingSafeEqual(left: string, right: string): boolean {
  const a = encoder.encode(left);
  const b = encoder.encode(right);
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let index = 0; index < a.length; index += 1) diff |= a[index] ^ b[index];
  return diff === 0;
}

export function toHex(bytes: Uint8Array): string {
  return [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

function toBase64(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function fromBase64(value: string): Uint8Array<ArrayBuffer> {
  const binary = atob(value);
  const bytes = new Uint8Array(new ArrayBuffer(binary.length));
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

export async function hmacSha256(secret: Uint8Array<ArrayBuffer> | string, value: string): Promise<Uint8Array> {
  const keyBytes = typeof secret === 'string' ? encoder.encode(secret) : secret;
  const key = await crypto.subtle.importKey('raw', keyBytes, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return new Uint8Array(await crypto.subtle.sign('HMAC', key, encoder.encode(value)));
}

export async function sha256Hex(value: string): Promise<string> {
  return toHex(new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(value))));
}

export type SignatureResult = { ok: true } | { ok: false; reason: string };

/** Accepted clock difference for Svix (Resend) webhooks, both directions. */
export const SVIX_TOLERANCE_SECONDS = 5 * 60;

/**
 * Verifies a Svix-signed webhook (Resend). `raw` must be the exact request body.
 * Signed content is `${id}.${timestamp}.${raw}`, HMAC-SHA256 with the base64
 * secret after the `whsec_` prefix; the header holds space-separated `v1,<b64>`.
 */
export async function verifySvixSignature(input: {
  id: string | null;
  timestamp: string | null;
  signatures: string | null;
  raw: string;
  secret: string;
  nowSeconds?: number;
}): Promise<SignatureResult> {
  const { id, timestamp, signatures, raw } = input;
  if (!id || !timestamp || !signatures) return { ok: false, reason: 'missing_headers' };
  if (!/^\d{1,12}$/.test(timestamp)) return { ok: false, reason: 'bad_timestamp' };
  const now = input.nowSeconds ?? Math.floor(Date.now() / 1000);
  if (Math.abs(now - Number(timestamp)) > SVIX_TOLERANCE_SECONDS) return { ok: false, reason: 'timestamp_out_of_window' };
  let secretBytes: Uint8Array<ArrayBuffer>;
  try {
    secretBytes = fromBase64(input.secret.trim().replace(/^whsec_/, ''));
  } catch {
    throw new Error('RESEND_WEBHOOK_SECRET is not a valid Svix secret.');
  }
  if (secretBytes.length === 0) throw new Error('RESEND_WEBHOOK_SECRET is empty.');
  const expected = toBase64(await hmacSha256(secretBytes, `${id}.${timestamp}.${raw}`));
  let valid = false;
  for (const versioned of signatures.trim().split(/\s+/)) {
    const comma = versioned.indexOf(',');
    if (comma < 0) continue;
    const version = versioned.slice(0, comma);
    const signature = versioned.slice(comma + 1);
    // keep comparing every candidate (no early exit on a match)
    if (version === 'v1' && signature && timingSafeEqual(signature, expected)) valid = true;
  }
  return valid ? { ok: true } : { ok: false, reason: 'bad_signature' };
}

/** Verifies Meta's `X-Hub-Signature-256: sha256=<hex>` over the exact raw body. */
export async function verifyMetaSignature(header: string | null, raw: string, appSecret: string): Promise<SignatureResult> {
  const value = (header ?? '').trim();
  if (!value.startsWith('sha256=')) return { ok: false, reason: 'missing_signature' };
  const received = value.slice(7).toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(received)) return { ok: false, reason: 'bad_signature' };
  if (!appSecret) throw new Error('WHATSAPP_APP_SECRET is empty.');
  const expected = toHex(await hmacSha256(appSecret, raw));
  return timingSafeEqual(received, expected) ? { ok: true } : { ok: false, reason: 'bad_signature' };
}

export class BodyError extends Error {
  constructor(readonly status: 400 | 413 | 415, message: string) {
    super(message);
  }
}

/** Reads the body as text, refusing anything larger than `maxBytes`. */
export async function readBodyText(request: Request, maxBytes: number): Promise<string> {
  const declared = request.headers.get('content-length');
  if (declared && /^\d+$/.test(declared) && Number(declared) > maxBytes) {
    throw new BodyError(413, 'The request body is too large.');
  }
  if (!request.body) return '';
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => undefined);
      throw new BodyError(413, 'The request body is too large.');
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder('utf-8', { fatal: false }).decode(bytes);
}

/** Reads and parses a JSON object body (empty body = {}), bounded by `maxBytes`. */
export async function readJsonObject(request: Request, maxBytes: number): Promise<Record<string, unknown>> {
  const raw = await readBodyText(request, maxBytes);
  if (!raw.trim()) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new BodyError(400, 'The request body must be valid JSON.');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new BodyError(400, 'The request body must be a JSON object.');
  return parsed as Record<string, unknown>;
}

/** Native shells (Capacitor) and the local dev server. */
export const BUILTIN_ORIGINS = ['capacitor://localhost', 'https://localhost', 'http://localhost', 'http://localhost:5173', 'http://127.0.0.1:5173'];

function originOf(value: string): string | null {
  try {
    const url = new URL(value.trim());
    if (url.protocol !== 'https:' && url.protocol !== 'http:' && url.protocol !== 'capacitor:') return null;
    return url.origin === 'null' ? `${url.protocol}//${url.host}` : url.origin;
  } catch {
    return null;
  }
}

/**
 * Origins allowed to call the browser-facing functions: APP_PUBLIC_URL plus any
 * CORS_ALLOWED_ORIGINS (comma separated) plus the native/dev origins. Returns
 * null when nothing is configured (callers then keep the permissive default).
 */
export function allowedOrigins(appPublicUrl: string | undefined, extra: string | undefined): Set<string> | null {
  const configured = [appPublicUrl ?? '', ...(extra ?? '').split(',')]
    .map((value) => value.trim()).filter(Boolean)
    .map(originOf).filter((value): value is string => Boolean(value));
  if (configured.length === 0) return null;
  return new Set([...configured, ...BUILTIN_ORIGINS]);
}

/** Access-Control-Allow-Origin value for a request origin (never `*` once configured). */
export function corsOriginFor(requestOrigin: string | null, allowed: Set<string> | null): string | null {
  if (allowed === null) return '*';
  if (requestOrigin && allowed.has(requestOrigin)) return requestOrigin;
  return null;
}

const EMAIL = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;
const PHONE = /\+?\d[\d\s-]{8,}\d/g;
const JWT = /eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g;
const SECRET_KEY = /\b(sb_secret_|sb_publishable_|re_|EAA)[A-Za-z0-9_-]{8,}/g;
const FAILING_ROW = /Failing row contains \(.*?\)\.?/gs;
const KEY_DETAIL = /Key \(.*?\)=\(.*?\)/gs;

/** Removes personal data and credentials from text that is about to be logged. */
export function redact(text: string): string {
  return text
    .replace(FAILING_ROW, 'Failing row contains ([redacted])')
    .replace(KEY_DETAIL, 'Key ([redacted])')
    .replace(JWT, '[jwt]')
    .replace(SECRET_KEY, '[secret]')
    .replace(EMAIL, '[email]')
    .replace(PHONE, '[phone]');
}

/** A safe one-line description of an unknown error for logs. */
export function describeError(error: unknown): string {
  if (error instanceof Error) return redact(`${error.name}: ${error.message}`).slice(0, 500);
  if (error && typeof error === 'object' && 'message' in error) return redact(String((error as { message: unknown }).message)).slice(0, 500);
  return 'Unknown error';
}
