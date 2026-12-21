import type React from 'react';
import { Link } from 'react-router-dom';
import { ChevronRight, Droplet, Footprints } from 'lucide-react';
import { buildSeries, goalPercent, stepsToKm, type ActivitySeriesDay } from '@/lib/activity';
import { formatNumber, useT, type TFunction } from '@/lib/i18n';
import { parseGymDate } from '@/lib/dates';
import { cn } from '@/components/cn';
import { Skeleton } from '@/components/feedback';
import { useActivityWeek, useHealthStatus, useLiveSteps } from './activity-hooks';

/**
 * Member Home cards for steps and water (reference design: dark rounded cards, big numbers, yellow step bars,
 * teal water line). Self-contained: no props, fetch their own data, link to /member/activity.
 */

const WEEKDAY_KEYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'] as const;

export function weekdayShort(day: string, t: TFunction): string {
  return t(`shared.weekdayShort.${WEEKDAY_KEYS[parseGymDate(day).getDay()]!}` as const);
}

const cardClass =
  'focus-ring block rounded-[28px] border border-white/5 bg-surface p-5 text-fg transition-colors hover:bg-surface-raised';

/** Seven bars, today in brand yellow with a value pill; zero days show as dots. */
export function WeeklyStepBars({ series, height = 112, className }: { series: ActivitySeriesDay[]; height?: number; className?: string }) {
  const t = useT();
  const max = Math.max(1, ...series.map((d) => d.steps));
  const today = series.find((d) => d.isToday);
  const pillOn = today && today.steps > 0 ? today : series.reduce<ActivitySeriesDay | undefined>((best, d) => (!best || d.steps > best.steps ? d : best), undefined);
  const summary = series.map((d) => t('activity.steps.dayValue', { day: weekdayShort(d.day, t), steps: formatNumber(d.steps) })).join(', ');
  return (
    <div className={cn('w-full', className)}>
      <div role="img" aria-label={t('activity.steps.weekChartLabel', { summary })} className="flex items-end justify-between gap-1.5" style={{ height }}>
        {series.map((d) => {
          const pct = d.steps > 0 ? Math.max(14, Math.round((d.steps / max) * 100)) : 0;
          const showPill = pillOn && d.day === pillOn.day && d.steps > 0;
          return (
            <div key={d.day} className="relative flex h-full flex-1 flex-col items-center justify-end">
              {showPill && (
                <span
                  aria-hidden
                  className="absolute z-10 -translate-y-1 whitespace-nowrap rounded-full bg-paper px-2 py-0.5 text-[11px] font-semibold text-ink tabular"
                  style={{ bottom: `${pct}%` }}
                >
                  {formatNumber(d.steps)}
                </span>
              )}
              {d.steps > 0 ? (
                <span
                  aria-hidden
                  className={cn('block w-full max-w-[22px] rounded-full', d.isToday ? 'bg-brand' : 'bg-brand/35')}
                  style={{ height: `${pct}%` }}
                />
              ) : (
                <span aria-hidden className={cn('block size-[18px] rounded-full', d.isToday ? 'bg-brand' : 'bg-brand/25')} />
              )}
            </div>
          );
        })}
      </div>
      <div aria-hidden className="mt-2 flex justify-between gap-1.5 text-[11px] text-muted">
        {series.map((d) => (
          <span key={d.day} className={cn('flex-1 text-center', d.isToday && 'font-semibold text-fg')}>
            {weekdayShort(d.day, t)}
          </span>
        ))}
      </div>
    </div>
  );
}

/** Small teal trend line of daily water (ml). */
export function WaterSparkline({ values, label, width = 96, height = 40, className }: { values: number[]; label?: string; width?: number; height?: number; className?: string }) {
  const max = Math.max(1, ...values);
  const step = values.length > 1 ? width / (values.length - 1) : width;
  const points = values.map((v, i) => `${(i * step).toFixed(1)},${(height - 3 - (v / max) * (height - 6)).toFixed(1)}`).join(' ');
  return (
    <svg
      width={width}
      height={height}
      viewBox={`0 0 ${width} ${height}`}
      className={cn('shrink-0 overflow-visible', className)}
      role={label ? 'img' : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
    >
      <polyline points={points} fill="none" stroke="#29B8C8" strokeWidth={2.5} strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function CardHeader({ icon, title }: { icon: React.ReactNode; title: string }) {
  return (
    <span className="flex items-center gap-2">
      {icon}
      <span className="flex-1 text-sm font-medium">{title}</span>
      <ChevronRight aria-hidden className="size-5 text-muted" />
    </span>
  );
}

/** Home: today's steps (live from the phone) + km estimate + this week's bars. */
export function StepCountCard({ className }: { className?: string }) {
  const t = useT();
  const week = useActivityWeek();
  const status = useHealthStatus();
  const live = useLiveSteps(status.data);
  if (week.isPending) return <Skeleton className={cn('h-[236px] rounded-[28px]', className)} />;
  const series = buildSeries(week.data?.days ?? [], { to: week.data?.today, liveTodaySteps: live.steps });
  const steps = live.steps;
  const km = steps === null ? null : stepsToKm(steps);
  return (
    <Link
      to="/member/activity"
      className={cn(cardClass, className)}
    >
      <CardHeader icon={<Footprints aria-hidden className="size-5 text-brand" />} title={t('activity.steps.cardTitle')} />
      <span className="mt-3 flex items-stretch gap-4">
        <span>
          <span className="block font-display text-2xl font-semibold tabular">{steps === null ? t('activity.steps.noLiveValue') : formatNumber(steps)}</span>
          <span className="block text-sm text-muted">{t('activity.steps.stepsLabel')}</span>
        </span>
        <span aria-hidden className="w-px bg-line" />
        <span>
          <span className="block font-display text-2xl font-semibold tabular">{km === null ? t('activity.steps.noLiveValue') : formatNumber(km)}</span>
          <span className="block text-sm text-muted">{t('activity.steps.kmLabel')}</span>
        </span>
      </span>
      {steps === null && status.data && (
        <span className="mt-1 block text-xs text-muted">
          {status.data.platform ? t('activity.steps.connectHint') : t('activity.steps.webTodayHint')}
        </span>
      )}
      <WeeklyStepBars series={series} className="mt-4" height={96} />
    </Link>
  );
}

/** Home: today's water vs goal + a 7-day sparkline. */
export function WaterCard({ className }: { className?: string }) {
  const t = useT();
  const week = useActivityWeek();
  if (week.isPending) return <Skeleton className={cn('h-[150px] rounded-[28px]', className)} />;
  const series = buildSeries(week.data?.days ?? [], { to: week.data?.today });
  const today = series[series.length - 1]?.water_ml ?? 0;
  const goal = week.data?.goals.water_goal_ml ?? 2500;
  return (
    <Link
      to="/member/activity"
      className={cn(cardClass, className)}
    >
      <CardHeader icon={<Droplet aria-hidden className="size-5 fill-teal text-teal" />} title={t('activity.water.cardTitle')} />
      <span className="mt-4 flex items-end justify-between gap-3">
        <span className="min-w-0">
          <span className="block font-display text-2xl font-semibold tabular">{formatNumber(today)}</span>
          <span className="block text-sm text-muted">
            {t('activity.water.unit').toUpperCase()} · {goalPercent(today, goal)}%
          </span>
        </span>
        <WaterSparkline values={series.map((d) => d.water_ml)} />
      </span>
    </Link>
  );
}
