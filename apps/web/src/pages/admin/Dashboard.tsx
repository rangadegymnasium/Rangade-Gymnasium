import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery, type UseQueryResult } from '@tanstack/react-query';
import {
  AlertTriangle,
  BellOff,
  CalendarCheck,
  ClipboardList,
  Download,
  FileText,
  Hourglass,
  IndianRupee,
  ListTodo,
  MailWarning,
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
import {
  Card,
  EmptyState,
  ErrorState,
  ListItem,
  MetricCard,
  PageHeader,
  QuickAction,
  Skeleton,
  StatusChip,
  Tabs,
  buttonStyles,
} from '@/components/ui';
import type { DashboardData, MemberListItem, Paged, PaymentReviewItem, PrivacyRequest } from '@/types/domain';
import { PRIVACY_TYPE_LABEL } from './members/shared';
import { UpiPendingTile } from './upi/UpiPendingTile';
import { WhatsappQueueMetric } from '@/components/whatsapp/queue-summary';

type Period = '3' | '6';

const PERIOD_OPTIONS: Array<{ value: Period; label: string }> = [
  { value: '3', label: 'Last 3 months' },
  { value: '6', label: 'Last 6 months' },
];

const CATEGORY_LABEL: Record<string, string> = {
  welcome: 'Welcome',
  membership_due_4d: 'Due in 4 days',
  membership_due_3d: 'Due in 3 days',
  membership_due_date: 'Due today',
  membership_overdue: 'Overdue',
  membership_expired: 'Expired',
  membership_rejoin_7d: 'Rejoin (7 days)',
  membership_rejoin_final: 'Rejoin (final)',
  payment_receipt: 'Payment receipt',
  invoice_ready: 'Invoice ready',
  renewal_confirmed: 'Renewal confirmed',
  renewal_request: 'Renewal request',
};

export default function AdminDashboard() {
  const { user } = useAuth();
  const canExport = Boolean(user?.permissions.export_reports);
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

  const t = dashboard.data?.totals;
  const loading = dashboard.isPending;

  return (
    <div>
      <PageHeader
        title="Dashboard"
        description={`Today’s gym position · ${formatDate(today, 'EEEE, dd MMM yyyy')}`}
        actions={
          <Link to="/admin/members/new" className={buttonStyles({ variant: 'primary' })}>
            <UserPlus aria-hidden className="size-4" /> Register member
          </Link>
        }
      />

      {dashboard.isError ? (
        <ErrorState title="Couldn’t load the dashboard" error={dashboard.error} onRetry={() => void dashboard.refetch()} retrying={dashboard.isRefetching} />
      ) : (
        <>
          <section aria-label="Summary">
            <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
              <MetricCard label="Active members" value={t?.active_members ?? 0} icon={<Users />} tone="positive" hint={t ? `${t.total_members} total on register` : undefined} to="/admin/members?status=active" linkLabel="View members" loading={loading} />
              <MetricCard label="Expiring soon" value={t?.expiring_memberships ?? 0} icon={<Hourglass />} tone="warn" to="/admin/members?membership=expiring&sort=expiry" linkLabel="View list" loading={loading} />
              <MetricCard label="Expired" value={t?.expired_memberships ?? 0} icon={<TimerOff />} tone="danger" to="/admin/members?membership=expired&sort=expiry" linkLabel="View list" loading={loading} />
              <MetricCard label="Fees due" value={formatINR(t?.fees_due_minor ?? 0)} icon={<IndianRupee />} tone="warn" hint="On current memberships" to="/admin/members?has_outstanding=1&membership=active&sort=outstanding" linkLabel="View dues" loading={loading} />
              <MetricCard label="Collected this month" value={formatINR(t?.collected_this_month_minor ?? 0)} icon={<Wallet />} tone="positive" to={`/admin/payments?from=${thisMonth.from}&to=${thisMonth.to}`} linkLabel="View payments" loading={loading} />
              <MetricCard label="Outstanding" value={formatINR(t?.outstanding_minor ?? 0)} icon={<AlertTriangle />} tone="danger" hint="Unpaid invoice balances" to="/admin/members?has_outstanding=1&sort=outstanding" linkLabel="View balances" loading={loading} />
              <MetricCard label="Staff present today" value={t ? `${t.staff_present_today}/${t.staff_total}` : '0/0'} icon={<UserCheck />} tone="info" to={`/admin/attendance?date=${today}`} linkLabel="View attendance" loading={loading} />
              <MetricCard label="New registrations" value={t?.new_registrations_this_month ?? 0} icon={<UserPlus />} tone="accent" hint="This month" to={`/admin/members?joined_from=${monthStart}&sort=newest`} linkLabel="View members" loading={loading} />
            </div>
          </section>

          <section aria-label="Needs review" className="mt-3">
            <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-5">
              <MetricCard label="Payments under review" value={t?.payments_under_review ?? reviewQueue.data?.length ?? 0} icon={<ShieldAlert />} tone={(t?.payments_under_review ?? 0) > 0 ? 'danger' : 'default'} hint="Disputed or reversed payments" to="/admin/payments?review=under_review" linkLabel="Review payments" loading={loading} />
              <MetricCard label="Open privacy requests" value={t?.open_privacy_requests ?? privacyQueue.data?.length ?? 0} icon={<ShieldCheck />} tone={(t?.open_privacy_requests ?? 0) > 0 ? 'warn' : 'default'} hint="Respond within 30 days" to="/admin/privacy-requests?status=pending" linkLabel="View requests" loading={loading} />
              <MetricCard label="Failed reminders" value={t?.failed_notifications ?? dashboard.data?.failed_notifications.length ?? 0} icon={<MailWarning />} tone={(t?.failed_notifications ?? 0) > 0 ? 'danger' : 'default'} hint="Could not be delivered" to="/admin/notifications?status=failed" linkLabel="Open message log" loading={loading} />
              <UpiPendingTile />
              <WhatsappQueueMetric to="/admin/whatsapp" />
            </div>
          </section>

          <div className="mt-6 grid grid-cols-1 gap-4 xl:grid-cols-5">
            <PriorityQueue className="xl:col-span-3" data={dashboard.data} loading={loading} expiring={expiring} reviewQueue={reviewQueue} privacyQueue={privacyQueue} />
            <CollectionOverview className="xl:col-span-2" data={dashboard.data} loading={loading} />
          </div>
        </>
      )}

      <section aria-labelledby="quick-actions" className="mt-6">
        <h2 id="quick-actions" className="mb-3 font-display text-lg font-semibold">Quick actions</h2>
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
          <QuickAction to="/admin/members/new" icon={<UserPlus />} label="Register member" tone="accent" />
          <QuickAction to="/admin/payments?action=record" icon={<Receipt />} label="Record payment" tone="positive" />
          <QuickAction to="/admin/memberships?action=new" icon={<FileText />} label="Create invoice" tone="info" />
          <QuickAction to="/admin/staff?action=new" icon={<Users />} label="Add staff" />
          <QuickAction to="/admin/attendance" icon={<CalendarCheck />} label="View attendance" />
          {canExport && <QuickAction to="/admin/reports" icon={<Download />} label="Export report" />}
        </div>
      </section>
    </div>
  );
}

/* ------------------------------------------------------------------ */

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
  const [tab, setTab] = useState('expiring');
  const expiringRows = expiring.data?.rows ?? [];
  const today = gymToday();

  const items = [
    { value: 'expiring', label: 'Expiring soon', count: expiring.data?.total },
    { value: 'overdue', label: 'Overdue fees', count: data?.overdue_members.length },
    { value: 'review', label: 'Payments under review', count: data?.totals.payments_under_review ?? reviewQueue.data?.length },
    { value: 'failed', label: 'Failed reminders', count: data?.totals.failed_notifications ?? data?.failed_notifications.length },
    { value: 'privacy', label: 'Privacy requests', count: data?.totals.open_privacy_requests ?? privacyQueue.data?.length },
    { value: 'followups', label: 'Renewal follow-ups', count: data?.pending_follow_ups.length },
    { value: 'attendance', label: 'Attendance exceptions', count: data?.attendance_exceptions.length },
  ];

  const seeAll: Record<string, { to: string; label: string }> = {
    expiring: { to: '/admin/members?membership=expiring&sort=expiry', label: 'All expiring members' },
    overdue: { to: '/admin/members?has_outstanding=1&sort=outstanding', label: 'All balances' },
    review: { to: '/admin/payments?review=under_review', label: 'All payments' },
    failed: { to: '/admin/notifications?status=failed', label: 'Reminder centre' },
    privacy: { to: '/admin/privacy-requests?status=pending', label: 'All privacy requests' },
    followups: { to: '/admin/memberships?tab=follow-ups', label: 'All follow-ups' },
    attendance: { to: '/admin/attendance?view=exceptions', label: 'Attendance' },
  };
  const current = seeAll[tab] ?? seeAll.expiring!;

  function body() {
    if (loading || (tab === 'expiring' && expiring.isPending) || (tab === 'review' && reviewQueue.isPending) || (tab === 'privacy' && privacyQueue.isPending)) {
      return (
        <div className="space-y-3 p-4" aria-hidden>
          {Array.from({ length: 4 }, (_, i) => <Skeleton key={i} className="h-10" />)}
        </div>
      );
    }
    if (!data) return null;
    switch (tab) {
      case 'expiring':
        if (expiring.isError) return <ErrorState compact error={expiring.error} onRetry={() => void expiring.refetch()} />;
        if (!expiringRows.length) return <EmptyState compact title="No memberships expiring soon" description="Members expiring within the reminder window will appear here." />;
        return (
          <ul className="divide-y divide-line">
            {expiringRows.map((m) => (
              <li key={m.id}>
                <ListItem
                  to={`/admin/members/${m.id}`}
                  title={m.full_name}
                  subtitle={<span className="tabular">{m.member_code} · {m.plan_name ?? 'No plan'} · ends {formatDate(m.membership_end_date)}</span>}
                  trailing={<span className="text-xs font-semibold tabular text-warn-fg">{relativeDaysLabel(m.days_remaining)}</span>}
                />
              </li>
            ))}
          </ul>
        );
      case 'overdue':
        if (!data.overdue_members.length) return <EmptyState compact title="No overdue fees" description="All invoices past their due date are settled." />;
        return (
          <ul className="divide-y divide-line">
            {data.overdue_members.map((m) => (
              <li key={`${m.member_id}-${m.end_date}`}>
                <ListItem
                  to={`/admin/members/${m.member_id}?tab=payments`}
                  title={m.member_name}
                  subtitle={<span className="tabular">{m.member_code} · {m.plan_name}</span>}
                  trailing={
                    <span className="block text-right">
                      <span className="block font-semibold tabular">{formatINR(m.outstanding_minor)}</span>
                      <span className="block text-xs tabular text-danger-fg">{m.days_overdue} days overdue</span>
                    </span>
                  }
                />
              </li>
            ))}
          </ul>
        );
      case 'failed':
        if (!data.failed_notifications.length) return <EmptyState compact icon={<BellOff />} title="No failed reminders" description="Reminders that could not be delivered will appear here for retry." />;
        return (
          <ul className="divide-y divide-line">
            {data.failed_notifications.map((n) => (
              <li key={n.id}>
                <ListItem
                  to={n.member_id ? `/admin/members/${n.member_id}?tab=notifications` : '/admin/notifications'}
                  title={n.member_name ?? n.member_code ?? 'Member'}
                  subtitle={<span>{CATEGORY_LABEL[n.category] ?? n.category} · {n.channel === 'whatsapp' ? 'WhatsApp' : 'Email'} · {formatDate(n.scheduled_at)}</span>}
                  trailing={<StatusChip status={n.status} kind="reminder" />}
                />
              </li>
            ))}
          </ul>
        );
      case 'review': {
        if (reviewQueue.isError) return <ErrorState compact error={reviewQueue.error} onRetry={() => void reviewQueue.refetch()} />;
        const reviewRows = reviewQueue.data ?? [];
        if (!reviewRows.length) return <EmptyState compact icon={<ShieldCheck />} title="No payments under review" description="Disputed payments and reversals that left a balance will appear here." />;
        return (
          <ul className="divide-y divide-line">
            {reviewRows.slice(0, 8).map((p) => (
              <li key={p.id}>
                <ListItem
                  to={p.member_id ? `/admin/members/${p.member_id}?tab=payments` : '/admin/payments?review=under_review'}
                  title={p.member_name ?? p.member_code ?? 'Member'}
                  subtitle={<span className="tabular">{p.receipt_no ?? ''} · {formatDate(p.received_at)} · balance {formatINR(p.invoice_balance_minor)}</span>}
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
        if (privacyQueue.isError) return <ErrorState compact error={privacyQueue.error} onRetry={() => void privacyQueue.refetch()} />;
        const privacyRows = privacyQueue.data ?? [];
        if (!privacyRows.length) return <EmptyState compact icon={<ShieldCheck />} title="No open privacy requests" description="Correction, deletion and consent requests from members will appear here." />;
        return (
          <ul className="divide-y divide-line">
            {privacyRows.slice(0, 8).map((r) => (
              <li key={r.id}>
                <ListItem
                  to={r.member_id ? `/admin/privacy-requests?member=${r.member_id}` : '/admin/privacy-requests'}
                  title={r.member_name ?? r.member_code ?? 'Member'}
                  subtitle={<span className="tabular">{PRIVACY_TYPE_LABEL[r.request_type]} · respond by {formatDate(r.due_by)}</span>}
                  trailing={
                    r.due_by < today
                      ? <StatusChip status="overdue" kind="generic" label="Past due" tone="danger" />
                      : <StatusChip status={r.status} kind="generic" />
                  }
                />
              </li>
            ))}
          </ul>
        );
      }
      case 'followups':
        if (!data.pending_follow_ups.length) return <EmptyState compact icon={<ListTodo />} title="No pending follow-ups" />;
        return (
          <ul className="divide-y divide-line">
            {data.pending_follow_ups.map((task) => (
              <li key={task.id}>
                <ListItem
                  to={`/admin/members/${task.member_id}`}
                  title={task.title}
                  subtitle={<span className="tabular">{task.member_name ?? task.member_code ?? ''} · due {formatDate(task.due_date)}{task.assignee_name ? ` · ${task.assignee_name}` : ''}</span>}
                  trailing={<StatusChip status={task.status} kind="task" />}
                />
              </li>
            ))}
          </ul>
        );
      case 'attendance':
        if (!data.attendance_exceptions.length) return <EmptyState compact icon={<ClipboardList />} title="No attendance exceptions" description="Missed check-outs and corrections will appear here." />;
        return (
          <ul className="divide-y divide-line">
            {data.attendance_exceptions.map((r) => (
              <li key={r.id}>
                <ListItem
                  to={`/admin/attendance?date=${r.attendance_date}`}
                  title={r.staff_name ?? r.staff_code ?? 'Staff'}
                  subtitle={<span className="tabular">{formatDate(r.attendance_date)} · {r.check_in_at && !r.check_out_at ? 'Missing check-out' : 'Corrected entry'}</span>}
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
    <Card padding="none" as="section" className={className} aria-labelledby="priority-queue-title">
      <div className="flex items-end justify-between gap-3 px-4 pt-4 sm:px-5">
        <div>
          <h2 id="priority-queue-title" className="font-display text-lg font-semibold">Priority queue</h2>
          <p className="text-sm text-muted">Items that need attention today.</p>
        </div>
        <Link to={current.to} className="focus-ring inline-flex min-h-11 shrink-0 items-center rounded text-sm font-semibold text-info-fg hover:underline">
          {current.label}
        </Link>
      </div>
      <Tabs label="Priority queue categories" value={tab} onValueChange={setTab} items={items} className="mt-2" listClassName="px-3 sm:px-4" />
      <div role="tabpanel" aria-label={items.find((i) => i.value === tab)?.label} className="min-h-[16rem]">
        {body()}
      </div>
    </Card>
  );
}

/* ------------------------------------------------------------------ */

function CollectionOverview({ data, loading, className }: { data: DashboardData | undefined; loading: boolean; className?: string }) {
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
          <h2 id="collection-title" className="font-display text-lg font-semibold">Collection overview</h2>
          <p className="text-sm text-muted">Fees collected and left unpaid by month.</p>
        </div>
        <div role="radiogroup" aria-label="Period" className="flex gap-1 rounded-full bg-surface-sunken p-1">
          {PERIOD_OPTIONS.map((option) => (
            <button
              key={option.value}
              type="button"
              role="radio"
              aria-checked={period === option.value}
              onClick={() => setPeriod(option.value)}
              className={`focus-ring min-h-11 rounded-full px-3 text-xs font-semibold ${period === option.value ? 'bg-brand text-ink' : 'text-muted hover:text-fg'}`}
            >
              {option.label}
            </button>
          ))}
        </div>
      </div>

      {/* Links can't be <dl> children (axe definition-list), so the label/value pairs are plain blocks. */}
      <div className="mt-4 grid grid-cols-2 gap-3">
        <Link to="/admin/reports?type=fee_collection" className="focus-ring rounded-2xl bg-mint/15 p-3 hover:bg-mint/25">
          <span className="block text-xs font-medium text-muted">Collected</span>
          <span className="block font-display text-xl font-bold tabular">{loading ? '—' : formatINR(totalCollected)}</span>
        </Link>
        <Link to="/admin/reports?type=outstanding_fees" className="focus-ring rounded-2xl bg-danger/10 p-3 hover:bg-danger/15">
          <span className="block text-xs font-medium text-muted">Unpaid of billed</span>
          <span className="block font-display text-xl font-bold tabular">{loading ? '—' : formatINR(totalOutstanding)}</span>
        </Link>
      </div>

      <div className="mt-4 h-60" aria-hidden={loading}>
        {loading ? (
          <Skeleton className="h-full" rounded="card" />
        ) : rows.length === 0 ? (
          <EmptyState compact title="No collections yet" description="Payments recorded will appear here month by month." />
        ) : (
          <figure className="h-full" aria-label={`Bar chart of collected and unpaid amounts for ${PERIOD_OPTIONS.find((p) => p.value === period)?.label.toLowerCase()}`}>
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={rows} margin={{ top: 8, right: 4, left: 4, bottom: 0 }}>
                <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="currentColor" className="text-line" strokeOpacity={0.6} />
                <XAxis dataKey="label" tickLine={false} axisLine={false} fontSize={12} />
                <YAxis tickLine={false} axisLine={false} fontSize={12} width={56} tickFormatter={(v: number) => formatINR(v * 100, { compact: true })} />
                <Tooltip formatter={(value) => formatINR(Number(value) * 100)} cursor={{ fillOpacity: 0.08 }} />
                <Legend wrapperStyle={{ fontSize: 12 }} />
                <Bar dataKey="collected" name="Collected" fill="#6FAF8F" radius={[6, 6, 0, 0]} />
                <Bar dataKey="outstanding" name="Unpaid" fill="#E4634C" radius={[6, 6, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
            {/* Text alternative for screen readers */}
            <table className="sr-only">
              <caption>Monthly collections</caption>
              <thead><tr><th>Month</th><th>Collected</th><th>Unpaid</th></tr></thead>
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
