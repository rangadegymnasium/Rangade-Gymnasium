import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import {
  ArrowRight,
  BellRing,
  CalendarDays,
  CheckCircle2,
  ClipboardPen,
  Dumbbell,
  Scale,
  CreditCard,
  LifeBuoy,
  Receipt,
  Wallet,
  Zap,
} from 'lucide-react';
import { useAuth } from '@/app/auth-context';
import { api } from '@/lib/api/client';
import { compareEntries, gymDayOfWeek, timeRange } from '@/lib/timetable';
import { formatINR } from '@/lib/money';
import { formatDate, formatDateTime, timeAgo } from '@/lib/dates';
import { T, useT, type TFunction } from '@/lib/i18n';
import {
  Chip,
  EmptyState,
  ErrorState,
  QuickAction,
  Skeleton,
  StatusChip,
  Timeline,
} from '@/components/ui';
import type { TimelineItem } from '@/components/ui';
import type { MemberPortalSummary, Task } from '@/types/domain';
import { MembershipHero } from './MembershipHero';
import { BuyMembershipCta } from './upi/BuyCta';
import { BodyHomeCard } from './body/BodyHomeCard';
import { GoalsHomeCard } from './goals/goal-ui';
import { StepCountCard, WaterCard } from '@/components/activity/ActivityCards';
import { GradientBanner, PlayBadge, SectionLink, SectionTitle } from '@/components/member-ui';
import { categoryLabel, channelLabel, firstName, paymentModeLabel, requestStatusLabel, requestTypeLabel, useMemberRequests, usePortalSummary } from './shared';

/** Supportive one-line status copy under the greeting (DSD 5.2 #2). */
function statusLine(summary: MemberPortalSummary, t: TFunction): string {
  const m = summary.membership;
  if (!m) return t('member.home.status.none');
  const days = summary.days_remaining ?? m.days_remaining;
  switch (m.effective_status) {
    case 'active':
      return t('member.home.status.active');
    case 'expiring_soon':
      return days === 0 ? t('member.home.status.endsToday') : days === 1 ? t('member.home.status.endsTomorrow') : t('member.home.status.endsInDays', { count: days ?? 0 });
    case 'expired':
      return t('member.home.status.expired');
    case 'frozen':
      return t('member.home.status.frozen');
    case 'on_hold':
      return t('member.home.status.onHold');
    case 'upcoming':
      return t('member.home.status.upcoming', { date: formatDate(m.start_date) });
    default:
      return t('member.home.status.fallback');
  }
}

