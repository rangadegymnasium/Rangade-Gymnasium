import React, { useEffect, useId, useRef, useState } from 'react';
import * as DialogPrimitive from '@radix-ui/react-dialog';
import { AlertTriangle, X } from 'lucide-react';
import { cn } from './cn';
import { Button, IconButton } from './button';
import { Textarea } from './form';
import { useT } from '@/lib/i18n';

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

/**
 * Footer action row: buttons stack full-width on phones (primary on top, via column-reverse) and sit right-aligned in a
 * row from sm. Sticky by construction — it is outside the scrolling body.
 */
const footerClass =
  'flex shrink-0 flex-col-reverse gap-2 border-t border-line px-5 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:flex-row sm:flex-wrap sm:justify-end sm:px-6 sm:py-4 [&>*]:w-full sm:[&>*]:w-auto';

/**
 * Modal dialog (Radix): focus trap, Esc to close, labelled by title. Inherits theme from the nearest .theme-* ancestor via portal class.
 * Below sm it is a bottom sheet (max 92dvh; lg/xl dialogs take the full height) with a scrolling body and sticky footer,
 * lifted above the on-screen keyboard (visualViewport) so focused inputs stay visible.
 */
export function Dialog({ open, onOpenChange, title, description, children, footer, size = 'md', dismissible = true, className }: DialogProps) {
  const theme = useThemeClass(className);
  const t = useT();
  const returnFocus = useReturnFocus();
  const keyboard = useKeyboardInset(open);
  return (
    <DialogPrimitive.Root open={open} onOpenChange={(next) => (dismissible || next ? onOpenChange(next) : undefined)}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="fixed inset-0 z-[80] animate-fade-in bg-black/60 backdrop-blur-[2px]" />
        <DialogPrimitive.Content
          {...returnFocus}
          onEscapeKeyDown={(e) => { if (!dismissible) e.preventDefault(); }}
          onPointerDownOutside={(e) => { if (!dismissible) e.preventDefault(); }}
          style={keyboard.style}
          data-keyboard-open={keyboard.open || undefined}
          className={cn(
            theme,
            'fixed inset-x-0 bottom-[var(--kb-inset,0px)] z-[90] flex max-h-[calc(92dvh-var(--kb-inset,0px))] flex-col rounded-t-3xl border border-line bg-surface text-fg shadow-lift outline-none animate-slide-up',
            (size === 'lg' || size === 'xl') && 'h-[calc(100dvh-var(--kb-inset,0px)-max(0.75rem,env(safe-area-inset-top)))] max-h-none sm:h-auto sm:max-h-[calc(92dvh-var(--kb-inset,0px))]',
            'sm:inset-auto sm:left-1/2 sm:top-1/2 sm:w-[calc(100%-2rem)] sm:-translate-x-1/2 sm:-translate-y-1/2 sm:rounded-3xl sm:animate-dialog-in',
            widths[size],
            className,
          )}
        >
          <div className="flex shrink-0 items-start justify-between gap-4 px-5 pb-2 pt-5 sm:px-6 short:pt-3">
            <div className="min-w-0">
              <DialogPrimitive.Title className="break-words font-display text-lg font-semibold leading-snug">{title}</DialogPrimitive.Title>
              {description ? (
                <DialogPrimitive.Description className="mt-1 text-sm text-muted">{description}</DialogPrimitive.Description>
              ) : (
                <DialogPrimitive.Description className="sr-only">{typeof title === 'string' ? title : t('common.dialog')}</DialogPrimitive.Description>
              )}
            </div>
            {dismissible && (
              <DialogPrimitive.Close asChild>
                <IconButton label={t('common.close')} icon={<X aria-hidden className="size-5" />} className="-mr-2 -mt-2" />
              </DialogPrimitive.Close>
            )}
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 py-2 sm:px-6" onFocus={revealFocused}>{children}</div>
          {footer && <div data-dialog-footer="" className={footerClass}>{footer}</div>}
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
  const t = useT();
  const sideClass = {
    bottom: 'inset-x-0 bottom-[var(--kb-inset,0px)] max-h-[calc(92dvh-var(--kb-inset,0px))] rounded-t-3xl animate-slide-up',
    right: 'inset-y-0 right-0 w-full max-w-md animate-slide-in-right pt-safe pr-safe',
    left: 'inset-y-0 left-0 w-[86%] max-w-xs animate-slide-in-left pt-safe pl-safe',
  }[side];
  const returnFocus = useReturnFocus();
  const keyboard = useKeyboardInset(open && side === 'bottom');
  // Swipe toward the edge the sheet came from to close it (nav drawer / side panel / bottom sheet).
  const swipe = useRef<{ x: number; y: number } | null>(null);
  const onTouchStart = (e: React.TouchEvent) => {
    const t = e.touches[0];
    swipe.current = t ? { x: t.clientX, y: t.clientY } : null;
  };
  const onTouchEnd = (e: React.TouchEvent) => {
    const start = swipe.current;
    const t = e.changedTouches[0];
    swipe.current = null;
    if (!start || !t || !dismissible) return;
    const dx = t.clientX - start.x;
    const dy = t.clientY - start.y;
    const horizontal = Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy) * 1.5;
    const vertical = dy > 80 && dy > Math.abs(dx) * 1.5;
    if ((side === 'left' && horizontal && dx < 0) || (side === 'right' && horizontal && dx > 0)) onOpenChange(false);
    // Bottom sheet: only a downward swipe that starts on the handle/header, so scrolling the body never closes it.
    else if (side === 'bottom' && vertical && e.target instanceof Element && e.target.closest('[data-sheet-grab]')) onOpenChange(false);
  };
  return (
    <DialogPrimitive.Root open={open} onOpenChange={(next) => (dismissible || next ? onOpenChange(next) : undefined)}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="fixed inset-0 z-[80] animate-fade-in bg-black/60" />
        <DialogPrimitive.Content
          {...returnFocus}
          onEscapeKeyDown={(e) => { if (!dismissible) e.preventDefault(); }}
          onPointerDownOutside={(e) => { if (!dismissible) e.preventDefault(); }}
          style={keyboard.style}
          data-keyboard-open={keyboard.open || undefined}
          onTouchStart={onTouchStart}
          onTouchEnd={onTouchEnd}
          className={cn(theme, 'fixed z-[90] flex flex-col border-line bg-surface text-fg shadow-lift outline-none', sideClass, className)}
        >
          {side === 'bottom' && <div aria-hidden data-sheet-grab="" className="mx-auto mt-2 h-1.5 w-10 shrink-0 rounded-full bg-line" />}
          <div data-sheet-grab="" className="flex shrink-0 items-start justify-between gap-4 px-5 pb-2 pt-4">
            <div className="min-w-0">
              <DialogPrimitive.Title className="font-display text-lg font-semibold">{title}</DialogPrimitive.Title>
              {description ? (
                <DialogPrimitive.Description className="mt-1 text-sm text-muted">{description}</DialogPrimitive.Description>
              ) : (
                <DialogPrimitive.Description className="sr-only">{typeof title === 'string' ? title : t('common.panel')}</DialogPrimitive.Description>
              )}
            </div>
            {dismissible && (
              <DialogPrimitive.Close asChild>
                <IconButton label={t('common.close')} icon={<X aria-hidden className="size-5" />} className="-mr-2" />
              </DialogPrimitive.Close>
            )}
          </div>
          {/* Without a footer the body carries the bottom safe-area inset (home indicator). */}
          <div className={cn('min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 py-2', !footer && 'pb-[max(0.5rem,env(safe-area-inset-bottom))]')} onFocus={revealFocused}>{children}</div>
          {footer && <div data-dialog-footer="" className={cn(footerClass, 'sm:px-5')}>{footer}</div>}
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
  confirmLabel,
  cancelLabel,
  destructive = false,
  requireReason,
  reasonLabel,
  reasonPlaceholder,
  minReasonLength = 5,
  onConfirm,
  children,
  loading: externalLoading,
}: ConfirmDialogProps) {
  const t = useT();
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
            {cancelLabel ?? t('common.cancel')}
          </Button>
          <Button type="submit" form={formId} variant={destructive ? 'danger' : 'primary'} loading={loading} disabled={touched && reasonInvalid}>
            {confirmLabel ?? t('common.confirm')}
          </Button>
        </>
      }
    >
      <form id={formId} onSubmit={submit} noValidate className="space-y-3 pb-2">
        {children}
        {needsReason && (
          <Textarea
            label={reasonLabel ?? t('common.reason')}
            required
            autoFocus
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            onBlur={() => setTouched(true)}
            placeholder={reasonPlaceholder ?? t('common.reasonPlaceholder')}
            maxLength={500}
            error={touched && reasonInvalid ? t('common.reasonTooShort', { min: minReasonLength }) : undefined}
          />
        )}
      </form>
    </Dialog>
  );
}

