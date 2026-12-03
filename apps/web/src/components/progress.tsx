import type React from 'react';
import { cn } from './cn';

type ProgressTone = 'accent' | 'positive' | 'info' | 'warn' | 'danger';

const strokeColour: Record<ProgressTone, string> = {
  accent: '#F9C541',
  positive: '#ABD4BF',
  info: '#29B8C8',
  warn: '#E5A33A',
  danger: '#E4634C',
};

const barColour: Record<ProgressTone, string> = {
  accent: 'bg-brand',
  positive: 'bg-mint',
  info: 'bg-teal',
  warn: 'bg-warn',
  danger: 'bg-danger',
};

function pct(value: number, max: number) {
  if (!Number.isFinite(value) || max <= 0) return 0;
  return Math.min(100, Math.max(0, (value / max) * 100));
}

export interface ProgressRingProps {
  value: number;
  max?: number;
  /** Pixel diameter. Default 96. */
  size?: number;
  /** Stroke width in px. Default 10. */
  thickness?: number;
  tone?: ProgressTone;
  /** Accessible label, e.g. "Days remaining in membership". */
  label: string;
  /** Text read by screen readers for the value, e.g. "12 of 30 days". */
  valueText?: string;
  /** Centre content; defaults to the value. */
  children?: React.ReactNode;
  className?: string;
}

/** Circular progress (e.g. days remaining). Rounded caps, track uses the theme line colour. */
export function ProgressRing({ value, max = 100, size = 96, thickness = 10, tone = 'accent', label, valueText, children, className }: ProgressRingProps) {
  const r = (size - thickness) / 2;
  const c = 2 * Math.PI * r;
  const p = pct(value, max);
  return (
    <div
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={max}
      aria-valuenow={Math.round(Math.min(Math.max(value, 0), max))}
      aria-valuetext={valueText}
      className={cn('relative inline-flex shrink-0 items-center justify-center', className)}
      style={{ width: size, height: size }}
    >
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} className="-rotate-90" aria-hidden>
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" strokeWidth={thickness} className="stroke-line" />
        <circle
          cx={size / 2}
          cy={size / 2}
          r={r}
          fill="none"
          stroke={strokeColour[tone]}
          strokeWidth={thickness}
          strokeLinecap="round"
          strokeDasharray={c}
          strokeDashoffset={c - (p / 100) * c}
          style={{ transition: 'stroke-dashoffset 0.6s cubic-bezier(0.22,1,0.36,1)' }}
        />
      </svg>
      <div className="absolute inset-0 flex flex-col items-center justify-center text-center">
        {children ?? <span className="font-display text-xl font-bold tabular">{Math.round(value)}</span>}
      </div>
    </div>
  );
}

export interface ProgressBarProps {
  value: number;
  max?: number;
  tone?: ProgressTone;
  label: string;
  /** Show label + value text above the bar. */
  showLabel?: boolean;
  valueText?: string;
  size?: 'sm' | 'md';
  className?: string;
}

export function ProgressBar({ value, max = 100, tone = 'accent', label, showLabel, valueText, size = 'md', className }: ProgressBarProps) {
  const p = pct(value, max);
  return (
    <div className={className}>
      {showLabel && (
        <div className="mb-1.5 flex items-center justify-between gap-2 text-xs">
          <span className="font-medium text-muted">{label}</span>
          <span className="font-semibold tabular text-fg">{valueText ?? `${Math.round(p)}%`}</span>
        </div>
      )}
      <div
        role="progressbar"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={max}
        aria-valuenow={Math.round(Math.min(Math.max(value, 0), max))}
        aria-valuetext={valueText}
        className={cn('w-full overflow-hidden rounded-full bg-line/70', size === 'sm' ? 'h-1.5' : 'h-2.5')}
      >
        <div className={cn('h-full rounded-full transition-[width] duration-500', barColour[tone])} style={{ width: `${p}%` }} />
      </div>
    </div>
  );
}

/** Tone helper for membership days remaining. */
export function daysRemainingTone(days: number | null | undefined): ProgressTone {
  if (days === null || days === undefined || days < 0) return 'danger';
  if (days <= 4) return 'warn';
  return 'positive';
}
