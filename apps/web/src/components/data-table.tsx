import React, { useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ArrowDown, ArrowUp, ArrowUpDown, ChevronLeft, ChevronRight } from 'lucide-react';
import { cn } from './cn';
import { EmptyState, ErrorState } from './feedback';
import { Button } from './button';

export type SortDirection = 'asc' | 'desc';
export interface SortState {
  id: string;
  direction: SortDirection;
}

export interface DataTableColumn<T> {
  id: string;
  header: React.ReactNode;
  /** Cell renderer. Defaults to `String(row[id])`. */
  cell?: (row: T, index: number) => React.ReactNode;
  /** Enables sorting on this column. For client-side sorting also give `sortValue`. */
  sortable?: boolean;
  sortValue?: (row: T) => string | number | null | undefined;
  align?: 'left' | 'right' | 'center';
  /** Numeric/money columns: right-aligned tabular numerals. */
  numeric?: boolean;
  /** Hide the column below this breakpoint to keep tables readable on tablets. */
  hideBelow?: 'sm' | 'md' | 'lg' | 'xl';
  className?: string;
  headerClassName?: string;
  width?: string;
}

export interface DataTablePagination {
  /** 1-based page. */
  page: number;
  pageSize: number;
  /** Total rows across all pages (server count). */
  total: number;
  onPageChange: (page: number) => void;
}

export interface DataTableProps<T> {
  columns: DataTableColumn<T>[];
  rows: T[] | undefined;
  getRowId: (row: T) => string;
  /** Screen-reader caption describing the table. */
  caption: string;
  loading?: boolean;
  /** Error object/message — renders ErrorState with Retry. */
  error?: unknown;
  onRetry?: () => void;
  emptyTitle?: string;
  emptyDescription?: React.ReactNode;
  emptyAction?: React.ReactNode;
  /** Controlled sort (server-side). If omitted, sorts client-side using column.sortValue. */
  sort?: SortState | null;
  onSortChange?: (sort: SortState | null) => void;
  defaultSort?: SortState;
  /** Server-side pagination. */
  pagination?: DataTablePagination;
  /** Client-side pagination page size (ignored when `pagination` given). */
  pageSize?: number;
  onRowClick?: (row: T) => void;
  /** Row link (keyboard accessible: Enter opens). */
  rowHref?: (row: T) => string;
  /** Optional mobile rendering (< md) as a list instead of a table. */
  renderMobileRow?: (row: T) => React.ReactNode;
  /** Max height for the scroll area (sticky header scrolls within). */
  maxHeight?: string;
  dense?: boolean;
  className?: string;
  /** Rows to show in the loading skeleton. */
  loadingRows?: number;
}

const hideClass = { sm: 'hidden sm:table-cell', md: 'hidden md:table-cell', lg: 'hidden lg:table-cell', xl: 'hidden xl:table-cell' };

function compare(a: string | number | null | undefined, b: string | number | null | undefined) {
  if (a === b) return 0;
  if (a === null || a === undefined) return 1;
  if (b === null || b === undefined) return -1;
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  return String(a).localeCompare(String(b), 'en-IN', { numeric: true, sensitivity: 'base' });
}

