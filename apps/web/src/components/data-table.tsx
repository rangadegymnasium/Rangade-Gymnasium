import React, { useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import * as DropdownMenu from '@radix-ui/react-dropdown-menu';
import { ArrowDown, ArrowUp, ArrowUpDown, ChevronLeft, ChevronRight, MoreHorizontal } from 'lucide-react';
import { useMediaQuery } from '@/hooks/useMediaQuery';
import { cn } from './cn';
import { portalThemeClass } from './portal-theme';
import { EmptyState, ErrorState } from './feedback';
import { Button, IconButton } from './button';
import { useT } from '@/lib/i18n';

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
  /** Marks the column used as the card title in the phone card layout (default: the first column). */
  primary?: boolean;
  /**
   * Role of this column in the phone card layout (< md): 'title' (card heading), 'field' (label + value row, default),
   * 'actions' (button row at the bottom of the card; default for a column with id "actions"), 'hidden' (omitted).
   */
  mobile?: 'title' | 'field' | 'actions' | 'hidden';
  /** Card-layout label when `header` is not plain text. */
  mobileLabel?: string;
}

/** Item of a row's overflow (⋯) menu, see DataTableProps.rowActions. */
export interface DataTableRowAction {
  label: string;
  onSelect: () => void;
  icon?: React.ReactNode;
  destructive?: boolean;
  disabled?: boolean;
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
  /** Optional custom phone rendering (< md) as a list instead of a table. Takes precedence over `mobileLayout`. */
  renderMobileRow?: (row: T) => React.ReactNode;
  /**
   * Phone layout (< md) when `renderMobileRow` is not given. 'cards' (default): every row becomes a stacked card
   * (title column, label/value rows, action row). 'table': keep the table; it scrolls sideways inside its frame.
   */
  mobileLayout?: 'cards' | 'table';
  /**
   * Minimum table width for genuinely wide tables (e.g. '56rem'). The table then scrolls sideways inside its frame
   * (keyboard-focusable region with edge shadows) instead of squeezing columns.
   */
  minWidth?: string;
  /** Per-row overflow menu (⋯): last column on ≥ md, next to the card title on phones. */
  rowActions?: (row: T) => DataTableRowAction[];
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
  emptyTitle,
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
  mobileLayout = 'cards',
  minWidth,
  rowActions,
  maxHeight,
  dense,
  className,
  loadingRows = 6,
}: DataTableProps<T>) {
  const t = useT();
  const navigate = useNavigate();
  // JS (not CSS) switch so only one layout is in the DOM: no duplicate text for tests / find-in-page.
  // Unknown (no matchMedia) → table, the pre-existing behaviour.
  const isPhone = useMediaQuery('(max-width: 767.98px)');
  const cardMode = !renderMobileRow && mobileLayout === 'cards' && isPhone;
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

  const totalPages = pageSize ? Math.max(1, Math.ceil(sortedRows.length / pageSize)) : 1;
  const effectivePage = Math.min(localPage, totalPages);
  const clientPaged = !pagination && pageSize ? sortedRows.slice((effectivePage - 1) * pageSize, effectivePage * pageSize) : sortedRows;
  const pageInfo: DataTablePagination | null = pagination ?? (pageSize ? { page: effectivePage, pageSize, total: sortedRows.length, onPageChange: setLocalPage } : null);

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
  const scrollRegion = Boolean(maxHeight || minWidth);

  if (cardMode) {
    return (
      <div className={cn('overflow-hidden rounded-card border border-line bg-surface shadow-card', className)}>
        <ul className="divide-y divide-line" aria-label={caption} aria-busy={loading || undefined} data-layout="cards">
          {loading
            ? Array.from({ length: Math.min(loadingRows, 4) }, (_, i) => (
                <li key={i} className="space-y-2 p-4" aria-hidden>
                  <div className="skeleton h-4 w-2/3 rounded" />
                  <div className="skeleton h-3 w-1/2 rounded" />
                  <div className="skeleton h-3 w-1/3 rounded" />
                </li>
              ))
            : clientPaged.map((row, index) => (
                <li key={getRowId(row)}>
                  <RowCard row={row} index={index} columns={columns} interactive={interactive} onActivate={activate} actions={rowActions?.(row)} />
                </li>
              ))}
        </ul>
        {isEmpty && <EmptyState title={emptyTitle ?? t('common.empty.nothingToShow')} description={emptyDescription} action={emptyAction} compact />}
        {pageInfo && pageInfo.total > pageInfo.pageSize && <Pagination {...pageInfo} />}
      </div>
    );
  }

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
      <div
        className={cn('overflow-auto overscroll-x-contain', minWidth && 'scroll-shadow-x', renderMobileRow && 'hidden md:block')}
        style={maxHeight ? { maxHeight } : undefined}
        tabIndex={scrollRegion ? 0 : undefined}
        role={scrollRegion ? 'region' : undefined}
        aria-label={scrollRegion ? caption : undefined}
      >
        <table aria-busy={loading || undefined} className="w-full min-w-full border-separate border-spacing-0 text-left text-sm" style={minWidth ? { minWidth } : undefined}>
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
                      // Sticky only where the table has room; on phones a sticky header just covers rows.
                      'whitespace-nowrap border-b md:sticky md:top-0 md:z-10 border-line bg-surface-raised text-xs font-semibold uppercase tracking-wide text-muted',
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
                        // 44px tall hit area on touch without making the header row taller on desktop (negative margin).
                        className={cn('focus-ring -mx-1 -my-2 inline-flex min-h-11 items-center gap-1 rounded px-1 uppercase hover:text-fg lg:min-h-8 coarse:min-h-11', active && 'text-fg')}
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
              {rowActions && (
                <th scope="col" className={cn('w-12 border-b border-line bg-surface-raised md:sticky md:top-0 md:z-10', cellPad)}>
                  <span className="sr-only">{t('common.actions')}</span>
                </th>
              )}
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
                  {rowActions && <td className={cn('border-b border-line', cellPad)} />}
                </tr>
              ))}
            {!loading &&
              clientPaged.map((row, index) => (
                <tr
                  key={getRowId(row)}
                  role={interactive ? 'button' : undefined}
                  onClick={interactive ? (e) => {
                    if ((e.target as HTMLElement).closest('a,button,input,select,textarea,[role="button"],[role="checkbox"]')) return;
                    activate(row);
                  } : undefined}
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
                        {renderCell(col, row, index)}
                      </td>
                    );
                  })}
                  {rowActions && (
                    <td className={cn('border-b border-line py-1 pl-1 pr-2 text-right align-middle group-last:border-b-0')}>
                      <RowActionsMenu actions={rowActions(row)} />
                    </td>
                  )}
                </tr>
              ))}
          </tbody>
        </table>
      </div>
      {isEmpty && <EmptyState title={emptyTitle ?? t('common.empty.nothingToShow')} description={emptyDescription} action={emptyAction} compact />}
      {pageInfo && pageInfo.total > pageInfo.pageSize && <Pagination {...pageInfo} />}
    </div>
  );
}

