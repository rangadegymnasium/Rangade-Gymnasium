import type React from 'react';
import { Clock, Dumbbell, ExternalLink, Play, PlayCircle, UserRound } from 'lucide-react';
import { Chip, cn } from '@/components/ui';
import { WEEK_ORDER, exerciseLine, isYouTubeUrl, safeHref, timeRange } from '@/lib/timetable';
import { intlLocale, useLanguage, useT } from '@/lib/i18n';
import type { TimetableEntry } from '@/types/timetable';
import { ListRow } from '@/components/member-ui';

/** Weekday name in the current language (0 = Sunday), e.g. "Monday" / "Mon"; 4 Jan 2026 was a Sunday. */
export function weekdayName(day: number, style: 'long' | 'short' = 'long', locale: string = intlLocale()): string {
  return new Intl.DateTimeFormat(locale, { weekday: style, timeZone: 'UTC' }).format(new Date(Date.UTC(2026, 0, 4 + day)));
}

/**
 * Seven equal day buttons (Mon … Sun) that fit a 320px phone. Today is marked; a dot shows days that have entries.
 */
export function DayPicker({ value, onChange, today, counts, label }: {
  value: number;
  onChange: (day: number) => void;
  today: number;
  /** Entries per day (index 0 = Sunday); a dot marks days with at least one. */
  counts?: number[];
  label?: string;
}) {
  const t = useT();
  const locale = intlLocale(useLanguage());
  return (
    <div role="group" aria-label={label ?? t('member.timetable.dayOfWeek')} className="grid grid-cols-7 gap-1 rounded-3xl bg-surface-sunken p-1">
      {WEEK_ORDER.map((day) => {
        const active = day === value;
        const count = counts?.[day] ?? 0;
        return (
          <button
            key={day}
            type="button"
            aria-pressed={active}
            aria-label={`${weekdayName(day, 'long', locale)}${day === today ? t('member.timetable.todaySuffix') : ''}${counts ? t('member.timetable.sessionsSuffix', { count }) : ''}`}
            onClick={() => onChange(day)}
            className={cn(
              'focus-ring relative flex min-h-12 min-w-0 flex-col items-center justify-center gap-0.5 rounded-2xl text-xs font-semibold transition-colors',
              active ? 'bg-brand text-ink' : 'text-muted hover:text-fg',
            )}
          >
            <span aria-hidden>{weekdayName(day, 'short', locale)}</span>
            <span aria-hidden className={cn('text-[10px] font-medium leading-none', active ? 'text-ink/70' : 'text-subtle')}>
              {day === today ? t('member.timetable.today') : count > 0 ? '•' : ' '}
            </span>
          </button>
        );
      })}
    </div>
  );
}

/**
 * Opens a reference link outside the app: a plain https anchor (the Android/iOS shell hands it to YouTube or the
 * browser), new tab on the web, no referrer. Renders nothing for anything that is not an http(s) link.
 */
export function ReferenceLink({ url, label, compact = false, className }: { url: string | null | undefined; label?: string; compact?: boolean; className?: string }) {
  const t = useT();
  const href = safeHref(url);
  if (!href) return null;
  const youtube = isYouTubeUrl(href);
  const text = youtube ? t('member.timetable.watchYouTube') : t('member.timetable.openReference');
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      aria-label={label ? t('member.timetable.linkLabelNamed', { text, label }) : t('member.timetable.linkLabel', { text })}
      className={cn(
        'focus-ring inline-flex items-center gap-1.5 rounded-full font-semibold text-info-fg hover:underline',
        compact ? 'min-h-11 px-1 text-xs' : 'min-h-11 text-sm',
        className,
      )}
    >
      {youtube ? <PlayCircle aria-hidden className="size-4 shrink-0" /> : <ExternalLink aria-hidden className="size-4 shrink-0" />}
      {compact ? (youtube ? 'YouTube' : t('member.timetable.reference')) : text}
    </a>
  );
}