/**
 * On-screen keyboards shrink the visual viewport but (iOS Safari, Android Chrome by default) not the layout viewport,
 * so a bottom-anchored sheet would sit under the keyboard and hide the focused input. While `active`, track the height
 * the keyboard covers and expose it as `--kb-inset` (the sheet's bottom offset and max-height use it).
 * Capacitor resizes the web view itself, so there the inset stays 0.
 */
export function useKeyboardInset(active: boolean): { open: boolean; style: React.CSSProperties | undefined } {
  const [inset, setInset] = useState(0);
  useEffect(() => {
    const vv = typeof window === 'undefined' ? undefined : window.visualViewport;
    if (!active || !vv) return;
    const update = () => {
      const covered = Math.round(window.innerHeight - vv.height - vv.offsetTop);
      // Ignore small differences (browser toolbars collapsing); a keyboard is far taller.
      setInset(covered > 80 ? covered : 0);
    };
    update();
    vv.addEventListener('resize', update);
    vv.addEventListener('scroll', update);
    return () => {
      vv.removeEventListener('resize', update);
      vv.removeEventListener('scroll', update);
      setInset(0);
    };
  }, [active]);
  return { open: inset > 0, style: inset > 0 ? ({ '--kb-inset': `${inset}px` } as React.CSSProperties) : undefined };
}

