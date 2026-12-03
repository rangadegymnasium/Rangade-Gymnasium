import type React from 'react';
import * as TabsPrimitive from '@radix-ui/react-tabs';
import { cn } from './cn';

export interface TabItem {
  value: string;
  label: React.ReactNode;
  /** Small count badge. */
  count?: number;
  disabled?: boolean;
  content?: React.ReactNode;
}

export interface TabsProps {
  items: TabItem[];
  value?: string;
  defaultValue?: string;
  onValueChange?: (value: string) => void;
  /** Accessible name for the tab list. */
  label: string;
  /** "underline" for admin detail pages, "pill" for mobile segmented controls. */
  variant?: 'underline' | 'pill';
  className?: string;
  listClassName?: string;
}

/** Accessible tabs (Radix). Items with `content` render their panels; otherwise use value/onValueChange and render content yourself. */
export function Tabs({ items, value, defaultValue, onValueChange, label, variant = 'underline', className, listClassName }: TabsProps) {
  return (
    <TabsPrimitive.Root value={value} defaultValue={defaultValue ?? items[0]?.value} onValueChange={onValueChange} className={className}>
      <TabsPrimitive.List
        aria-label={label}
        className={cn(
          'scrollbar-none flex overflow-x-auto',
          variant === 'underline' ? 'gap-1 border-b border-line' : 'gap-1 rounded-full bg-surface-sunken p-1',
          listClassName,
        )}
      >
        {items.map((item) => (
          <TabsPrimitive.Trigger
            key={item.value}
            value={item.value}
            disabled={item.disabled}
            className={cn(
              'focus-ring inline-flex min-h-11 shrink-0 items-center gap-2 whitespace-nowrap text-sm font-semibold text-muted transition-colors hover:text-fg disabled:opacity-40',
              variant === 'underline'
                ? '-mb-px border-b-2 border-transparent px-3 data-[state=active]:border-brand data-[state=active]:text-fg lg:min-h-10'
                : 'flex-1 justify-center rounded-full px-4 data-[state=active]:bg-brand data-[state=active]:text-ink',
            )}
          >
            {item.label}
            {item.count !== undefined && (
              <span className="rounded-full bg-line px-1.5 text-[11px] font-bold leading-5 tabular text-fg">{item.count}</span>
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
