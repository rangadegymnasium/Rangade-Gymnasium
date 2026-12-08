import type { NotificationCategory } from '@/types/domain';

/**
 * How WhatsApp messages leave the gym (gyms.settings.whatsapp_mode, owner decision 1).
 * - own_click: staff send each prepared message from the gym's own WhatsApp (wa.me link), then mark it sent.
 * - cloud_api: the same number registered on the WhatsApp Business Platform sends automatically.
 * - disabled: no WhatsApp messages are prepared.
 */
export type WhatsappMode = 'own_click' | 'cloud_api' | 'disabled';

export const WHATSAPP_MODES: WhatsappMode[] = ['own_click', 'cloud_api', 'disabled'];

/** gyms.settings keys owned by this feature (validated server-side by settings_update). */
export interface WhatsappSettings {
  whatsapp_mode?: WhatsappMode;
  /** Gym's own WhatsApp number in E.164, e.g. +919876543210. */
  whatsapp_own_number?: string | null;
  /** Validity of shared invoice links in days (1-365, default 30). */
  invoice_link_days?: number;
}

export type WhatsappQueueGroup = 'today' | 'overdue';

export interface WhatsappQueueItem {
  id: string;
  member_id: string;
  member_name: string;
  member_code: string;
  /** Member's mobile in E.164. */
  phone: string;
  membership_id: string | null;
  category: NotificationCategory;
  anchor_date: string | null;
  scheduled_at: string;
  ready_at: string | null;
  group: WhatsappQueueGroup;
  /** Final message text rendered by the server (no health data). */
  text: string;
  created_at: string;
}

export interface WhatsappQueueFilters {
  group?: WhatsappQueueGroup | 'all';
  category?: NotificationCategory | 'all';
  search?: string;
  page?: number;
  page_size?: number;
}

export interface WhatsappQueueCounts {
  today: number;
  overdue: number;
  total: number;
}

export interface WhatsappQueuePage {
  rows: WhatsappQueueItem[];
  total: number;
  page: number;
  page_size: number;
  counts: WhatsappQueueCounts;
  mode: WhatsappMode;
  own_number: string | null;
}

export interface WhatsappQueueSummary extends WhatsappQueueCounts {
  /** False for staff without the send_whatsapp permission (counts are then 0). */
  can_send: boolean;
  mode: WhatsappMode;
}

export interface WhatsappQueueActionResult {
  id: string;
  /** 'cancelled' when the re-check found the message no longer eligible (reason says why) or it was skipped. */
  status: 'sent' | 'cancelled';
  sent_at?: string | null;
  reason: string | null;
}

export interface WhatsappInvoiceMessage {
  to_e164: string;
  text: string;
  url: string;
  link_id: string;
  expires_at: string;
  /** Member turned off WhatsApp messages: share only if they asked for it. */
  whatsapp_opted_out: boolean;
  own_number: string | null;
}

export interface InvoiceShareLinkCreated {
  id: string;
  /** Returned once; only its SHA-256 is stored. */
  token: string;
  url_path: string;
  expires_at: string;
}

export interface InvoiceShareLink {
  id: string;
  invoice_id: string;
  created_at: string;
  created_by_name: string | null;
  expires_at: string;
  revoked_at: string | null;
  last_accessed_at: string | null;
  access_count: number;
  active: boolean;
}

/** Anonymous /i/:token view: invoice fields, member name + code only. */
export interface PublicInvoice {
  gym: {
    display_name: string;
    legal_name: string;
    address_line1: string;
    address_line2: string | null;
    city: string;
    state: string;
    postal_code: string;
    country: string;
    phone: string;
    email: string;
    gst_enabled: boolean;
    gstin: string | null;
    /** Public URL of the gym's uploaded logo (branding bucket, 11.14); absent/null = built-in logo. */
    logo_url?: string | null;
  };
  invoice: {
    invoice_no: string;
    financial_year: string;
    invoice_date: string;
    status: 'draft' | 'finalised' | 'cancelled' | 'adjusted';
    plan_name_snapshot: string;
    service_period_start: string;
    service_period_end: string;
    taxable_minor: number;
    discount_minor: number;
    tax_rate_bps: number;
    tax_minor: number;
    total_minor: number;
    amount_paid_minor: number;
    balance_minor: number;
    due_date: string;
    cancelled_at: string | null;
    cancellation_reason: string | null;
  };
  member: { full_name: string; member_code: string | null };
  payments: Array<{
    receipt_no: string | null;
    received_at: string;
    mode: 'cash' | 'upi' | 'card' | 'bank_transfer' | 'other';
    amount_minor: number;
    status: string;
  }>;
  link: { expires_at: string };
}

export interface WhatsappApi {
  /** Admin + staff with send_whatsapp. Re-checks eligibility server-side before listing. */
  queue(filters?: WhatsappQueueFilters): Promise<WhatsappQueuePage>;
  /** Cheap counters for dashboards; never throws for staff without the permission. */
  summary(): Promise<WhatsappQueueSummary>;
  markSent(outboxId: string): Promise<WhatsappQueueActionResult>;
  skip(outboxId: string, reason: string): Promise<WhatsappQueueActionResult>;
  /** Admin: polite message + fresh secure link for an invoice. */
  messageForInvoice(invoiceId: string): Promise<WhatsappInvoiceMessage>;
}

export interface InvoiceShareApi {
  /** Admin: `days` omitted = settings.invoice_link_days (default 30). */
  create(invoiceId: string, days?: number): Promise<InvoiceShareLinkCreated>;
  revoke(linkId: string, reason?: string): Promise<{ id: string; invoice_id: string; revoked_at: string }>;
  list(invoiceId: string): Promise<InvoiceShareLink[]>;
  /** Anonymous: works without a session. */
  publicGet(token: string): Promise<PublicInvoice>;
}
