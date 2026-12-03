import { errorResponse, handleOptions, jsonResponse, ResponseError, serviceClient, supabaseSecretKeys, verifyGymAdmin } from '../_shared/http.ts';

type Template = {
  channel: 'whatsapp' | 'email';
  provider_template_name: string | null;
  language: string;
  subject: string | null;
  body: string;
};

type DispatchContext = {
  outbox_id: string;
  idempotency_key: string;
  eligible: boolean;
  reason: string | null;
  destination: string | null;
  category: string;
  channel: 'whatsapp' | 'email';
  template_key: string;
  member_name: string;
  member_code: string;
  plan_name: string | null;
  due_date: string | null;
  expiry_date: string | null;
  outstanding_minor: number;
  payment_amount_minor: number | null;
  payment_mode: string | null;
  receipt_no: string | null;
  gym_name: string;
  support_phone: string;
  support_email: string;
  /** Every TSD 10.4 variable, already formatted by notification_dispatch_context. */
  variables?: Record<string, string | null>;
  template: Template | null;
};

const TEST_MODE = Deno.env.get('MESSAGING_MODE') === 'test';
const LIVE_MODE = Deno.env.get('MESSAGING_MODE') === 'live';

function interpolate(template: string, context: DispatchContext): string {
  const values: Record<string, string> = {
    member_name: context.member_name,
    member_code: context.member_code,
    gym_name: context.gym_name,
    plan_name: context.plan_name ?? '',
    due_date: context.due_date ?? '',
    expiry_date: context.expiry_date ?? '',
    outstanding_amount: `₹${(context.outstanding_minor / 100).toFixed(2)}`,
    payment_amount: context.payment_amount_minor == null ? '' : `₹${(context.payment_amount_minor / 100).toFixed(2)}`,
    payment_mode: context.payment_mode ?? '',
    receipt_no: context.receipt_no ?? '',
    support_phone: context.support_phone,
    support_email: context.support_email,
  };
  for (const [key, value] of Object.entries(context.variables ?? {})) values[key] = value ?? '';
  // Unknown placeholders are left in place so the send is refused rather than
  // delivering a message with a silent gap.
  return template.replace(/{{\s*([a-z_]+)\s*}}/gi, (match, key: string) => values[key.toLowerCase()] ?? match);
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character] ?? character);
}

async function sendEmail(context: DispatchContext): Promise<{ provider: string; id: string }> {
  const apiKey = Deno.env.get('RESEND_API_KEY');
  const configuredFrom = Deno.env.get('RESEND_FROM_EMAIL');
  const enabled = Deno.env.get('RESEND_ENABLED') === 'true';
  if (!apiKey || !configuredFrom || !enabled || (!LIVE_MODE && !TEST_MODE)) throw new DeliverySuppressed('Email delivery is disabled or not configured.');
  const destination = TEST_MODE ? Deno.env.get('TEST_RECIPIENT_EMAIL')?.trim() : context.destination;
  if (!destination) throw new DeliverySuppressed('No test recipient is configured for email delivery.');
  const subject = interpolate(context.template?.subject ?? '', context);
  const text = interpolate(context.template?.body ?? '', context);
  const sender = Deno.env.get('RESEND_FROM_EMAIL')?.trim();
  if (!subject || !sender || !text) throw new DeliverySuppressed('The email template or sender is incomplete.');
  if (/{{\s*[a-z_]+\s*}}/i.test(subject + text)) throw new DeliverySuppressed('The email template contains an unknown placeholder.');
  const response = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    signal: AbortSignal.timeout(20_000),
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
      // Resend de-duplicates repeated sends with the same key for 24 hours.
      'Idempotency-Key': context.idempotency_key.slice(0, 256),
    },
    body: JSON.stringify({
      from: sender,
      to: [destination],
      subject,
      text,
      html: `<div style="font-family:Arial,sans-serif;white-space:pre-line">${escapeHtml(text)}</div>`,
      tags: [{ name: 'rangade_category', value: context.category }],
    }),
  });
  const data = await response.json().catch(() => ({})) as { id?: string; message?: string; name?: string };
  if (!response.ok) {
    const code = data.name === 'validation_error' && /to|recipient|email/i.test(data.message ?? '') ? 'INVALID_RECIPIENT' : undefined;
    throw new ProviderFailure('resend', response.status, data.message ?? data.name ?? `Resend returned HTTP ${response.status}.`, code);
  }
  if (!data.id) throw new ProviderFailure('resend', 502, 'Resend accepted the request without returning a message ID.');
  return { provider: 'resend', id: data.id };
}

