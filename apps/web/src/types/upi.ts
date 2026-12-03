/** UPI payment orders with manual verification (owner decision 4). Money is integer paise. */

export type UpiOrderStatus = 'pending' | 'submitted' | 'verified' | 'rejected' | 'expired' | 'cancelled';
export type UpiOrderKind = 'new' | 'renewal';
export type UpiOrderChannel = 'member' | 'desk';

export interface UpiOrder {
  id: string;
  /** Human reference, e.g. RGP-7K2M9Q (also the UPI `tr`). */
  order_ref: string;
  member_id: string;
  member_name: string;
  member_code: string;
  /** Admin/staff only; null for members. */
  member_phone: string | null;
  plan_id: string;
  plan_name: string;
  kind: UpiOrderKind;
  renew_from_membership_id: string | null;
  start_date: string;
  end_date: string | null;
  base_minor: number;
  coupon_code: string | null;
  discount_minor: number;
  taxable_minor: number;
  tax_rate_bps: number;
  tax_inclusive: boolean;
  tax_minor: number;
  /** Amount the payer must send (incl. tax). */
  amount_minor: number;
  currency: 'INR';
  vpa: string;
  payee_name: string;
  status: UpiOrderStatus;
  utr: string | null;
  expires_at: string;
  submitted_at: string | null;
  submitted_by_name: string | null;
  verified_at: string | null;
  verified_by_name: string | null;
  verify_note: string | null;
  rejected_at: string | null;
  rejected_reason: string | null;
  cancelled_at: string | null;
  expired_at: string | null;
  payment_id: string | null;
  membership_id: string | null;
  invoice_id: string | null;
  invoice_no: string | null;
  receipt_no: string | null;
  created_via: UpiOrderChannel;
  created_by_name: string | null;
  created_at: string;
  updated_at: string;
}

export interface UpiOrderCreateInput {
  /** Required for staff/admin desk orders; members may omit (server uses their own record). */
  member_id?: string;
  plan_id: string;
  kind: UpiOrderKind;
  coupon_code?: string;
  /** YYYY-MM-DD; default today (new) or the day after the current membership ends (renewal). */
  start_date?: string;
}

export interface UpiOrderFilters {
  status?: UpiOrderStatus | 'open' | 'all';
  search?: string;
  member_id?: string;
  created_via?: UpiOrderChannel;
  from?: string;
  to?: string;
  page?: number;
  page_size?: number;
}

export type UpiOrderCounts = Record<UpiOrderStatus, number>;

export interface UpiOrdersPage {
  rows: UpiOrder[];
  total: number;
  page: number;
  page_size: number;
  /** Counts per status for the filter scope (ignores the status filter). */
  counts?: UpiOrderCounts;
}

export interface UpiPendingCount {
  /** Orders with a UTR awaiting admin verification. */
  submitted: number;
  /** Unpaid orders that have not expired. */
  pending: number;
  can_verify: boolean;
}

/** gyms.settings keys owned by the UPI feature (validated by settings_update). */
export interface UpiSettings {
  upi_enabled?: boolean;
  upi_vpa?: string | null;
  upi_payee_name?: string | null;
  /** 5-1440, default 30. */
  upi_order_expiry_minutes?: number;
}

export interface UpiApi {
  create(input: UpiOrderCreateInput): Promise<UpiOrder>;
  submitUtr(orderId: string, utr: string): Promise<UpiOrder>;
  /** Admin with verify_upi_payments: records payment, membership, invoice and receipt atomically. */
  verify(orderId: string, note?: string): Promise<UpiOrder>;
  reject(orderId: string, reason: string): Promise<UpiOrder>;
  cancel(orderId: string): Promise<UpiOrder>;
  get(orderId: string): Promise<UpiOrder>;
  list(filters?: UpiOrderFilters): Promise<UpiOrdersPage>;
  pendingCount(): Promise<UpiPendingCount>;
}