/** Keep a focused field visible inside a scrolling dialog body once the keyboard has animated in. */
function revealFocused(e: React.FocusEvent<HTMLElement>) {
  const el = e.target;
  if (!(el instanceof HTMLElement) || !el.matches('input, textarea, select, [contenteditable="true"]')) return;
  window.setTimeout(() => {
    if (document.activeElement === el && typeof el.scrollIntoView === 'function') el.scrollIntoView({ block: 'nearest' });
  }, 300);
}

/** Portaled content loses the .theme-* ancestor; read the active theme from the document so dialogs match. */
/**
 * Our dialogs are opened from ordinary buttons (no Radix <Trigger>), so Radix's own close handler has no trigger to
 * return focus to and focus fell to <body> — keyboard and screen-reader users lost their place (WCAG 2.4.3).
 * Remember the element focused when the dialog opened and return focus to it on close, if it is still on the page.
 */
function useReturnFocus() {
  const ref = useRef<HTMLElement | null>(null);
  return {
    onOpenAutoFocus: () => {
      const active = typeof document === 'undefined' ? null : document.activeElement;
      ref.current = active instanceof HTMLElement && active !== document.body ? active : null;
    },
    onCloseAutoFocus: (event: Event) => {
      const el = ref.current;
      ref.current = null;
      // A dialog that replaced this one (e.g. invoice sheet → cancel dialog) owns focus now; don't steal it back.
      if (document.querySelector('[role=dialog][data-state=open],[role=alertdialog][data-state=open]')) return;
      if (el && el.isConnected) {
        event.preventDefault();
        el.focus({ preventScroll: true });
      }
    },
  };
}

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
