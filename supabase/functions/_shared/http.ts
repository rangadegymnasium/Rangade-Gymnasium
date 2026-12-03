import { createClient } from 'npm:@supabase/supabase-js@2';

export const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, apikey, content-type, x-client-info, svix-id, svix-timestamp, svix-signature, x-hub-signature-256',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Content-Type': 'application/json; charset=utf-8',
};

export function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: corsHeaders });
}

export function textResponse(body: string, status = 200): Response {
  return new Response(body, { status, headers: { ...corsHeaders, 'Content-Type': 'text/plain; charset=utf-8' } });
}

export function handleOptions(request: Request): Response | null {
  return request.method === 'OPTIONS' ? new Response('ok', { headers: corsHeaders }) : null;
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

export function serviceClient() {
  const key = supabaseSecretKey();
  if (!key) throw new Error('Missing server configuration: SUPABASE_SECRET_KEYS (or legacy SUPABASE_SERVICE_ROLE_KEY).');
  return createClient(requiredEnv('SUPABASE_URL'), key, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
}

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

export function errorResponse(error: unknown): Response {
  if (error instanceof ResponseError) return jsonResponse({ error: error.message }, error.status);
  console.error('Edge function error', error);
  return jsonResponse({ error: 'The server could not complete this request.' }, 500);
}

export function requestOrigin(request: Request): string {
  return Deno.env.get('APP_PUBLIC_URL')?.trim() || 'http://localhost:5173';
}
