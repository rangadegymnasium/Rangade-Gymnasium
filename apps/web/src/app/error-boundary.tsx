import { Component, useState } from 'react';
import type React from 'react';
import { AlertOctagon, Check, Copy, RefreshCw } from 'lucide-react';
import { Button } from '@/components/button';
import { cn } from '@/components/cn';
import { formatErrorDetails, safeErrorDetails } from '@/app/error-scrub';
import { isChunkLoadError, reloadOnceForStaleChunk } from '@/app/chunk-reload';
import { reportError } from '@/app/monitoring';
import { translate } from '@/lib/i18n/store';

/** Copies a PII-free summary of the error (version, screen, error type, scrubbed message/stack). */
export function CopyErrorDetails({ error }: { error: unknown }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    const text = formatErrorDetails(safeErrorDetails(error));
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      // Clipboard API unavailable (http, old WebView): fall back to a hidden textarea.
      const area = document.createElement('textarea');
      area.value = text;
      area.setAttribute('readonly', '');
      area.style.position = 'fixed';
      area.style.opacity = '0';
      document.body.appendChild(area);
      area.select();
      document.execCommand('copy');
      area.remove();
    }
    setCopied(true);
    window.setTimeout(() => setCopied(false), 2500);
  };
  return (
    <Button variant="ghost" size="sm" onClick={() => void copy()} leftIcon={copied ? <Check aria-hidden className="size-4" /> : <Copy aria-hidden className="size-4" />}>
      <span aria-live="polite">{copied ? translate('shared.errorScreen.copied') : translate('shared.errorScreen.copyDetails')}</span>
    </Button>
  );
}

export interface ErrorFallbackProps {
  error: unknown;
  /** 'app' = full screen (nothing else rendered); 'route' = inside the current layout. */
  variant: 'app' | 'route';
  onRetry: () => void;
}

export function ErrorFallback({ error, variant, onRetry }: ErrorFallbackProps) {
  const chunk = isChunkLoadError(error);
  const title = chunk ? translate('shared.errorScreen.newVersionTitle') : translate('shared.errorScreen.title');
  const message = chunk
    ? translate('shared.errorScreen.newVersion')
    : translate('shared.errorScreen.message');
  const reload = () => window.location.reload();
  return (
    <div
      role="alert"
      className={cn(
        'flex flex-col items-center justify-center text-center',
        variant === 'app' ? 'theme-dark min-h-dvh bg-canvas px-6 py-12 text-fg' : 'rounded-card border border-danger/30 bg-danger/5 px-6 py-12',
      )}
    >
      <div aria-hidden className="mb-3 flex size-12 items-center justify-center rounded-full bg-danger/15 text-danger-fg">
        {chunk ? <RefreshCw className="size-6" /> : <AlertOctagon className="size-6" />}
      </div>
      <h1 className="font-display text-lg font-semibold text-fg">{title}</h1>
      <p className="mt-1 max-w-md text-sm text-muted">{message}</p>
      <div className="mt-5 flex flex-wrap items-center justify-center gap-2">
        {chunk || variant === 'app' ? (
          <Button onClick={reload} leftIcon={<RefreshCw aria-hidden className="size-4" />}>{translate('shared.errorScreen.reload')}</Button>
        ) : (
          <>
            <Button onClick={onRetry} leftIcon={<RefreshCw aria-hidden className="size-4" />}>{translate('shared.errorScreen.tryAgain')}</Button>
            <Button variant="secondary" onClick={reload}>{translate('shared.errorScreen.reload')}</Button>
          </>
        )}
        <CopyErrorDetails error={error} />
      </div>
    </div>
  );
}

interface BoundaryProps {
  variant: 'app' | 'route';
  /** When this value changes (e.g. the pathname) a shown error is cleared. */
  resetKey?: unknown;
  /** Called before a retry re-renders the children (e.g. to recreate a failed lazy component). */
  onReset?: () => void;
  children: React.ReactNode;
}

interface BoundaryState {
  error: unknown;
  resetKey: unknown;
}

/** Error boundary with retry and PII-free "copy error details". Reports to monitoring (console/Sentry). */
export class ErrorBoundary extends Component<BoundaryProps, BoundaryState> {
  state: BoundaryState = { error: null, resetKey: this.props.resetKey };

  static getDerivedStateFromError(error: unknown): Partial<BoundaryState> {
    return { error: error ?? new Error('Unknown render error') };
  }

  static getDerivedStateFromProps(props: BoundaryProps, state: BoundaryState): Partial<BoundaryState> | null {
    if (props.resetKey !== state.resetKey) return { resetKey: props.resetKey, error: null };
    return null;
  }

  componentDidCatch(error: unknown) {
    // A stale deploy: reload once to fetch the new build instead of showing an error.
    if (isChunkLoadError(error) && reloadOnceForStaleChunk()) return;
    reportError(error, { source: `boundary:${this.props.variant}` });
  }

  private retry = () => {
    this.props.onReset?.();
    this.setState({ error: null });
  };

  render() {
    if (this.state.error) return <ErrorFallback error={this.state.error} variant={this.props.variant} onRetry={this.retry} />;
    return this.props.children;
  }
}
