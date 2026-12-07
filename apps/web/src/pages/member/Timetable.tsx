import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { CalendarDays } from 'lucide-react';
import { api } from '@/lib/api/client';
import { compareEntries, countByDay, gymDayOfWeek } from '@/lib/timetable';
import { useT } from '@/lib/i18n';
import { EmptyState, ErrorState, PageHeader, Skeleton } from '@/components/ui';
import { TimetableEntryRow, weekdayName } from '@/components/timetable/timetable-ui';
import { DayStrip } from '@/components/member-ui';

/**
 * Member app: the gym's weekly exercise timetable (read-only, the same for everyone). Today's day is selected
 * first; reference links open YouTube / the browser outside the app.
 */
export default function MemberTimetable() {
  const t = useT();
  const today = gymDayOfWeek();
  const [day, setDay] = useState(today);
  const list = useQuery({ queryKey: ['timetable', {}], queryFn: () => api.timetable.list() });
  const entries = useMemo(() => list.data?.entries ?? [], [list.data]);
  const counts = useMemo(() => countByDay(entries), [entries]);
  const ofDay = useMemo(() => entries.filter((e) => e.day_of_week === day).sort(compareEntries), [entries, day]);

  return (
    <div className="space-y-5">
      <PageHeader title={t('member.timetable.title')} description={t('member.timetable.description')} backTo="/member" />
      <DayStrip value={day} onChange={setDay} today={today} counts={list.data ? counts : undefined} />
      <section aria-labelledby="timetable-day" className="space-y-3">
        <h2 id="timetable-day" className="font-display text-[1.25rem] font-medium">
          {weekdayName(day)}{day === today && <span className="ml-2 text-sm font-medium text-muted">{t('member.timetable.today')}</span>}
        </h2>
        {list.isPending && (
          <div role="status" aria-live="polite" className="space-y-3">
            <span className="sr-only">{t('member.timetable.loading')}</span>
            {[0, 1].map((i) => <Skeleton key={i} rounded="card" className="h-24" />)}
          </div>
        )}
        {list.isError && <ErrorState error={list.error} title={t('member.timetable.loadError')} onRetry={() => void list.refetch()} retrying={list.isRefetching} />}
        {list.isSuccess && ofDay.length === 0 && (
          <EmptyState
            compact
            icon={<CalendarDays />}
            title={entries.length === 0 ? t('member.timetable.empty') : t('member.timetable.nothingOn', { day: weekdayName(day) })}
            description={entries.length === 0 ? t('member.timetable.emptyHint') : t('member.timetable.nothingOnHint')}
          />
        )}
        {ofDay.map((entry) => <TimetableEntryRow key={entry.id} entry={entry} />)}
      </section>
    </div>
  );
}
