import { errorResponse, jsonResponse, requiredEnv, ResponseError, serve, serviceClient, textResponse } from '../_shared/http.ts';
import { readBodyText, sha256Hex, timingSafeEqual, verifyMetaSignature, verifySvixSignature } from '../_shared/security.ts';

// Provider callbacks are small; anything bigger is refused before hashing/parsing.
const MAX_WEBHOOK_BYTES = 256 * 1024;

function parseJson<T>(raw: string): T {
  try {
    return JSON.parse(raw) as T;
  } catch {
    throw new ResponseError(400, 'The webhook body is not valid JSON.');
  }
}

serve(async (request) => {
  try {
    const url = new URL(request.url);
    if (request.method === 'GET') {
      // Meta subscription handshake.
      const mode = url.searchParams.get('hub.mode');
      const token = url.searchParams.get('hub.verify_token') ?? '';
      const challenge = url.searchParams.get('hub.challenge') ?? '';
      const expected = Deno.env.get('WHATSAPP_WEBHOOK_VERIFY_TOKEN')?.trim() ?? '';
      if (mode !== 'subscribe' || !expected || !timingSafeEqual(token, expected) || !/^[A-Za-z0-9_-]{1,128}$/.test(challenge)) {
        throw new ResponseError(403, 'WhatsApp webhook verification failed.');
      }
      return textResponse(challenge);
    }
    if (request.method !== 'POST') throw new ResponseError(405, 'Method not allowed.');
    const provider = url.searchParams.get('provider');
    if (provider !== 'whatsapp' && provider !== 'resend') throw new ResponseError(400, 'A supported provider must be specified.');
    // The signature covers the exact bytes received, so verify the raw text
    // before parsing it; nothing touches the database until it is verified.
    const raw = await readBodyText(request, MAX_WEBHOOK_BYTES);

    if (provider === 'whatsapp') {
      const verified = await verifyMetaSignature(request.headers.get('x-hub-signature-256'), raw, requiredEnv('WHATSAPP_APP_SECRET'));
      if (!verified.ok) throw new ResponseError(401, 'The WhatsApp webhook signature is invalid.');
      const payload = parseJson<{
        entry?: Array<{ changes?: Array<{ value?: { statuses?: Array<{ id?: string; status?: string; timestamp?: string }> } }> }>;
      }>(raw);
      const payloadHash = await sha256Hex(raw);
      const service = serviceClient();
      let processed = 0;
      for (const entry of payload.entry ?? []) {
        for (const change of entry.changes ?? []) {
          for (const status of change.value?.statuses ?? []) {
            if (typeof status.id !== 'string' || typeof status.status !== 'string' || status.id.length > 256) continue;
            const normalized = status.status === 'read' || status.status === 'delivered' ? 'delivered'
              : status.status === 'failed' ? 'failed' : null;
            if (!normalized) continue;
            // Replays (Meta retries) carry the same id/status/timestamp and are
            // dropped by the provider_webhook_events unique key.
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

    const verified = await verifySvixSignature({
      id: request.headers.get('svix-id'),
      timestamp: request.headers.get('svix-timestamp'),
      signatures: request.headers.get('svix-signature'),
      raw,
      secret: requiredEnv('RESEND_WEBHOOK_SECRET'),
    });
    if (!verified.ok) throw new ResponseError(401, 'The Resend webhook signature is invalid.');
    const eventId = request.headers.get('svix-id') as string;
    const payload = parseJson<{ type?: string; data?: { email_id?: string; id?: string } }>(raw);
    const providerMessageId = payload.data?.email_id ?? payload.data?.id;
    // Hard bounces and complaints suppress the address server-side (TSD 11.4).
    const resendStatus: Record<string, string> = {
      'email.delivered': 'delivered',
      'email.bounced': 'bounced',
      'email.complained': 'complained',
      'email.failed': 'failed',
    };
    const status = resendStatus[payload.type ?? ''] ?? null;
    if (typeof providerMessageId === 'string' && status) {
      const { error } = await serviceClient().rpc('notification_webhook_update', {
        p_provider: 'resend',
        p_event_id: eventId,
        p_event_type: payload.type ?? 'unknown',
        p_payload_hash: await sha256Hex(raw),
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
