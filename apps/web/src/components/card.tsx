import type React from 'react';
import { Link } from 'react-router-dom';
import { ArrowDownRight, ArrowRight, ArrowUpRight, Minus } from 'lucide-react';
import { cn } from './cn';
import { useT } from '@/lib/i18n';

type DivProps = React.HTMLAttributes<HTMLDivElement>;

export interface CardProps extends DivProps {
  /** Inner padding. Default md. */
  padding?: 'none' | 'sm' | 'md' | 'lg';
  /** Render as another element, e.g. "section" or "article". */
  as?: 'div' | 'section' | 'article';
}

const paddings = { none: '', sm: 'p-3', md: 'p-4 sm:p-5', lg: 'p-5 sm:p-6' };

/** Theme-aware card: white on admin (light) workspaces, #25292C on mobile (dark) shells. */
export function Card({ padding = 'md', as: As = 'div', className, children, ...props }: CardProps) {
  return (
    <As className={cn('rounded-card border border-line bg-surface text-fg shadow-card', paddings[padding], className)} {...props}>
      {children}
    </As>
  );
}

/** Always-dark card (e.g. hero/membership card on any page, or a dark tile in the admin workspace). */
export function DarkCard({ className, ...props }: CardProps) {
  return <Card {...props} className={cn('theme-dark rounded-3xl border-white/5 bg-surface', className)} />;
}

/** Accent card with the brand yellow (one hero per view). Text is ink. */
export function AccentCard({ className, ...props }: CardProps) {
  return <Card {...props} className={cn('rounded-3xl border-transparent bg-brand text-ink shadow-none', className)} />;
}

export type Tone = 'default' | 'accent' | 'positive' | 'info' | 'warn' | 'danger';

const toneIcon: Record<Tone, string> = {
  default: 'bg-surface-raised text-fg',
  accent: 'bg-brand text-ink',
  positive: 'bg-mint/20 text-positive-fg',
  info: 'bg-teal/15 text-info-fg',
  warn: 'bg-warn/20 text-warn-fg',
  danger: 'bg-danger/15 text-danger-fg',
};

export interface MetricTrend {
  direction: 'up' | 'down' | 'flat';
  /** e.g. "+12% vs last month" */
  label: string;
  /** Whether "up" is good (green) — default true. */
  upIsGood?: boolean;
}

export interface MetricCardProps {
  label: string;
  value: React.ReactNode;
  /** Unit or suffix shown smaller after the value, e.g. "days". */
  unit?: string;
  hint?: React.ReactNode;
  icon?: React.ReactNode;
  tone?: Tone;
  trend?: MetricTrend;
  /** Makes the whole card a link to the filtered register (DSD 4.3: metrics must link to the relevant list). */
  to?: string;
  /** Text for the link affordance; default "View". */
  linkLabel?: string;
  loading?: boolean;
  className?: string;
  /** Visual size of the number. */
  size?: 'md' | 'lg';
}

export function MetricCard({ label, value, unit, hint, icon, tone = 'default', trend, to, linkLabel, loading, className, size = 'md' }: MetricCardProps) {
  const t = useT();
  const trendGood = trend ? (trend.direction === 'flat' ? null : (trend.direction === 'up') === (trend.upIsGood ?? true)) : null;
  const TrendIcon = trend?.direction === 'up' ? ArrowUpRight : trend?.direction === 'down' ? ArrowDownRight : Minus;
  const body = (
    <>
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0 break-words text-sm font-medium text-muted">{label}</div>
        {icon && <span aria-hidden className={cn('flex size-9 shrink-0 items-center justify-center rounded-full [&>svg]:size-[18px]', toneIcon[tone])}>{icon}</span>}
      </div>
      {loading ? (
        <div className="skeleton mt-2 h-9 w-24 rounded-lg" aria-hidden />
      ) : (
        <div className={cn('mt-1 break-words font-display font-bold leading-none tracking-tight tabular text-fg', size === 'lg' ? 'text-4xl sm:text-5xl' : 'text-[1.75rem] sm:text-3xl')}>
          {value}
          {unit && <span className="ml-1 text-base font-medium text-muted">{unit}</span>}
        </div>
      )}
      {(hint || trend) && (
        <div className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
          {trend && (
            <span className={cn('inline-flex items-center gap-0.5 font-semibold', trendGood === null ? 'text-muted' : trendGood ? 'text-positive-fg' : 'text-danger-fg')}>
              <TrendIcon aria-hidden className="size-3.5" />
              {trend.label}
            </span>
          )}
          {hint && <span className="text-muted">{hint}</span>}
        </div>
      )}
      {to && (
        <div className="mt-3 inline-flex items-center gap-1 text-xs font-semibold text-info-fg">
          {linkLabel ?? t('common.view')} <ArrowRight aria-hidden className="size-3.5 transition-transform group-hover:translate-x-0.5" />
        </div>
      )}
    </>
  );
  // min-w-0: metric tiles are grid/flex children; without it a long value widens the track and overflows the page.
  const classes = cn('group block min-w-0 rounded-card border border-line bg-surface p-4 text-fg shadow-card sm:p-5', className);
  if (to) {
    return (
      // Accessible name comes from the visible content (label, value, hint, link text); an aria-label that drops
      // the hint/trend fails WCAG 2.5.3 label-in-name.
      <Link to={to} className={cn(classes, 'focus-ring transition-colors hover:border-brand/60')}>
        {body}
      </Link>
    );
  }
  return <div className={classes}>{body}</div>;
}

