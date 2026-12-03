import { errorResponse, handleOptions, jsonResponse, ResponseError, supabaseSecretKey, verifyGymAdmin } from '../_shared/http.ts';

Deno.serve(async (request) => {
  const options = handleOptions(request);
  if (options) return options;
  try {
    if (request.method !== 'GET' && request.method !== 'POST') throw new ResponseError(405, 'Method not allowed.');
    const { client, profile } = await verifyGymAdmin(request);
    const whatsappConfigured = Boolean(
      Deno.env.get('WHATSAPP_ACCESS_TOKEN') && Deno.env.get('WHATSAPP_PHONE_NUMBER_ID'),
    );
    const emailConfigured = Boolean(Deno.env.get('RESEND_API_KEY') && Deno.env.get('RESEND_FROM_EMAIL'));
    const configuredMode = Deno.env.get('MESSAGING_MODE') || 'disabled';
    const mode = (['live', 'test', 'disabled'].includes(configuredMode) ? configuredMode : 'disabled') as 'live' | 'test' | 'disabled';
    const [{ data: whatsappEvent, error: whatsappEventError }, { data: emailEvent, error: emailEventError }] = await Promise.all([
      client.from('provider_webhook_events').select('id').eq('provider', 'whatsapp_cloud').limit(1).maybeSingle(),
      client.from('provider_webhook_events').select('id').eq('provider', 'resend').limit(1).maybeSingle(),
    ]);
    if (whatsappEventError || emailEventError) throw new Error('Could not check provider webhook status.');
    // Owner decision 1: how WhatsApp leaves the gym (gyms.settings.whatsapp_mode).
    const [{ data: gym, error: gymError }, { count: queueCount, error: queueError }] = await Promise.all([
      client.from('gyms').select('settings').eq('id', profile.gym_id).maybeSingle(),
      client.from('notification_outbox').select('id', { count: 'exact', head: true })
        .eq('gym_id', profile.gym_id).eq('provider', 'own_whatsapp').eq('status', 'ready_manual'),
    ]);
    if (gymError || queueError) throw new Error('Could not read the WhatsApp settings.');
    const settings = (gym?.settings ?? {}) as Record<string, unknown>;
    const appMode = settings.whatsapp_mode === 'cloud_api' || settings.whatsapp_mode === 'disabled' ? settings.whatsapp_mode : 'own_click';
    const ownNumber = typeof settings.whatsapp_own_number === 'string' && settings.whatsapp_own_number ? settings.whatsapp_own_number : null;
    const data = {
      whatsapp: {
        configured: whatsappConfigured,
        enabled: whatsappConfigured && Deno.env.get('WHATSAPP_ENABLED') === 'true' && mode !== 'disabled',
        provider: 'Meta WhatsApp Cloud API',
        sender: Deno.env.get('WHATSAPP_PHONE_NUMBER_ID') ? `Phone number ID ${Deno.env.get('WHATSAPP_PHONE_NUMBER_ID')}` : null,
        webhook_verified: Boolean(whatsappEvent),
        mode,
        /** own_click = staff send from the gym's own WhatsApp via the queue; cloud_api = this provider sends. */
        app_mode: appMode,
        own_number: ownNumber,
        manual_queue: queueCount ?? 0,
      },
      email: {
        configured: emailConfigured,
        enabled: emailConfigured && Deno.env.get('RESEND_ENABLED') === 'true' && mode !== 'disabled',
        provider: 'Resend',
        sender: Deno.env.get('RESEND_FROM_EMAIL') ?? null,
        webhook_verified: Boolean(emailEvent),
        mode,
      },
      supabase: {
        configured: Boolean(Deno.env.get('SUPABASE_URL') && supabaseSecretKey()),
        project_url: Deno.env.get('SUPABASE_URL') ?? null,
        environment: Deno.env.get('APP_ENV') ?? 'production',
      },
    };
    return jsonResponse(data);
  } catch (error) {
    return errorResponse(error);
  }
});
