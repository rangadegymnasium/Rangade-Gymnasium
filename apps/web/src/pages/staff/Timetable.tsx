import { useMemo, useState } from 'react';
import { CalendarDays, Copy, Pencil, Plus, Trash2 } from 'lucide-react';
import { dayLabel, compareEntries, countByDay, gymDayOfWeek } from '@/lib/timetable';
import { Button, EmptyState, ErrorState, Notice, PageHeader, Skeleton, Switch } from '@/components/ui';
import { DayPicker, TimetableEntryCard } from '@/components/timetable/timetable-ui';
import { useT } from '@/lib/i18n';
import { TIMETABLE_RULE_TEXT, TimetableActionDialogs, useTimetable, type TimetableAction } from '../admin/timetable/TimetableDialogs';

/** Staff app: the gym-wide exercise timetable. Trainers (and staff the owner allowed) add, edit, duplicate and delete. */
export default function StaffTimetable() {
  const t = useT();
  const today = gymDayOfWeek();
  const [day, setDay] = useState(today);
  const [showHidden, setShowHidden] = useState(false);
  const [action, setAction] = useState<TimetableAction>(null);
  const list = useTimetable({ include_inactive: showHidden });
  const canManage = Boolean(list.data?.can_manage);
  const entries = useMemo(() => list.data?.entries ?? [], [list.data]);
  const counts = useMemo(() => countByDay(entries), [entries]);
  const ofDay = useMemo(() => entries.filter((e) => e.day_of_week === day).sort(compareEntries), [entries, day]);

  return (
    <div className="space-y-5">
      <PageHeader
        title={t('staff.timetable.title')}
        description={t('staff.timetable.description')}
        backTo="/staff"
        actions={canManage ? <Button leftIcon={<Plus aria-hidden className="size-4" />} onClick={() => setAction({ kind: 'edit', entry: null, defaults: { day_of_week: day } })}>{t('staff.timetable.add')}</Button> : undefined}
      />
      <DayPicker value={day} onChange={setDay} today={today} counts={list.data ? counts : undefined} />
      {canManage && <Switch label={t('staff.timetable.showHidden')} description={t('staff.timetable.showHiddenBody')} checked={showHidden} onChange={(e) => setShowHidden(e.target.checked)} />}
      <section aria-labelledby="staff-timetable-day" className="space-y-3">
        <h2 id="staff-timetable-day" className="font-display text-lg font-semibold">
          {dayLabel(day)}{day === today && <span className="ml-2 text-sm font-medium text-muted">{t('staff.timetable.today')}</span>}
        </h2>
        {list.isPending && <div className="space-y-3">{[0, 1].map((i) => <Skeleton key={i} rounded="card" className="h-32 rounded-[24px]" />)}</div>}
        {list.isError && <ErrorState error={list.error} onRetry={() => void list.refetch()} retrying={list.isRefetching} />}
        {list.isSuccess && ofDay.length === 0 && (
          <EmptyState
            compact
            icon={<CalendarDays />}
            title={t('staff.timetable.nothingFor', { day: dayLabel(day) })}
            description={canManage ? t('staff.timetable.emptyManage') : t('staff.timetable.emptyView')}
            action={canManage ? <Button size="sm" onClick={() => setAction({ kind: 'edit', entry: null, defaults: { day_of_week: day } })}>{t('staff.timetable.addSession')}</Button> : undefined}
          />
        )}
        {ofDay.map((entry) => (
          <TimetableEntryCard
            key={entry.id}
            entry={entry}
            actions={canManage ? (
              <>
                <Button size="sm" variant="secondary" leftIcon={<Pencil aria-hidden className="size-4" />} onClick={() => setAction({ kind: 'edit', entry })} aria-label={t('staff.timetable.editLabel', { title: entry.title })}>{t('staff.timetable.edit')}</Button>
                <Button size="sm" variant="ghost" leftIcon={<Copy aria-hidden className="size-4" />} onClick={() => setAction({ kind: 'duplicate', entry })} aria-label={t('staff.timetable.duplicateLabel', { title: entry.title })}>{t('staff.timetable.duplicate')}</Button>
                <Button size="sm" variant="ghost" leftIcon={<Trash2 aria-hidden className="size-4" />} onClick={() => setAction({ kind: 'delete', entry })} aria-label={t('staff.timetable.deleteLabel', { title: entry.title })}>{t('staff.timetable.delete')}</Button>
              </>
            ) : undefined}
          />
        ))}
      </section>
      {list.isSuccess && !canManage && <Notice tone="info">{TIMETABLE_RULE_TEXT}</Notice>}
      <TimetableActionDialogs action={action} onClose={() => setAction(null)} />
    </div>
  );
}
