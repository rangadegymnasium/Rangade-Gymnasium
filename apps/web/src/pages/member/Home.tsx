import { Link } from 'react-router-dom';
import {
  ArrowRight,
  BellRing,
  CheckCircle2,
  ClipboardPen,
  CreditCard,
  LifeBuoy,
  Receipt,
  Wallet,
} from 'lucide-react';
import { useAuth } from '@/app/auth-context';
import { formatINR } from '@/lib/money';
import { formatDate, formatDateTime, timeAgo } from '@/lib/dates';
import {
  Chip,
  EmptyState,
  ErrorState,
  GreetingHeader,
  QuickAction,
  SectionHeader,
  Skeleton,
  StatusChip,
  Timeline,
} from '@/components/ui';
import type { TimelineItem } from '@/components/ui';
import type { MemberPortalSummary, Task } from '@/types/domain';
import { MembershipHero } from './MembershipHero';
import { BuyMembershipCta } from './upi/BuyCta';
import { categoryLabel, channelLabel, firstName, paymentModeLabel, requestStatusLabel, requestTypeLabel, useMemberRequests, usePortalSummary } from './shared';

/** Supportive one-line status copy under the greeting (DSD 5.2 #2). */
function statusLine(summary: MemberPortalSummary): string {
  const m = summary.membership;
  if (!m) return 'You don’t have an active plan right now. We’re here when you’re ready.';
  const days = summary.days_remaining ?? m.days_remaining;
  switch (m.effective_status) {
    case 'active':
      return 'Your membership is active. Keep showing up!';
    case 'expiring_soon':
      return days === 0 ? 'Your membership ends today.' : days === 1 ? 'Your membership ends tomorrow.' : `Your membership ends in ${days} days.`;
    case 'expired':
      return 'Your membership has ended. We’d love to see you back.';
    case 'frozen':
      return 'Your membership is frozen for now.';
    case 'on_hold':
      return 'Your membership is on hold. The gym will be in touch.';
    case 'upcoming':
      return `Your new plan starts on ${formatDate(m.start_date)}.`;
    default:
      return 'Here’s your membership at a glance.';
  }
}

