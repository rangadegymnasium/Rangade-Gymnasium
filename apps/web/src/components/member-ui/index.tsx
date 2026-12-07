/**
 * Member app building blocks for the owner's reference design (dark rounded cards, mint→peach hero banner, stat cards
 * with a small coloured icon + label + chevron, big number + unit and a mini chart, round yellow play badges).
 * Decorative charts are aria-hidden: the numbers they illustrate are always in the text next to them.
 * Shared by every member page (import from '@/components/member-ui'). Colours: brand yellow #F5C542-ish (bg-brand),
 * teal #2BB3C0, gradient `bg-member-glow` (tailwind.config.ts), surfaces from the `.member-shell` scope (styles.css).
 * API is stable: add props, don't rename them.
 */
import type React from 'react';
import { Link } from 'react-router-dom';
import { ChevronRight, Play, Sparkle } from 'lucide-react';
import { ProgressRing, cn } from '@/components/ui';
import { gymToday } from '@/lib/dates';
import { intlLocale, useLanguage, useT } from '@/lib/i18n';

/** White, medium-weight section title (e.g. "Activity summary") with an optional trailing link/action. */
export function SectionTitle({ id, children, action, className }: { id: string; children: React.ReactNode; action?: React.ReactNode; className?: string }) {
  return (
    <div className={cn('mb-3 flex items-center justify-between gap-3', className)}>
      <h2 id={id} className="min-w-0 font-display text-[1.25rem] font-medium leading-tight text-fg">{children}</h2>
      {action}
    </div>
  );
}

/** Small "see all" style link for a SectionTitle. Text is the accessible name. */
export function SectionLink({ to, children }: { to: string; children: React.ReactNode }) {
  return (
    <Link to={to} className="focus-ring -mr-1 inline-flex min-h-11 shrink-0 items-center gap-0.5 rounded-lg px-1 text-sm font-semibold text-brand hover:underline">
      {children} <ChevronRight aria-hidden className="size-4" />
    </Link>
  );
}

/**
 * Pill-shaped mint→peach banner with a dark round icon on the left and faint sparkles on the right.
 * Text is ink (#1A1A1A) on the light gradient: well above AA.
 */
export function GradientBanner({ icon, title, subtitle, label, className }: { icon: React.ReactNode; title: React.ReactNode; subtitle?: React.ReactNode; label?: string; className?: string }) {
  return (
    <section aria-label={label} className={cn('relative overflow-hidden rounded-[2rem] bg-member-glow p-3 pr-5 text-ink', className)}>
      <span aria-hidden className="pointer-events-none absolute inset-y-0 right-0 w-20">
        <Sparkle className="absolute right-10 top-3 size-3.5 rotate-12 text-white/70" fill="currentColor" strokeWidth={0} />
        <Sparkle className="absolute right-4 top-1/2 size-4 -translate-y-1/2 text-white/60" fill="currentColor" strokeWidth={0} />
        <Sparkle className="absolute bottom-3 right-8 size-3 -rotate-12 text-white/70" fill="currentColor" strokeWidth={0} />
        <Sparkle className="absolute right-[3.75rem] bottom-5 size-2.5 text-white/50" fill="currentColor" strokeWidth={0} />
      </span>
      <div className="relative flex items-center gap-3.5">
        <span aria-hidden className="flex size-14 shrink-0 items-center justify-center rounded-full bg-[#1E1E1E]/90 text-glow-peach [&>svg]:size-6">
          {icon}
        </span>
        <span className="min-w-0 flex-1 py-1 pr-8">
          <span className="block font-display text-lg font-semibold leading-tight">{title}</span>
          {subtitle && <span className="mt-0.5 block text-sm font-medium leading-snug text-ink/80">{subtitle}</span>}
        </span>
      </div>
    </section>
  );
}

