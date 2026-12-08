import { ApiError } from '@/lib/api/errors';
import { formatDate, gymToday } from '@/lib/dates';
import { formatINR } from '@/lib/money';
import { isCategoryAllowed } from '@/lib/reminders';
import { canSendWhatsapp, whatsappModeOf } from '@/lib/whatsapp';
import type { NotificationCategory, NotificationOutboxItem } from '@/types/domain';
import type {
  InvoiceShareApi,
  InvoiceShareLink,
  PublicInvoice,
  WhatsappApi,
  WhatsappQueueItem,
} from '@/types/whatsapp';
import { addAudit, commit, currentProfile, db, newId, nowIso, permissionsFor, requireAdmin } from './helpers';
import { renderedMessage } from './notifications';
import type { DemoDb, DemoProfile } from './types';

/**
 * Demo (local, development-only) adapter for api.whatsapp and api.invoiceShare.
 * Mirrors section 10.3: in own_click mode WhatsApp outbox rows wait in a queue
 * (status ready_manual) and are re-checked before listing and marking sent.
 * Share links live in their own localStorage key; only a SHA-256 of the token is kept.
 */
const LINKS_KEY = 'rangade.demo.invoice-links.v1';
const PAYMENT_CATEGORIES: NotificationCategory[] = ['membership_due_4d', 'membership_due_3d', 'membership_due_date', 'membership_overdue'];
const MEMBERSHIP_NOTICES: NotificationCategory[] = [...PAYMENT_CATEGORIES, 'membership_expired', 'membership_rejoin_7d', 'membership_rejoin_final'];

interface DemoShareLink {
  id: string;
  invoice_id: string;
  token_hash: string;
  created_at: string;
  created_by_name: string | null;
  expires_at: string;
  revoked_at: string | null;
  last_accessed_at: string | null;
  access_count: number;
  rl_window_start: string | null;
  rl_count: number;
}

let links: DemoShareLink[] | null = null;

function loadLinks(): DemoShareLink[] {
  if (links) return links;
  links = [];
  try {
    const raw = typeof window !== 'undefined' ? window.localStorage.getItem(LINKS_KEY) : null;
    if (raw) {
      const parsed = JSON.parse(raw) as unknown;
      if (Array.isArray(parsed)) links = parsed as DemoShareLink[];
    }
  } catch {
    links = [];
  }
  return links;
}

function saveLinks(): void {
  try {
    if (typeof window !== 'undefined') window.localStorage.setItem(LINKS_KEY, JSON.stringify(links ?? []));
  } catch {
    // Storage full or unavailable: links stay in memory for this session.
  }
}

