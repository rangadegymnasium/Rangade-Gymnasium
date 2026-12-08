import type React from 'react';
import { Link } from 'react-router-dom';
import { ArrowDownRight, ArrowUpRight, ChevronRight, Minus } from 'lucide-react';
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

/** Icon colour per tone (member-app stat cards: a small coloured icon, no bubble). */
const toneIcon: Record<Tone, string> = {
  default: 'text-muted',
  accent: 'text-brand',
  positive: 'text-positive-fg',
  info: 'text-info-fg',
  warn: 'text-warn-fg',
  danger: 'text-danger-fg',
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
  /** Extra words for screen readers on linked cards (e.g. "View list"); the chevron is the visible affordance. */
  linkLabel?: string;
  loading?: boolean;
  className?: string;
  /** Visual size of the number. */
  size?: 'md' | 'lg';
  /**
   * Small decorative chart beside the number (member-ui MiniRing / MiniBars / Sparkline). Rendered aria-hidden:
   * the number it illustrates must be in `value`/`hint`.
   */
  viz?: React.ReactNode;
}

/**
 * Stat card in the member-app style: [coloured icon] label  ›  /  big number (+ unit) [mini chart]  /  hint.
 * A link (whole card) when `to` is set; its accessible name is the visible text (+ optional `linkLabel`).
 */
export function MetricCard({ label, value, unit, hint, icon, tone = 'default', trend, to, linkLabel, loading, className, size = 'md', viz }: MetricCardProps) {
  const trendGood = trend ? (trend.direction === 'flat' ? null : (trend.direction === 'up') === (trend.upIsGood ?? true)) : null;
  const TrendIcon = trend?.direction === 'up' ? ArrowUpRight : trend?.direction === 'down' ? ArrowDownRight : Minus;
  const body = (
    <>
      <div className="flex items-center gap-2">
        {icon && <span aria-hidden className={cn('flex shrink-0 [&>svg]:size-[1.125rem]', toneIcon[tone])}>{icon}</span>}
        <div className="min-w-0 flex-1 break-words text-sm font-medium text-fg">{label}</div>
        {to && <ChevronRight aria-hidden className="size-4 shrink-0 text-muted transition-transform group-hover:translate-x-0.5" />}
      </div>
      <div className="mt-3 flex items-end justify-between gap-2">
        {loading ? (
          <div className="skeleton h-8 w-24 rounded-lg" aria-hidden />
        ) : (
          <div className={cn('min-w-0 break-words font-display font-semibold leading-none tracking-tight tabular text-fg', size === 'lg' ? 'text-4xl sm:text-5xl' : 'text-[1.6rem] sm:text-[1.75rem]')}>
            {value}
            {unit && <span className="ml-1 text-sm font-medium text-muted">{unit}</span>}
          </div>
        )}
        {viz && !loading && <span aria-hidden className="-mb-0.5 shrink-0">{viz}</span>}
      </div>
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
      {to && linkLabel && <span className="sr-only">{` · ${linkLabel}`}</span>}
    </>
  );
  // min-w-0: metric tiles are grid/flex children; without it a long value widens the track and overflows the page.
  const classes = cn('group block min-w-0 rounded-card border border-line bg-surface p-4 text-fg shadow-card', className);
  if (to) {
    return (
      // Accessible name comes from the visible content (label, value, hint); an aria-label that drops
      // the hint/trend fails WCAG 2.5.3 label-in-name.
      <Link to={to} className={cn(classes, 'focus-ring transition-colors hover:bg-surface-raised')}>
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
        <Link to={to} className="focus-ring -mr-1 inline-flex min-h-11 items-center gap-0.5 rounded-lg px-1 text-sm font-semibold text-brand hover:underline">
          {toLabel ?? t('common.seeAll')} <ChevronRight aria-hidden className="size-4" />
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