export function DataTable<T>({
  columns,
  rows,
  getRowId,
  caption,
  loading,
  error,
  onRetry,
  emptyTitle = 'Nothing to show yet',
  emptyDescription,
  emptyAction,
  sort: controlledSort,
  onSortChange,
  defaultSort,
  pagination,
  pageSize,
  onRowClick,
  rowHref,
  renderMobileRow,
  maxHeight,
  dense,
  className,
  loadingRows = 6,
}: DataTableProps<T>) {
  const navigate = useNavigate();
  const [localSort, setLocalSort] = useState<SortState | null>(defaultSort ?? null);
  const [localPage, setLocalPage] = useState(1);
  const sort = controlledSort !== undefined ? controlledSort : localSort;
  const serverSorted = controlledSort !== undefined;

  const sortedRows = useMemo(() => {
    const list = rows ?? [];
    if (!sort || serverSorted) return list;
    const col = columns.find((c) => c.id === sort.id);
    if (!col?.sortValue) return list;
    const getter = col.sortValue;
    const out = [...list].sort((a, b) => compare(getter(a), getter(b)));
    return sort.direction === 'desc' ? out.reverse() : out;
  }, [rows, sort, serverSorted, columns]);

  const clientPaged = !pagination && pageSize ? sortedRows.slice((localPage - 1) * pageSize, localPage * pageSize) : sortedRows;
  const pageInfo: DataTablePagination | null = pagination ?? (pageSize ? { page: localPage, pageSize, total: sortedRows.length, onPageChange: setLocalPage } : null);

  const toggleSort = (col: DataTableColumn<T>) => {
    const next: SortState | null = !sort || sort.id !== col.id ? { id: col.id, direction: 'asc' } : sort.direction === 'asc' ? { id: col.id, direction: 'desc' } : null;
    if (onSortChange) onSortChange(next);
    if (!serverSorted) setLocalSort(next);
    setLocalPage(1);
  };

  const activate = (row: T) => {
    if (onRowClick) onRowClick(row);
    else if (rowHref) navigate(rowHref(row));
  };
  const interactive = Boolean(onRowClick || rowHref);
  const cellPad = dense ? 'px-3 py-2' : 'px-4 py-3';

  if (error && !loading) {
    return (
      <div className={cn('rounded-card border border-line bg-surface', className)}>
        <ErrorState error={error} onRetry={onRetry} compact />
      </div>
    );
  }

  const isEmpty = !loading && sortedRows.length === 0;

  return (
    <div className={cn('overflow-hidden rounded-card border border-line bg-surface shadow-card', className)}>
      {renderMobileRow && (
        <ul className="divide-y divide-line md:hidden" aria-label={caption} aria-busy={loading || undefined}>
          {loading
            ? Array.from({ length: Math.min(loadingRows, 4) }, (_, i) => (
                <li key={i} className="p-4">
                  <div className="skeleton h-4 w-2/3 rounded" />
                  <div className="skeleton mt-2 h-3 w-1/3 rounded" />
                </li>
              ))
            : clientPaged.map((row) => <li key={getRowId(row)}>{renderMobileRow(row)}</li>)}
        </ul>
      )}
      <div className={cn('overflow-auto', renderMobileRow && 'hidden md:block')} style={maxHeight ? { maxHeight } : undefined} tabIndex={maxHeight ? 0 : undefined} role={maxHeight ? 'region' : undefined} aria-label={maxHeight ? caption : undefined}>
        <table aria-busy={loading || undefined} className="w-full min-w-full border-separate border-spacing-0 text-left text-sm">
          <caption className="sr-only">{caption}</caption>
          <thead>
            <tr>
              {columns.map((col) => {
                const active = sort?.id === col.id;
                const ariaSort = active ? (sort.direction === 'asc' ? 'ascending' : 'descending') : col.sortable ? 'none' : undefined;
                const align = col.numeric ? 'right' : (col.align ?? 'left');
                return (
                  <th
                    key={col.id}
                    scope="col"
                    aria-sort={ariaSort}
                    style={col.width ? { width: col.width } : undefined}
                    className={cn(
                      'sticky top-0 z-10 whitespace-nowrap border-b border-line bg-surface-raised text-xs font-semibold uppercase tracking-wide text-muted',
                      cellPad,
                      align === 'right' && 'text-right',
                      align === 'center' && 'text-center',
                      col.hideBelow && hideClass[col.hideBelow],
                      col.headerClassName,
                    )}
                  >
                    {col.sortable ? (
                      <button
                        type="button"
                        onClick={() => toggleSort(col)}
                        className={cn('focus-ring -mx-1 inline-flex items-center gap-1 rounded px-1 uppercase hover:text-fg', active && 'text-fg')}
                      >
                        {col.header}
                        {active ? (
                          sort.direction === 'asc' ? <ArrowUp aria-hidden className="size-3.5" /> : <ArrowDown aria-hidden className="size-3.5" />
                        ) : (
                          <ArrowUpDown aria-hidden className="size-3.5 opacity-50" />
                        )}
                      </button>
                    ) : (
                      col.header
                    )}
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {loading &&
              Array.from({ length: loadingRows }, (_, i) => (
                <tr key={`sk-${i}`} aria-hidden>
                  {columns.map((col) => (
                    <td key={col.id} className={cn('border-b border-line', cellPad, col.hideBelow && hideClass[col.hideBelow])}>
                      <div className="skeleton h-4 w-full max-w-[10rem] rounded" />
                    </td>
                  ))}
                </tr>
              ))}
            {!loading &&
              clientPaged.map((row, index) => (
                <tr
                  key={getRowId(row)}
                  onClick={interactive ? () => activate(row) : undefined}
                  onKeyDown={interactive ? (e) => { if (e.target !== e.currentTarget) return; if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); activate(row); } } : undefined}
                  tabIndex={interactive ? 0 : undefined}
                  className={cn('group', interactive && 'cursor-pointer outline-none hover:bg-surface-raised focus-visible:bg-surface-raised focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-focus')}
                >
                  {columns.map((col) => {
                    const align = col.numeric ? 'right' : (col.align ?? 'left');
                    return (
                      <td
                        key={col.id}
                        className={cn(
                          'border-b border-line align-middle text-fg group-last:border-b-0',
                          cellPad,
                          align === 'right' && 'text-right',
                          align === 'center' && 'text-center',
                          col.numeric && 'tabular whitespace-nowrap',
                          col.hideBelow && hideClass[col.hideBelow],
                          col.className,
                        )}
                      >
                        {col.cell ? col.cell(row, index) : String((row as Record<string, unknown>)[col.id] ?? '—')}
                      </td>
                    );
                  })}
                </tr>
              ))}
          </tbody>
        </table>
      </div>
      {isEmpty && <EmptyState title={emptyTitle} description={emptyDescription} action={emptyAction} compact />}
      {pageInfo && pageInfo.total > pageInfo.pageSize && <Pagination {...pageInfo} />}
    </div>
  );
}

export function Pagination({ page, pageSize, total, onPageChange, className }: DataTablePagination & { className?: string }) {
  const pages = Math.max(1, Math.ceil(total / pageSize));
  const from = total === 0 ? 0 : (page - 1) * pageSize + 1;
  const to = Math.min(total, page * pageSize);
  return (
    <nav aria-label="Pagination" className={cn('flex flex-wrap items-center justify-between gap-2 border-t border-line px-4 py-2 text-sm text-muted', className)}>
      <span className="tabular" aria-live="polite">
        {from}–{to} of {total}
      </span>
      <div className="flex items-center gap-1">
        <Button variant="ghost" size="sm" onClick={() => onPageChange(page - 1)} disabled={page <= 1} aria-label="Previous page" leftIcon={<ChevronLeft aria-hidden className="size-4" />}>
          Prev
        </Button>
        <span className="px-2 tabular">
          {page} / {pages}
        </span>
        <Button variant="ghost" size="sm" onClick={() => onPageChange(page + 1)} disabled={page >= pages} aria-label="Next page" rightIcon={<ChevronRight aria-hidden className="size-4" />}>
          Next
        </Button>
      </div>
    </nav>
  );
}
