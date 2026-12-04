import { errorResponse, jsonResponse, readJson, ResponseError, serve, serviceClient, verifyGymAdmin } from '../_shared/http.ts';

serve(async (request) => {
  try {
    if (request.method !== 'POST') throw new ResponseError(405, 'Method not allowed.');
    const { client, profile } = await verifyGymAdmin(request);
    const body = await readJson(request) as { template_id?: unknown };
    if (typeof body.template_id !== 'string' || !/^[0-9a-f-]{36}$/i.test(body.template_id)) throw new ResponseError(400, 'Template ID is required.');
    const { data: template, error: templateError } = await client.from('notification_templates')
      .select('id, channel, provider_template_name, language')
      .eq('id', body.template_id)
      .eq('gym_id', profile.gym_id)
      .maybeSingle();
    if (templateError || !template) throw new ResponseError(404, 'WhatsApp template not found.');
    if (template.channel !== 'whatsapp' || !template.provider_template_name) {
      throw new ResponseError(400, 'Set a WhatsApp provider template name before checking approval.');
    }
    const token = Deno.env.get('WHATSAPP_ACCESS_TOKEN');
    const accountId = Deno.env.get('WHATSAPP_BUSINESS_ACCOUNT_ID');
    if (!token || !accountId) throw new ResponseError(503, 'Set the WhatsApp access token and business account ID first.');
    const base = (Deno.env.get('WHATSAPP_API_BASE_URL') || 'https://graph.facebook.com/v27.0').replace(/\/$/, '');
    const query = new URLSearchParams({ name: template.provider_template_name, fields: 'name,status,language' });
    const response = await fetch(`${base}/${encodeURIComponent(accountId)}/message_templates?${query}`, {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(15_000),
    });
    const payload = await response.json().catch(() => ({})) as {
      data?: Array<{ name?: string; status?: string; language?: string }>;
      error?: { message?: string };
    };
    if (!response.ok) throw new ResponseError(502, `WhatsApp template lookup failed (HTTP ${response.status}): ${String(payload.error?.message ?? 'no details').slice(0, 200)}`);
    const providerTemplate = payload.data?.find((item) =>
      item.name === template.provider_template_name && item.language === template.language,
    );
    if (!providerTemplate) throw new ResponseError(404, 'The provider template or language could not be found.');
    if (providerTemplate.status !== 'APPROVED') throw new ResponseError(409, `The WhatsApp template status is ${providerTemplate.status ?? 'unknown'}; only APPROVED templates can send.`);
    const service = serviceClient();
    const { data: approved, error: approvalError } = await service.rpc('notification_template_mark_approved', {
      p_template_id: template.id,
      p_provider_template_name: template.provider_template_name,
    });
    if (approvalError) throw new Error(approvalError.message);
    return jsonResponse({ approved: true, template: approved });
  } catch (error) {
    return errorResponse(error);
  }
});