export default function MemberHome() {
  const { user } = useAuth();
  const summary = usePortalSummary();
  const name = summary.data?.member.full_name ?? user?.display_name;

  if (summary.isPending) return <HomeSkeleton />;
  if (summary.isError) {
    return (
      <>
        <GreetingHeader name={firstName(name)} />
        <ErrorState error={summary.error} title="We couldn’t load your membership" onRetry={() => void summary.refetch()} retrying={summary.isRefetching} />
      </>
    );
  }

  const data = summary.data;
  return (
    <div className="space-y-6 pb-2">
      <GreetingHeader name={firstName(name)} subtitle={statusLine(data)} className="mb-0" />
      {/* Phones: one column. Tablets/desktop (lg+): membership + payment on the left, actions + activity on the right. */}
      <div className="space-y-6 lg:grid lg:grid-cols-2 lg:items-start lg:gap-6 lg:space-y-0">
        <div className="min-w-0 space-y-6">
          <MembershipHero membership={data.membership} daysRemaining={data.days_remaining} />
          <PaymentCard summary={data} />
          <BuyMembershipCta hasMembership={Boolean(data.membership)} />
        </div>
        <div className="min-w-0 space-y-6">
          <section aria-labelledby="quick-actions">
            <h2 id="quick-actions" className="sr-only">Quick actions</h2>
            <div className="grid grid-cols-2 gap-3 md:grid-cols-4 lg:grid-cols-2">
              <QuickAction to="/member/membership" icon={<CreditCard />} label="Membership" tone="accent" />
              <QuickAction to="/member/payments" icon={<Receipt />} label="Receipts" tone="positive" />
              <QuickAction to="/member/health" icon={<ClipboardPen />} label="Update declaration" tone="info" />
              <QuickAction to="/member/support" icon={<LifeBuoy />} label="Contact gym" />
            </div>
          </section>
          <RecentActivity summary={data} />
        </div>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */

function PaymentCard({ summary }: { summary: MemberPortalSummary }) {
  const due = summary.outstanding_minor;
  if (due > 0) {
    // Highlighted only when action is required (DSD 5.2 #4).
    return (
      <section aria-label="Payment due" className="relative overflow-hidden rounded-[28px] bg-brand p-5 text-ink sm:p-6">
        <div aria-hidden className="pointer-events-none absolute -bottom-10 -right-6 size-36 rounded-full bg-white/25 blur-2xl" />
        <div className="relative flex items-start justify-between gap-3">
          <div>
            <p className="text-sm font-semibold text-ink/70">Balance due</p>
            <p className="mt-1 font-display text-[2.5rem] font-bold leading-none tracking-tight tabular">{formatINR(due)}</p>
            {summary.next_due_date && <p className="mt-2 text-sm font-medium text-ink/80">Please pay by <span className="tabular">{formatDate(summary.next_due_date)}</span> at the gym desk.</p>}
          </div>
          <span aria-hidden className="flex size-12 shrink-0 items-center justify-center rounded-2xl bg-ink text-brand"><Wallet className="size-6" /></span>
        </div>
        <Link to="/member/payments" className="focus-ring relative mt-5 inline-flex min-h-11 items-center gap-2 rounded-full bg-ink px-5 text-sm font-semibold text-brand">
          View invoices <ArrowRight aria-hidden className="size-4" />
        </Link>
      </section>
    );
  }
  const last = summary.recent_payment;
  return (
    <Link
      to="/member/payments"
      className="focus-ring flex items-center gap-4 rounded-[28px] border border-white/5 bg-surface p-5 transition-colors hover:bg-surface-raised"
    >
      <span aria-hidden className="flex size-12 shrink-0 items-center justify-center rounded-2xl bg-mint/20 text-positive-fg"><CheckCircle2 className="size-6" /></span>
      <span className="min-w-0 flex-1">
        <span className="block font-display text-lg font-semibold">All paid up</span>
        <span className="block text-sm text-muted">
          {last ? <>Last payment <span className="tabular">{formatINR(last.amount_minor)}</span> on <span className="tabular">{formatDate(last.received_at)}</span></> : 'No payments recorded yet'}
        </span>
      </span>
      <ArrowRight aria-hidden className="size-5 shrink-0 text-muted" />
    </Link>
  );
}

function RecentActivity({ summary }: { summary: MemberPortalSummary }) {
  const requests = useMemberRequests();
  const items: Array<TimelineItem & { at: string }> = [];

  if (summary.recent_payment) {
    const p = summary.recent_payment;
    items.push({
      id: `pay-${p.id}`,
      at: p.received_at,
      title: 'Payment received',
      time: formatDateTime(p.received_at),
      description: [paymentModeLabel(p.mode), p.receipt_no ? `Receipt ${p.receipt_no}` : null].filter(Boolean).join(' · '),
      tone: 'positive',
      icon: <Receipt />,
      trailing: <span className="font-display font-semibold tabular">{formatINR(p.amount_minor)}</span>,
    });
  }
  const nowIso = new Date().toISOString();
  for (const n of summary.recent_notifications.filter((x) => x.status !== 'cancelled' && x.status !== 'suppressed' && (x.sent_at ?? x.scheduled_at) <= nowIso).slice(0, 3)) {
    const at = n.sent_at ?? n.scheduled_at;
    items.push({
      id: `n-${n.id}`,
      at,
      title: categoryLabel(n.category),
      time: timeAgo(at),
      description: <Chip tone="info">{channelLabel(n.channel)}</Chip>,
      tone: 'info',
      icon: <BellRing />,
    });
  }
  for (const t of (requests.data ?? []).slice(0, 2) as Task[]) {
    items.push({
      id: `t-${t.id}`,
      at: t.created_at,
      title: requestTypeLabel(t.task_type),
      time: timeAgo(t.created_at),
      tone: 'accent',
      icon: <LifeBuoy />,
      trailing: <StatusChip status={t.status} kind="request" label={requestStatusLabel(t.status)} />,
    });
  }
  items.sort((a, b) => b.at.localeCompare(a.at));

  return (
    <section aria-labelledby="recent-activity">
      <SectionHeader title={<span id="recent-activity">Recent activity</span>} to="/member/notifications" toLabel="All updates" />
      <div className="rounded-[28px] border border-white/5 bg-surface p-5">
        {items.length === 0 ? (
          <EmptyState compact title="Nothing new yet" description="Payments, reminders and your requests will appear here." icon={<BellRing />} className="py-6" />
        ) : (
          <Timeline label="Recent activity" items={items.slice(0, 5).map(({ at: _at, ...rest }) => rest)} />
        )}
      </div>
    </section>
  );
}

function HomeSkeleton() {
  return (
    <div role="status" aria-live="polite" className="space-y-6">
      <span className="sr-only">Loading your membership…</span>
      <div className="space-y-2">
        <Skeleton className="h-4 w-28" />
        <Skeleton className="h-8 w-44" />
        <Skeleton className="h-4 w-64" />
      </div>
      <Skeleton rounded="card" className="h-64 rounded-[28px]" />
      <Skeleton rounded="card" className="h-24 rounded-[28px]" />
      <div className="grid grid-cols-2 gap-3">
        {[0, 1, 2, 3].map((i) => <Skeleton key={i} rounded="card" className="h-24 rounded-3xl" />)}
      </div>
    </div>
  );
}