/** Dark stat card: [icon] label  ›  /  big value + unit  [mini chart]. A link when `to` is set. */
export function StatCard({
  to,
  ariaLabel,
  icon,
  label,
  value,
  unit,
  viz,
  footer,
  className,
}: {
  to: string;
  /**
   * Prefer none: the link is named by its visible text (label, value, unit). If you set one it must contain all the
   * visible text, or axe flags label-content-name-mismatch (WCAG 2.5.3).
   */
  ariaLabel?: string;
  icon: React.ReactNode;
  label: React.ReactNode;
  /** Big number; omit for a prompt card (then `unit` is shown as the hint line). */
  value?: React.ReactNode;
  unit?: React.ReactNode;
  viz?: React.ReactNode;
  footer?: React.ReactNode;
  className?: string;
}) {
  return (
    <Link
      to={to}
      aria-label={ariaLabel}
      className={cn('focus-ring flex min-w-0 flex-col gap-3 rounded-card border border-white/[0.07] bg-surface p-4 transition-colors hover:bg-surface-raised', className)}
    >
      <span className="flex items-center gap-2">
        <span aria-hidden className="flex shrink-0 [&>svg]:size-[1.125rem]">{icon}</span>
        <span className={cn('min-w-0 flex-1 text-sm font-medium text-fg', value !== undefined && 'truncate')}>{label}</span>
        <ChevronRight aria-hidden className="size-4 shrink-0 text-muted" />
      </span>{' '}
      <span className="flex items-end justify-between gap-2">
        <span className="min-w-0">
          {value !== undefined && <span className="block font-display text-[1.6rem] font-semibold leading-none tabular">{value}</span>}{' '}
          {unit && <span className={cn('block text-xs text-muted', value !== undefined ? 'mt-1.5 truncate' : 'text-sm')}>{unit}</span>}
        </span>
        {viz && <span aria-hidden className="shrink-0">{viz}</span>}
      </span>
      {footer}
    </Link>
  );
}

/** Small ring (decorative). `pct` 0–100. */
export function MiniRing({ pct, color = '#F5C542', size = 52, thickness = 6 }: { pct: number; color?: string; size?: number; thickness?: number }) {
  const r = (size - thickness) / 2;
  const c = 2 * Math.PI * r;
  const p = Math.min(100, Math.max(0, Number.isFinite(pct) ? pct : 0));
  return (
    <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} className="-rotate-90" aria-hidden focusable="false">
      <circle cx={size / 2} cy={size / 2} r={r} fill="none" strokeWidth={thickness} className="stroke-line" />
      <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke={color} strokeWidth={thickness} strokeLinecap="round" strokeDasharray={c} strokeDashoffset={c - (p / 100) * c} />
    </svg>
  );
}

/** Small rounded bars (decorative); `highlight` marks one bar in the accent colour, the rest are dimmed. */
export function MiniBars({ values, highlight, color = '#2BB3C0', height = 44 }: { values: number[]; highlight?: number; color?: string; height?: number }) {
  const max = Math.max(1, ...values);
  const w = 6;
  const gap = 4;
  const width = values.length * w + (values.length - 1) * gap;
  return (
    <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} aria-hidden focusable="false">
      {values.map((v, i) => {
        const h = Math.max(w, (v / max) * height);
        return <rect key={i} x={i * (w + gap)} y={height - h} width={w} height={h} rx={w / 2} fill={color} opacity={highlight === undefined || highlight === i ? 1 : 0.35} />;
      })}
    </svg>
  );
}

/** Round yellow play badge (decorative inside a link, or the visual of an icon-only link). */
export function PlayBadge({ className, icon }: { className?: string; icon?: React.ReactNode }) {
  return (
    <span aria-hidden className={cn('flex size-11 shrink-0 items-center justify-center rounded-full bg-brand text-ink [&>svg]:size-[1.125rem]', className)}>
      {icon ?? <Play className="ml-0.5" fill="currentColor" />}
    </span>
  );
}

/**
 * Big progress ring (reference "Exercise log"): yellow arc on a dark track, the percentage in the centre and a small
 * caption under it. Accessible as a progressbar named by `label`.
 */
