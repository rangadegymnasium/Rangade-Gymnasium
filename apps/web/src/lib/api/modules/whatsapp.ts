import type {
  InvoiceShareApi,
  InvoiceShareLink,
  InvoiceShareLinkCreated,
  PublicInvoice,
  WhatsappApi,
  WhatsappInvoiceMessage,
  WhatsappQueueActionResult,
  WhatsappQueuePage,
  WhatsappQueueSummary,
} from '@/types/whatsapp';
import { publicAppUrl } from '@/app/config';

type Rpc = <T>(name: string, args?: Record<string, unknown>) => Promise<T>;

/**
 * Address used for invoice links when Settings has no portal URL (Settings wins on the server).
 * Web: the site's own origin. Native shells (https://localhost, capacitor://) and anything else
 * that is not a public web origin: the public web app address (VITE_PUBLIC_APP_URL), so
 * "Share on WhatsApp" works from the Android app without extra setup.
 */
export function shareBaseUrl(fallback: string = publicAppUrl): string {
  if (typeof window === 'undefined') return fallback;
  const capacitor = (window as unknown as { Capacitor?: { isNativePlatform?: () => boolean } }).Capacitor;
  return pickShareBaseUrl(window.location, Boolean(capacitor?.isNativePlatform?.()), fallback);
}

/** Pure part of shareBaseUrl (exported for tests). */
export function pickShareBaseUrl(location: Pick<Location, 'protocol' | 'origin'>, native: boolean, fallback: string): string {
  if (native) return fallback;
  // https://localhost (no port) is the Android WebView origin, never a public address.
  if ((location.protocol === 'https:' || location.protocol === 'http:') && location.origin !== 'https://localhost') return location.origin;
  return fallback;
}

/** Supabase implementation of api.whatsapp (RPCs in master section 10.3). */
export function createSupabaseWhatsappApi(rpc: Rpc): WhatsappApi {
  return {
    async queue(filters = {}) {
      const page = await rpc<WhatsappQueuePage>('whatsapp_queue_list', { p_filters: filters });
      return {
        rows: page?.rows ?? [],
        total: page?.total ?? 0,
        page: page?.page ?? 1,
        page_size: page?.page_size ?? 50,
        counts: page?.counts ?? { today: 0, overdue: 0, total: 0 },
        mode: page?.mode ?? 'own_click',
        own_number: page?.own_number ?? null,
      };
    },
    summary: () => rpc<WhatsappQueueSummary>('whatsapp_queue_counts'),
    markSent: (outboxId) => rpc<WhatsappQueueActionResult>('whatsapp_queue_mark_sent', { p_outbox_id: outboxId }),
    skip: (outboxId, reason) => rpc<WhatsappQueueActionResult>('whatsapp_queue_skip', { p_outbox_id: outboxId, p_reason: reason }),
    messageForInvoice: (invoiceId) => rpc<WhatsappInvoiceMessage>('whatsapp_message_for_invoice', {
      p_invoice_id: invoiceId, p_base_url: shareBaseUrl(),
    }),
  };
}

/** Supabase implementation of api.invoiceShare (RPCs in master section 10.3). */
export function createSupabaseInvoiceShareApi(rpc: Rpc): InvoiceShareApi {
  return {
    create: (invoiceId, days) => rpc<InvoiceShareLinkCreated>('invoice_share_link_create', { p_invoice_id: invoiceId, p_days: days ?? null }),
    revoke: (linkId, reason) => rpc<{ id: string; invoice_id: string; revoked_at: string }>('invoice_share_link_revoke', { p_link_id: linkId, p_reason: reason ?? null }),
    list: (invoiceId) => rpc<InvoiceShareLink[]>('invoice_share_links_list', { p_invoice_id: invoiceId }),
    publicGet: (token) => rpc<PublicInvoice>('invoice_public_get', { p_token: token }),
  };
}
