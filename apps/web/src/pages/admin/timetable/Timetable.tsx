import { useMemo, useState } from 'react';
import { Copy, Pencil, Plus, Trash2 } from 'lucide-react';
import { WEEK_ORDER, exerciseLine, timeRange } from '@/lib/timetable';
import { useT } from '@/lib/i18n';
import {
  Button,
  Checkbox,
  Chip,
  DataTable,
  FilterBar,
  ListItem,
  PageHeader,
  Select,
  type DataTableColumn,
} from '@/components/ui';
import { ReferenceLink } from '@/components/timetable/timetable-ui';
import type { TimetableEntry } from '@/types/timetable';
import { TimetableActionDialogs, dayName, dayOptions, useTimetable, type TimetableAction } from './TimetableDialogs';

/** Admin console: the gym-wide exercise timetable (same for every member), with add/edit/duplicate/delete. */
export default function AdminTimetable() {
  const t = useT();
  const [search, setSearch] = useState('');
  const [day, setDay] = useState('all');
  const [showHidden, setShowHidden] = useState(true);
  const [action, setAction] = useState<TimetableAction>(null);
  const list = useTimetable({ include_inactive: showHidden });

  const rows = useMemo(() => {
    const q = search.trim().toLowerCase();
    return (list.data?.entries ?? []).filter((e) => {
      if (day !== 'all' && e.day_of_week !== Number(day)) return false;
      if (!q) return true;
      return [e.title, e.focus, e.trainer_name, ...e.exercises.map((x) => x.name)].some((v) => v?.toLowerCase().includes(q));
    });
  }, [list.data, search, day]);

  const actions = (e: TimetableEntry) => (
    <div className="flex flex-wrap justify-end gap-1" onClick={(ev) => ev.stopPropagation()}>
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
    { id: 'actions', header: <span className="sr-only">{t('common.actions')}</span>, align: 'right', cell: actions },
  ];

  return (
    <div className="space-y-5">
      <PageHeader
        title={t('adminOps.timetable.title')}
        description={t('adminOps.timetable.description')}
        actions={<Button leftIcon={<Plus aria-hidden className="size-4" />} onClick={() => setAction({ kind: 'edit', entry: null, defaults: day === 'all' ? undefined : { day_of_week: Number(day) } })}>{t('adminOps.addEntry')}</Button>}
      />
      <FilterBar
        search={{ value: search, onChange: setSearch, placeholder: t('adminOps.timetable.searchPlaceholder'), label: t('adminOps.timetable.searchLabel') }}
        activeCount={(search ? 1 : 0) + (day !== 'all' ? 1 : 0)}
        onClear={() => { setSearch(''); setDay('all'); }}
      >
        <Select aria-label={t('adminOps.timetable.day')} value={day} onChange={(e) => setDay(e.target.value)} options={[{ value: 'all', label: t('adminOps.timetable.allDays') }, ...dayOptions()]} className="sm:w-44" />
        <Checkbox label={t('adminOps.timetable.includeHidden')} checked={showHidden} onChange={(e) => setShowHidden(e.target.checked)} />
      </FilterBar>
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
      <p className="text-xs text-muted">{t('adminOps.timetable.ruleText')} {t('adminOps.timetable.auditNote')}</p>
      <TimetableActionDialogs action={action} onClose={() => setAction(null)} />
    </div>
  );
}
