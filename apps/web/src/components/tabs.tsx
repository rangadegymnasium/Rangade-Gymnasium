import { useEffect, useId, useRef, useState } from 'react';
import type React from 'react';
import * as TabsPrimitive from '@radix-ui/react-tabs';
import { ChevronDown } from 'lucide-react';
import { useMediaQuery } from '@/hooks/useMediaQuery';
import { cn } from './cn';

export interface TabItem {
  value: string;
  label: React.ReactNode;
  /** Small count badge. */
  count?: number;
  disabled?: boolean;
  content?: React.ReactNode;
  /** Plain-text label for the compact select (very narrow screens) when `label` is not a string. */
  textLabel?: string;
}

export interface TabsProps {
  items: TabItem[];
  value?: string;
  defaultValue?: string;
  onValueChange?: (value: string) => void;
  /** Accessible name for the tab list. */
  label: string;
  /**
   * "underline" (admin sections): a row of separate rounded chips, the active one filled yellow (member-app look; the
   * name is kept for compatibility). "pill": segmented control in one rounded track (mobile).
   */
  variant?: 'underline' | 'pill';
  className?: string;
  listClassName?: string;
  /**
   * With at least this many tabs, very narrow screens (< 400px) get a labelled select instead of the tab strip
   * (default 6; pass 0 to always keep the strip).
   */
  selectFromCount?: number;
}

/**
 * Accessible tabs (Radix). Items with `content` render their panels; otherwise use value/onValueChange and render content yourself.
 * The strip scrolls sideways with snap and keeps the active tab in view; with many tabs on a very narrow screen it becomes a select.
 */
export function Tabs({ items, value, defaultValue, onValueChange, label, variant = 'underline', className, listClassName, selectFromCount = 6 }: TabsProps) {
  const [inner, setInner] = useState(() => defaultValue ?? items[0]?.value ?? '');
  const current = value ?? inner;
  const change = (next: string) => {
    if (value === undefined) setInner(next);
    onValueChange?.(next);
  };
  const listRef = useRef<HTMLDivElement>(null);
  const selectId = useId();
  const veryNarrow = useMediaQuery('(max-width: 399.98px)');
  const asSelect = selectFromCount > 0 && items.length >= selectFromCount && veryNarrow;

  // Keep the active tab visible in the scrolling strip (deep links, keyboard arrows) without scrolling the page.
  useEffect(() => {
    const list = listRef.current;
    if (!list || list.scrollWidth <= list.clientWidth) return;
    const active = list.querySelector<HTMLElement>('[data-state="active"]');
    if (!active) return;
    const left = active.getBoundingClientRect().left - list.getBoundingClientRect().left + list.scrollLeft;
    const right = left + active.offsetWidth;
    if (left < list.scrollLeft) list.scrollTo({ left: Math.max(0, left - 16) });
    else if (right > list.scrollLeft + list.clientWidth) list.scrollTo({ left: right - list.clientWidth + 16 });
  }, [current, asSelect]);

  // Edge fades show that more tabs are off-screen (the strip hides its scrollbar).
  const [edges, setEdges] = useState({ start: false, end: false });
  useEffect(() => {
    const list = listRef.current;
    if (!list || asSelect) return;
    const update = () => {
      const max = list.scrollWidth - list.clientWidth;
      setEdges((prev) => {
        const next = { start: list.scrollLeft > 2, end: max - list.scrollLeft > 2 };
        return prev.start === next.start && prev.end === next.end ? prev : next;
      });
    };
    update();
    list.addEventListener('scroll', update, { passive: true });
    const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(update);
    ro?.observe(list);
    return () => {
      list.removeEventListener('scroll', update);
      ro?.disconnect();
    };
  }, [asSelect, items.length]);
  const fade = edges.start && edges.end
    ? '[mask-image:linear-gradient(to_right,transparent,black_2.5rem,black_calc(100%-2.5rem),transparent)]'
    : edges.end
      ? '[mask-image:linear-gradient(to_right,black_calc(100%-2.5rem),transparent)]'
      : edges.start
        ? '[mask-image:linear-gradient(to_right,transparent,black_2.5rem)]'
        : '';

  if (asSelect) {
    const active = items.find((i) => i.value === current);
    return (
      <div className={className}>
        <label htmlFor={selectId} className="mb-1.5 block text-xs font-medium text-muted">{label}</label>
        <div className="relative">
          <select
            id={selectId}
            value={current}
            onChange={(e) => change(e.target.value)}
            className="block min-h-11 w-full appearance-none rounded-xl border border-line bg-surface py-2.5 pl-3.5 pr-10 text-base font-semibold text-fg focus:border-focus focus:outline-none focus:ring-2 focus:ring-focus/30"
          >
            {items.map((item) => (
              <option key={item.value} value={item.value} disabled={item.disabled}>
                {(item.textLabel ?? (typeof item.label === 'string' ? item.label : item.value)) + (item.count !== undefined ? ` (${item.count})` : '')}
              </option>
            ))}
          </select>
          <ChevronDown aria-hidden className="pointer-events-none absolute right-3.5 top-1/2 size-4 -translate-y-1/2 text-muted" />
        </div>
        {active?.content !== undefined && <div className="mt-4">{active.content}</div>}
      </div>
    );
  }

  return (
    <TabsPrimitive.Root value={current} onValueChange={change} className={className}>
      <TabsPrimitive.List
        ref={listRef}
        aria-label={label}
        data-overflow-start={edges.start || undefined}
        data-overflow-end={edges.end || undefined}
        className={cn(
          'scrollbar-none flex snap-x overflow-x-auto overscroll-x-contain',
          fade,
          variant === 'underline' ? 'scroll-px-1 gap-2 p-1' : 'gap-1 rounded-full bg-surface-sunken p-1',
          listClassName,
        )}
      >
        {items.map((item) => (
          <TabsPrimitive.Trigger
            key={item.value}
            value={item.value}
            disabled={item.disabled}
            // Without `content` the caller renders the panel itself, so Radix's generated panel id would dangle (axe aria-valid-attr-value).
            {...(item.content === undefined ? { 'aria-controls': undefined } : {})}
            className={cn(
              'group focus-ring inline-flex min-h-11 shrink-0 snap-start items-center gap-2 whitespace-nowrap rounded-full text-sm font-semibold text-muted transition-colors hover:text-fg disabled:opacity-40 data-[state=active]:bg-brand data-[state=active]:text-ink',
              variant === 'underline'
                ? 'border border-line bg-surface px-4 hover:bg-surface-raised data-[state=active]:border-brand data-[state=active]:hover:bg-brand'
                : 'flex-1 justify-center px-4',
            )}
          >
            {item.label}
            {item.count !== undefined && (
              <span className="rounded-full bg-line px-1.5 text-[11px] font-bold leading-5 tabular text-fg group-data-[state=active]:bg-ink/15 group-data-[state=active]:text-ink">{item.count}</span>
            )}
          </TabsPrimitive.Trigger>
        ))}
      </TabsPrimitive.List>
      {items.map((item) =>
        item.content !== undefined ? (
          <TabsPrimitive.Content key={item.value} value={item.value} className="focus-ring mt-4 rounded-lg">
            {item.content}
          </TabsPrimitive.Content>
        ) : null,
      )}
    </TabsPrimitive.Root>
  );
}

export const TabsRoot = TabsPrimitive.Root;
export const TabsList = TabsPrimitive.List;
export const TabsTrigger = TabsPrimitive.Trigger;
export const TabsContent = TabsPrimitive.Content;
