import { errorResponse, handleOptions, jsonResponse, ResponseError, supabaseSecretKey, verifyGymAdmin } from '../_shared/http.ts';

Deno.serve(async (request) => {
  const options = handleOptions(request);
  if (options) return options;
  try {
    if (request.method !== 'GET' && request.method !== 'POST') throw new ResponseError(405, 'Method not allowed.');
    const { client } = await verifyGymAdmin(request);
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
    const data = {
      whatsapp: {
        configured: whatsappConfigured,
        enabled: whatsappConfigured && Deno.env.get('WHATSAPP_ENABLED') === 'true' && mode !== 'disabled',
        provider: 'Meta WhatsApp Cloud API',
        sender: Deno.env.get('WHATSAPP_PHONE_NUMBER_ID') ? `Phone number ID ${Deno.env.get('WHATSAPP_PHONE_NUMBER_ID')}` : null,
        webhook_verified: Boolean(whatsappEvent),
        mode,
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