export default function MemberHome() {
  const { user } = useAuth();
  const t = useT();
  const summary = usePortalSummary();
  const name = summary.data?.member.full_name ?? user?.display_name;

  if (summary.isPending) return <HomeSkeleton />;
  if (summary.isError) {
    return (
      <>
        <HomeGreeting name={name} />
        <ErrorState error={summary.error} title={t('member.home.loadError')} onRetry={() => void summary.refetch()} retrying={summary.isRefetching} />
      </>
    );
  }

  const data = summary.data;
  return (
    <div className="space-y-7 pb-2">
      <div className="space-y-5">
        <HomeGreeting name={name} />
        {/* Reference hero: mint→peach pill with the member's status line. */}
        <GradientBanner icon={<Zap fill="currentColor" />} title={t('member.ui.heroTitle')} subtitle={statusLine(data, t)} />
      </div>
      {/* Phones: one column. Tablets/desktop (lg+): activity, routine and membership on the left, actions + updates on the right. */}
      <div className="space-y-7 lg:grid lg:grid-cols-2 lg:items-start lg:gap-6 lg:space-y-0">
        <div className="min-w-0 space-y-7">
          <section aria-labelledby="activity-summary">
            <SectionTitle id="activity-summary">{t('member.ui.activitySummary')}</SectionTitle>
            <div className="space-y-3">
              <StepCountCard />
              <div className="grid grid-cols-2 gap-3">
                <WaterCard />
                <BodyHomeCard />
              </div>
              <GoalsHomeCard />
            </div>
          </section>
          <TodayRoutine />
          <MembershipHero membership={data.membership} daysRemaining={data.days_remaining} />
          <PaymentCard summary={data} />
          <BuyMembershipCta hasMembership={Boolean(data.membership)} />
        </div>
        <div className="min-w-0 space-y-7">
          <section aria-labelledby="quick-actions">
            <SectionTitle id="quick-actions">{t('member.home.quickActions')}</SectionTitle>
            <div className="grid grid-cols-2 gap-3 md:grid-cols-4 lg:grid-cols-2">
              <QuickAction to="/member/membership" icon={<CreditCard />} label={t('member.home.actions.membership')} tone="accent" />
              <QuickAction to="/member/payments" icon={<Receipt />} label={t('member.home.actions.receipts')} tone="positive" />
              <QuickAction to="/member/health" icon={<ClipboardPen />} label={t('member.home.actions.declaration')} tone="info" />
              <QuickAction to="/member/support" icon={<LifeBuoy />} label={t('member.home.actions.contact')} />
              <QuickAction to="/member/body" icon={<Scale />} label={t('member.home.actions.body')} tone="positive" />
              <QuickAction to="/member/timetable" icon={<CalendarDays />} label={t('member.home.actions.timetable')} tone="info" />
            </div>
          </section>
          <RecentActivity summary={data} />
        </div>
      </div>
    </div>
  );
}

/** Reference header: small muted line over a big "Hi, <name>". The round avatar is the account-menu button in the top bar right above. */
function HomeGreeting({ name }: { name: string | null | undefined }) {
  const t = useT();
  return (
    <div className="min-w-0 pt-1">
      <p className="text-sm text-muted">{t('member.ui.keepMoving')}</p>
      <h1 className="mt-0.5 truncate font-display text-[2rem] font-medium leading-tight tracking-tight text-fg">{t('member.ui.hi', { name: firstName(name) })}</h1>
    </div>
  );
}

