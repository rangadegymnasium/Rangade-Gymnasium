import type React from 'react';
import { cn } from './cn';
import { useT } from '@/lib/i18n';

export interface TimelineItem {
  id: string;
  title: React.ReactNode;
  /** Pre-formatted time (use lib/dates formatters — display in Asia/Kolkata). */
  time?: React.ReactNode;
  description?: React.ReactNode;
  icon?: React.ReactNode;
  tone?: 'default' | 'accent' | 'positive' | 'info' | 'warn' | 'danger';
  /** Trailing content such as an amount or StatusChip. */
  trailing?: React.ReactNode;
}

const dot = {
  default: 'bg-surface-raised text-muted ring-line',
  accent: 'bg-brand text-ink ring-brand/40',
  positive: 'bg-mint/25 text-positive-fg ring-mint/40',
  info: 'bg-teal/20 text-info-fg ring-teal/30',
  warn: 'bg-warn/20 text-warn-fg ring-warn/40',
  danger: 'bg-danger/15 text-danger-fg ring-danger/30',
};

/** Vertical activity timeline (payments, renewals, audit, attendance history). */
export function Timeline({ items, className, label }: { items: TimelineItem[]; className?: string; label?: string }) {
  const t = useT();
  return (
    <ol aria-label={label ?? t('common.activity')} className={cn('relative', className)}>
      {items.map((item, i) => (
        <li key={item.id} className="relative flex gap-3 pb-5 last:pb-0">
          {i < items.length - 1 && <span aria-hidden className="absolute left-4 top-9 -ml-px h-[calc(100%-2.25rem)] w-0.5 bg-line" />}
          <span aria-hidden className={cn('relative z-[1] flex size-8 shrink-0 items-center justify-center rounded-full ring-4 ring-inset [&>svg]:size-4', dot[item.tone ?? 'default'])}>
            {item.icon ?? <span className="size-2 rounded-full bg-current" />}
          </span>
          <div className="min-w-0 flex-1 pt-1">
            <div className="flex items-start justify-between gap-3">
              <p className="min-w-0 flex-1 break-words text-sm font-semibold text-fg">{item.title}</p>
              {item.trailing && <div className="shrink-0 text-right text-sm">{item.trailing}</div>}
            </div>
            {item.time && <p className="mt-0.5 text-xs tabular text-muted">{item.time}</p>}
            {item.description && <div className="break-anywhere mt-1 text-sm text-muted">{item.description}</div>}
          </div>
        </li>
      ))}
    </ol>
  );
}
