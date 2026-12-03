import { errorResponse, handleOptions, jsonResponse, requiredEnv, ResponseError, serviceClient, textResponse } from '../_shared/http.ts';

const encoder = new TextEncoder();

function toHex(bytes: Uint8Array): string {
  return [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

function constantTimeEqual(left: string, right: string): boolean {
  if (left.length !== right.length) return false;
  let result = 0;
  for (let index = 0; index < left.length; index += 1) result |= left.charCodeAt(index) ^ right.charCodeAt(index);
  return result === 0;
}

async function digest(value: string): Promise<string> {
  return toHex(new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(value))));
}

async function hmac(secret: string | Uint8Array, value: string): Promise<Uint8Array> {
  const bytes = typeof secret === 'string' ? encoder.encode(secret) : secret;
  const key = await crypto.subtle.importKey('raw', bytes, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return new Uint8Array(await crypto.subtle.sign('HMAC', key, encoder.encode(value)));
}

function fromBase64(value: string): Uint8Array {
  const binary = atob(value);
  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}

async function verifyResendSignature(request: Request, raw: string): Promise<string> {
  const eventId = request.headers.get('svix-id') ?? '';
  const timestamp = request.headers.get('svix-timestamp') ?? '';
  const signatures = request.headers.get('svix-signature') ?? '';
  const timestampSeconds = Number(timestamp);
  if (!eventId || !timestamp || !signatures || !Number.isFinite(timestampSeconds)) throw new ResponseError(401, 'Missing Resend webhook signature headers.');
  if (Math.abs(Date.now() / 1000 - timestampSeconds) > 5 * 60) throw new ResponseError(401, 'The Resend webhook timestamp is outside the accepted window.');
  const secret = requiredEnv('RESEND_WEBHOOK_SECRET').replace(/^whsec_/, '');
  // Svix signs with HMAC-SHA256 and encodes the digest as base64.
  const digestBytes = await hmac(fromBase64(secret), `${eventId}.${timestamp}.${raw}`);
  const expected = btoa(String.fromCharCode(...digestBytes));
  const valid = signatures.split(' ').some((versioned) => {
    const [version, signature] = versioned.split(',', 2);
    if (version !== 'v1' || !signature) return false;
    try {
      return constantTimeEqual(signature, expected);
    } catch {
      return false;
    }
  });
  if (!valid) throw new ResponseError(401, 'The Resend webhook signature is invalid.');
  return eventId;
}

async function verifyWhatsAppSignature(request: Request, raw: string): Promise<void> {
  const header = request.headers.get('x-hub-signature-256') ?? '';
  const received = header.startsWith('sha256=') ? header.slice(7) : '';
  if (!received) throw new ResponseError(401, 'Missing WhatsApp webhook signature.');
  const expected = toHex(await hmac(requiredEnv('WHATSAPP_APP_SECRET'), raw));
  if (!constantTimeEqual(received.toLowerCase(), expected)) throw new ResponseError(401, 'The WhatsApp webhook signature is invalid.');
}

Deno.serve(async (request) => {
  const options = handleOptions(request);
  if (options) return options;
  try {
    const url = new URL(request.url);
    if (request.method === 'GET') {
      const mode = url.searchParams.get('hub.mode');
      const token = url.searchParams.get('hub.verify_token');
      const challenge = url.searchParams.get('hub.challenge');
      if (mode !== 'subscribe' || token !== Deno.env.get('WHATSAPP_WEBHOOK_VERIFY_TOKEN') || !challenge) {
        throw new ResponseError(403, 'WhatsApp webhook verification failed.');
      }
      return textResponse(challenge);
    }
    if (request.method !== 'POST') throw new ResponseError(405, 'Method not allowed.');
    const provider = url.searchParams.get('provider');
    if (provider !== 'whatsapp' && provider !== 'resend') throw new ResponseError(400, 'A supported provider must be specified.');
    const raw = await request.text();
    const payloadHash = await digest(raw);
    const service = serviceClient();

    if (provider === 'whatsapp') {
      await verifyWhatsAppSignature(request, raw);
      const payload = JSON.parse(raw) as {
        entry?: Array<{ changes?: Array<{ value?: { statuses?: Array<{ id?: string; status?: string; timestamp?: string }> } }> }>;
      };
      let processed = 0;
      for (const entry of payload.entry ?? []) {
        for (const change of entry.changes ?? []) {
          for (const status of change.value?.statuses ?? []) {
            if (!status.id || !status.status) continue;
            const normalized = status.status === 'read' || status.status === 'delivered' ? 'delivered'
              : status.status === 'failed' ? 'failed' : null;
            if (!normalized) continue;
            const eventId = `${status.id}:${status.status}:${status.timestamp ?? ''}`;
            const { error } = await service.rpc('notification_webhook_update', {
              p_provider: 'whatsapp_cloud',
              p_event_id: eventId,
              p_event_type: status.status,
              p_payload_hash: payloadHash,
              p_provider_message_id: status.id,
              p_status: normalized,
            });
            if (error) throw new Error(`WhatsApp webhook update failed: ${error.message}`);
            processed += 1;
          }
        }
      }
      return jsonResponse({ received: true, processed });
    }

    const eventId = await verifyResendSignature(request, raw);
    const payload = JSON.parse(raw) as { type?: string; data?: { email_id?: string; id?: string } };
    const providerMessageId = payload.data?.email_id ?? payload.data?.id;
    // Hard bounces and complaints suppress the address server-side (TSD 11.4).
    const resendStatus: Record<string, string> = {
      'email.delivered': 'delivered',
      'email.bounced': 'bounced',
      'email.complained': 'complained',
      'email.failed': 'failed',
    };
    const status = resendStatus[payload.type ?? ''] ?? null;
    if (providerMessageId && status) {
      const { error } = await service.rpc('notification_webhook_update', {
        p_provider: 'resend',
        p_event_id: eventId,
        p_event_type: payload.type ?? 'unknown',
        p_payload_hash: payloadHash,
        p_provider_message_id: providerMessageId,
        p_status: status,
      });
      if (error) throw new Error(`Resend webhook update failed: ${error.message}`);
    }
    return jsonResponse({ received: true });
  } catch (error) {
    return errorResponse(error);
  }
});
