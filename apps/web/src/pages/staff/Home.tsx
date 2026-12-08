import { useMemo, useState } from 'react';
import type React from 'react';
import { useNavigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { AlertTriangle, CalendarClock, CalendarDays, ClipboardList, Info, ListChecks, Search, Users } from 'lucide-react';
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
import { useT } from '@/lib/i18n';
import { AttendanceHeroCard, OPEN_TASK_STATUSES, firstName, staffKeys, taskTypeLabel, todayLine, useAttendanceHistory } from './shared';

export default function StaffHome() {
  const t = useT();
  const { user, avatarUrl } = useAuth();
  const navigate = useNavigate();
  const [term, setTerm] = useState('');
  const tasksQuery = useQuery({ queryKey: staffKeys.tasks, queryFn: () => api.tasks.list({ status: 'all' }) });
  const history = useAttendanceHistory();
  const today = gymToday();

  const openTasks = useMemo(
    () => (tasksQuery.data ?? []).filter((task) => OPEN_TASK_STATUSES.includes(task.status)).sort((a, b) => a.due_date.localeCompare(b.due_date)),
    [tasksQuery.data],
  );
  const overdue = openTasks.filter((task) => task.due_date < today).length;
  const dueToday = openTasks.filter((task) => task.due_date === today).length;
  const missedCheckouts = (history.data ?? []).filter((r) => r.check_in_at && !r.check_out_at && r.attendance_date < today);

  const notices: Array<{ id: string; tone: 'warn' | 'info' | 'danger'; title: string; body: string; icon: React.ReactNode; to?: string; cta?: string }> = [];
  if (missedCheckouts.length > 0) {
    notices.push({
      id: 'missed-checkout',
      tone: 'warn',
      title: t('staff.home.missedTitle'),
      body: t('staff.home.missedBody', { date: formatDate(missedCheckouts[0]!.attendance_date) }),
      icon: <AlertTriangle className="text-warn-fg" />,
      to: '/staff/attendance',
      cta: t('staff.home.view'),
    });
  }
  if (overdue > 0) {
    notices.push({
      id: 'overdue',
      tone: 'danger',
      title: t('staff.home.overdueTitle', { count: overdue }),
      body: t('staff.home.overdueBody'),
      icon: <CalendarClock className="text-danger-fg" />,
      to: '/staff/tasks',
      cta: t('staff.home.open'),
    });
  }
  notices.push({
    id: 'access-policy',
    tone: 'info',
    title: t('staff.home.accessTitle'),
    body: t('staff.home.accessBody'),
    icon: <Info className="text-info-fg" />,
  });

  const submitSearch = (e: React.FormEvent) => {
    e.preventDefault();
    const q = term.trim();
    navigate(q ? `/staff/members?q=${encodeURIComponent(q)}` : '/staff/members');
  };

  return (
    <div className="space-y-6">
      <GreetingHeader name={firstName(user?.display_name)} subtitle={todayLine()} right={<Avatar name={user?.display_name} src={avatarUrl} size="lg" />} />

      {/* lg+: attendance, search and shortcuts on the left; follow-ups and notices on the right. */}
      <div className="space-y-6 lg:grid lg:grid-cols-2 lg:items-start lg:gap-6 lg:space-y-0">
      <div className="min-w-0 space-y-6">
      <AttendanceHeroCard />

      <section aria-labelledby="quick-search-title">
        <h2 id="quick-search-title" className="sr-only">
          {t('staff.home.quickSearch')}
        </h2>
        <form role="search" onSubmit={submitSearch} className="flex gap-2">
          <SearchInput
            className="flex-1"
            value={term}
            onChange={setTerm}
            label={t('staff.home.searchLabel')}
            placeholder={t('staff.home.searchPlaceholder')}
          />
          <Button type="submit" variant="secondary" aria-label={t('staff.home.findMembers')} leftIcon={<Search aria-hidden className="size-4" />}>
            {t('staff.home.find')}
          </Button>
        </form>
      </section>

      <div className="grid grid-cols-[repeat(auto-fit,minmax(6.5rem,1fr))] gap-3">
        <QuickAction to="/staff/members" icon={<Users />} label={t('staff.home.quickMembers')} tone="info" />
        <QuickAction to="/staff/tasks" icon={<ListChecks />} label={t('staff.home.quickTasks')} tone="positive" />
        <QuickAction to="/staff/attendance" icon={<ClipboardList />} label={t('staff.home.quickHistory')} />
        <QuickAction to="/staff/timetable" icon={<CalendarDays />} label={t('staff.home.quickTimetable')} tone="accent" />
      </div>
      <StaffUpiLink />
      <WhatsappQueueMetric to="/staff/whatsapp" />
      </div>
      <div className="min-w-0 space-y-6">

      <section aria-labelledby="tasks-title">
        <SectionHeader
          title={<span id="tasks-title">{t('staff.home.followUps')}</span>}
          description={
            tasksQuery.isSuccess ? (
              <span className="tabular">{t('staff.home.followUpsSummary', { open: openTasks.length, today: dueToday })}</span>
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
          <EmptyState compact title={t('staff.home.noFollowUps')} description={t('staff.home.noFollowUpsBody')} icon={<ListChecks />} />
        ) : (
          <Card padding="none" className="overflow-hidden rounded-3xl">
            <ul className="divide-y divide-line">
              {openTasks.slice(0, 4).map((task) => {
                const days = daysUntil(task.due_date, today);
                return (
                  <li key={task.id}>
                    <ListItem
                      to="/staff/tasks"
                      leading={
                        <IconBubble tone={days !== null && days < 0 ? 'danger' : task.status === 'escalated' ? 'accent' : 'info'}>
                          <CalendarClock />
                        </IconBubble>
                      }
                      title={task.member_name ?? task.title}
                      subtitle={
                        <span className="flex items-center gap-1.5">
                          <Chip tone="neutral">{taskTypeLabel(task.task_type)}</Chip>
                          <span className={days !== null && days < 0 ? 'font-semibold text-danger-fg' : ''}>{relativeDaysLabel(days)}</span>
                        </span>
                      }
                      trailing={<StatusChip status={task.status} kind="task" />}
                    />
                  </li>
                );
              })}
            </ul>
          </Card>
        )}
      </section>

      <section aria-labelledby="notices-title" className="space-y-2">
        <SectionHeader title={<span id="notices-title">{t('staff.home.notices')}</span>} />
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
