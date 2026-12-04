// Supabase Edge Runtime resolves npm: specifiers directly; no import map is deployed.
// deno-lint-ignore no-import-prefix
import { createClient } from 'npm:@supabase/supabase-js@2';
import { allowedOrigins, BodyError, corsOriginFor, describeError, readJsonObject, timingSafeEqual } from './security.ts';

const ALLOW_HEADERS = 'authorization, apikey, content-type, x-client-info, x-region';

/** Base headers for every response. CORS headers are added per request by `serve`. */
export const corsHeaders = {
  'Access-Control-Allow-Headers': ALLOW_HEADERS,
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Content-Type': 'application/json; charset=utf-8',
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
};

/** Largest JSON body the browser-facing functions accept. */
export const MAX_JSON_BODY_BYTES = 64 * 1024;

export function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: corsHeaders });
}

export function textResponse(body: string, status = 200): Response {
  return new Response(body, { status, headers: { ...corsHeaders, 'Content-Type': 'text/plain; charset=utf-8' } });
}

/**
 * Wraps a handler: answers CORS preflight and sets Access-Control-Allow-Origin
 * from the allow-list (APP_PUBLIC_URL, CORS_ALLOWED_ORIGINS, native shells).
 * Unknown origins get no ACAO header, so browsers refuse to share the response.
 * Authentication is by bearer token, never cookies, so no credentials mode.
 */
export function serve(handler: (request: Request) => Promise<Response>): void {
  Deno.serve(async (request) => {
    const allowed = allowedOrigins(Deno.env.get('APP_PUBLIC_URL'), Deno.env.get('CORS_ALLOWED_ORIGINS'));
    const origin = corsOriginFor(request.headers.get('Origin'), allowed);
    const response = request.method === 'OPTIONS'
      ? new Response(null, { status: 204, headers: corsHeaders })
      : await handler(request);
    const headers = new Headers(response.headers);
    if (origin) headers.set('Access-Control-Allow-Origin', origin);
    if (origin !== '*') headers.append('Vary', 'Origin');
    headers.set('Access-Control-Max-Age', '600');
    return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
  });
}

/** @deprecated preflight is handled by `serve`; kept for callers that still use it. */
export function handleOptions(request: Request): Response | null {
  return request.method === 'OPTIONS' ? new Response(null, { status: 204, headers: corsHeaders }) : null;
}

export function requiredEnv(name: string): string {
  const value = Deno.env.get(name)?.trim();
  if (!value) throw new Error(`Missing server configuration: ${name}`);
  return value;
}

/** Prefer Supabase's current named secret-key injection, with legacy fallback
 * for projects that have not finished rotating their service_role key. */
export function supabaseSecretKeys(): string[] {
  const found: string[] = [];
  const encodedKeys = Deno.env.get('SUPABASE_SECRET_KEYS')?.trim();
  if (encodedKeys) {
    try {
      const keys = JSON.parse(encodedKeys) as Record<string, unknown>;
      const defaultKey = keys.default;
      if (typeof defaultKey === 'string' && defaultKey.trim()) found.push(defaultKey.trim());
      for (const key of Object.values(keys)) {
        if (typeof key === 'string' && key.trim() && key.trim() !== defaultKey) found.push(key.trim());
      }
    } catch {
      throw new Error('Supabase secret-key configuration is invalid.');
    }
  }
  const legacyKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')?.trim();
  if (legacyKey) found.push(legacyKey);
  return [...new Set(found)];
}

export function supabaseSecretKey(): string | null {
  return supabaseSecretKeys()[0] ?? null;
}

/** True when the request carries one of the project's secret API keys (constant-time). */
export function isServiceKeyRequest(request: Request): boolean {
  const bearer = request.headers.get('Authorization')?.replace(/^Bearer\s+/i, '').trim();
  const apiKey = request.headers.get('apikey')?.trim();
  const supplied = [apiKey, bearer].filter((key): key is string => Boolean(key));
  const secrets = supabaseSecretKeys();
  let match = false;
  for (const key of supplied) {
    for (const secret of secrets) {
      if (timingSafeEqual(key, secret)) match = true;
    }
  }
  return match;
}

export function serviceClient() {
  const key = supabaseSecretKey();
  if (!key) throw new Error('Missing server configuration: SUPABASE_SECRET_KEYS (or legacy SUPABASE_SERVICE_ROLE_KEY).');
  return createClient(requiredEnv('SUPABASE_URL'), key, {
    auth: { autoRefreshToken: false, persistSession: false },
    global: { fetch: (input, init) => fetch(input, { ...init, signal: init?.signal ?? AbortSignal.timeout(20_000) }) },
  });
}

/** Verifies the caller's JWT with Auth and requires an active admin of the same gym. */
export async function verifyGymAdmin(request: Request) {
  const token = request.headers.get('Authorization')?.replace(/^Bearer\s+/i, '').trim();
  if (!token) throw new ResponseError(401, 'Sign in with an administrator account.');
  const client = serviceClient();
  const { data: userData, error: userError } = await client.auth.getUser(token);
  const user = userData.user;
  if (userError || !user) throw new ResponseError(401, 'Your session has expired. Sign in again.');
  const [{ data: profile, error: profileError }, { data: role, error: roleError }] = await Promise.all([
    client.from('profiles').select('id, gym_id, display_name, email, account_status').eq('id', user.id).maybeSingle(),
    client.from('user_roles').select('role, gym_id').eq('user_id', user.id).maybeSingle(),
  ]);
  if (profileError || roleError) throw new ResponseError(500, 'Could not verify the administrator profile.');
  if (!profile || profile.account_status !== 'active' || role?.role !== 'admin' || role.gym_id !== profile.gym_id) {
    throw new ResponseError(403, 'Only an active gym administrator can perform this action.');
  }
  return { client, user, profile };
}

export class ResponseError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

/** Bounded JSON body for the browser-facing functions (400/413 on bad input). */
export async function readJson(request: Request, maxBytes = MAX_JSON_BODY_BYTES): Promise<Record<string, unknown>> {
  try {
    return await readJsonObject(request, maxBytes);
  } catch (error) {
    if (error instanceof BodyError) throw new ResponseError(error.status, error.message);
    throw error;
  }
}

export function errorResponse(error: unknown): Response {
  if (error instanceof ResponseError) return jsonResponse({ error: error.message }, error.status);
  if (error instanceof BodyError) return jsonResponse({ error: error.message }, error.status);
  // Logs carry no personal data or credentials; the client gets a generic message.
  console.error('Edge function error', describeError(error));
  return jsonResponse({ error: 'The server could not complete this request.' }, 500);
}

/** Public app URL used for invitation / recovery redirects. */
export function requestOrigin(_request?: Request): string {
  return Deno.env.get('APP_PUBLIC_URL')?.trim() || 'http://localhost:5173';
}