async function sendWhatsApp(context: DispatchContext): Promise<{ provider: string; id: string }> {
  const token = Deno.env.get('WHATSAPP_ACCESS_TOKEN');
  const phoneNumberId = Deno.env.get('WHATSAPP_PHONE_NUMBER_ID');
  const enabled = Deno.env.get('WHATSAPP_ENABLED') === 'true';
  if (!token || !phoneNumberId || !enabled || (!LIVE_MODE && !TEST_MODE)) throw new DeliverySuppressed('WhatsApp delivery is disabled or not configured.');
  const destination = TEST_MODE ? Deno.env.get('TEST_RECIPIENT_WHATSAPP')?.trim() : context.destination;
  const providerTemplate = context.template?.provider_template_name;
  if (!destination || !providerTemplate) throw new DeliverySuppressed('The WhatsApp destination or approved provider template is missing.');
  const body = interpolate(context.template?.body ?? '', context);
  const tokens = [...(context.template?.body ?? '').matchAll(/{{\s*([a-z_]+)\s*}}/gi)];
  const parameters = tokens.map(([, key]) => ({
    type: 'text',
    text: interpolate(`{{${key}}}`, context),
  }));
  const graphBase = (Deno.env.get('WHATSAPP_API_BASE_URL') || 'https://graph.facebook.com/v27.0').replace(/\/$/, '');
  const payload = {
    messaging_product: 'whatsapp',
    recipient_type: 'individual',
    to: destination.replace(/\D/g, ''),
    type: 'template',
    template: {
      name: providerTemplate,
      language: { code: context.template?.language || 'en_US' },
      ...(parameters.length ? { components: [{ type: 'body', parameters }] } : {}),
    },
  };
  // Compute the rendered body to validate all supported placeholders before sending.
  if (/{{\s*[a-z_]+\s*}}/i.test(body)) throw new DeliverySuppressed('The WhatsApp template contains an unresolved placeholder.');
  const response = await fetch(`${graphBase}/${encodeURIComponent(phoneNumberId)}/messages`, {
    method: 'POST',
    signal: AbortSignal.timeout(20_000),
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const data = await response.json().catch(() => ({})) as { messages?: Array<{ id?: string }>; error?: { message?: string; code?: number; error_subcode?: number } };
  if (!response.ok) {
    const providerCode = data.error?.code ?? 0;
    // 131026: undeliverable recipient; 132xxx: template problems; 131047: 24h window.
    const code = providerCode === 131026 ? 'INVALID_RECIPIENT'
      : providerCode >= 132000 && providerCode < 133000 ? 'TEMPLATE_REJECTED'
      : providerCode === 131047 ? 'PERMANENT'
      : undefined;
    throw new ProviderFailure('whatsapp_cloud', response.status, data.error?.message ?? `WhatsApp Cloud API returned HTTP ${response.status}.`, code);
  }
  const id = data.messages?.[0]?.id;
  if (!id) throw new ProviderFailure('whatsapp_cloud', 502, 'WhatsApp accepted the request without returning a message ID.');
  return { provider: 'whatsapp_cloud', id };
}

class DeliverySuppressed extends Error {}
class ProviderFailure extends Error {
  constructor(readonly provider: string, readonly status: number, message: string, readonly code?: string) { super(message); }
}

type ClaimedItem = { id: string; gym_id: string; channel: 'whatsapp' | 'email'; provider?: string | null };
type WhatsappMode = 'own_click' | 'cloud_api' | 'disabled';

/** gyms.settings.whatsapp_mode per gym (missing/unknown = own_click, the default). */
async function loadWhatsappModes(service: ReturnType<typeof serviceClient>, items: ClaimedItem[]): Promise<Map<string, WhatsappMode>> {
  const modes = new Map<string, WhatsappMode>();
  const gymIds = [...new Set(items.filter((item) => item.channel === 'whatsapp').map((item) => item.gym_id))];
  if (gymIds.length === 0) return modes;
  const { data, error } = await service.from('gyms').select('id, settings').in('id', gymIds);
  if (error) throw new Error(`Could not read WhatsApp settings: ${error.message}`);
  for (const gym of (data ?? []) as Array<{ id: string; settings: Record<string, unknown> | null }>) {
    const mode = gym.settings?.whatsapp_mode;
    modes.set(gym.id, mode === 'cloud_api' || mode === 'disabled' ? mode : 'own_click');
  }
  return modes;
}

async function isServiceRoleRequest(request: Request): Promise<boolean> {
  const bearer = request.headers.get('Authorization')?.replace(/^Bearer\s+/i, '').trim();
  const apiKey = request.headers.get('apikey')?.trim();
  const suppliedKeys = [apiKey, bearer].filter((key): key is string => Boolean(key));
  const secretKeys = supabaseSecretKeys();
  return suppliedKeys.some((key) => secretKeys.includes(key));
}

Deno.serve(async (request) => {
  const options = handleOptions(request);
  if (options) return options;
  try {
    if (request.method !== 'POST') throw new ResponseError(405, 'Method not allowed.');
    const scheduledRun = await isServiceRoleRequest(request);
    if (!scheduledRun) await verifyGymAdmin(request);
    const body = await request.json().catch(() => ({})) as { schedule?: boolean };
    const service = serviceClient();
    // The daily schedule normally runs inside Postgres (pg_cron). A service
    // caller may still ask for it explicitly, e.g. when pg_cron is unavailable.
    if (scheduledRun && body.schedule === true) {
      const { error: scheduleError } = await service.rpc('reminder_schedule', {});
      if (scheduleError) throw new Error(`Could not schedule reminder jobs: ${scheduleError.message}`);
    }
    // Messaging is off by default. Leave jobs queued instead of claiming and
    // suppressing them, so enabling delivery later does not lose reminders.
    if (!LIVE_MODE && !TEST_MODE) {
      return jsonResponse({ sent: 0, failed: 0, suppressed: 0, disabled: true });
    }
    const { data: claimed, error: claimError } = await service.rpc('notification_claim_due', { p_limit: 50 });
    if (claimError) throw new Error(`Could not claim notification jobs: ${claimError.message}`);
    const items = (claimed ?? []) as ClaimedItem[];
    const result = { sent: 0, failed: 0, suppressed: 0, queued_manual: 0 };
    const whatsappModes = await loadWhatsappModes(service, items);

    for (const item of items) {
      // Owner decision 1: in own_click (or disabled) mode WhatsApp leaves the
      // gym from its own number via the WhatsApp queue, never through the API.
      // notification_claim_due already routes such rows; this is a safety net.
      if (item.channel === 'whatsapp' && (item.provider === 'own_whatsapp' || whatsappModes.get(item.gym_id) !== 'cloud_api')) {
        const { error: returnError } = await service.rpc('whatsapp_outbox_return_to_queue', { p_outbox_id: item.id });
        if (returnError) console.error('Could not return a WhatsApp message to the own-number queue', returnError.message);
        else result.queued_manual += 1;
        continue;
      }
      const { data: context, error: contextError } = await service.rpc('notification_dispatch_context', { p_outbox_id: item.id });
      if (contextError) {
        await service.rpc('notification_complete', {
          p_outbox_id: item.id, p_result: 'failed', p_provider: item.channel,
          p_error_code: 'PERMANENT', p_error_message: contextError.message,
        });
        result.failed += 1;
        continue;
      }
      const dispatchContext = context as DispatchContext;
      if (!dispatchContext.eligible) {
        await service.rpc('notification_complete', {
          p_outbox_id: item.id, p_result: 'suppressed', p_provider: item.channel,
          p_error_code: 'SUPPRESSED', p_error_message: dispatchContext.reason ?? 'Delivery is not permitted.',
        });
        result.suppressed += 1;
        continue;
      }
      try {
        const delivered = dispatchContext.channel === 'email'
          ? await sendEmail(dispatchContext)
          : await sendWhatsApp(dispatchContext);
        const { error: completeError } = await service.rpc('notification_complete', {
          p_outbox_id: item.id, p_result: 'sent', p_provider: delivered.provider,
          p_provider_message_id: delivered.id,
        });
        if (completeError) {
          await service.rpc('notification_complete', {
            p_outbox_id: item.id, p_result: 'failed', p_provider: delivered.provider,
            p_provider_message_id: delivered.id,
            p_error_code: 'AMBIGUOUS',
            p_error_message: `Provider accepted message ${delivered.id}, but delivery state was not saved. Check the provider before retrying.`,
          });
          result.failed += 1;
          continue;
        }
        result.sent += 1;
      } catch (error) {
        if (error instanceof DeliverySuppressed) {
          await service.rpc('notification_complete', {
            p_outbox_id: item.id, p_result: 'suppressed', p_provider: item.channel,
            p_error_code: 'SUPPRESSED', p_error_message: error.message,
          });
          result.suppressed += 1;
          continue;
        }
        const provider = error instanceof ProviderFailure ? error.provider : item.channel;
        const status = error instanceof ProviderFailure ? error.status : 0;
        const permanent = status === 0 || (status >= 400 && status < 500 && status !== 408 && status !== 429);
        const message = error instanceof Error ? error.message : 'The provider request failed.';
        const providerCode = error instanceof ProviderFailure ? error.code : undefined;
        // status 0 = network error/timeout: the provider may have accepted the
        // message, so it is AMBIGUOUS and never retried automatically.
        const errorCode = providerCode ?? (permanent ? (status === 0 ? 'AMBIGUOUS' : 'PERMANENT') : String(status || 'TRANSIENT'));
        const { error: completeError } = await service.rpc('notification_complete', {
          p_outbox_id: item.id, p_result: 'failed', p_provider: provider,
          p_error_code: errorCode,
          p_error_message: message.slice(0, 500),
        });
        if (completeError) console.error('Could not record provider failure', completeError);
        result.failed += 1;
      }
    }
    return jsonResponse(result);
  } catch (error) {
    return errorResponse(error);
  }
});