async function sha256Hex(value: string): Promise<string> {
  const bytes = new TextEncoder().encode(value);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

function randomToken(): string {
  const bytes = new Uint8Array(48);
  crypto.getRandomValues(bytes);
  let binary = '';
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function requireSender(database: DemoDb): DemoProfile {
  const profile = currentProfile(database);
  if (!canSendWhatsapp({ role: profile.role, permissions: permissionsFor(profile) })) {
    throw new ApiError('FORBIDDEN', 'You do not have permission to send WhatsApp messages. Ask the gym owner to allow it.');
  }
  return profile;
}

function settingsOf(database: DemoDb): Record<string, unknown> {
  return (database.gym.settings ?? {}) as unknown as Record<string, unknown>;
}

/** Eligibility re-check (simplified mirror of whatsapp_manual_eval). Returns a reason or null. */
function ineligibleReason(database: DemoDb, item: NotificationOutboxItem): string | null {
  const member = database.members.find((m) => m.id === item.member_id);
  if (!member || member.status === 'cancelled' || member.status === 'enquiry') return 'Member record is no longer active.';
  const prefs = database.preferences.find((p) => p.member_id === item.member_id) ?? null;
  if (!prefs) return 'Notification preferences are missing.';
  if (!prefs.whatsapp_enabled || !member.phone) return 'The member has turned off WhatsApp messages or has no mobile number.';
  if (!isCategoryAllowed(item.category, 'whatsapp', prefs)) return 'The member has not agreed to this kind of message.';
  const membership = item.membership_id ? database.memberships.find((m) => m.id === item.membership_id) : undefined;
  if (MEMBERSHIP_NOTICES.includes(item.category)) {
    if (!membership || ['cancelled', 'frozen', 'on_hold', 'upcoming'].includes(membership.status)) return 'Membership is no longer eligible for this notice.';
    if (prefs.paused_until && prefs.paused_until >= gymToday()) return 'Member reminders are paused.';
  }
  if (PAYMENT_CATEGORIES.includes(item.category) && (item.anchor_kind ?? 'due') === 'due' && (membership?.outstanding_minor ?? 0) <= 0) {
    return 'The membership balance has been settled.';
  }
  if (!database.templates.some((t) => t.channel === 'whatsapp' && t.template_key === item.category && t.is_active)) {
    return 'No active WhatsApp template is configured for this message. Switch it on under Reminders > Templates.';
  }
  if (Date.parse(item.scheduled_at) < Date.now() - 7 * 86_400_000) return 'Not sent within 7 days; the message is out of date.';
  return null;
}

function cancelRow(item: NotificationOutboxItem, reason: string): void {
  item.status = 'cancelled';
  item.cancelled_at = nowIso();
  item.cancel_reason = reason;
  item.failure_kind = 'suppressed';
}

/**
 * Routes scheduled WhatsApp rows by the gym's mode and re-checks queued rows (mirrors
 * whatsapp_manual_sweep). Exported so the demo dispatcher runs it first, like notification_claim_due.
 */
export function sync(database: DemoDb): void {
  const mode = whatsappModeOf(database.gym.settings);
  for (const item of database.outbox) {
    if (item.channel !== 'whatsapp') continue;
    if (item.status === 'scheduled' && mode === 'disabled') {
      item.status = 'suppressed';
      item.failure_kind = 'suppressed';
      item.cancel_reason = 'WhatsApp messages are turned off in Settings.';
      continue;
    }
    if ((item.status === 'scheduled' && mode === 'own_click') || item.status === 'ready_manual') {
      const reason = ineligibleReason(database, item);
      if (reason) cancelRow(item, reason);
      else item.status = 'ready_manual';
    }
  }
}

function toQueueItem(database: DemoDb, item: NotificationOutboxItem, today: string): WhatsappQueueItem {
  const member = database.members.find((m) => m.id === item.member_id);
  return {
    id: item.id,
    member_id: item.member_id,
    member_name: member?.full_name ?? item.member_name ?? 'Member',
    member_code: member?.member_code ?? item.member_code ?? '',
    phone: member?.phone ?? '',
    membership_id: item.membership_id,
    category: item.category,
    anchor_date: item.anchor_date ?? null,
    scheduled_at: item.scheduled_at,
    ready_at: item.created_at,
    group: gymToday(new Date(item.scheduled_at)) < today ? 'overdue' : 'today',
    text: renderedMessage(database, item).body.trim(),
    created_at: item.created_at,
  };
}

export const demoWhatsappApi: WhatsappApi = {
  async queue(filters = {}) {
    const database = db();
    requireSender(database);
    sync(database);
    commit(database);
    const today = gymToday();
    const all = database.outbox
      .filter((item) => item.channel === 'whatsapp' && item.status === 'ready_manual')
      .map((item) => toQueueItem(database, item, today))
      .sort((a, b) => (a.group === b.group ? a.scheduled_at.localeCompare(b.scheduled_at) : a.group === 'overdue' ? -1 : 1));
    const search = (filters.search ?? '').trim().toLowerCase();
    const rows = all.filter((row) =>
      (!filters.group || filters.group === 'all' || row.group === filters.group)
      && (!filters.category || filters.category === 'all' || row.category === filters.category)
      && (!search || row.member_name.toLowerCase().includes(search) || row.member_code.toLowerCase().includes(search) || row.phone.includes(search)));
    const page = Math.max(1, filters.page ?? 1);
    const pageSize = Math.min(100, Math.max(1, filters.page_size ?? 50));
    const today_count = all.filter((r) => r.group === 'today').length;
    const overdue = all.length - today_count;
    const settings = settingsOf(database);
    return {
      rows: rows.slice((page - 1) * pageSize, page * pageSize),
      total: rows.length,
      page,
      page_size: pageSize,
      counts: { today: today_count, overdue, total: all.length },
      mode: whatsappModeOf(settings),
      own_number: typeof settings.whatsapp_own_number === 'string' ? settings.whatsapp_own_number : null,
    };
  },

  async summary() {
    const database = db();
    const profile = currentProfile(database);
    if (profile.role === 'member') throw new ApiError('FORBIDDEN', 'You do not have permission to view the WhatsApp queue.');
    const canSend = canSendWhatsapp({ role: profile.role, permissions: permissionsFor(profile) });
    const today = gymToday();
    const ready = canSend ? database.outbox.filter((item) => item.channel === 'whatsapp' && item.status === 'ready_manual') : [];
    const overdue = ready.filter((item) => gymToday(new Date(item.scheduled_at)) < today).length;
    return { can_send: canSend, mode: whatsappModeOf(database.gym.settings), today: ready.length - overdue, overdue, total: ready.length };
  },

  async markSent(outboxId) {
    const database = db();
    const profile = requireSender(database);
    const item = database.outbox.find((row) => row.id === outboxId && row.channel === 'whatsapp');
    if (!item) throw new ApiError('NOT_FOUND', 'Message not found in the WhatsApp queue.');
    if (item.status === 'sent') throw new ApiError('CONFLICT', 'This message is already marked as sent.');
    if (item.status !== 'ready_manual') throw new ApiError('CONFLICT', 'This message is no longer waiting in the WhatsApp queue.');
    const reason = ineligibleReason(database, item);
    if (reason) {
      cancelRow(item, reason);
      addAudit(database, 'whatsapp.auto_cancelled', 'notification_outbox', item.id, { reason, profile });
      commit(database);
      return { id: item.id, status: 'cancelled', reason };
    }
    item.status = 'sent';
    item.sent_at = nowIso();
    item.attempts += 1;
    database.attempts.push({
      id: newId(), outbox_id: item.id, provider: 'own_whatsapp', attempt_number: item.attempts,
      attempted_at: item.sent_at, result: 'sent', error_code: null, error_message: null, provider_message_id: null,
    });
    addAudit(database, 'whatsapp.manual_sent', 'notification_outbox', item.id, { context: { category: item.category }, profile });
    commit(database);
    return { id: item.id, status: 'sent', sent_at: item.sent_at, reason: null };
  },

  async skip(outboxId, reason) {
    const database = db();
    const profile = requireSender(database);
    const text = reason.trim();
    if (text.length < 3) throw new ApiError('VALIDATION', 'Give a short reason for skipping this message.');
    const item = database.outbox.find((row) => row.id === outboxId && row.channel === 'whatsapp');
    if (!item) throw new ApiError('NOT_FOUND', 'Message not found in the WhatsApp queue.');
    if (item.status !== 'ready_manual') throw new ApiError('CONFLICT', 'This message is no longer waiting in the WhatsApp queue.');
    item.status = 'cancelled';
    item.cancelled_at = nowIso();
    item.cancel_reason = `Skipped: ${text}`;
    addAudit(database, 'whatsapp.manual_skipped', 'notification_outbox', item.id, { reason: text, profile });
    commit(database);
    return { id: item.id, status: 'cancelled', reason: item.cancel_reason };
  },

  async messageForInvoice(invoiceId) {
    const database = db();
    requireAdmin(database);
    requireSender(database);
    const invoice = database.invoices.find((inv) => inv.id === invoiceId);
    if (!invoice) throw new ApiError('NOT_FOUND', 'Invoice not found.');
    if (invoice.status === 'cancelled') throw new ApiError('CONFLICT', 'This invoice was cancelled and cannot be shared.');
    const settings = settingsOf(database);
    const base = (typeof settings.portal_url === 'string' && settings.portal_url.trim()) || window.location.origin;
    const link = await demoInvoiceShareApi.create(invoiceId);
    const member = database.members.find((m) => m.id === invoice.member_id);
    const prefs = database.preferences.find((p) => p.member_id === invoice.member_id);
    const first = (member?.full_name ?? invoice.member_name_snapshot).trim().split(/\s+/)[0];
    const gym = database.gym.display_name;
    const status = invoice.balance_minor > 0
      ? `Balance due: ${formatINR(invoice.balance_minor, { showPaise: true })} by ${formatDate(invoice.due_date)}.`
      : 'Paid in full. Thank you!';
    const url = `${base.replace(/\/+$/, '')}${link.url_path}`;
    return {
      to_e164: member?.phone ?? invoice.member_phone_snapshot,
      text: [
        `Hello ${first}, thank you for being a member of ${gym}.`,
        `Your invoice ${invoice.invoice_no} for ${invoice.plan_name_snapshot} (${formatINR(invoice.total_minor, { showPaise: true })}) is ready. ${status}`,
        `View or download it here: ${url}`,
        `This secure link works until ${formatDate(link.expires_at)}.`,
        `- ${gym}`,
      ].join('\n'),
      url,
      link_id: link.id,
      expires_at: link.expires_at,
      whatsapp_opted_out: prefs ? !prefs.whatsapp_enabled : false,
      own_number: typeof settings.whatsapp_own_number === 'string' ? settings.whatsapp_own_number : null,
    };
  },
};

export const demoInvoiceShareApi: InvoiceShareApi = {
  async create(invoiceId, days) {
    const database = db();
    const profile = requireAdmin(database);
    const invoice = database.invoices.find((inv) => inv.id === invoiceId);
    if (!invoice) throw new ApiError('NOT_FOUND', 'Invoice not found.');
    if (invoice.status === 'cancelled') throw new ApiError('CONFLICT', 'This invoice was cancelled and cannot be shared.');
    const configured = Number(settingsOf(database).invoice_link_days);
    const validity = days ?? (Number.isInteger(configured) && configured > 0 ? configured : 30);
    if (!Number.isInteger(validity) || validity < 1 || validity > 365) throw new ApiError('VALIDATION', 'Link validity must be between 1 and 365 days.');
    const token = randomToken();
    const link: DemoShareLink = {
      id: newId(), invoice_id: invoiceId, token_hash: await sha256Hex(token), created_at: nowIso(),
      created_by_name: profile.display_name, expires_at: new Date(Date.now() + validity * 86_400_000).toISOString(),
      revoked_at: null, last_accessed_at: null, access_count: 0, rl_window_start: null, rl_count: 0,
    };
    loadLinks().push(link);
    saveLinks();
    addAudit(database, 'invoice.share_link_created', 'invoice', invoiceId, { context: { link_id: link.id }, profile });
    commit(database);
    return { id: link.id, token, url_path: `/i/${token}`, expires_at: link.expires_at };
  },

  async revoke(linkId, reason) {
    const database = db();
    const profile = requireAdmin(database);
    const link = loadLinks().find((l) => l.id === linkId);
    if (!link) throw new ApiError('NOT_FOUND', 'Share link not found.');
    if (!link.revoked_at) {
      link.revoked_at = nowIso();
      saveLinks();
      addAudit(database, 'invoice.share_link_revoked', 'invoice', link.invoice_id, { reason: reason ?? null, profile });
      commit(database);
    }
    return { id: link.id, invoice_id: link.invoice_id, revoked_at: link.revoked_at };
  },

  async list(invoiceId) {
    requireAdmin(db());
    const now = Date.now();
    return loadLinks()
      .filter((l) => l.invoice_id === invoiceId)
      .sort((a, b) => b.created_at.localeCompare(a.created_at))
      .map<InvoiceShareLink>((l) => ({
        id: l.id, invoice_id: l.invoice_id, created_at: l.created_at, created_by_name: l.created_by_name,
        expires_at: l.expires_at, revoked_at: l.revoked_at, last_accessed_at: l.last_accessed_at,
        access_count: l.access_count, active: !l.revoked_at && Date.parse(l.expires_at) > now,
      }));
  },

  async publicGet(token) {
    const notFound = () => new ApiError('NOT_FOUND', 'This invoice link is invalid or has expired. Ask the gym for a new link.');
    if (!/^[A-Za-z0-9_-]{43,128}$/.test(token)) throw notFound();
    const hash = await sha256Hex(token);
    const link = loadLinks().find((l) => l.token_hash === hash);
    if (!link || link.revoked_at || Date.parse(link.expires_at) <= Date.now()) throw notFound();
    const windowStart = link.rl_window_start ? Date.parse(link.rl_window_start) : 0;
    if (Date.now() - windowStart > 3_600_000) {
      link.rl_window_start = nowIso();
      link.rl_count = 0;
    }
    if (link.rl_count >= 30) throw new ApiError('RATE_LIMITED', 'This link has been opened too many times. Try again in an hour.');
    link.rl_count += 1;
    link.access_count += 1;
    link.last_accessed_at = nowIso();
    saveLinks();
    const database = db();
    const invoice = database.invoices.find((inv) => inv.id === link.invoice_id);
    if (!invoice) throw notFound();
    const member = database.members.find((m) => m.id === invoice.member_id);
    const gym = database.gym;
    const result: PublicInvoice = {
      gym: {
        display_name: gym.display_name, legal_name: gym.legal_name, address_line1: gym.address_line1, address_line2: gym.address_line2,
        city: gym.city, state: gym.state, postal_code: gym.postal_code, country: gym.country, phone: gym.phone, email: gym.email,
        gst_enabled: gym.gst_enabled, gstin: gym.gst_enabled ? gym.gstin : null, logo_url: gym.logo_url ?? null,
      },
      invoice: {
        invoice_no: invoice.invoice_no, financial_year: invoice.financial_year, invoice_date: invoice.invoice_date, status: invoice.status,
        plan_name_snapshot: invoice.plan_name_snapshot, service_period_start: invoice.service_period_start, service_period_end: invoice.service_period_end,
        taxable_minor: invoice.taxable_minor, discount_minor: invoice.discount_minor, tax_rate_bps: invoice.tax_rate_bps, tax_minor: invoice.tax_minor,
        total_minor: invoice.total_minor, amount_paid_minor: invoice.amount_paid_minor, balance_minor: invoice.balance_minor, due_date: invoice.due_date,
        cancelled_at: invoice.cancelled_at, cancellation_reason: invoice.status === 'cancelled' ? invoice.cancellation_reason : null,
      },
      member: { full_name: invoice.member_name_snapshot, member_code: member?.member_code ?? invoice.member_code ?? null },
      payments: database.payments
        .filter((p) => p.invoice_id === invoice.id && ['paid', 'reversed', 'disputed', 'adjusted'].includes(p.status))
        .map((p) => ({ receipt_no: p.receipt_no, received_at: p.received_at, mode: p.mode, amount_minor: p.amount_minor, status: p.status })),
      link: { expires_at: link.expires_at },
    };
    return result;
  },
};