export function RingProgress({ pct, label, caption, size = 200, thickness = 18, tone = 'accent', valueText, className }: {
  pct: number;
  label: string;
  caption?: React.ReactNode;
  size?: number;
  thickness?: number;
  tone?: 'accent' | 'positive' | 'info';
  valueText?: string;
  className?: string;
}) {
  const p = Math.round(Math.min(100, Math.max(0, Number.isFinite(pct) ? pct : 0)));
  return (
    <ProgressRing value={p} size={size} thickness={thickness} tone={tone} label={label} valueText={valueText ?? `${p}%`} className={className}>
      <span className="font-display text-5xl font-semibold leading-none tabular">{p}%</span>
      {caption && <span className="mt-2 text-sm text-muted">{caption}</span>}
    </ProgressRing>
  );
}

/** Small smooth line chart (decorative). Needs 2+ points; renders nothing otherwise. */
export function Sparkline({ points, color = '#F5C542', width = 72, height = 40, strokeWidth = 2.5 }: { points: number[]; color?: string; width?: number; height?: number; strokeWidth?: number }) {
  const values = points.filter((v) => Number.isFinite(v));
  if (values.length < 2) return null;
  const min = Math.min(...values);
  const max = Math.max(...values);
  const span = max - min || 1;
  const pad = strokeWidth;
  const xy = values.map((v, i) => [pad + (i / (values.length - 1)) * (width - pad * 2), pad + (1 - (v - min) / span) * (height - pad * 2)] as const);
  let d = `M${xy[0]![0]},${xy[0]![1]}`;
  for (let i = 1; i < xy.length; i += 1) {
    const [x0, y0] = xy[i - 1]!;
    const [x1, y1] = xy[i]!;
    const mx = (x0 + x1) / 2;
    d += ` C${mx},${y0} ${mx},${y1} ${x1},${y1}`;
  }
  return (
    <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} aria-hidden focusable="false">
      <path d={d} fill="none" stroke={color} strokeWidth={strokeWidth} strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

const DAY_MS = 86_400_000;

/**
 * Date strip: yesterday, today and the next five days (each weekday once). Today is a mint→peach pill
 * ("Today, 7 Dec"); the selected day is filled yellow (or ringed when it is today). `value`/`onChange` use the day of
 * week (0 = Sunday). Scrolls inside itself on narrow phones; the page never scrolls sideways.
 * Each button is named "<Weekday>[, today]: <visible text>[, N sessions]", e.g. "Sunday: Sun 6, 2 sessions",
 * "Monday, today: Today, 7 Dec, 1 session" (`counts` optional).
 */
export function DayStrip({ value, onChange, today, counts, label }: {
  value: number;
  onChange: (day: number) => void;
  /** Today's day of week in the gym's time zone (lib/timetable gymDayOfWeek()). */
  today: number;
  /** Entries per day (index 0 = Sunday); a dot marks days with at least one. */
  counts?: number[];
  label?: string;
}) {
  const t = useT();
  const locale = intlLocale(useLanguage());
  const [y, m, d] = gymToday().split('-').map(Number);
  const base = Date.UTC(y!, (m ?? 1) - 1, d ?? 1);
  const dateFmt = new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'short', timeZone: 'UTC' });
  const numFmt = new Intl.DateTimeFormat(locale, { day: 'numeric', timeZone: 'UTC' });
  const longFmt = new Intl.DateTimeFormat(locale, { weekday: 'long', timeZone: 'UTC' });
  const shortFmt = new Intl.DateTimeFormat(locale, { weekday: 'short', timeZone: 'UTC' });
  const days = [-1, 0, 1, 2, 3, 4, 5].map((offset) => ({ offset, date: new Date(base + offset * DAY_MS) }));
  return (
    <div role="group" aria-label={label ?? t('member.timetable.dayOfWeek')} className="-mx-4 flex snap-x gap-1.5 overflow-x-auto px-4 py-1 scrollbar-none sm:mx-0 sm:px-0">
      {days.map(({ offset, date }) => {
        const day = date.getUTCDay();
        const isToday = offset === 0 && day === today;
        const active = day === value;
        const count = counts?.[day] ?? 0;
        return (
          <button
            key={offset}
            type="button"
            aria-pressed={active}
            // Full weekday first (as the timetable DayPicker), and the visible text inside the name (WCAG 2.5.3).
            aria-label={`${longFmt.format(date)}${isToday ? t('member.timetable.todaySuffix') : ''}: ${isToday ? t('member.ui.todayDate', { date: dateFmt.format(date) }) : `${shortFmt.format(date)} ${numFmt.format(date)}`}${counts ? t('member.timetable.sessionsSuffix', { count }) : ''}`}
            onClick={() => onChange(day)}
            className={cn(
              'focus-ring relative flex min-h-14 shrink-0 snap-start flex-col items-center justify-center rounded-full font-semibold transition-colors',
              isToday
                ? cn('whitespace-nowrap bg-member-glow px-5 text-[15px] text-ink', active && 'ring-2 ring-brand ring-offset-2 ring-offset-canvas')
                : cn('min-w-12 px-2.5', active ? 'bg-brand text-ink' : 'text-fg hover:bg-surface'),
            )}
          >
            {isToday ? (
              <span>{t('member.ui.todayDate', { date: dateFmt.format(date) })}</span>
            ) : (
              <>
                <span className={cn('text-[11px] font-medium leading-none', active ? 'text-ink/75' : 'text-muted')}>{shortFmt.format(date)}</span>{' '}
                <span className="mt-1 text-base leading-none tabular">{numFmt.format(date)}</span>
                <span aria-hidden className={cn('mt-1 size-1 rounded-full', count > 0 ? (active ? 'bg-ink/60' : 'bg-brand') : 'bg-transparent')} />
              </>
            )}

          </button>
        );
      })}
    </div>
  );
}