function renderCell<T>(col: DataTableColumn<T>, row: T, index: number): React.ReactNode {
  return col.cell ? col.cell(row, index) : String((row as Record<string, unknown>)[col.id] ?? '—');
}

function mobileRole<T>(col: DataTableColumn<T>): NonNullable<DataTableColumn<T>['mobile']> {
  if (col.mobile) return col.mobile;
  if (col.primary) return 'title';
  return col.id === 'actions' ? 'actions' : 'field';
}

/** Phone layout of one row: title, label/value rows, action row. Same click/keyboard behaviour as a table row. */
function RowCard<T>({ row, index, columns, interactive, onActivate, actions }: {
  row: T;
  index: number;
  columns: DataTableColumn<T>[];
  interactive: boolean;
  onActivate: (row: T) => void;
  actions?: DataTableRowAction[];
}) {
  const titleCol = columns.find((c) => mobileRole(c) === 'title') ?? columns.find((c) => mobileRole(c) === 'field');
  const fields = columns.filter((c) => c !== titleCol && mobileRole(c) === 'field');
  const actionCols = columns.filter((c) => mobileRole(c) === 'actions');
  // Clicks on controls inside the card (buttons, links, inputs) do their own thing.
  const fromControl = (target: EventTarget | null) =>
    target instanceof Element && Boolean(target.closest('a,button,input,select,textarea,label,[role="menuitem"]'));
  return (
    <div
      data-row-card=""
      onClick={interactive ? (e) => { if (!fromControl(e.target)) onActivate(row); } : undefined}
      onKeyDown={interactive ? (e) => { if (e.target !== e.currentTarget) return; if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onActivate(row); } } : undefined}
      tabIndex={interactive ? 0 : undefined}
      className={cn('flex min-w-0 flex-col gap-2 p-4', interactive && 'cursor-pointer outline-none hover:bg-surface-raised focus-visible:bg-surface-raised focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-focus')}
    >
      {(titleCol || (actions && actions.length > 0)) && (
        <div className="flex min-w-0 items-start gap-2">
          <div className="min-w-0 flex-1 break-words text-[15px] font-semibold text-fg [overflow-wrap:anywhere]">{titleCol ? renderCell(titleCol, row, index) : null}</div>
          {actions && actions.length > 0 && <RowActionsMenu actions={actions} className="-mr-2 -mt-2" />}
        </div>
      )}
      {fields.length > 0 && (
        <dl className="grid grid-cols-[minmax(0,2fr)_minmax(0,3fr)] gap-x-3 gap-y-1.5 text-sm">
          {fields.map((col) => (
            <React.Fragment key={col.id}>
              <dt className="min-w-0 break-words text-xs font-medium leading-5 text-muted">{col.mobileLabel ?? col.header}</dt>
              <dd className={cn('min-w-0 break-words text-fg [overflow-wrap:anywhere]', col.numeric && 'tabular')}>{renderCell(col, row, index)}</dd>
            </React.Fragment>
          ))}
        </dl>
      )}
      {actionCols.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 pt-1">
          {actionCols.map((col) => <React.Fragment key={col.id}>{renderCell(col, row, index)}</React.Fragment>)}
        </div>
      )}
    </div>
  );
}

