import { useMemo, useState } from 'react';
import type React from 'react';
import { useNavigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { AlertTriangle, CalendarClock, ClipboardList, Info, ListChecks, Search, Users } from 'lucide-react';
import { api } from '@/lib/api/client';
import { useAuth } from '@/app/auth-context';
import { formatDate, gymToday, daysUntil, relativeDaysLabel } from '@/lib/dates';
import {
  Avatar,
  Button,
  Card,
  Chip,
  EmptyState,
  ErrorState,
  GreetingHeader,
  IconBubble,
  ListItem,
  Notice,
  QuickAction,
  SearchInput,
  SectionHeader,
  Skeleton,
  StatusChip,
} from '@/components/ui';
import { StaffUpiLink } from '@/components/upi/staff-upi-link';
import { WhatsappQueueMetric } from '@/components/whatsapp/queue-summary';
import { AttendanceHeroCard, OPEN_TASK_STATUSES, TASK_TYPE_LABEL, firstName, staffKeys, todayLine, useAttendanceHistory } from './shared';

export default function StaffHome() {
  const { user } = useAuth();
  const navigate = useNavigate();
  const [term, setTerm] = useState('');
  const tasksQuery = useQuery({ queryKey: staffKeys.tasks, queryFn: () => api.tasks.list({ status: 'all' }) });
  const history = useAttendanceHistory();
  const today = gymToday();

  const openTasks = useMemo(
    () => (tasksQuery.data ?? []).filter((t) => OPEN_TASK_STATUSES.includes(t.status)).sort((a, b) => a.due_date.localeCompare(b.due_date)),
    [tasksQuery.data],
  );
  const overdue = openTasks.filter((t) => t.due_date < today).length;
  const dueToday = openTasks.filter((t) => t.due_date === today).length;
  const missedCheckouts = (history.data ?? []).filter((r) => r.check_in_at && !r.check_out_at && r.attendance_date < today);

  const notices: Array<{ id: string; tone: 'warn' | 'info' | 'danger'; title: string; body: string; icon: React.ReactNode; to?: string; cta?: string }> = [];
  if (missedCheckouts.length > 0) {
    notices.push({
      id: 'missed-checkout',
      tone: 'warn',
      title: 'Missed check-out',
      body: `You didn’t check out on ${formatDate(missedCheckouts[0]!.attendance_date)}. Ask the admin to correct it; they will record a reason.`,
      icon: <AlertTriangle className="text-warn-fg" />,
      to: '/staff/attendance',
      cta: 'View',
    });
  }
  if (overdue > 0) {
    notices.push({
      id: 'overdue',
      tone: 'danger',
      title: overdue === 1 ? '1 follow-up is overdue' : `${overdue} follow-ups are overdue`,
      body: 'Complete, reschedule or escalate them so members are not missed.',
      icon: <CalendarClock className="text-danger-fg" />,
      to: '/staff/tasks',
      cta: 'Open',
    });
  }
  notices.push({
    id: 'access-policy',
    tone: 'info',
    title: 'Before granting gym access',
    body: 'Search the member and check the membership status chip. Expired or on-hold members follow the gym’s manual exception policy.',
    icon: <Info className="text-info-fg" />,
  });

  const submitSearch = (e: React.FormEvent) => {
    e.preventDefault();
    const q = term.trim();
    navigate(q ? `/staff/members?q=${encodeURIComponent(q)}` : '/staff/members');
  };

  return (
    <div className="space-y-6">
      <GreetingHeader name={firstName(user?.display_name)} subtitle={todayLine()} right={<Avatar name={user?.display_name} size="lg" />} />

      {/* lg+: attendance, search and shortcuts on the left; follow-ups and notices on the right. */}
      <div className="space-y-6 lg:grid lg:grid-cols-2 lg:items-start lg:gap-6 lg:space-y-0">
      <div className="min-w-0 space-y-6">
      <AttendanceHeroCard />

      <section aria-labelledby="quick-search-title">
        <h2 id="quick-search-title" className="sr-only">
          Quick member search
        </h2>
        <form role="search" onSubmit={submitSearch} className="flex gap-2">
          <SearchInput
            className="flex-1"
            value={term}
            onChange={setTerm}
            label="Search members"
            placeholder="Name, mobile or member ID"
          />
          <Button type="submit" variant="secondary" aria-label="Find members" leftIcon={<Search aria-hidden className="size-4" />}>
            Find
          </Button>
        </form>
      </section>

      <div className="grid grid-cols-[repeat(auto-fit,minmax(6.5rem,1fr))] gap-3">
        <QuickAction to="/staff/members" icon={<Users />} label="Members" tone="info" />
        <QuickAction to="/staff/tasks" icon={<ListChecks />} label="Tasks" tone="positive" />
        <QuickAction to="/staff/attendance" icon={<ClipboardList />} label="History" />
      </div>
      <StaffUpiLink />
      <WhatsappQueueMetric to="/staff/whatsapp" />
      </div>
      <div className="min-w-0 space-y-6">

      <section aria-labelledby="tasks-title">
        <SectionHeader
          title={<span id="tasks-title">My follow-ups</span>}
          description={
            tasksQuery.isSuccess ? (
              <span className="tabular">
                {openTasks.length} open · {dueToday} due today
              </span>
            ) : undefined
          }
          to="/staff/tasks"
        />
        {tasksQuery.isPending ? (
          <div className="space-y-2">
            {[0, 1, 2].map((i) => (
              <Skeleton key={i} rounded="card" className="h-16" />
            ))}
          </div>
        ) : tasksQuery.isError ? (
          <ErrorState compact error={tasksQuery.error} onRetry={() => void tasksQuery.refetch()} retrying={tasksQuery.isRefetching} />
        ) : openTasks.length === 0 ? (
          <EmptyState compact title="No follow-ups assigned" description="You’re all caught up. New tasks from the admin appear here." icon={<ListChecks />} />
        ) : (
          <Card padding="none" className="overflow-hidden rounded-3xl">
            <ul className="divide-y divide-line">
              {openTasks.slice(0, 4).map((t) => {
                const days = daysUntil(t.due_date, today);
                return (
                  <li key={t.id}>
                    <ListItem
                      to="/staff/tasks"
                      leading={
                        <IconBubble tone={days !== null && days < 0 ? 'danger' : t.status === 'escalated' ? 'accent' : 'info'}>
                          <CalendarClock />
                        </IconBubble>
                      }
                      title={t.member_name ?? t.title}
                      subtitle={
                        <span className="flex items-center gap-1.5">
                          <Chip tone="neutral">{TASK_TYPE_LABEL[t.task_type]}</Chip>
                          <span className={days !== null && days < 0 ? 'font-semibold text-danger-fg' : ''}>{relativeDaysLabel(days)}</span>
                        </span>
                      }
                      trailing={<StatusChip status={t.status} kind="task" />}
                    />
                  </li>
                );
              })}
            </ul>
          </Card>
        )}
      </section>

      <section aria-labelledby="notices-title" className="space-y-2">
        <SectionHeader title={<span id="notices-title">Notices</span>} />
        {notices.map((n) => (
          <Notice
            key={n.id}
            tone={n.tone}
            title={n.title}
            icon={n.icon}
            action={
              n.to ? (
                <Button size="sm" variant="ghost" onClick={() => navigate(n.to!)}>
                  {n.cta}
                </Button>
              ) : undefined
            }
          >
            {n.body}
          </Notice>
        ))}
      </section>
      </div>
      </div>
    </div>
  );
}
