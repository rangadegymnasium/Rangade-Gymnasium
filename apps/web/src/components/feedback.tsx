import type React from 'react';
import { AlertOctagon, Inbox, Lock, RefreshCw, WifiOff } from 'lucide-react';
import { Link } from 'react-router-dom';
import { cn } from './cn';
import { Button, buttonStyles } from './button';
import { userMessageForError } from '@/lib/api/errors';
import { useT } from '@/lib/i18n';

/* Skeleton ----------------------------------------------------------- */

export function Skeleton({ className, rounded = 'md' }: { className?: string; rounded?: 'md' | 'full' | 'card' }) {
  return <div aria-hidden className={cn('skeleton', rounded === 'full' ? 'rounded-full' : rounded === 'card' ? 'rounded-card' : 'rounded-lg', className)} />;
}

/** Ready-made page skeleton: header + metric tiles + list rows. Announces "Loading". */
export function LoadingState({ label, variant = 'list', className }: { label?: string; variant?: 'list' | 'cards' | 'detail'; className?: string }) {
  const t = useT();
  return (
    <div role="status" aria-live="polite" className={cn('space-y-4', className)}>
      <span className="sr-only">{label ?? t('common.loading')}…</span>
      {variant === 'cards' && (
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          {Array.from({ length: 4 }, (_, i) => <Skeleton key={i} rounded="card" className="h-28" />)}
        </div>
      )}
      {variant === 'detail' && (
        <>
          <Skeleton rounded="card" className="h-40" />
          <Skeleton className="h-5 w-1/3" />
          <Skeleton className="h-4 w-2/3" />
        </>
      )}
      {Array.from({ length: variant === 'list' ? 5 : 3 }, (_, i) => (
        <div key={i} className="flex items-center gap-3">
          <Skeleton rounded="full" className="size-10 shrink-0" />
          <div className="flex-1 space-y-2">
            <Skeleton className="h-4 w-1/2" />
            <Skeleton className="h-3 w-1/3" />
          </div>
        </div>
      ))}
    </div>
  );
}

/* Empty -------------------------------------------------------------- */

export interface EmptyStateProps {
  title: string;
  description?: React.ReactNode;
  icon?: React.ReactNode;
  /** Primary next step, e.g. <Button>Register member</Button>. */
  action?: React.ReactNode;
  compact?: boolean;
  className?: string;
}

export function EmptyState({ title, description, icon, action, compact, className }: EmptyStateProps) {
  return (
    <div className={cn('flex flex-col items-center justify-center text-center', compact ? 'px-4 py-10' : 'rounded-card border border-dashed border-line px-6 py-14', className)}>
      <div aria-hidden className="mb-3 flex size-12 items-center justify-center rounded-full bg-surface-raised text-muted [&>svg]:size-6">
        {icon ?? <Inbox />}
      </div>
      <p className="font-display text-base font-semibold text-fg">{title}</p>
      {description && <p className="mt-1 max-w-sm text-sm text-muted">{description}</p>}
      {action && <div className="mt-4">{action}</div>}
    </div>
  );
}

/** @deprecated use EmptyState. Kept for existing pages. */
export function Empty({ message }: { message: string }) {
  return <EmptyState title={message} />;
}

/* Error -------------------------------------------------------------- */

export interface ErrorStateProps {
  /** Error from TanStack Query / ApiError; converted to a safe user message. */
  error?: unknown;
  title?: string;
  /** Override the message. */
  message?: React.ReactNode;
  onRetry?: () => void;
  retrying?: boolean;
  compact?: boolean;
  className?: string;
}

export function ErrorState({ error, title, message, onRetry, retrying, compact, className }: ErrorStateProps) {
  const t = useT();
  const offline = typeof navigator !== 'undefined' && navigator.onLine === false;
  const text = message ?? (offline ? t('common.error.offline') : error ? userMessageForError(error) : t('common.error.loadFailed'));
  return (
    <div role="alert" className={cn('flex flex-col items-center justify-center text-center', compact ? 'px-4 py-10' : 'rounded-card border border-danger/30 bg-danger/5 px-6 py-12', className)}>
      <div aria-hidden className="mb-3 flex size-12 items-center justify-center rounded-full bg-danger/15 text-danger-fg">
        {offline ? <WifiOff className="size-6" /> : <AlertOctagon className="size-6" />}
      </div>
      <p className="font-display text-base font-semibold text-fg">{offline ? t('common.error.offlineTitle') : (title ?? t('common.error.title'))}</p>
      <p className="mt-1 max-w-sm text-sm text-muted">{text}</p>
      {onRetry && (
        <Button className="mt-4" variant="secondary" onClick={onRetry} loading={retrying} leftIcon={<RefreshCw aria-hidden className="size-4" />}>
          {t('common.retry')}
        </Button>
      )}
    </div>
  );
}

