import type React from 'react';
import { Search, X } from 'lucide-react';
import { cn } from './cn';
import { Button } from './button';

export interface SearchInputProps extends Omit<React.ComponentPropsWithRef<'input'>, 'onChange' | 'value' | 'type'> {
  value: string;
  onChange: (value: string) => void;
  /** Accessible label (visually hidden). */
  label?: string;
}

/** Search box with icon and clear button. Pair with useDebouncedValue for server queries. */
export function SearchInput({ value, onChange, label = 'Search', placeholder = 'Search…', className, ...props }: SearchInputProps) {
  return (
    <div className={cn('relative min-w-0', className)}>
      <Search aria-hidden className="pointer-events-none absolute left-3.5 top-1/2 size-4 -translate-y-1/2 text-muted" />
      <input
        type="search"
        aria-label={label}
        value={value}
        placeholder={placeholder}
        onChange={(e) => onChange(e.target.value)}
        enterKeyHint="search"
        {...props}
        className="block min-h-11 w-full rounded-xl border border-line bg-surface py-2.5 pl-10 pr-10 text-[15px] text-fg placeholder:text-subtle focus:border-focus focus:outline-none focus:ring-2 focus:ring-focus/30 lg:min-h-10 lg:text-sm [&::-webkit-search-cancel-button]:hidden"
      />
      {value && (
        <button
          type="button"
          onClick={() => onChange('')}
          aria-label="Clear search"
          className="focus-ring absolute right-1 top-1/2 flex size-9 -translate-y-1/2 items-center justify-center rounded-full text-muted hover:text-fg"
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
  className?: string;
}

/** Filter row above data tables (DSD 4.3/4.4). Wraps on small screens. */
export function FilterBar({ search, children, actions, activeCount = 0, onClear, className }: FilterBarProps) {
  return (
    <div role="search" className={cn('mb-4 flex flex-col gap-3 lg:flex-row lg:items-end', className)}>
      <div className="flex min-w-0 flex-1 flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-end">
        {search && <SearchInput className="sm:w-72 sm:flex-none" value={search.value} onChange={search.onChange} placeholder={search.placeholder} label={search.label} />}
        {children}
        {onClear && activeCount > 0 && (
          <Button variant="ghost" size="sm" onClick={onClear} leftIcon={<X aria-hidden className="size-4" />}>
            Clear filters ({activeCount})
          </Button>
        )}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}
