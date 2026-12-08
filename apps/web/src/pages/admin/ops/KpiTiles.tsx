import type React from 'react';
import { cn } from '@/components/ui';

export interface KpiTile {
  label: string;
  value: React.ReactNode;
  /** Small coloured icon before the label (decorative), as on the member StatCard. */
  icon?: React.ReactNode;
  /** Colour of the icon and the value. All tones are AA on the dark cards (#1E1E1E). */
  tone?: 'default' | 'accent' | 'positive' | 'info' | 'warn' | 'danger';
  /** Small line under the value (unit or context). */
  hint?: React.ReactNode;
  /** Decorative mini chart (MiniRing / MiniBars / Sparkline); the numbers it shows must also be in the text. */
  viz?: React.ReactNode;
}

const VALUE_TONE: Record<NonNullable<KpiTile['tone']>, string> = {
  default: 'text-fg',
  accent: 'text-fg',
  positive: 'text-positive-fg',
  info: 'text-info-fg',
  warn: 'text-warn-fg',
  danger: 'text-danger-fg',
};
const ICON_TONE: Record<NonNullable<KpiTile['tone']>, string> = {
  default: 'text-brand',
  accent: 'text-brand',
  positive: 'text-positive-fg',
  info: 'text-info-fg',
  warn: 'text-warn-fg',
  danger: 'text-danger-fg',
};

/**
 * Admin KPI tiles in the member app's StatCard look (dark rounded card, small coloured icon + label, big number,
 * optional mini chart) but not links: a description list, so each figure is read with its label.
 */
export function KpiTiles({ items, className, label }: { items: KpiTile[]; className?: string; label?: string }) {
  return (
    <dl aria-label={label} className={cn('grid grid-cols-2 gap-3 lg:grid-cols-4', className)}>
      {items.map((item) => {
        const tone = item.tone ?? 'default';
        return (
          <div key={item.label} className="flex min-w-0 flex-col gap-3 rounded-card border border-white/[0.07] bg-surface p-4">
            <dt className="flex min-w-0 items-center gap-2 text-sm font-medium text-fg">
              {item.icon && <span aria-hidden className={cn('flex shrink-0 [&>svg]:size-[1.125rem]', ICON_TONE[tone])}>{item.icon}</span>}
              <span className="min-w-0 break-words">{item.label}</span>
            </dt>
            <dd className="mt-auto flex items-end justify-between gap-2">
              <span className="min-w-0">
                <span className={cn('block break-words font-display text-[1.6rem] font-semibold leading-none tabular', VALUE_TONE[tone])}>{item.value}</span>
                {item.hint && <span className="mt-1.5 block text-xs text-muted">{item.hint}</span>}
              </span>
              {item.viz && <span aria-hidden className="shrink-0">{item.viz}</span>}
            </dd>
          </div>
        );
      })}
    </dl>
  );
}