/* Permission denied -------------------------------------------------- */

export function PermissionDenied({
  title,
  description,
  backTo,
  backLabel,
  className,
}: {
  title?: string;
  description?: React.ReactNode;
  backTo?: string;
  backLabel?: string;
  className?: string;
}) {
  const t = useT();
  return (
    <div role="alert" className={cn('flex flex-col items-center justify-center rounded-card border border-line bg-surface px-6 py-14 text-center', className)}>
      <div aria-hidden className="mb-3 flex size-12 items-center justify-center rounded-full bg-surface-raised text-muted">
        <Lock className="size-6" />
      </div>
      <p className="font-display text-base font-semibold text-fg">{title ?? t('common.denied.title')}</p>
      <p className="mt-1 max-w-sm text-sm text-muted">{description ?? t('common.denied.description')}</p>
      {backTo && (
        <Link to={backTo} className={cn(buttonStyles({ variant: 'secondary' }), 'mt-4')}>
          {backLabel ?? t('common.goBack')}
        </Link>
      )}
    </div>
  );
}

/* Offline banner ----------------------------------------------------- */

export function OfflineBanner({ className, message }: { className?: string; message?: string }) {
  const t = useT();
  return (
    <div role="status" aria-live="polite" className={cn('flex items-center justify-center gap-2 bg-brand px-4 py-2 text-center text-xs font-semibold text-ink', className)}>
      <WifiOff aria-hidden className="size-4 shrink-0" />
      {message ?? t('common.offlineBanner')}
    </div>
  );
}

/* Inline notice ------------------------------------------------------ */

export function Notice({ tone = 'info', title, children, icon, className, action }: { tone?: 'info' | 'warn' | 'danger' | 'positive'; title?: React.ReactNode; children?: React.ReactNode; icon?: React.ReactNode; className?: string; action?: React.ReactNode }) {
  const tones = {
    info: 'border-teal/30 bg-teal/10',
    warn: 'border-brand/40 bg-brand/10',
    danger: 'border-danger/30 bg-danger/10',
    positive: 'border-mint/40 bg-mint/10',
  };
  return (
    <div role={tone === 'danger' ? 'alert' : 'status'} className={cn('flex gap-3 rounded-2xl border p-4 text-sm', tones[tone], className)}>
      {icon && <span aria-hidden className="mt-0.5 shrink-0 [&>svg]:size-5">{icon}</span>}
      <div className="min-w-0 flex-1">
        {title && <p className="font-semibold text-fg">{title}</p>}
        {children && <div className={cn('text-muted', title && 'mt-0.5')}>{children}</div>}
      </div>
      {action && <div className="shrink-0 self-center">{action}</div>}
    </div>
  );
}

/* Query helper ------------------------------------------------------- */

export interface QueryStateProps<T> {
  query: { data: T | undefined; isPending: boolean; isError: boolean; error: unknown; refetch: () => unknown; isRefetching?: boolean };
  /** Treat data as empty (e.g. `(d) => d.length === 0`). */
  isEmpty?: (data: T) => boolean;
  empty?: React.ReactNode;
  loading?: React.ReactNode;
  children: (data: T) => React.ReactNode;
}

/** Renders loading / error+retry / empty / content for a TanStack Query result. Shows PermissionDenied on FORBIDDEN. */
export function QueryState<T>({ query, isEmpty, empty, loading, children }: QueryStateProps<T>) {
  const t = useT();
  if (query.isPending) return <>{loading ?? <LoadingState />}</>;
  if (query.isError) {
    const code = (query.error as { code?: string } | null)?.code;
    if (code === 'FORBIDDEN') return <PermissionDenied />;
    return <ErrorState error={query.error} onRetry={() => void query.refetch()} retrying={query.isRefetching} />;
  }
  const data = query.data as T;
  if (isEmpty?.(data)) return <>{empty ?? <EmptyState title={t('common.empty.nothingYet')} />}</>;
  return <>{children(data)}</>;
}