export interface CardGridProps extends DivProps {
  /** Most columns on wide screens (default 4). */
  columns?: 2 | 3 | 4;
  /** Smallest comfortable tile width; tiles drop to fewer columns instead of squeezing below it (default 13rem). */
  minItemWidth?: string;
  /** Gap (CSS length, default 0.75rem; 1rem from sm). */
  gap?: 'sm' | 'md';
}

/**
 * Responsive grid for cards / metric tiles: 1 column on small phones, then 2/3/4 as room allows, never narrower than
 * `minItemWidth`, never more than `columns`. Children get min-w-0 so long values wrap instead of overflowing.
 */
export function CardGrid({ columns = 4, minItemWidth = '13rem', gap = 'md', className, style, children, ...props }: CardGridProps) {
  const g = gap === 'sm' ? '0.75rem' : 'var(--card-grid-gap)';
  return (
    <div
      {...props}
      className={cn('grid [--card-grid-gap:0.75rem] sm:[--card-grid-gap:1rem] [&>*]:min-w-0', gap === 'sm' ? 'gap-3' : 'gap-3 sm:gap-4', className)}
      style={{ gridTemplateColumns: `repeat(auto-fill, minmax(min(100%, max(${minItemWidth}, (100% - ${columns - 1} * ${g}) / ${columns})), 1fr))`, ...style }}
    >
      {children}
    </div>
  );
}

/** @deprecated use MetricCard. Kept for existing pages. */
export function StatCard({ label, value, hint }: { label: string; value: string | number; hint?: string }) {
  return <MetricCard label={label} value={value} hint={hint} />;
}

export interface SectionHeaderProps {
  title: React.ReactNode;
  description?: React.ReactNode;
  /** Right-side action, e.g. a "See all" link or button. */
  action?: React.ReactNode;
  /** Convenience: renders a "See all" link. */
  to?: string;
  toLabel?: string;
  className?: string;
  as?: 'h2' | 'h3';
}

export function SectionHeader({ title, description, action, to, toLabel, className, as: As = 'h2' }: SectionHeaderProps) {
  const t = useT();
  return (
    <div className={cn('mb-3 flex flex-wrap items-end justify-between gap-x-3 gap-y-1', className)}>
      <div className="min-w-0 flex-1">
        <As className="font-display text-lg font-semibold leading-tight text-fg">{title}</As>
        {description && <p className="mt-0.5 text-sm text-muted">{description}</p>}
      </div>
      {action}
      {!action && to && (
        <Link to={to} className="focus-ring inline-flex min-h-11 items-center gap-1 rounded-lg px-1 text-sm font-semibold text-info-fg hover:underline lg:min-h-0">
          {toLabel ?? t('common.seeAll')} <ArrowRight aria-hidden className="size-4" />
        </Link>
      )}
    </div>
  );
}

/** Label/value pair list for detail panels. */
export function DescriptionList({ items, columns = 2, className }: { items: Array<{ label: string; value: React.ReactNode }>; columns?: 1 | 2 | 3; className?: string }) {
  return (
    <dl className={cn('grid gap-x-6 gap-y-3', columns === 2 && 'sm:grid-cols-2', columns === 3 && 'sm:grid-cols-2 lg:grid-cols-3', className)}>
      {items.map((item) => (
        <div key={item.label} className="min-w-0">
          <dt className="text-xs font-medium uppercase tracking-wide text-muted">{item.label}</dt>
          <dd className="break-anywhere mt-0.5 text-sm text-fg">{item.value ?? '—'}</dd>
        </div>
      ))}
    </dl>
  );
}
