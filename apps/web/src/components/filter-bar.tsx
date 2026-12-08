import { useState } from 'react';
import type React from 'react';
import { Search, SlidersHorizontal, X } from 'lucide-react';
import { useMediaQuery } from '@/hooks/useMediaQuery';
import { cn } from './cn';
import { Button } from './button';
import { Sheet } from './dialog';
import { useT } from '@/lib/i18n';

export interface SearchInputProps extends Omit<React.ComponentPropsWithRef<'input'>, 'onChange' | 'value' | 'type'> {
  value: string;
  onChange: (value: string) => void;
  /** Accessible label (visually hidden). */
  label?: string;
}

/** Search box with icon and clear button. Pair with useDebouncedValue for server queries. */
export function SearchInput({ value, onChange, label, placeholder, className, ...props }: SearchInputProps) {
  const t = useT();
  return (
    <div className={cn('relative min-w-0', className)}>
      <Search aria-hidden className="pointer-events-none absolute left-3.5 top-1/2 size-4 -translate-y-1/2 text-muted" />
      <input
        type="search"
        aria-label={label ?? t('common.search')}
        value={value}
        placeholder={placeholder ?? t('common.searchPlaceholder')}
        onChange={(e) => onChange(e.target.value)}
        enterKeyHint="search"
        {...props}
        className="block min-h-11 w-full rounded-full border border-line bg-surface py-2.5 pl-10 pr-11 text-base text-fg placeholder:text-subtle focus:border-focus focus:outline-none focus:ring-2 focus:ring-focus/30 lg:min-h-10 lg:text-sm coarse:min-h-11 coarse:text-base [&::-webkit-search-cancel-button]:hidden"
      />
      {value && (
        <button
          type="button"
          onClick={() => onChange('')}
          aria-label={t('common.clearSearch')}
          className="focus-ring absolute right-0 top-1/2 flex size-11 -translate-y-1/2 items-center justify-center rounded-full text-muted hover:text-fg lg:size-10 coarse:size-11"
        >
          <X aria-hidden className="size-4" />
        </button>
      )}
    </div>
  );
}

export interface FilterBarProps {
  /** Search box config. */
  search?: { value: string; onChange: (value: string) => void; placeholder?: string; label?: string };
  /** Filter controls (Select, DateInput…). Give each an aria-label or label. */
  children?: React.ReactNode;
  /** Right-aligned actions (Export, New…). */
  actions?: React.ReactNode;
  /** Number of active filters; shows a "Clear filters" button when > 0 and onClear is given. */
  activeCount?: number;
  onClear?: () => void;
  /** Quick-filter chips (e.g. status Chips/toggle buttons): one row that scrolls sideways with snap on phones, wraps from sm. */
  chips?: React.ReactNode;
  /** Phones (< sm): filter controls move into a "Filters" bottom sheet (default true). Set false for one or two tiny controls. */
  collapseOnPhone?: boolean;
  className?: string;
}

/** Horizontal chip row: scrolls sideways with snap on phones, wraps from sm. */
export function ChipRow({ children, label, className }: { children: React.ReactNode; label?: string; className?: string }) {
  return (
    <div
      role={label ? 'group' : undefined}
      aria-label={label}
      className={cn(
        'scrollbar-none -mx-4 flex snap-x snap-mandatory scroll-px-4 gap-2 overflow-x-auto px-4 pb-1 sm:mx-0 sm:flex-wrap sm:overflow-visible sm:px-0 [&>*]:shrink-0 [&>*]:snap-start',
        className,
      )}
    >
      {children}
    </div>
  );
}

/**
 * Filter row above data tables (DSD 4.3/4.4). Wraps from sm; on phones the search is full width and the filter controls
 * collapse into a "Filters (n)" button that opens a bottom sheet.
 */
export function FilterBar({ search, children, actions, activeCount = 0, onClear, chips, collapseOnPhone = true, className }: FilterBarProps) {
  const t = useT();
  const isPhone = useMediaQuery('(max-width: 639.98px)');
  const [sheetOpen, setSheetOpen] = useState(false);
  if (isPhone && collapseOnPhone && children) {
    return (
      <div role="search" className={cn('mb-4 flex flex-col gap-3', className)} data-layout="collapsed">
        {search && <SearchInput className="w-full" value={search.value} onChange={search.onChange} placeholder={search.placeholder} label={search.label} />}
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="secondary" size="sm" aria-haspopup="dialog" onClick={() => setSheetOpen(true)} leftIcon={<SlidersHorizontal aria-hidden className="size-4" />}>
            {activeCount > 0 ? t('common.filtersCount', { count: activeCount }) : t('common.filters')}
          </Button>
          {onClear && activeCount > 0 && (
            <Button variant="ghost" size="sm" onClick={onClear} leftIcon={<X aria-hidden className="size-4" />}>
              {t('common.clear')}
            </Button>
          )}
          {actions && <div className="ml-auto flex flex-wrap items-center justify-end gap-2">{actions}</div>}
        </div>
        {chips && <ChipRow>{chips}</ChipRow>}
        <Sheet
          open={sheetOpen}
          onOpenChange={setSheetOpen}
          side="bottom"
          title={t('common.filters')}
          footer={
            <>
              {onClear && (
                <Button variant="secondary" onClick={onClear} disabled={activeCount === 0}>
                  {t('common.clearAll')}
                </Button>
              )}
              <Button onClick={() => setSheetOpen(false)}>{t('common.showResults')}</Button>
            </>
          }
        >
          <div className="flex flex-col gap-3 pb-2 [&>*]:w-full">{children}</div>
        </Sheet>
      </div>
    );
  }
  return (
    <div role="search" className={cn('mb-4 flex flex-col gap-3 lg:flex-row lg:flex-wrap lg:items-end', className)}>
      <div className="flex min-w-0 flex-1 flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-end">
        {search && <SearchInput className="w-full sm:w-72 sm:flex-none" value={search.value} onChange={search.onChange} placeholder={search.placeholder} label={search.label} />}
        {children}
        {onClear && activeCount > 0 && (
          <Button variant="ghost" size="sm" onClick={onClear} leftIcon={<X aria-hidden className="size-4" />}>
            {t('common.clearFiltersCount', { count: activeCount })}
          </Button>
        )}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
      {chips && <ChipRow className="lg:basis-full">{chips}</ChipRow>}
    </div>
  );
}