/** Overflow (⋯) menu for row actions. The menu is portaled, so it reads the active theme from the document. */
function RowActionsMenu({ actions, className }: { actions: DataTableRowAction[]; className?: string }) {
  const t = useT();
  if (actions.length === 0) return null;
  const theme = portalThemeClass();
  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger asChild>
        <IconButton label={t('common.moreActions')} icon={<MoreHorizontal aria-hidden className="size-5" />} size="sm" className={className} />
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content align="end" sideOffset={4} collisionPadding={8} className={cn(theme, 'z-[70] min-w-48 max-w-[calc(100vw-1rem)] rounded-2xl border border-line bg-surface p-1.5 text-fg shadow-lift animate-fade-in')}>
          {actions.map((a) => (
            <DropdownMenu.Item
              key={a.label}
              disabled={a.disabled}
              onSelect={a.onSelect}
              className={cn(
                'flex min-h-11 cursor-pointer items-center gap-2 rounded-xl px-3 text-sm outline-none data-[disabled]:cursor-not-allowed data-[highlighted]:bg-surface-raised data-[disabled]:opacity-50 lg:min-h-10',
                a.destructive && 'text-danger-fg',
              )}
            >
              {a.icon}
              {a.label}
            </DropdownMenu.Item>
          ))}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}

export function Pagination({ page, pageSize, total, onPageChange, className }: DataTablePagination & { className?: string }) {
  const t = useT();
  const pages = Math.max(1, Math.ceil(total / pageSize));
  const from = total === 0 ? 0 : (page - 1) * pageSize + 1;
  const to = Math.min(total, page * pageSize);
  return (
    <nav aria-label={t('common.pagination.label')} className={cn('flex flex-wrap items-center justify-between gap-2 border-t border-line px-4 py-2 text-sm text-muted', className)}>
      <span className="tabular" aria-live="polite">
        {t('common.pagination.range', { from, to, total })}
      </span>
      <div className="flex items-center gap-1">
        <Button variant="ghost" size="sm" onClick={() => onPageChange(page - 1)} disabled={page <= 1} aria-label={t('common.pagination.previousPage')} leftIcon={<ChevronLeft aria-hidden className="size-4" />}>
          {t('common.pagination.prev')}
        </Button>
        <span className="px-2 tabular">
          {page} / {pages}
        </span>
        <Button variant="ghost" size="sm" onClick={() => onPageChange(page + 1)} disabled={page >= pages} aria-label={t('common.pagination.nextPage')} rightIcon={<ChevronRight aria-hidden className="size-4" />}>
          {t('common.pagination.next')}
        </Button>
      </div>
    </nav>
  );
}
