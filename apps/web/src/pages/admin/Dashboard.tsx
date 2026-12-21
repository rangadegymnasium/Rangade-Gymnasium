import { useMemo, useState } from 'react';
import type React from 'react';
import { Link } from 'react-router-dom';
import { useQuery, type UseQueryResult } from '@tanstack/react-query';
import {
  AlertTriangle,
  BellOff,
  BellRing,
  CalendarCheck,
  CheckCircle2,
  ClipboardList,
  Download,
  FileText,
  Hourglass,
  IndianRupee,
  ListTodo,
  MailWarning,
  MessageCircle,
  Receipt,
  ShieldAlert,
  ShieldCheck,
  TimerOff,
  UserCheck,
  UserPlus,
  Users,
  Wallet,
} from 'lucide-react';
import { Bar, BarChart, CartesianGrid, Legend, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { api } from '@/lib/api/client';
import { useAuth } from '@/app/auth-context';
import { formatINR } from '@/lib/money';
import { formatDate, gymToday, monthBounds, relativeDaysLabel, startOfMonthString } from '@/lib/dates';
import { GYM_FACTS } from '@/lib/gym-facts';
import { buildWhatsappLink, canSendWhatsapp, handleWhatsappLinkClick } from '@/lib/whatsapp';
import { hasKey, translateIn, useLanguage, useT } from '@/lib/i18n';
import {
  Card,
  EmptyState,
  ErrorState,
  ListItem,
  MetricCard,
  QuickAction,
  Skeleton,
  StatusChip,
  Tabs,
  buttonStyles,
  cn,
  greeting,
} from '@/components/ui';
import { GradientBanner, MiniBars, MiniRing, SectionLink, SectionTitle } from '@/components/member-ui';
import { upiKeys } from '@/components/upi/upi-order-panel';
import type { DashboardData, MemberListItem, Paged, PaymentReviewItem, PrivacyRequest } from '@/types/domain';
import { PRIVACY_TYPE_KEY } from './members/shared';
import { UpiPendingTile } from './upi/UpiPendingTile';
import { WhatsappQueueMetric } from '@/components/whatsapp/queue-summary';

type Period = '3' | '6';

const PERIOD_OPTIONS: Array<{ value: Period; labelKey: 'adminMembers.dashboard.collection.last3' | 'adminMembers.dashboard.collection.last6' }> = [
  { value: '3', labelKey: 'adminMembers.dashboard.collection.last3' },
  { value: '6', labelKey: 'adminMembers.dashboard.collection.last6' },
];

/** Reminder category label (keys follow the API values); unknown categories show the raw value. */
function categoryLabel(language: ReturnType<typeof useLanguage>, category: string): string {
  const key = `adminMembers.dashboard.category.${category}`;
  return hasKey(key) ? translateIn(language, key) : category;
}

export default function AdminDashboard() {
  const t = useT();
  const { user } = useAuth();
  const canExport = Boolean(user) && user?.permissions.export_reports !== false;
  const today = gymToday();
  const monthStart = startOfMonthString(today);
  const thisMonth = monthBounds(today.slice(0, 7));

  const dashboard = useQuery({ queryKey: ['dashboard'], queryFn: () => api.dashboard() });
  const expiring = useQuery({
    queryKey: ['members', { membership_state: 'expiring', sort: 'expiry', page_size: 8 }],
    queryFn: () => api.members.list({ membership_state: 'expiring', sort: 'expiry', page: 1, page_size: 8 }),
  });
  const reviewQueue = useQuery({ queryKey: ['payment-review'], queryFn: () => api.payments.reviewQueue() });
  const privacyQueue = useQuery({ queryKey: ['privacy-requests', { status: 'pending' }], queryFn: () => api.privacy.list({ status: 'pending' }) });

  const totals = dashboard.data?.totals;
  const loading = dashboard.isPending;
  const trend = dashboard.data?.collection_trend ?? [];
  const firstName = (user?.display_name ?? '').trim().split(/\s+/)[0];

  return (
    <div className="space-y-7">
      {/* Member-app header: small muted greeting over a big title; the one primary action on the right. */}
      <header className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div className="min-w-0 pt-1">
          <p className="text-sm text-muted">{firstName ? t('adminMembers.dashboard.greeting', { greeting: greeting(), name: firstName }) : greeting()}</p>
          <h1 className="mt-0.5 break-words font-display text-[2rem] font-medium leading-tight tracking-tight text-fg">{t('adminMembers.dashboard.title')}</h1>
          <p className="mt-1 text-sm text-muted">{t('adminMembers.dashboard.description', { date: formatDate(today, 'EEEE, dd MMM yyyy') })}</p>
        </div>
        <div data-page-actions="" className="flex [&>*]:flex-1 sm:[&>*]:flex-none">
          <Link to="/admin/members/new" className={cn(buttonStyles({ variant: 'primary' }), 'rounded-full px-5')}>
            <UserPlus aria-hidden className="size-4" /> {t('adminMembers.common.registerMember')}
          </Link>
        </div>
      </header>

      {dashboard.isError ? (
        <ErrorState title={t('adminMembers.dashboard.loadFailed')} error={dashboard.error} onRetry={() => void dashboard.refetch()} retrying={dashboard.isRefetching} />
      ) : (
        <>
          <AttentionBanner data={dashboard.data} />

          <section aria-labelledby="dashboard-summary">
            <SectionTitle id="dashboard-summary">{t('adminMembers.dashboard.summary')}</SectionTitle>
            <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
              <MetricCard
                label={t('adminMembers.dashboard.metrics.activeMembers')}
                value={totals?.active_members ?? 0}
                icon={<Users />}
                tone="positive"
                hint={totals ? t('adminMembers.dashboard.metrics.totalOnRegister', { count: totals.total_members }) : undefined}
                viz={totals && totals.total_members > 0 ? <MiniRing pct={(totals.active_members / totals.total_members) * 100} color="#ABD4BF" size={44} thickness={5} /> : undefined}
                to="/admin/members?status=active"
                linkLabel={t('adminMembers.dashboard.metrics.viewMembers')}
                loading={loading}
              />
              <MetricCard label={t('adminMembers.dashboard.metrics.expiringSoon')} value={totals?.expiring_memberships ?? 0} icon={<Hourglass />} tone="warn" to="/admin/members?membership=expiring&sort=expiry" linkLabel={t('adminMembers.dashboard.metrics.viewList')} loading={loading} />
              <MetricCard label={t('adminMembers.dashboard.metrics.expired')} value={totals?.expired_memberships ?? 0} icon={<TimerOff />} tone="danger" to="/admin/members?membership=expired&sort=expiry" linkLabel={t('adminMembers.dashboard.metrics.viewList')} loading={loading} />
              <MetricCard label={t('adminMembers.dashboard.metrics.feesDue')} value={formatINR(totals?.fees_due_minor ?? 0)} icon={<IndianRupee />} tone="warn" hint={t('adminMembers.dashboard.metrics.onCurrentMemberships')} to="/admin/members?has_outstanding=1&membership=active&sort=outstanding" linkLabel={t('adminMembers.dashboard.metrics.viewDues')} loading={loading} />
              <MetricCard
                label={t('adminMembers.dashboard.metrics.collectedThisMonth')}
                value={formatINR(totals?.collected_this_month_minor ?? 0)}
                icon={<Wallet />}
                tone="positive"
                // Month-by-month collections (the chart below has the numbers); phones keep the row for the amount.
                viz={trend.length > 1 ? <span className="hidden sm:block"><MiniBars values={trend.slice(-6).map((r) => r.collected_minor)} highlight={Math.min(trend.length, 6) - 1} color="#ABD4BF" height={36} /></span> : undefined}
                to={`/admin/payments?from=${thisMonth.from}&to=${thisMonth.to}`}
                linkLabel={t('adminMembers.dashboard.metrics.viewPayments')}
                loading={loading}
              />
              <MetricCard label={t('adminMembers.dashboard.metrics.outstanding')} value={formatINR(totals?.outstanding_minor ?? 0)} icon={<AlertTriangle />} tone="danger" hint={t('adminMembers.dashboard.metrics.unpaidBalances')} to="/admin/members?has_outstanding=1&sort=outstanding" linkLabel={t('adminMembers.dashboard.metrics.viewBalances')} loading={loading} />
              <MetricCard
                label={t('adminMembers.dashboard.metrics.staffPresentToday')}
                value={totals ? `${totals.staff_present_today}/${totals.staff_total}` : '0/0'}
                icon={<UserCheck />}
                tone="info"
                viz={totals && totals.staff_total > 0 ? <MiniRing pct={(totals.staff_present_today / totals.staff_total) * 100} color="#29B8C8" size={44} thickness={5} /> : undefined}
                to={`/admin/attendance?date=${today}`}
                linkLabel={t('adminMembers.dashboard.metrics.viewAttendance')}
                loading={loading}
              />
              <MetricCard label={t('adminMembers.dashboard.metrics.newRegistrations')} value={totals?.new_registrations_this_month ?? 0} icon={<UserPlus />} tone="accent" hint={t('adminMembers.dashboard.metrics.thisMonth')} to={`/admin/members?joined_from=${monthStart}&sort=newest`} linkLabel={t('adminMembers.dashboard.metrics.viewMembers')} loading={loading} />
            </div>
          </section>

          <section aria-labelledby="dashboard-needs-review">
            <SectionTitle id="dashboard-needs-review">{t('adminMembers.dashboard.needsReview')}</SectionTitle>
            <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-5">
              <MetricCard label={t('adminMembers.dashboard.metrics.paymentsUnderReview')} value={totals?.payments_under_review ?? reviewQueue.data?.length ?? 0} icon={<ShieldAlert />} tone={(totals?.payments_under_review ?? 0) > 0 ? 'danger' : 'default'} hint={t('adminMembers.dashboard.metrics.disputedOrReversed')} to="/admin/payments?review=under_review" linkLabel={t('adminMembers.dashboard.metrics.reviewPayments')} loading={loading} />
              <MetricCard label={t('adminMembers.dashboard.metrics.openPrivacyRequests')} value={totals?.open_privacy_requests ?? privacyQueue.data?.length ?? 0} icon={<ShieldCheck />} tone={(totals?.open_privacy_requests ?? 0) > 0 ? 'warn' : 'default'} hint={t('adminMembers.dashboard.metrics.respondWithin30')} to="/admin/privacy-requests?status=pending" linkLabel={t('adminMembers.dashboard.metrics.viewRequests')} loading={loading} />
              <MetricCard label={t('adminMembers.dashboard.metrics.failedReminders')} value={totals?.failed_notifications ?? dashboard.data?.failed_notifications.length ?? 0} icon={<MailWarning />} tone={(totals?.failed_notifications ?? 0) > 0 ? 'danger' : 'default'} hint={t('adminMembers.dashboard.metrics.couldNotDeliver')} to="/admin/notifications?status=failed" linkLabel={t('adminMembers.dashboard.metrics.openMessageLog')} loading={loading} />
              <UpiPendingTile />
              <WhatsappQueueMetric to="/admin/whatsapp" />
            </div>
          </section>

          <div className="grid grid-cols-1 gap-7 xl:grid-cols-5 xl:gap-6">
            <PriorityQueue className="min-w-0 xl:col-span-3" data={dashboard.data} loading={loading} expiring={expiring} reviewQueue={reviewQueue} privacyQueue={privacyQueue} />
            <CollectionOverview className="min-w-0 xl:col-span-2" data={dashboard.data} loading={loading} />
          </div>
        </>
      )}

      <section aria-labelledby="quick-actions">
        <SectionTitle id="quick-actions">{t('adminMembers.dashboard.quickActions.title')}</SectionTitle>
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
          <QuickAction to="/admin/members/new" icon={<UserPlus />} label={t('adminMembers.common.registerMember')} tone="accent" />
          <QuickAction to="/admin/payments?action=record" icon={<Receipt />} label={t('adminMembers.dashboard.quickActions.recordPayment')} tone="positive" />
          <QuickAction to="/admin/memberships?action=new" icon={<FileText />} label={t('adminMembers.dashboard.quickActions.createInvoice')} tone="info" />
          <QuickAction to="/admin/staff?action=new" icon={<Users />} label={t('adminMembers.dashboard.quickActions.addStaff')} />
          <QuickAction to="/admin/attendance" icon={<CalendarCheck />} label={t('adminMembers.dashboard.quickActions.viewAttendance')} />
          {canExport && <QuickAction to="/admin/reports" icon={<Download />} label={t('adminMembers.dashboard.quickActions.exportReport')} />}
        </div>
      </section>
    </div>
  );
}

/* ------------------------------------------------------------------ */

/**
 * Mint→peach hero (member Home): how many things wait for the owner today (UPI to verify, payments under review,
 * privacy requests, failed reminders), with the counts spelled out; "All caught up" otherwise. Only real counts.
 */
function AttentionBanner({ data }: { data: DashboardData | undefined }) {
  const t = useT();
  const upi = useQuery({ queryKey: upiKeys.pending, queryFn: () => api.upi.pendingCount(), refetchInterval: 60_000 });
  if (!data) return <Skeleton className="h-20" rounded="card" />;
  const totals = data.totals;
  const upiCount = upi.data?.submitted ?? 0;
  const review = totals.payments_under_review ?? 0;
  const privacy = totals.open_privacy_requests ?? 0;
  const failed = totals.failed_notifications ?? data.failed_notifications.length;
  const attention = upiCount + review + privacy + failed;
  const parts = [
    upiCount > 0 ? t('adminMembers.dashboard.banner.upi', { count: upiCount }) : null,
    review > 0 ? t('adminMembers.dashboard.banner.review', { count: review }) : null,
    privacy > 0 ? t('adminMembers.dashboard.banner.privacy', { count: privacy }) : null,
    failed > 0 ? t('adminMembers.dashboard.banner.failed', { count: failed }) : null,
    totals.expiring_memberships > 0 ? t('adminMembers.dashboard.banner.expiring', { count: totals.expiring_memberships }) : null,
  ].filter((part): part is string => Boolean(part));
  return (
    <GradientBanner
      label={t('adminMembers.dashboard.banner.label')}
      icon={attention > 0 ? <BellRing /> : <CheckCircle2 />}
      title={attention > 0 ? t('adminMembers.dashboard.banner.attention', { count: attention }) : t('adminMembers.dashboard.banner.allClear')}
      subtitle={parts.length ? parts.join(' · ') : t('adminMembers.dashboard.banner.nothingWaiting')}
    />
  );
}


type ExpiringQuery = UseQueryResult<Paged<MemberListItem>>;

interface PriorityQueueProps {
  data: DashboardData | undefined;
  loading: boolean;
  expiring: ExpiringQuery;
  reviewQueue: UseQueryResult<PaymentReviewItem[]>;
  privacyQueue: UseQueryResult<PrivacyRequest[]>;
  className?: string;
}

function PriorityQueue({ data, loading, expiring, reviewQueue, privacyQueue, className }: PriorityQueueProps) {
  const t = useT();
  const language = useLanguage();
  const { user } = useAuth();
  const canWhatsapp = canSendWhatsapp(user);
  const [tab, setTab] = useState('expiring');
  const expiringRows = expiring.data?.rows ?? [];
  const today = gymToday();

  const items = [
    { value: 'expiring', label: t('adminMembers.dashboard.queue.tabs.expiring'), count: expiring.data?.total },
    { value: 'overdue', label: t('adminMembers.dashboard.queue.tabs.overdue'), count: data?.overdue_members.length },
    { value: 'review', label: t('adminMembers.dashboard.queue.tabs.review'), count: data?.totals.payments_under_review ?? reviewQueue.data?.length },
    { value: 'failed', label: t('adminMembers.dashboard.queue.tabs.failed'), count: data?.totals.failed_notifications ?? data?.failed_notifications.length },
    { value: 'privacy', label: t('adminMembers.dashboard.queue.tabs.privacy'), count: data?.totals.open_privacy_requests ?? privacyQueue.data?.length },
    { value: 'followups', label: t('adminMembers.dashboard.queue.tabs.followups'), count: data?.pending_follow_ups.length },
    { value: 'attendance', label: t('adminMembers.dashboard.queue.tabs.attendance'), count: data?.attendance_exceptions.length },
  ];

  const seeAll: Record<string, { to: string; label: string }> = {
    expiring: { to: '/admin/members?membership=expiring&sort=expiry', label: t('adminMembers.dashboard.queue.seeAll.expiring') },
    overdue: { to: '/admin/members?has_outstanding=1&sort=outstanding', label: t('adminMembers.dashboard.queue.seeAll.overdue') },
    review: { to: '/admin/payments?review=under_review', label: t('adminMembers.dashboard.queue.seeAll.review') },
    failed: { to: '/admin/notifications?status=failed', label: t('adminMembers.dashboard.queue.seeAll.failed') },
    privacy: { to: '/admin/privacy-requests?status=pending', label: t('adminMembers.dashboard.queue.seeAll.privacy') },
    followups: { to: '/admin/memberships?tab=follow-ups', label: t('adminMembers.dashboard.queue.seeAll.followups') },
    attendance: { to: '/admin/attendance?view=exceptions', label: t('adminMembers.dashboard.queue.seeAll.attendance') },
  };
  const current = seeAll[tab] ?? seeAll.expiring!;

  function body() {
    if (loading || (tab === 'expiring' && expiring.isPending) || (tab === 'review' && reviewQueue.isPending) || (tab === 'privacy' && privacyQueue.isPending)) {
      return (
        <div className="space-y-2" aria-hidden>
          {Array.from({ length: 4 }, (_, i) => <Skeleton key={i} className="h-[4.5rem]" rounded="card" />)}
        </div>
      );
    }
    if (!data) return null;
    switch (tab) {
      case 'expiring':
        if (expiring.isError) return <ErrorState className={STATE_CLASS} compact error={expiring.error} onRetry={() => void expiring.refetch()} />;
        if (!expiringRows.length) return <EmptyState className={STATE_CLASS} compact title={t('adminMembers.dashboard.queue.empty.expiringTitle')} description={t('adminMembers.dashboard.queue.empty.expiringDescription')} />;
        return (
          <ul className="space-y-2">
            {expiringRows.map((m) => (
              <li key={m.id} className={cn(ROW_CLASS, 'flex items-center overflow-hidden')}>
                <ListItem
                  className="min-w-0 flex-1"
                  leading={<RowIcon tab={tab} />}
                  to={`/admin/members/${m.id}`}
                  title={m.full_name}
                  subtitle={<span className="tabular">{m.member_code} · {m.plan_name ?? t('adminMembers.common.noPlan')} · {t('adminMembers.common.endsOn', { date: formatDate(m.membership_end_date) })}</span>}
                  trailing={<span className="text-xs font-semibold tabular text-warn-fg">{relativeDaysLabel(m.days_remaining)}</span>}
                />
                {canWhatsapp && (
                  <WhatsappDmAction
                    phone={m.phone}
                    name={m.full_name}
                    message={expiringRenewalMessage(m)}
                  />
                )}
              </li>
            ))}
          </ul>
        );
      case 'overdue':
        if (!data.overdue_members.length) return <EmptyState className={STATE_CLASS} compact title={t('adminMembers.dashboard.queue.empty.overdueTitle')} description={t('adminMembers.dashboard.queue.empty.overdueDescription')} />;
        return (
          <ul className="space-y-2">
            {data.overdue_members.map((m) => (
              <li key={`${m.member_id}-${m.end_date}`} className={cn(ROW_CLASS, 'flex items-center overflow-hidden')}>
                <ListItem
                  className="min-w-0 flex-1"
                  leading={<RowIcon tab={tab} />}
                  to={`/admin/members/${m.member_id}?tab=payments`}
                  title={m.member_name}
                  subtitle={<span className="tabular">{m.member_code} · {m.plan_name}</span>}
                  trailing={
                    <span className="block text-right">
                      <span className="block font-semibold tabular">{formatINR(m.outstanding_minor)}</span>
                      <span className="block text-xs tabular text-danger-fg">{t('adminMembers.dashboard.queue.daysOverdue', { count: m.days_overdue })}</span>
                    </span>
                  }
                />
                {canWhatsapp && (
                  <WhatsappDmAction
                    phone={m.phone}
                    name={m.member_name}
                    message={overdueRenewalMessage(m)}
                  />
                )}
              </li>
            ))}
          </ul>
        );
      case 'failed':
        if (!data.failed_notifications.length) return <EmptyState className={STATE_CLASS} compact icon={<BellOff />} title={t('adminMembers.dashboard.queue.empty.failedTitle')} description={t('adminMembers.dashboard.queue.empty.failedDescription')} />;
        return (
          <ul className="space-y-2">
            {data.failed_notifications.map((n) => (
              <li key={n.id}>
                <ListItem
                  className={ROW_CLASS}
                  leading={<RowIcon tab={tab} />}
                  to={n.member_id ? `/admin/members/${n.member_id}?tab=notifications` : '/admin/notifications'}
                  title={n.member_name ?? n.member_code ?? t('adminMembers.common.member')}
                  subtitle={<span>{categoryLabel(language, n.category)} · {n.channel === 'whatsapp' ? 'WhatsApp' : t('adminMembers.common.email')} · {formatDate(n.scheduled_at)}</span>}
                  trailing={<StatusChip status={n.status} kind="reminder" />}
                />
              </li>
            ))}
          </ul>
        );
      case 'review': {
        if (reviewQueue.isError) return <ErrorState className={STATE_CLASS} compact error={reviewQueue.error} onRetry={() => void reviewQueue.refetch()} />;
        const reviewRows = reviewQueue.data ?? [];
        if (!reviewRows.length) return <EmptyState className={STATE_CLASS} compact icon={<ShieldCheck />} title={t('adminMembers.dashboard.queue.empty.reviewTitle')} description={t('adminMembers.dashboard.queue.empty.reviewDescription')} />;
        return (
          <ul className="space-y-2">
            {reviewRows.slice(0, 8).map((p) => (
              <li key={p.id}>
                <ListItem
                  className={ROW_CLASS}
                  leading={<RowIcon tab={tab} />}
                  to={p.member_id ? `/admin/members/${p.member_id}?tab=payments` : '/admin/payments?review=under_review'}
                  title={p.member_name ?? p.member_code ?? t('adminMembers.common.member')}
                  subtitle={<span className="tabular">{p.receipt_no ?? ''} · {formatDate(p.received_at)} · {t('adminMembers.dashboard.queue.balance', { amount: formatINR(p.invoice_balance_minor) })}</span>}
                  trailing={
                    <span className="flex flex-col items-end gap-1">
                      <span className="font-semibold tabular">{formatINR(p.amount_minor)}</span>
                      <StatusChip status={p.review_kind} kind="payment" />
                    </span>
                  }
                />
              </li>
            ))}
          </ul>
        );
      }
      case 'privacy': {
        if (privacyQueue.isError) return <ErrorState className={STATE_CLASS} compact error={privacyQueue.error} onRetry={() => void privacyQueue.refetch()} />;
        const privacyRows = privacyQueue.data ?? [];
        if (!privacyRows.length) return <EmptyState className={STATE_CLASS} compact icon={<ShieldCheck />} title={t('adminMembers.dashboard.queue.empty.privacyTitle')} description={t('adminMembers.dashboard.queue.empty.privacyDescription')} />;
        return (
          <ul className="space-y-2">
            {privacyRows.slice(0, 8).map((r) => (
              <li key={r.id}>
                <ListItem
                  className={ROW_CLASS}
                  leading={<RowIcon tab={tab} />}
                  to={r.member_id ? `/admin/privacy-requests?member=${r.member_id}` : '/admin/privacy-requests'}
                  title={r.member_name ?? r.member_code ?? t('adminMembers.common.member')}
                  subtitle={<span className="tabular">{t(PRIVACY_TYPE_KEY[r.request_type])} · {t('adminMembers.dashboard.queue.respondBy', { date: formatDate(r.due_by) })}</span>}
                  trailing={
                    r.due_by < today
                      ? <StatusChip status="overdue" kind="generic" label={t('adminMembers.dashboard.queue.pastDue')} tone="danger" />
                      : <StatusChip status={r.status} kind="generic" />
                  }
                />
              </li>
            ))}
          </ul>
        );
      }
      case 'followups':
        if (!data.pending_follow_ups.length) return <EmptyState className={STATE_CLASS} compact icon={<ListTodo />} title={t('adminMembers.dashboard.queue.empty.followupsTitle')} />;
        return (
          <ul className="space-y-2">
            {data.pending_follow_ups.map((task) => (
              <li key={task.id}>
                <ListItem
                  className={ROW_CLASS}
                  leading={<RowIcon tab={tab} />}
                  to={`/admin/members/${task.member_id}`}
                  title={task.title}
                  subtitle={<span className="tabular">{task.member_name ?? task.member_code ?? ''} · {t('adminMembers.dashboard.queue.dueOn', { date: formatDate(task.due_date) })}{task.assignee_name ? ` · ${task.assignee_name}` : ''}</span>}
                  trailing={<StatusChip status={task.status} kind="task" />}
                />
              </li>
            ))}
          </ul>
        );
      case 'attendance':
        if (!data.attendance_exceptions.length) return <EmptyState className={STATE_CLASS} compact icon={<ClipboardList />} title={t('adminMembers.dashboard.queue.empty.attendanceTitle')} description={t('adminMembers.dashboard.queue.empty.attendanceDescription')} />;
        return (
          <ul className="space-y-2">
            {data.attendance_exceptions.map((r) => (
              <li key={r.id}>
                <ListItem
                  className={ROW_CLASS}
                  leading={<RowIcon tab={tab} />}
                  to={`/admin/attendance?date=${r.attendance_date}`}
                  title={r.staff_name ?? r.staff_code ?? t('adminMembers.common.staff')}
                  subtitle={<span className="tabular">{formatDate(r.attendance_date)} · {r.check_in_at && !r.check_out_at ? t('adminMembers.dashboard.queue.missingCheckout') : t('adminMembers.dashboard.queue.correctedEntry')}</span>}
                  trailing={<StatusChip status={r.status} kind="attendance" />}
                />
              </li>
            ))}
          </ul>
        );
      default:
        return null;
    }
  }

  return (
    <section className={className} aria-labelledby="priority-queue-title">
      <SectionTitle id="priority-queue-title" className="mb-1" action={<SectionLink to={current.to}>{current.label}</SectionLink>}>
        {t('adminMembers.dashboard.queue.title')}
      </SectionTitle>
      <p className="text-sm text-muted">{t('adminMembers.dashboard.queue.description')}</p>
      <Tabs label={t('adminMembers.dashboard.queue.tabsLabel')} value={tab} onValueChange={setTab} items={items} className="-mx-1 mt-3" />
      <div role="tabpanel" aria-label={items.find((i) => i.value === tab)?.label} className="mt-3 min-h-[16rem]">
        {body()}
      </div>
    </section>
  );
}

/** Row frame for the priority queue (member ListRow look: separate dark rounded rows). */
const ROW_CLASS = 'rounded-2xl border border-line bg-surface';
const STATE_CLASS = 'rounded-card border border-line bg-surface';

const TAB_ICON: Record<string, React.ReactNode> = {
  expiring: <Hourglass />,
  overdue: <IndianRupee />,
  review: <ShieldAlert />,
  failed: <MailWarning />,
  privacy: <ShieldCheck />,
  followups: <ListTodo />,
  attendance: <ClipboardList />,
};

/** Rounded leading icon tile (decorative): the tab's icon in brand yellow. */
function RowIcon({ tab }: { tab: string }) {
  return (
    <span aria-hidden className="flex size-11 items-center justify-center rounded-2xl bg-surface-raised text-brand [&>svg]:size-5">
      {TAB_ICON[tab] ?? <ListTodo />}
    </span>
  );
}

function expiringRenewalMessage(m: MemberListItem): string {
  const renewUrl = `${GYM_FACTS.siteUrl}/member/buy`;
  if (m.plan_name && m.membership_end_date) {
    return `Hi ${m.full_name}, your ${m.plan_name} membership at ${GYM_FACTS.name} (${m.member_code}) is ending on ${formatDate(m.membership_end_date)}. Please renew soon to continue your workouts without interruption!\n\nRenew here: ${renewUrl}`;
  }
  return `Hi ${m.full_name}, your membership at ${GYM_FACTS.name} (${m.member_code}) is expiring soon. Please renew soon to continue your workouts!\n\nRenew here: ${renewUrl}`;
}

function overdueRenewalMessage(m: DashboardData['overdue_members'][number]): string {
  const days = m.days_overdue === 1 ? '1 day' : `${m.days_overdue} days`;
  const membershipUrl = `${GYM_FACTS.siteUrl}/member/membership`;
  return `Hi ${m.member_name}, a fee balance of ${formatINR(m.outstanding_minor)} for your ${m.plan_name} plan at ${GYM_FACTS.name} (${m.member_code}) is overdue by ${days}. Please clear the dues or renew at your earliest convenience.\n\nUpdate or renew here: ${membershipUrl}`;
}

/** Direct click-to-chat WhatsApp icon link opening the gym's own WhatsApp via wa.me. */
function WhatsappDmAction({ phone, name, message }: { phone: string | null | undefined; name: string; message: string }) {
  const t = useT();
  const link = buildWhatsappLink(phone, message);
  if (!link) return null;
  const label = t('adminMembers.dashboard.queue.whatsappDm', { name });
  return (
    <a
      href={link.url}
      target="_blank"
      rel="noopener noreferrer"
      aria-label={label}
      title={label}
      onClick={(e) => handleWhatsappLinkClick(e, link.url)}
      className={cn(
        buttonStyles({ variant: 'ghost', size: 'sm' }),
        'mr-2.5 size-10 shrink-0 rounded-full p-0 text-glow-mint hover:bg-mint/15 hover:text-glow-mint',
      )}
    >
      <MessageCircle aria-hidden className="size-[18px]" />
    </a>
  );
}

/* ------------------------------------------------------------------ */

function CollectionOverview({ data, loading, className }: { data: DashboardData | undefined; loading: boolean; className?: string }) {
  const t = useT();
  const [period, setPeriod] = useState<Period>('6');
  const rows = useMemo(() => {
    const trend = data?.collection_trend ?? [];
    return trend.slice(-Number(period)).map((row) => ({
      label: row.label,
      collected: row.collected_minor / 100,
      outstanding: row.outstanding_minor / 100,
      collected_minor: row.collected_minor,
      outstanding_minor: row.outstanding_minor,
    }));
  }, [data, period]);
  const totalCollected = rows.reduce((sum, r) => sum + r.collected_minor, 0);
  const totalOutstanding = rows.reduce((sum, r) => sum + r.outstanding_minor, 0);

  return (
    <Card as="section" className={className} aria-labelledby="collection-title">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 id="collection-title" className="font-display text-[1.25rem] font-medium leading-tight text-fg">{t('adminMembers.dashboard.collection.title')}</h2>
          <p className="mt-1 text-sm text-muted">{t('adminMembers.dashboard.collection.description')}</p>
        </div>
        <div role="radiogroup" aria-label={t('adminMembers.dashboard.collection.period')} className="flex gap-1 rounded-full bg-surface-sunken p-1">
          {PERIOD_OPTIONS.map((option) => (
            <button
              key={option.value}
              type="button"
              role="radio"
              aria-checked={period === option.value}
              onClick={() => setPeriod(option.value)}
              className={`focus-ring min-h-11 rounded-full px-3 text-xs font-semibold ${period === option.value ? 'bg-brand text-ink' : 'text-muted hover:text-fg'}`}
            >
              {t(option.labelKey)}
            </button>
          ))}
        </div>
      </div>

      {/* Links can't be <dl> children (axe definition-list), so the label/value pairs are plain blocks. */}
      <div className="mt-4 grid grid-cols-2 gap-3">
        <Link to="/admin/reports?type=fee_collection" className="focus-ring rounded-2xl bg-surface-raised p-3 transition-colors hover:bg-mint/15">
          <span className="flex items-center gap-1.5 text-xs font-medium text-muted"><span aria-hidden className="size-2 rounded-full bg-mint" />{t('adminMembers.dashboard.collection.collected')}</span>
          <span className="mt-1 block font-display text-xl font-semibold tabular">{loading ? '—' : formatINR(totalCollected)}</span>
        </Link>
        <Link to="/admin/reports?type=outstanding_fees" className="focus-ring rounded-2xl bg-surface-raised p-3 transition-colors hover:bg-danger/15">
          <span className="flex items-center gap-1.5 text-xs font-medium text-muted"><span aria-hidden className="size-2 rounded-full bg-[#FF8A75]" />{t('adminMembers.dashboard.collection.unpaidOfBilled')}</span>
          <span className="mt-1 block font-display text-xl font-semibold tabular">{loading ? '—' : formatINR(totalOutstanding)}</span>
        </Link>
      </div>

      <div className="mt-4 h-60" aria-hidden={loading}>
        {loading ? (
          <Skeleton className="h-full" rounded="card" />
        ) : rows.length === 0 ? (
          <EmptyState compact title={t('adminMembers.dashboard.collection.emptyTitle')} description={t('adminMembers.dashboard.collection.emptyDescription')} />
        ) : (
          <figure className="h-full" aria-label={t('adminMembers.dashboard.collection.chartLabel', { period: t(PERIOD_OPTIONS.find((p) => p.value === period)?.labelKey ?? 'adminMembers.dashboard.collection.last6').toLowerCase() })}>
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={rows} margin={{ top: 8, right: 4, left: 4, bottom: 0 }}>
                <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#343434" />
                <XAxis dataKey="label" tickLine={false} axisLine={false} fontSize={12} tick={{ fill: '#AAB1B0' }} />
                <YAxis tickLine={false} axisLine={false} fontSize={12} width={56} tick={{ fill: '#AAB1B0' }} tickFormatter={(v: number) => formatINR(v * 100, { compact: true })} />
                <Tooltip
                  formatter={(value) => formatINR(Number(value) * 100)}
                  cursor={{ fill: '#FFFFFF', fillOpacity: 0.05 }}
                  contentStyle={{ background: '#282828', border: '1px solid #343434', borderRadius: 16, color: '#F5F6F3' }}
                  labelStyle={{ color: '#F5F6F3', fontWeight: 600 }}
                />
                <Legend wrapperStyle={{ fontSize: 12, color: '#AAB1B0' }} />
                <Bar dataKey="collected" name={t('adminMembers.dashboard.collection.collected')} fill="#ABD4BF" radius={[999, 999, 999, 999]} maxBarSize={14} />
                <Bar dataKey="outstanding" name={t('adminMembers.dashboard.collection.unpaid')} fill="#FF8A75" radius={[999, 999, 999, 999]} maxBarSize={14} />
              </BarChart>
            </ResponsiveContainer>
            {/* Text alternative for screen readers */}
            <table className="sr-only">
              <caption>{t('adminMembers.dashboard.collection.caption')}</caption>
              <thead><tr><th>{t('adminMembers.dashboard.collection.month')}</th><th>{t('adminMembers.dashboard.collection.collected')}</th><th>{t('adminMembers.dashboard.collection.unpaid')}</th></tr></thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.label}><td>{r.label}</td><td>{formatINR(r.collected_minor)}</td><td>{formatINR(r.outstanding_minor)}</td></tr>
                ))}
              </tbody>
            </table>
          </figure>
        )}
      </div>
    </Card>
  );
}
