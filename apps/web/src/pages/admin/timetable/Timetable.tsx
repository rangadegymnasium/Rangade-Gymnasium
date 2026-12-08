import { useMemo, useState } from 'react';
import { CalendarDays, Copy, Pencil, Plus, Trash2 } from 'lucide-react';
import { WEEK_ORDER, compareEntries, countByDay, exerciseLine, gymDayOfWeek, timeRange } from '@/lib/timetable';
import { useT } from '@/lib/i18n';
import {
  Button,
  Checkbox,
  Chip,
  DataTable,
  EmptyState,
  ErrorState,
  FilterBar,
  ListItem,
  PageHeader,
  Select,
  Skeleton,
  Tabs,
  type DataTableColumn,
} from '@/components/ui';
import { ReferenceLink, TimetableEntryRow, weekdayName } from '@/components/timetable/timetable-ui';
import { DayStrip } from '@/components/member-ui';
import type { TimetableEntry } from '@/types/timetable';
import { TimetableActionDialogs, dayName, dayOptions, useTimetable, type TimetableAction } from './TimetableDialogs';

/** Admin console: the gym-wide exercise timetable (same for every member), with add/edit/duplicate/delete. */
export default function AdminTimetable() {
  const t = useT();
  const [search, setSearch] = useState('');
  const [day, setDay] = useState('all');
  const [showHidden, setShowHidden] = useState(true);
  const [action, setAction] = useState<TimetableAction>(null);
  // "day": the member app's look (day strip + session rows); "table": the whole week in one sortable table.
  const [view, setView] = useState<'day' | 'table'>('day');
  const today = gymDayOfWeek();
  const [stripDay, setStripDay] = useState(today);
  const list = useTimetable({ include_inactive: showHidden });

  const matching = useMemo(() => {
    const q = search.trim().toLowerCase();
    return (list.data?.entries ?? []).filter((e) => {
      if (!q) return true;
      return [e.title, e.focus, e.trainer_name, ...e.exercises.map((x) => x.name)].some((v) => v?.toLowerCase().includes(q));
    });
  }, [list.data, search]);
  const rows = useMemo(() => (day === 'all' ? matching : matching.filter((e) => e.day_of_week === Number(day))), [matching, day]);
  const counts = useMemo(() => countByDay(matching), [matching]);
  const ofDay = useMemo(() => matching.filter((e) => e.day_of_week === stripDay).sort(compareEntries), [matching, stripDay]);
  const hasEntries = Boolean(list.data?.entries.length);

  const actions = (e: TimetableEntry, className?: string) => (
    <div className={className ?? 'flex flex-wrap justify-end gap-1'} onClick={(ev) => ev.stopPropagation()}>
      <Button size="sm" variant="ghost" aria-label={t('adminOps.timetable.editTitle', { title: e.title })} onClick={() => setAction({ kind: 'edit', entry: e })}><Pencil aria-hidden className="size-4" /></Button>
      <Button size="sm" variant="ghost" aria-label={t('adminOps.timetable.duplicateTitle', { title: e.title })} onClick={() => setAction({ kind: 'duplicate', entry: e })}><Copy aria-hidden className="size-4" /></Button>
      <Button size="sm" variant="ghost" aria-label={t('adminOps.timetable.deleteTitle', { title: e.title })} onClick={() => setAction({ kind: 'delete', entry: e })}><Trash2 aria-hidden className="size-4" /></Button>
    </div>
  );

  // Monday-first order for sorting by day.
  const dayRank = (e: TimetableEntry) => WEEK_ORDER.indexOf(e.day_of_week as (typeof WEEK_ORDER)[number]) * 10_000 + Number(e.start_time.replace(':', ''));

  const columns: DataTableColumn<TimetableEntry>[] = [
    { id: 'day', header: t('adminOps.timetable.col.day'), sortable: true, sortValue: dayRank, cell: (e) => <span className="font-medium">{dayName(e.day_of_week)}</span> },
    { id: 'time', header: t('adminOps.timetable.col.time'), cell: (e) => <span className="whitespace-nowrap tabular">{timeRange(e)}</span> },
    {
      id: 'title', header: t('adminOps.timetable.col.session'), sortable: true, sortValue: (e) => e.title,
      cell: (e) => (
        <div className="min-w-0">
          <div className="font-medium text-fg">{e.title}</div>
          {e.focus && <div className="text-xs text-muted">{e.focus}</div>}
          <ReferenceLink url={e.reference_url} label={e.title} compact className="-my-2" />
        </div>
      ),
    },
    { id: 'trainer', header: t('adminOps.timetable.col.trainer'), hideBelow: 'md', cell: (e) => e.trainer_name ?? <span className="text-muted">—</span> },
    {
      id: 'exercises', header: t('adminOps.timetable.col.exercises'), hideBelow: 'lg',
      cell: (e) => e.exercises.length === 0 ? <span className="text-muted">—</span> : (
        <ul className="max-w-xs space-y-0.5 text-xs">
          {e.exercises.slice(0, 4).map((x, i) => <li key={i} className="truncate"><span className="font-medium text-fg">{x.name}</span>{exerciseLine(x) ? <span className="text-muted"> · {exerciseLine(x)}</span> : null}</li>)}
          {e.exercises.length > 4 && <li className="text-muted">{t('adminOps.timetable.more', { count: e.exercises.length - 4 })}</li>}
        </ul>
      ),
    },
    { id: 'status', header: t('adminOps.status'), hideBelow: 'sm', cell: (e) => e.is_active ? <Chip tone="positive">{t('adminOps.timetable.shown')}</Chip> : <Chip tone="neutral">{t('adminOps.timetable.hidden')}</Chip> },
    { id: 'actions', header: <span className="sr-only">{t('common.actions')}</span>, align: 'right', cell: (e) => actions(e) },
  ];

  return (
    <div className="space-y-5">
      <PageHeader
        title={t('adminOps.timetable.title')}
        description={t('adminOps.timetable.description')}
        actions={<Button leftIcon={<Plus aria-hidden className="size-4" />} onClick={() => setAction({ kind: 'edit', entry: null, defaults: view === 'day' ? { day_of_week: stripDay } : day === 'all' ? undefined : { day_of_week: Number(day) } })}>{t('adminOps.addEntry')}</Button>}
      />
      <Tabs
        variant="pill"
        label={t('adminOps.timetable.viewLabel')}
        value={view}
        onValueChange={(v) => setView(v === 'table' ? 'table' : 'day')}
        items={[{ value: 'day', label: t('adminOps.timetable.viewDay') }, { value: 'table', label: t('adminOps.timetable.viewTable') }]}
        className="max-w-xs"
      />
      <FilterBar
        search={{ value: search, onChange: setSearch, placeholder: t('adminOps.timetable.searchPlaceholder'), label: t('adminOps.timetable.searchLabel') }}
        activeCount={(search ? 1 : 0) + (view === 'table' && day !== 'all' ? 1 : 0)}
        onClear={() => { setSearch(''); setDay('all'); }}
      >
        {view === 'table' && <Select aria-label={t('adminOps.timetable.day')} value={day} onChange={(e) => setDay(e.target.value)} options={[{ value: 'all', label: t('adminOps.timetable.allDays') }, ...dayOptions()]} className="sm:w-44" />}
        <Checkbox label={t('adminOps.timetable.includeHidden')} checked={showHidden} onChange={(e) => setShowHidden(e.target.checked)} />
      </FilterBar>
      {view === 'day' ? (
        <>
          <DayStrip value={stripDay} onChange={setStripDay} today={today} counts={list.data ? counts : undefined} />
          <section aria-labelledby="admin-timetable-day" className="space-y-3">
            <h2 id="admin-timetable-day" className="font-display text-[1.25rem] font-medium leading-tight text-fg">
              {weekdayName(stripDay)}{stripDay === today && <span className="ml-2 text-sm font-medium text-muted">{t('member.timetable.today')}</span>}
            </h2>
            {list.isPending && (
              <div role="status" aria-live="polite" className="space-y-3">
                <span className="sr-only">{t('member.timetable.loading')}</span>
                {[0, 1].map((i) => <Skeleton key={i} rounded="card" className="h-24" />)}
              </div>
            )}
            {list.isError && <ErrorState error={list.error} onRetry={() => void list.refetch()} retrying={list.isRefetching} />}
            {list.isSuccess && ofDay.length === 0 && (
              <EmptyState
                compact
                icon={<CalendarDays />}
                title={!hasEntries ? t('adminOps.timetable.noTimetable') : search ? t('adminOps.noFilterMatch') : t('member.timetable.nothingOn', { day: weekdayName(stripDay) })}
                description={!hasEntries ? t('adminOps.timetable.noTimetableHint') : search ? t('adminOps.tryClearing') : undefined}
                action={search ? undefined : <Button onClick={() => setAction({ kind: 'edit', entry: null, defaults: { day_of_week: stripDay } })}>{t('adminOps.addEntry')}</Button>}
              />
            )}
            {ofDay.length > 0 && (
              <ul className="space-y-3">
                {ofDay.map((e) => (
                  <li key={e.id} className="space-y-1">
                    <TimetableEntryRow entry={e} />
                    {actions(e, 'flex flex-wrap items-center justify-end gap-1 px-2')}
                  </li>
                ))}
              </ul>
            )}
          </section>
        </>
      ) : (
        <DataTable
          caption={t('adminOps.timetable.caption')}
          columns={columns}
          rows={list.data ? rows : undefined}
          getRowId={(e) => e.id}
          loading={list.isPending}
          error={list.error}
          onRetry={() => void list.refetch()}
          defaultSort={{ id: 'day', direction: 'asc' }}
          pageSize={50}
          emptyTitle={list.data?.entries.length ? t('adminOps.noFilterMatch') : t('adminOps.timetable.noTimetable')}
          emptyDescription={list.data?.entries.length ? t('adminOps.tryClearing') : t('adminOps.timetable.noTimetableHint')}
          emptyAction={list.data?.entries.length ? undefined : <Button onClick={() => setAction({ kind: 'edit', entry: null })}>{t('adminOps.addEntry')}</Button>}
          renderMobileRow={(e) => (
            <div className="py-1">
              <ListItem
                title={e.title}
                subtitle={<span className="tabular">{dayName(e.day_of_week)} · {timeRange(e)}{e.trainer_name ? ` · ${e.trainer_name}` : ''}</span>}
                trailing={e.is_active ? <Chip tone="positive">{t('adminOps.timetable.shown')}</Chip> : <Chip tone="neutral">{t('adminOps.timetable.hidden')}</Chip>}
              />
              {actions(e)}
            </div>
          )}
        />
      )}
      <p className="text-xs text-muted">{t('adminOps.timetable.ruleText')} {t('adminOps.timetable.auditNote')}</p>
      <TimetableActionDialogs action={action} onClose={() => setAction(null)} />
    </div>
  );
}