/** Today's sessions from the gym timetable as list rows (rounded icon, title, time • focus • trainer, round play badge). */
function TodayRoutine() {
  const t = useT();
  const list = useQuery({ queryKey: ['timetable', {}], queryFn: () => api.timetable.list() });
  // Nothing while loading / on error / when the gym has no timetable at all: Home stays calm.
  if (!list.isSuccess || list.data.entries.length === 0) return null;
  const today = gymDayOfWeek();
  const rows = list.data.entries.filter((e) => e.day_of_week === today && e.is_active).sort(compareEntries);
  return (
    <section aria-labelledby="todays-routine">
      <SectionTitle id="todays-routine" action={<SectionLink to="/member/timetable">{t('member.ui.fullTimetable')}</SectionLink>}>
        {t('member.ui.todaysRoutine')}
      </SectionTitle>
      {rows.length === 0 ? (
        <p className="rounded-card border border-white/[0.07] bg-surface p-4 text-sm text-muted">{t('member.ui.restDay')}</p>
      ) : (
        <ul className="space-y-3">
          {rows.slice(0, 3).map((entry) => (
            <li key={entry.id}>
              <Link to="/member/timetable" className="focus-ring flex items-center gap-3 rounded-card border border-white/[0.07] bg-surface p-3 transition-colors hover:bg-surface-raised">
                <span aria-hidden className="flex size-14 shrink-0 items-center justify-center rounded-2xl bg-surface-raised text-brand"><Dumbbell className="size-6" /></span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-display text-[17px] font-semibold leading-snug">{entry.title}</span>
                  <span className="mt-0.5 block truncate text-sm text-muted">
                    {[timeRange(entry), entry.focus, entry.trainer_name].filter(Boolean).join(' • ')}
                  </span>
                </span>
                <PlayBadge />
              </Link>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/* ------------------------------------------------------------------ */

function PaymentCard({ summary }: { summary: MemberPortalSummary }) {
  const t = useT();
  const due = summary.outstanding_minor;
  if (due > 0) {
    // Highlighted only when action is required (DSD 5.2 #4).
    return (
      <section aria-label={t('member.home.paymentDue')} className="relative overflow-hidden rounded-[28px] bg-brand p-5 text-ink sm:p-6">
        <div aria-hidden className="pointer-events-none absolute -bottom-10 -right-6 size-36 rounded-full bg-white/25 blur-2xl" />
        <div className="relative flex items-start justify-between gap-3">
          <div>
            <p className="text-sm font-semibold text-ink/70">{t('member.home.balanceDue')}</p>
            <p className="mt-1 font-display text-[2.5rem] font-bold leading-none tracking-tight tabular">{formatINR(due)}</p>
            {summary.next_due_date && <p className="mt-2 text-sm font-medium text-ink/80"><T k="member.home.payBy" values={{ date: <span className="tabular">{formatDate(summary.next_due_date)}</span> }} /></p>}
          </div>
          <span aria-hidden className="flex size-12 shrink-0 items-center justify-center rounded-2xl bg-ink text-brand"><Wallet className="size-6" /></span>
        </div>
        <Link to="/member/payments" className="focus-ring relative mt-5 inline-flex min-h-11 items-center gap-2 rounded-full bg-ink px-5 text-sm font-semibold text-brand">
          {t('member.home.viewInvoices')} <ArrowRight aria-hidden className="size-4" />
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
        <span className="block font-display text-lg font-semibold">{t('member.home.allPaid')}</span>
        <span className="block text-sm text-muted">
          {last ? <T k="member.home.lastPayment" values={{ amount: <span className="tabular">{formatINR(last.amount_minor)}</span>, date: <span className="tabular">{formatDate(last.received_at)}</span> }} /> : t('member.home.noPayments')}
        </span>
      </span>
      <ArrowRight aria-hidden className="size-5 shrink-0 text-muted" />
    </Link>
  );
}

function RecentActivity({ summary }: { summary: MemberPortalSummary }) {
  const t = useT();
  const requests = useMemberRequests();
  const items: Array<TimelineItem & { at: string }> = [];

  if (summary.recent_payment) {
    const p = summary.recent_payment;
    items.push({
      id: `pay-${p.id}`,
      at: p.received_at,
      title: t('member.home.paymentReceived'),
      time: formatDateTime(p.received_at),
      description: [paymentModeLabel(p.mode), p.receipt_no ? t('member.home.receiptNo', { no: p.receipt_no }) : null].filter(Boolean).join(' · '),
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
  for (const task of (requests.data ?? []).slice(0, 2) as Task[]) {
    items.push({
      id: `t-${task.id}`,
      at: task.created_at,
      title: requestTypeLabel(task.task_type),
      time: timeAgo(task.created_at),
      tone: 'accent',
      icon: <LifeBuoy />,
      trailing: <StatusChip status={task.status} kind="request" label={requestStatusLabel(task.status)} />,
    });
  }
  items.sort((a, b) => b.at.localeCompare(a.at));

  return (
    <section aria-labelledby="recent-activity">
      <SectionTitle id="recent-activity" action={<SectionLink to="/member/notifications">{t('member.home.allUpdates')}</SectionLink>}>{t('member.home.recentActivity')}</SectionTitle>
      <div className="rounded-[28px] border border-white/5 bg-surface p-5">
        {items.length === 0 ? (
          <EmptyState compact title={t('member.home.nothingNew')} description={t('member.home.nothingNewHint')} icon={<BellRing />} className="py-6" />
        ) : (
          <Timeline label={t('member.home.recentActivity')} items={items.slice(0, 5).map(({ at: _at, ...rest }) => rest)} />
        )}
      </div>
    </section>
  );
}

function HomeSkeleton() {
  const t = useT();
  return (
    <div role="status" aria-live="polite" className="space-y-6">
      <span className="sr-only">{t('member.home.loading')}</span>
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