/**
 * List row (reference "Trainings"): rounded leading icon tile, title, meta line, and on the right either a round
 * yellow action (`action`: an <a>/<button> you pass, e.g. a YouTube link with an aria-label) or a decorative play badge
 * when the whole row is a link (`to`). Without `to` it renders a plain <div> (wrap it in <li>/<article> as needed).
 */
export function ListRow({ to, icon, title, meta, action, badge = Boolean(to), className, children }: {
  to?: string;
  icon: React.ReactNode;
  title: React.ReactNode;
  meta?: React.ReactNode;
  /** Interactive trailing element (not allowed together with `to`: no nested links). */
  action?: React.ReactNode;
  /** Show the decorative round yellow play badge (default: when `to` is set). */
  badge?: boolean;
  className?: string;
  /** Extra content under the row (e.g. an exercise list). */
  children?: React.ReactNode;
}) {
  const row = (
    <div className="flex items-center gap-3">
      <span aria-hidden className="flex size-14 shrink-0 items-center justify-center rounded-2xl bg-surface-raised text-brand [&>svg]:size-6">{icon}</span>
      <div className="min-w-0 flex-1">
        <div className="block break-words font-display text-[17px] font-semibold leading-snug text-fg">{title}</div>
        {meta && <div className="mt-0.5 block text-sm text-muted">{meta}</div>}
      </div>
      {!to && action}
      {badge && !action && <PlayBadge />}
    </div>
  );
  const classes = cn('block rounded-card border border-white/[0.07] bg-surface p-3', to && 'focus-ring transition-colors hover:bg-surface-raised', className);
  if (to) return <Link to={to} className={classes}>{row}{children}</Link>;
  return <div className={classes}>{row}{children}</div>;
}

/** Full-width mint→peach call to action ("Start workout"). A link with `to`, otherwise a button. Ink text (AA). */
export function GradientButton({ to, onClick, type = 'button', disabled, children, className }: {
  to?: string;
  onClick?: () => void;
  type?: 'button' | 'submit';
  disabled?: boolean;
  children: React.ReactNode;
  className?: string;
}) {
  const classes = cn(
    'focus-ring flex min-h-14 w-full items-center justify-center gap-2 rounded-full bg-member-glow px-6 font-display text-base font-semibold text-ink transition-[filter] hover:brightness-105 disabled:cursor-not-allowed disabled:opacity-60 [&>svg]:size-5',
    className,
  );
  if (to) return <Link to={to} className={classes}>{children}</Link>;
  return <button type={type} onClick={onClick} disabled={disabled} className={classes}>{children}</button>;
}