/** One timetable session: time, title, focus, trainer, reference link and exercises. `actions` renders below (staff tools). */
export function TimetableEntryCard({ entry, actions, className }: { entry: TimetableEntry; actions?: React.ReactNode; className?: string }) {
  const t = useT();
  return (
    <article
      aria-label={`${entry.title}, ${timeRange(entry)}`}
      className={cn('rounded-[24px] border border-white/5 bg-surface p-4 sm:p-5', !entry.is_active && 'opacity-60', className)}
    >
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="flex items-center gap-1.5 text-sm font-semibold text-brand tabular">
            <Clock aria-hidden className="size-4 shrink-0" />
            {timeRange(entry)}
          </p>
          <h3 className="mt-1 break-words font-display text-lg font-semibold leading-snug text-fg">{entry.title}</h3>
        </div>
        {entry.focus && <Chip tone="accent" className="shrink-0">{entry.focus}</Chip>}
      </div>
      {(entry.trainer_name || !entry.is_active || safeHref(entry.reference_url)) && (
        <div className="mt-1 flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-muted">
          {entry.trainer_name && (
            <span className="inline-flex items-center gap-1.5"><UserRound aria-hidden className="size-4" />{entry.trainer_name}</span>
          )}
          <ReferenceLink url={entry.reference_url} label={entry.title} />
          {!entry.is_active && <Chip tone="neutral">{t('member.timetable.hidden')}</Chip>}
        </div>
      )}
      {entry.exercises.length > 0 && (
        <ol className="mt-3 divide-y divide-line rounded-2xl bg-surface-sunken" aria-label={t('member.timetable.exercisesFor', { title: entry.title })}>
          {entry.exercises.map((x, i) => (
            <li key={`${x.name}-${i}`} className="flex items-start justify-between gap-3 px-3 py-2 text-sm">
              <span className="min-w-0">
                <span className="block break-words font-medium text-fg">{x.name}</span>
                {x.notes && <span className="block break-words text-xs text-muted">{x.notes}</span>}
                <ReferenceLink url={x.url} label={x.name} compact className="-my-2" />
              </span>
              {exerciseLine(x) && <span className="shrink-0 text-muted tabular">{exerciseLine(x)}</span>}
            </li>
          ))}
        </ol>
      )}
      {entry.notes && <p className="mt-3 whitespace-pre-line break-words text-sm text-muted">{entry.notes}</p>}
      {actions && <div className="mt-3 flex flex-wrap gap-2">{actions}</div>}
    </article>
  );
}

/* ------------------------------------------------------------------ */
/* Member app look (reference design): list rows (day strip: member-ui) */
/* ------------------------------------------------------------------ */

/** Round yellow play button for a session's reference link (YouTube = play, other links = open). Icon-only, named by aria-label. */
export function ReferencePlayButton({ url, label }: { url: string | null | undefined; label: string }) {
  const t = useT();
  const href = safeHref(url);
  if (!href) return null;
  const youtube = isYouTubeUrl(href);
  const text = youtube ? t('member.timetable.watchYouTube') : t('member.timetable.openReference');
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      aria-label={t('member.timetable.linkLabelNamed', { text, label })}
      className="focus-ring flex size-11 shrink-0 items-center justify-center rounded-full bg-brand text-ink transition-transform hover:scale-105"
    >
      {youtube ? <Play aria-hidden className="ml-0.5 size-[1.125rem]" fill="currentColor" /> : <ExternalLink aria-hidden className="size-[1.125rem]" />}
    </a>
  );
}

/**
 * Member list row for one session (reference "Trainings" row, shared ListRow): rounded icon, title,
 * "time • focus • trainer", round yellow reference button; exercises below.
 */
export function TimetableEntryRow({ entry, className }: { entry: TimetableEntry; className?: string }) {
  const t = useT();
  return (
    <article aria-label={`${entry.title}, ${timeRange(entry)}`} className={cn(!entry.is_active && 'opacity-60', className)}>
      <ListRow
        className="sm:p-4"
        icon={<Dumbbell />}
        title={<h3 className="font-display text-[17px] font-semibold leading-snug">{entry.title}</h3>}
        meta={
          <>
            <span className="flex flex-wrap items-center gap-x-1.5">
              <span className="tabular">{timeRange(entry)}</span>
              {entry.focus && <><span aria-hidden>•</span><span>{entry.focus}</span></>}
              {entry.trainer_name && <><span aria-hidden>•</span><span>{entry.trainer_name}</span></>}
            </span>
            {!entry.is_active && <Chip tone="neutral" className="mt-1">{t('member.timetable.hidden')}</Chip>}
          </>
        }
        action={<ReferencePlayButton url={entry.reference_url} label={entry.title} />}
      >
        {entry.exercises.length > 0 && (
          <ol className="mt-3 divide-y divide-line rounded-2xl bg-surface-sunken" aria-label={t('member.timetable.exercisesFor', { title: entry.title })}>
            {entry.exercises.map((x, i) => (
              <li key={`${x.name}-${i}`} className="flex items-start justify-between gap-3 px-3 py-2 text-sm">
                <span className="min-w-0">
                  <span className="block break-words font-medium text-fg">{x.name}</span>
                  {x.notes && <span className="block break-words text-xs text-muted">{x.notes}</span>}
                  <ReferenceLink url={x.url} label={x.name} compact className="-my-2 text-brand" />
                </span>
                {exerciseLine(x) && <span className="shrink-0 text-muted tabular">{exerciseLine(x)}</span>}
              </li>
            ))}
          </ol>
        )}
        {entry.notes && <p className="mt-3 whitespace-pre-line break-words px-1 text-sm text-muted">{entry.notes}</p>}
      </ListRow>
    </article>
  );
}
