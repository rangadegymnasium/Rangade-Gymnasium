import type React from 'react';
import { Link } from 'react-router-dom';
import { ChevronRight } from 'lucide-react';
import { cn } from './cn';

export interface ListItemProps {
  title: React.ReactNode;
  subtitle?: React.ReactNode;
  /** Left slot: Avatar or icon bubble. */
  leading?: React.ReactNode;
  /** Right slot: StatusChip, amount, time… */
  trailing?: React.ReactNode;
  /** Navigates on tap (renders a Link with chevron). */
  to?: string;
  onClick?: () => void;
  /** Hide the chevron on linked rows. */
  hideChevron?: boolean;
  /**
   * Subtitle overflow: 'wrap' (default) keeps every part whole — member IDs, receipt numbers and UTRs must never be cut —
   * and wraps onto more lines; 'truncate' keeps one line with an ellipsis (only for free text).
   */
  subtitleOverflow?: 'wrap' | 'truncate';
  /**
   * Where `trailing` sits: 'below-sm' (default) — under the subtitle on phones (< 640px) so names and IDs get the full
   * row width, at the right edge from sm; 'end' — always at the right edge (short trailing like a time or amount).
   */
  trailingPlacement?: 'below-sm' | 'end';
  className?: string;
}

/** Mobile list row (≥ 56px, full-row tap target). Use inside <ul className="divide-y divide-line"> or a Card. */
export function ListItem({ title, subtitle, leading, trailing, to, onClick, hideChevron, subtitleOverflow = 'wrap', trailingPlacement = 'below-sm', className }: ListItemProps) {
  const below = trailingPlacement === 'below-sm';
  const content = (
    <>
      {leading && <span className="shrink-0">{leading}</span>}
      <span className={cn('flex min-w-0 flex-1', below ? 'flex-col gap-1.5 sm:flex-row sm:items-center sm:gap-3' : 'items-center gap-3')}>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[15px] font-semibold text-fg">{title}</span>
          {subtitle && <span data-list-subtitle="" className={cn('mt-0.5 block text-xs text-muted', subtitleOverflow === 'truncate' ? 'truncate' : 'break-words')}>{subtitle}</span>}
        </span>
        {trailing && (
          <span
            data-list-trailing=""
            className={cn(
              'flex flex-wrap items-center gap-1',
              below ? 'self-start sm:max-w-[50%] sm:shrink-0 sm:self-auto sm:justify-end sm:text-right' : 'max-w-[50%] shrink-0 justify-end text-right',
            )}
          >
            {trailing}
          </span>
        )}
      </span>
      {(to || onClick) && !hideChevron && <ChevronRight aria-hidden className="size-4 shrink-0 text-subtle" />}
    </>
  );
  const classes = cn('flex min-h-14 w-full items-center gap-3 px-4 py-3 text-left', (to || onClick) && 'focus-ring transition-colors hover:bg-surface-raised active:bg-surface-raised', className);
  if (to) return <Link to={to} className={classes}>{content}</Link>;
  if (onClick) return <button type="button" onClick={onClick} className={classes}>{content}</button>;
  return <div className={classes}>{content}</div>;
}

/** Rounded icon bubble for list leading slots / quick actions. */
export function IconBubble({ children, tone = 'default', className }: { children: React.ReactNode; tone?: 'default' | 'accent' | 'positive' | 'info' | 'danger'; className?: string }) {
  const tones = {
    default: 'bg-surface-raised text-fg',
    accent: 'bg-brand text-ink',
    positive: 'bg-mint/20 text-positive-fg',
    info: 'bg-teal/15 text-info-fg',
    danger: 'bg-danger/15 text-danger-fg',
  };
  return <span aria-hidden className={cn('flex size-10 items-center justify-center rounded-full [&>svg]:size-5', tones[tone], className)}>{children}</span>;
}

/** Grid of large quick-action tiles (mobile home). */
export function QuickAction({ to, onClick, icon, label, tone = 'default' }: { to?: string; onClick?: () => void; icon: React.ReactNode; label: string; tone?: 'default' | 'accent' | 'positive' | 'info' }) {
  const classes = 'focus-ring flex min-h-24 flex-col items-start justify-between gap-3 rounded-3xl border border-line bg-surface p-4 text-left text-sm font-semibold text-fg transition-colors hover:bg-surface-raised';
  const body = (
    <>
      <IconBubble tone={tone}>{icon}</IconBubble>
      <span className="min-w-0 break-words">{label}</span>
    </>
  );
  if (to) return <Link to={to} className={classes}>{body}</Link>;
  return <button type="button" onClick={onClick} className={classes}>{body}</button>;
}
