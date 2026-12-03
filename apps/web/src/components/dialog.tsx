import React, { useEffect, useId, useState } from 'react';
import * as DialogPrimitive from '@radix-ui/react-dialog';
import { AlertTriangle, X } from 'lucide-react';
import { cn } from './cn';
import { Button, IconButton } from './button';
import { Textarea } from './form';

export interface DialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: React.ReactNode;
  description?: React.ReactNode;
  children?: React.ReactNode;
  /** Footer actions (right-aligned on desktop, stacked on mobile). */
  footer?: React.ReactNode;
  size?: 'sm' | 'md' | 'lg' | 'xl';
  /** Prevent closing via overlay click / Esc (e.g. while saving). */
  dismissible?: boolean;
  className?: string;
}

const widths = { sm: 'sm:max-w-sm', md: 'sm:max-w-lg', lg: 'sm:max-w-2xl', xl: 'sm:max-w-4xl' };

/** Modal dialog (Radix): focus trap, Esc to close, labelled by title. Bottom-sheet style on phones. Inherits theme from the nearest .theme-* ancestor via portal class. */
export function Dialog({ open, onOpenChange, title, description, children, footer, size = 'md', dismissible = true, className }: DialogProps) {
  const theme = useThemeClass(className);
  return (
    <DialogPrimitive.Root open={open} onOpenChange={(next) => (dismissible || next ? onOpenChange(next) : undefined)}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="fixed inset-0 z-[80] animate-fade-in bg-black/60 backdrop-blur-[2px]" />
        <DialogPrimitive.Content
          onEscapeKeyDown={(e) => { if (!dismissible) e.preventDefault(); }}
          onPointerDownOutside={(e) => { if (!dismissible) e.preventDefault(); }}
          className={cn(
            theme,
            'fixed inset-x-0 bottom-0 z-[90] flex max-h-[92dvh] flex-col rounded-t-3xl border border-line bg-surface text-fg shadow-lift outline-none animate-slide-up',
            'sm:inset-auto sm:left-1/2 sm:top-1/2 sm:w-[calc(100%-2rem)] sm:-translate-x-1/2 sm:-translate-y-1/2 sm:rounded-3xl sm:animate-dialog-in',
            widths[size],
            className,
          )}
        >
          <div className="flex items-start justify-between gap-4 px-5 pb-2 pt-5 sm:px-6">
            <div className="min-w-0">
              <DialogPrimitive.Title className="font-display text-lg font-semibold leading-snug">{title}</DialogPrimitive.Title>
              {description ? (
                <DialogPrimitive.Description className="mt-1 text-sm text-muted">{description}</DialogPrimitive.Description>
              ) : (
                <DialogPrimitive.Description className="sr-only">{typeof title === 'string' ? title : 'Dialog'}</DialogPrimitive.Description>
              )}
            </div>
            {dismissible && (
              <DialogPrimitive.Close asChild>
                <IconButton label="Close" icon={<X aria-hidden className="size-5" />} className="-mr-2 -mt-2" />
              </DialogPrimitive.Close>
            )}
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto px-5 py-2 sm:px-6">{children}</div>
          {footer && (
            <div className="flex flex-col-reverse gap-2 border-t border-line px-5 py-4 pb-[max(1rem,env(safe-area-inset-bottom))] sm:flex-row sm:justify-end sm:px-6 sm:pb-4">{footer}</div>
          )}
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}

export interface SheetProps extends Omit<DialogProps, 'size'> {
  /** bottom: mobile action sheet; right: desktop side panel; left: nav drawer. */
  side?: 'bottom' | 'right' | 'left';
}

/** Side/bottom sheet (Radix dialog). */
export function Sheet({ open, onOpenChange, title, description, children, footer, side = 'right', dismissible = true, className }: SheetProps) {
  const theme = useThemeClass(className);
  const sideClass = {
    bottom: 'inset-x-0 bottom-0 max-h-[92dvh] rounded-t-3xl animate-slide-up pb-safe',
    right: 'inset-y-0 right-0 w-full max-w-md animate-slide-in-right pt-safe pb-safe',
    left: 'inset-y-0 left-0 w-[86%] max-w-xs animate-slide-in-left pt-safe pb-safe',
  }[side];
  return (
    <DialogPrimitive.Root open={open} onOpenChange={(next) => (dismissible || next ? onOpenChange(next) : undefined)}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="fixed inset-0 z-[80] animate-fade-in bg-black/60" />
        <DialogPrimitive.Content
          onEscapeKeyDown={(e) => { if (!dismissible) e.preventDefault(); }}
          onPointerDownOutside={(e) => { if (!dismissible) e.preventDefault(); }}
          className={cn(theme, 'fixed z-[90] flex flex-col border-line bg-surface text-fg shadow-lift outline-none', sideClass, className)}
        >
          {side === 'bottom' && <div aria-hidden className="mx-auto mt-2 h-1.5 w-10 rounded-full bg-line" />}
          <div className="flex items-start justify-between gap-4 px-5 pb-2 pt-4">
            <div className="min-w-0">
              <DialogPrimitive.Title className="font-display text-lg font-semibold">{title}</DialogPrimitive.Title>
              {description ? (
                <DialogPrimitive.Description className="mt-1 text-sm text-muted">{description}</DialogPrimitive.Description>
              ) : (
                <DialogPrimitive.Description className="sr-only">{typeof title === 'string' ? title : 'Panel'}</DialogPrimitive.Description>
              )}
            </div>
            {dismissible && (
              <DialogPrimitive.Close asChild>
                <IconButton label="Close" icon={<X aria-hidden className="size-5" />} className="-mr-2" />
              </DialogPrimitive.Close>
            )}
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto px-5 py-2">{children}</div>
          {footer && <div className="flex flex-col-reverse gap-2 border-t border-line px-5 py-4 sm:flex-row sm:justify-end">{footer}</div>}
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}

export interface ConfirmDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: React.ReactNode;
  description?: React.ReactNode;
  /** Label of the confirming button, e.g. "Reverse payment". */
  confirmLabel?: string;
  cancelLabel?: string;
  /** Destructive styling (red button + warning icon). */
  destructive?: boolean;
  /** Require a written reason (audit). Defaults to true when destructive. */
  requireReason?: boolean;
  reasonLabel?: string;
  reasonPlaceholder?: string;
  /** Minimum reason length (default 5). */
  minReasonLength?: number;
  /** Called with the trimmed reason ('' when not required). Return a promise to show a loading state; the dialog closes on resolve and stays open on reject. */
  onConfirm: (reason: string) => void | Promise<void>;
  /** Extra content (summary of what will change). */
  children?: React.ReactNode;
  loading?: boolean;
}

/**
 * Confirmation for destructive / audited actions. When `requireReason` (default for destructive) the confirm button
 * stays disabled until a reason of `minReasonLength` characters is entered; the reason is passed to `onConfirm`.
 */
export function ConfirmDialog({
  open,
  onOpenChange,
  title,
  description,
  confirmLabel = 'Confirm',
  cancelLabel = 'Cancel',
  destructive = false,
  requireReason,
  reasonLabel = 'Reason',
  reasonPlaceholder = 'Explain why — this is saved to the audit log',
  minReasonLength = 5,
  onConfirm,
  children,
  loading: externalLoading,
}: ConfirmDialogProps) {
  const needsReason = requireReason ?? destructive;
  const [reason, setReason] = useState('');
  const [touched, setTouched] = useState(false);
  const [pending, setPending] = useState(false);
  const formId = useId();
  useEffect(() => {
    if (open) { setReason(''); setTouched(false); }
  }, [open]);
  const loading = pending || Boolean(externalLoading);
  const trimmed = reason.trim();
  const reasonInvalid = needsReason && trimmed.length < minReasonLength;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setTouched(true);
    if (reasonInvalid || loading) return;
    try {
      setPending(true);
      await onConfirm(needsReason ? trimmed : '');
      onOpenChange(false);
    } catch {
      // Caller surfaces the error (toast); keep dialog open so the reason is not lost.
    } finally {
      setPending(false);
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      dismissible={!loading}
      size="sm"
      title={
        <span className="flex items-center gap-2">
          {destructive && <AlertTriangle aria-hidden className="size-5 shrink-0 text-danger-fg" />}
          {title}
        </span>
      }
      description={description}
      footer={
        <>
          <Button variant="secondary" onClick={() => onOpenChange(false)} disabled={loading}>
            {cancelLabel}
          </Button>
          <Button type="submit" form={formId} variant={destructive ? 'danger' : 'primary'} loading={loading} disabled={touched && reasonInvalid}>
            {confirmLabel}
          </Button>
        </>
      }
    >
      <form id={formId} onSubmit={submit} noValidate className="space-y-3 pb-2">
        {children}
        {needsReason && (
          <Textarea
            label={reasonLabel}
            required
            autoFocus
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            onBlur={() => setTouched(true)}
            placeholder={reasonPlaceholder}
            maxLength={500}
            error={touched && reasonInvalid ? `Enter a reason (at least ${minReasonLength} characters).` : undefined}
          />
        )}
      </form>
    </Dialog>
  );
}

/** Portaled content loses the .theme-* ancestor; read the active theme from the document so dialogs match. */
function useThemeClass(className?: string): string {
  const [theme, setTheme] = useState<string>(() => currentTheme());
  useEffect(() => { setTheme(currentTheme()); }, []);
  // An explicit theme-* class on the component wins.
  return className && /\btheme-(dark|light)\b/.test(className) ? '' : theme;
}

function currentTheme(): string {
  if (typeof document === 'undefined') return 'theme-dark';
  return document.documentElement.dataset.theme === 'light' ? 'theme-light' : 'theme-dark';
}
