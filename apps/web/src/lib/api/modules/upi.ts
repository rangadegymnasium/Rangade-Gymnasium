import type { UpiApi, UpiOrder, UpiOrdersPage, UpiPendingCount } from '@/types/upi';

type Rpc = <T>(name: string, args?: Record<string, unknown>) => Promise<T>;

/** Supabase implementation of api.upi (RPCs in master section 10.2). */
export function createSupabaseUpiApi(rpc: Rpc): UpiApi {
  return {
    create: (input) => rpc<UpiOrder>('upi_order_create', { p_payload: input }),
    submitUtr: (orderId, utr) => rpc<UpiOrder>('upi_order_submit_utr', { p_order_id: orderId, p_utr: utr }),
    verify: (orderId, note) => rpc<UpiOrder>('upi_order_verify', { p_order_id: orderId, p_note: note ?? null }),
    reject: (orderId, reason) => rpc<UpiOrder>('upi_order_reject', { p_order_id: orderId, p_reason: reason }),
    cancel: (orderId) => rpc<UpiOrder>('upi_order_cancel', { p_order_id: orderId }),
    get: (orderId) => rpc<UpiOrder>('upi_order_get', { p_order_id: orderId }),
    async list(filters = {}) {
      const page = await rpc<UpiOrdersPage>('upi_orders_list', { p_filters: filters });
      return {
        rows: page?.rows ?? [],
        total: page?.total ?? 0,
        page: page?.page ?? 1,
        page_size: page?.page_size ?? 25,
        counts: page?.counts,
      };
    },
    pendingCount: () => rpc<UpiPendingCount>('upi_pending_count'),
  };
}
