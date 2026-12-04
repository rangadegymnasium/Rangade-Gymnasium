import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { BellOff, BellRing, CalendarClock, Mail, MessageCircle, Receipt, RefreshCcw, Settings2, Sparkles, TimerOff } from 'lucide-react';
import { formatDate, formatTime } from '@/lib/dates';
import { Chip, EmptyState, ErrorState, LoadingState, PageHeader, StatusChip, buttonStyles, cn } from '@/components/ui';
import type { NotificationOutboxItem } from '@/types/domain';
import { categoryGroup, categoryLabel, channelLabel, groupLabels, markNotificationsSeen, notificationLink, usePortalNotifications, usePortalSummary } from './shared';

type Filter = 'all' | ReturnType<typeof categoryGroup>;

const groupIcon = {
  due: CalendarClock,
  expiry: TimerOff,
  receipt: Receipt,
  renewal: RefreshCcw,
  service: Sparkles,
} as const;

const groupTone = {
  due: 'bg-brand/20 text-warn-fg',
  expiry: 'bg-danger/15 text-danger-fg',
  receipt: 'bg-mint/20 text-positive-fg',
  renewal: 'bg-teal/15 text-info-fg',
  service: 'bg-surface-raised text-fg',
} as const;

function when(n: NotificationOutboxItem) {
  return n.delivered_at ?? n.sent_at ?? n.scheduled_at;
}

export default function MemberNotifications() {
  const summary = usePortalSummary();
  const query = usePortalNotifications();
  const [filter, setFilter] = useState<Filter>('all');
  const memberId = summary.data?.member.id;

  // Opening the list marks everything up to now as seen (clears the bell badge).
  useEffect(() => {
    if (memberId && query.isSuccess) markNotificationsSeen(memberId);
  }, [memberId, query.isSuccess]);

  const visible = useMemo(() => {
    const now = new Date().toISOString();
    return (query.data ?? [])
      .filter((n) => n.status !== 'cancelled' && n.status !== 'suppressed' && when(n) <= now)
      .sort((a, b) => when(b).localeCompare(when(a)));
  }, [query.data]);
  const filtered = filter === 'all' ? visible : visible.filter((n) => categoryGroup(n.category) === filter);

  const groups = useMemo(() => {
    const map = new Map<string, NotificationOutboxItem[]>();
    for (const n of filtered) {
      const key = formatDate(when(n));
      map.set(key, [...(map.get(key) ?? []), n]);
    }
    return [...map.entries()];
  }, [filtered]);

  const present = new Set(visible.map((n) => categoryGroup(n.category)));
  const chips: Filter[] = ['all', ...(['due', 'expiry', 'receipt', 'renewal', 'service'] as const).filter((g) => present.has(g))];

  return (
    <div className="mx-auto w-full max-w-3xl space-y-5">
      <PageHeader
        title="Notifications"
        description="Reminders, receipts and updates sent to you"
        actions={
          <Link to="/member/profile#preferences" className={cn(buttonStyles({ variant: 'secondary', size: 'sm' }), 'rounded-full')}>
            <Settings2 aria-hidden className="size-4" /> Preferences
          </Link>
        }
      />

      {chips.length > 2 && (
        <div role="group" aria-label="Filter notifications" className="scrollbar-none -mx-4 flex gap-2 overflow-x-auto px-4">
          {chips.map((c) => (
            <button
              key={c}
              type="button"
              aria-pressed={filter === c}
              onClick={() => setFilter(c)}
              className={cn(
                'focus-ring min-h-11 shrink-0 rounded-full px-4 text-sm font-semibold transition-colors',
                filter === c ? 'bg-brand text-ink' : 'border border-line bg-surface text-muted hover:text-fg',
              )}
            >
              {c === 'all' ? 'All' : groupLabels[c]}
            </button>
          ))}
        </div>
      )}

      {query.isPending ? (
        <LoadingState label="Loading notifications" />
      ) : query.isError ? (
        <ErrorState error={query.error} title="Couldn’t load notifications" onRetry={() => void query.refetch()} retrying={query.isRefetching} />
      ) : filtered.length === 0 ? (
        <EmptyState
          icon={visible.length === 0 ? <BellOff /> : <BellRing />}
          title={visible.length === 0 ? 'No messages yet' : 'Nothing in this category'}
          description={visible.length === 0 ? 'Fee reminders, receipts and renewal updates the gym sends you will appear here.' : undefined}
        />
      ) : (
        <div className="space-y-5">
          {groups.map(([day, items]) => (
            <section key={day} aria-label={day}>
              <h2 className="mb-2 px-1 text-xs font-semibold uppercase tracking-[0.12em] text-muted tabular">{day}</h2>
              <ul className="divide-y divide-line overflow-hidden rounded-[24px] border border-white/5 bg-surface">
                {items.map((n) => {
                  const group = categoryGroup(n.category);
                  const Icon = groupIcon[group];
                  const ChannelIcon = n.channel === 'email' ? Mail : MessageCircle;
                  return (
                    <li key={n.id}>
                      <Link to={notificationLink(n)} className="focus-ring flex min-h-16 items-start gap-3 px-4 py-3.5 hover:bg-surface-raised">
                        <span aria-hidden className={cn('flex size-10 shrink-0 items-center justify-center rounded-full', groupTone[group])}><Icon className="size-5" /></span>
                        <span className="min-w-0 flex-1">
                          <span className="block text-[15px] font-semibold">{categoryLabel(n.category)}</span>
                          <span className="mt-1 flex flex-wrap items-center gap-1.5 text-xs text-muted">
                            <Chip tone="info"><ChannelIcon aria-hidden className="size-3" />{channelLabel(n.channel)}</Chip>
                            <span className="tabular">{formatTime(when(n))}</span>
                          </span>
                        </span>
                        {(n.status === 'failed' || n.status === 'scheduled' || n.status === 'processing') && <StatusChip status={n.status} kind="reminder" />}
                      </Link>
                    </li>
                  );
                })}
              </ul>
            </section>
          ))}
        </div>
      )}
    </div>
  );
}
