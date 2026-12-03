/**
 * Shared helpers for the member mobile pages (queries, labels, PDF actions, notification "seen" marker).
 * Strings are kept as whole sentences/labels so they can be extracted for Marathi/Hindi later.
 */
import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api } from '@/lib/api/client';
import type { PdfResult } from '@/lib/api/types';
import type { NotificationCategory, NotificationChannel, NotificationOutboxItem, PaymentMode, TaskType } from '@/types/domain';

/* ------------------------------------------------------------------ */
/* Query keys + hooks                                                  */
/* ------------------------------------------------------------------ */

export const memberKeys = {
  summary: ['portal-summary'] as const,
  memberships: ['portal-memberships'] as const,
  payments: ['portal-payments'] as const,
  invoices: ['portal-invoices'] as const,
  invoice: (id: string) => ['portal-invoice', id] as const,
  notifications: ['portal-notifications'] as const,
  requests: ['portal-requests'] as const,
  health: (memberId: string) => ['portal-health', memberId] as const,
  session: ['portal-session'] as const,
  privacy: ['portal-privacy-requests'] as const,
};

export function usePortalSummary() {
  return useQuery({ queryKey: memberKeys.summary, queryFn: () => api.memberPortal.summary() });
}

export function useMemberRequests() {
  return useQuery({ queryKey: memberKeys.requests, queryFn: () => api.tasks.list({ status: 'all' }) });
}

export function usePortalNotifications() {
  return useQuery({ queryKey: memberKeys.notifications, queryFn: () => api.memberPortal.notifications() });
}

/** Gym identity/contact details for the signed-in member (bootstrap is readable by every role). */
export function useGymContact() {
  return useQuery({
    queryKey: memberKeys.session,
    queryFn: () => api.bootstrap(),
    staleTime: 10 * 60_000,
    select: (s) => s.gym,
  });
}

/* ------------------------------------------------------------------ */
/* Labels                                                              */
/* ------------------------------------------------------------------ */

export function firstName(name: string | null | undefined): string {
  return (name ?? '').trim().split(/\s+/)[0] || 'there';
}

const categoryLabels: Record<NotificationCategory, string> = {
  welcome: 'Welcome to the gym',
  membership_due_4d: 'Membership due in 4 days',
  membership_due_3d: 'Membership due in 3 days',
  membership_due_date: 'Membership due today',
  membership_overdue: 'Membership payment pending',
  membership_expired: 'Membership has ended',
  membership_rejoin_7d: 'We would love to see you back',
  membership_rejoin_final: 'A final note about rejoining',
  payment_receipt: 'Payment receipt',
  invoice_ready: 'Invoice ready',
  renewal_confirmed: 'Renewal confirmed',
  renewal_request: 'Renewal request received',
};

export function categoryLabel(category: NotificationCategory | string): string {
  return categoryLabels[category as NotificationCategory] ?? category.replace(/_/g, ' ');
}

export function categoryGroup(category: NotificationCategory | string): 'due' | 'expiry' | 'receipt' | 'renewal' | 'service' {
  if (category.startsWith('membership_due') || category === 'membership_overdue') return 'due';
  if (category === 'membership_expired' || category.startsWith('membership_rejoin')) return 'expiry';
  if (category === 'payment_receipt' || category === 'invoice_ready') return 'receipt';
  if (category.startsWith('renewal')) return 'renewal';
  return 'service';
}

export const groupLabels = {
  due: 'Fee due',
  expiry: 'Expiry',
  receipt: 'Receipts',
  renewal: 'Renewal',
  service: 'Service updates',
} as const;

export function channelLabel(channel: NotificationChannel | string): string {
  if (channel === 'whatsapp') return 'WhatsApp';
  if (channel === 'email') return 'Email';
  if (channel === 'sms') return 'SMS';
  return channel;
}

/** Where a notification should take the member. */
export function notificationLink(item: Pick<NotificationOutboxItem, 'category'>): string {
  switch (categoryGroup(item.category)) {
    case 'receipt':
      return '/member/payments';
    case 'renewal':
      return '/member/support';
    case 'service':
      return '/member';
    default:
      return '/member/membership';
  }
}

const modeLabels: Record<PaymentMode, string> = {
  cash: 'Cash',
  upi: 'UPI',
  card: 'Card',
  bank_transfer: 'Bank transfer',
  other: 'Other',
};

export function paymentModeLabel(mode: PaymentMode | string): string {
  return modeLabels[mode as PaymentMode] ?? mode;
}

const requestTypeLabels: Record<TaskType, string> = {
  renewal_follow_up: 'Renewal request',
  support_request: 'Help request',
  payment_follow_up: 'Payment follow-up',
  general: 'General',
};

export function requestTypeLabel(type: TaskType): string {
  return requestTypeLabels[type] ?? type;
}

