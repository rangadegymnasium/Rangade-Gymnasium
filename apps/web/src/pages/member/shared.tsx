/**
 * Shared helpers for the member mobile pages (queries, labels, PDF actions, notification "seen" marker).
 * Labels come from the `member` i18n namespace (translate() so they follow the current language).
 */
import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api } from '@/lib/api/client';
import type { PdfResult } from '@/lib/api/types';
import { translate, type TKey } from '@/lib/i18n';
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
  /** In-app goal reminders (section 11.11); same key as goalKeys.notifications in ./goals/goal-ui. */
  goalNotifications: ['goal-notifications'] as const,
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

/** In-app goal reminders that are due (the WhatsApp/email copies of them are hidden from the outbox list). */
export function useGoalNotifications() {
  return useQuery({ queryKey: memberKeys.goalNotifications, queryFn: () => api.goals.notifications(), staleTime: 60_000 });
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
  return (name ?? '').trim().split(/\s+/)[0] || translate('member.shared.there');
}

const categoryKeys = {
  welcome: 'member.shared.category.welcome',
  membership_due_4d: 'member.shared.category.membershipDue4d',
  membership_due_3d: 'member.shared.category.membershipDue3d',
  membership_due_date: 'member.shared.category.membershipDueToday',
  membership_overdue: 'member.shared.category.membershipOverdue',
  membership_expired: 'member.shared.category.membershipExpired',
  membership_rejoin_7d: 'member.shared.category.rejoin7d',
  membership_rejoin_final: 'member.shared.category.rejoinFinal',
  payment_receipt: 'member.shared.category.paymentReceipt',
  invoice_ready: 'member.shared.category.invoiceReady',
  renewal_confirmed: 'member.shared.category.renewalConfirmed',
  renewal_request: 'member.shared.category.renewalRequest',
  goal_reminder: 'member.shared.category.goalReminder',
} as const satisfies Record<NotificationCategory, TKey>;

export function categoryLabel(category: NotificationCategory | string): string {
  const key = categoryKeys[category as NotificationCategory] as (typeof categoryKeys)[NotificationCategory] | undefined;
  return key ? translate(key) : category.replace(/_/g, ' ');
}

export function categoryGroup(category: NotificationCategory | string): 'due' | 'expiry' | 'receipt' | 'renewal' | 'goals' | 'service' {
  if (category === 'goal_reminder') return 'goals';
  if (category.startsWith('membership_due') || category === 'membership_overdue') return 'due';
  if (category === 'membership_expired' || category.startsWith('membership_rejoin')) return 'expiry';
  if (category === 'payment_receipt' || category === 'invoice_ready') return 'receipt';
  if (category.startsWith('renewal')) return 'renewal';
  return 'service';
}

/** Message keys for the notification filter groups. */
export const groupLabelKeys = {
  due: 'member.shared.group.due',
  expiry: 'member.shared.group.expiry',
  receipt: 'member.shared.group.receipt',
  renewal: 'member.shared.group.renewal',
  goals: 'member.shared.group.goals',
  service: 'member.shared.group.service',
} as const satisfies Record<string, TKey>;

export function channelLabel(channel: NotificationChannel | string): string {
  if (channel === 'whatsapp') return 'WhatsApp';
  if (channel === 'email') return translate('member.shared.channel.email');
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
    case 'goals':
      return '/member/goals';
    case 'service':
      return '/member';
    default:
      return '/member/membership';
  }
}

const modeKeys = {
  cash: 'member.shared.mode.cash',
  upi: 'member.shared.mode.upi',
  card: 'member.shared.mode.card',
  bank_transfer: 'member.shared.mode.bankTransfer',
  other: 'member.shared.mode.otherMode',
} as const satisfies Record<PaymentMode, TKey>;

export function paymentModeLabel(mode: PaymentMode | string): string {
  const key = modeKeys[mode as PaymentMode] as (typeof modeKeys)[PaymentMode] | undefined;
  return key ? translate(key) : mode;
}

const requestTypeKeys = {
  renewal_follow_up: 'member.shared.requestType.renewal',
  support_request: 'member.shared.requestType.support',
  payment_follow_up: 'member.shared.requestType.payment',
  general: 'member.shared.requestType.general',
} as const satisfies Record<TaskType, TKey>;

export function requestTypeLabel(type: TaskType): string {
  const key = requestTypeKeys[type] as (typeof requestTypeKeys)[TaskType] | undefined;
  return key ? translate(key) : type;
}

/** Member-facing wording for task statuses. */
export function requestStatusLabel(status: string): string {
  switch (status) {
    case 'open':
      return translate('member.shared.requestStatus.open');
    case 'in_progress':
      return translate('member.shared.requestStatus.inProgress');
    case 'completed':
      return translate('member.shared.requestStatus.completed');
    case 'cancelled':
      return translate('member.shared.requestStatus.cancelled');
    case 'escalated':
      return translate('member.shared.requestStatus.escalated');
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
  const goals = useGoalNotifications();
  const memberId = summary.data?.member.id;
  const seenAt = useSyncExternalStore(subscribeSeen, () => readSeen(memberId), () => null);
  const outbox = (summary.data?.recent_notifications ?? []).filter((n) => n.category !== 'goal_reminder');
  const inApp = (goals.data ?? []).map((g) => ({ scheduled_at: g.due_at, sent_at: null, status: 'sent' as const }));
  return countUnread([...outbox, ...inApp], seenAt);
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

/* ------------------------------------------------------------------ */
/* Reference look: primary CTA recipe for Buttons that need loading    */
/* ------------------------------------------------------------------ */

/** Primary CTA: mint→peach pill with ink text (≈ 12:1 on the gradient). Add to Button/Link classes. */
export const glowCta = 'rounded-full bg-member-glow text-ink hover:brightness-105 active:brightness-95 transition-[filter]';