/** Member-facing wording for task statuses. */
export function requestStatusLabel(status: string): string {
  switch (status) {
    case 'open':
      return 'Received';
    case 'in_progress':
      return 'In progress';
    case 'completed':
      return 'Resolved';
    case 'cancelled':
      return 'Closed';
    case 'escalated':
      return 'With the owner';
    default:
      return status;
  }
}

/* ------------------------------------------------------------------ */
/* PDF actions (open / download / share)                               */
/* ------------------------------------------------------------------ */

export function downloadPdf(result: PdfResult) {
  const url = URL.createObjectURL(result.blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = result.filename;
  anchor.rel = 'noopener';
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 2000);
}

/** Opens the PDF in a new tab where possible; falls back to download (e.g. pop-up blocked, native webview). */
export function openPdf(result: PdfResult, target?: Window | null) {
  const url = URL.createObjectURL(result.blob);
  let win: Window | null = null;
  if (target && !target.closed) {
    target.location.href = url;
    win = target;
  } else {
    win = window.open(url, '_blank');
  }
  if (win) {
    window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
  } else {
    URL.revokeObjectURL(url);
    downloadPdf(result);
  }
}

export function canSharePdf(): boolean {
  if (typeof navigator === 'undefined' || typeof navigator.share !== 'function' || typeof navigator.canShare !== 'function') return false;
  try {
    const probe = new File([new Blob(['x'], { type: 'application/pdf' })], 'probe.pdf', { type: 'application/pdf' });
    return navigator.canShare({ files: [probe] });
  } catch {
    return false;
  }
}

/** Uses the system share sheet when files can be shared; otherwise downloads. Returns 'shared' | 'downloaded' | 'cancelled'. */
export async function sharePdf(result: PdfResult, title: string): Promise<'shared' | 'downloaded' | 'cancelled'> {
  const file = new File([result.blob], result.filename, { type: 'application/pdf' });
  if (canSharePdf() && navigator.canShare({ files: [file] })) {
    try {
      await navigator.share({ files: [file], title });
      return 'shared';
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') return 'cancelled';
      throw error;
    }
  }
  downloadPdf(result);
  return 'downloaded';
}

/* ------------------------------------------------------------------ */
/* Notifications "last seen" marker (timestamp only, no message data)  */
/* ------------------------------------------------------------------ */

const SEEN_EVENT = 'rg:member-notifications-seen';
const seenKey = (memberId: string) => `rg.member.notificationsSeenAt.${memberId}`;

function readSeen(memberId: string | undefined): string | null {
  if (!memberId || typeof localStorage === 'undefined') return null;
  try {
    return localStorage.getItem(seenKey(memberId));
  } catch {
    return null;
  }
}

export function markNotificationsSeen(memberId: string, at: string = new Date().toISOString()) {
  try {
    localStorage.setItem(seenKey(memberId), at);
  } catch {
    // storage unavailable (private mode) — unread badge simply stays.
  }
  window.dispatchEvent(new Event(SEEN_EVENT));
}

function subscribeSeen(onChange: () => void) {
  window.addEventListener(SEEN_EVENT, onChange);
  window.addEventListener('storage', onChange);
  return () => {
    window.removeEventListener(SEEN_EVENT, onChange);
    window.removeEventListener('storage', onChange);
  };
}

export function countUnread(items: Array<Pick<NotificationOutboxItem, 'scheduled_at' | 'sent_at' | 'status'>>, seenAt: string | null): number {
  return items.filter((n) => {
    if (n.status === 'cancelled' || n.status === 'suppressed') return false;
    const at = n.sent_at ?? n.scheduled_at;
    if (at > new Date().toISOString()) return false;
    return !seenAt || at > seenAt;
  }).length;
}

/**
 * Unread notification count for the signed-in member, based on a local "last opened notifications" timestamp.
 * Usable by the shell bell badge too (MemberLayout) — it only needs the summary query.
 */
export function useUnreadNotifications(): number {
  const summary = usePortalSummary();
  const memberId = summary.data?.member.id;
  const seenAt = useSyncExternalStore(subscribeSeen, () => readSeen(memberId), () => null);
  return countUnread(summary.data?.recent_notifications ?? [], seenAt);
}

/* ------------------------------------------------------------------ */
/* Cooldown timer (resend / repeat-submit guards)                      */
/* ------------------------------------------------------------------ */

export function useCooldown(seconds: number) {
  const [until, setUntil] = useState<number | null>(null);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!until) return;
    const id = window.setInterval(() => setNow(Date.now()), 500);
    return () => window.clearInterval(id);
  }, [until]);
  const remaining = until ? Math.max(0, Math.ceil((until - now) / 1000)) : 0;
  const start = useCallback(() => {
    setNow(Date.now());
    setUntil(Date.now() + seconds * 1000);
  }, [seconds]);
  return { remaining, active: remaining > 0, start };
}
